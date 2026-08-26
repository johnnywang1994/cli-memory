import { EMBEDDING_MODEL } from './config';
import { getEmbeddingProvider } from './provider';
import { buildSearchableText, requireTrimmed } from './utils';

export type EmbeddingProvenance = {
  embeddingModel: string | null;
  embeddingVersion: string | null;
};

export type ActiveEmbeddingTuple = {
  embeddingModel: string;
  embeddingVersion: string;
};

export type ActiveEmbeddingRuntime = ActiveEmbeddingTuple & {
  backend: 'transformers' | 'ollama';
  dimension: number;
};

type EmbeddingDocumentInput = {
  summary: string;
  content: string;
  memoryType: string;
  tags: string[];
  people: string[];
  status: string;
  sourceConversation?: string | null;
};

export const MULTILINGUAL_DOCUMENT_PREFIX = 'passage: ';
const MULTILINGUAL_QUERY_PREFIX = 'query: ';

let activeEmbeddingTuplePromise: Promise<ActiveEmbeddingTuple> | null = null;
let activeEmbeddingDimensionPromise: Promise<number> | null = null;

export function buildDocumentEmbeddingText(input: EmbeddingDocumentInput): string {
  if (usesEmbeddingGemmaPrompts(EMBEDDING_MODEL)) {
    return `title: ${sanitizePromptFragment(input.summary || 'none')} | text: ${buildEmbeddingGemmaDocumentBody(input)}`;
  }
  const searchableText = buildSearchableText(input);
  return `${MULTILINGUAL_DOCUMENT_PREFIX}${searchableText}`;
}

export function buildQueryEmbeddingText(query: string): string {
  const normalized = requireTrimmed(query, 'query');
  if (usesEmbeddingGemmaPrompts(EMBEDDING_MODEL)) {
    return `task: search result | query: ${normalized}`;
  }
  return `${MULTILINGUAL_QUERY_PREFIX}${normalized}`;
}

export function buildDocChunkEmbeddingText(input: { text: string; title?: string | null }): string {
  const text = requireTrimmed(input.text, 'text');
  if (usesEmbeddingGemmaPrompts(EMBEDDING_MODEL)) {
    return `title: ${sanitizePromptFragment(input.title?.trim() || 'none')} | text: ${text}`;
  }
  return `${MULTILINGUAL_DOCUMENT_PREFIX}${text}`;
}

export function isCompatibleEmbeddingProvenance(provenance: EmbeddingProvenance, active: ActiveEmbeddingTuple): boolean {
  return provenance.embeddingModel === active.embeddingModel
    && provenance.embeddingVersion === active.embeddingVersion;
}

export function buildCompatibilityClause(active: { embeddingModel: string; embeddingVersion: string }): string {
  return [
    `embeddingModel = '${active.embeddingModel.replace(/'/g, "''")}'`,
    `embeddingVersion = '${active.embeddingVersion.replace(/'/g, "''")}'`,
  ].join(' AND ');
}

export function getActiveEmbeddingTuple(): Promise<ActiveEmbeddingTuple> {
  if (!activeEmbeddingTuplePromise) {
    activeEmbeddingTuplePromise = getEmbeddingProvider().then(async (provider) => {
      const info = await provider.getActiveEmbeddingInfo();
      return {
        embeddingModel: info.embeddingModel,
        embeddingVersion: info.embeddingVersion,
      } satisfies ActiveEmbeddingTuple;
    });
  }
  return activeEmbeddingTuplePromise;
}

export function getActiveEmbeddingDimension(): Promise<number> {
  if (!activeEmbeddingDimensionPromise) {
    activeEmbeddingDimensionPromise = getEmbeddingProvider().then((provider) => provider.getActiveEmbeddingDimension());
  }
  return activeEmbeddingDimensionPromise;
}

export async function embed(text: string): Promise<number[]> {
  return (await getEmbeddingProvider()).embed(text);
}

export async function getActiveEmbeddingRuntime(): Promise<ActiveEmbeddingRuntime> {
  const provider = await getEmbeddingProvider();
  const [info, dimension] = await Promise.all([
    provider.getActiveEmbeddingInfo(),
    provider.getActiveEmbeddingDimension(),
  ]);
  return {
    backend: info.backend,
    embeddingModel: info.embeddingModel,
    embeddingVersion: info.embeddingVersion,
    dimension,
  };
}

function buildEmbeddingGemmaDocumentBody(input: EmbeddingDocumentInput): string {
  return [
    input.content,
    input.memoryType ? `type ${input.memoryType}` : '',
    input.status ? `status ${input.status}` : '',
    input.tags.join(' '),
    input.people.join(' '),
    input.sourceConversation ?? '',
  ].filter(Boolean).join('\n');
}

function sanitizePromptFragment(value: string): string {
  const sanitized = value.replace(/\s+/g, ' ').trim();
  return sanitized || 'none';
}

function usesEmbeddingGemmaPrompts(model: string): boolean {
  return /embeddinggemma/i.test(model);
}
