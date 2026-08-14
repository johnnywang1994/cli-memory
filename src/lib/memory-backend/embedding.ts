import { createHash } from 'crypto';
import { OLLAMA_EMBEDDING_VERSION, OLLAMA_MODEL } from './config';
import { ollamaClient } from './ollama';
import { buildSearchableText, requireTrimmed } from './utils';

export type EmbeddingProvenance = {
  embeddingModel: string | null;
  embeddingVersion: string | null;
};

export type ActiveEmbeddingTuple = {
  embeddingModel: string;
  embeddingVersion: string;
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

function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJson(item));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  return Object.keys(value as Record<string, unknown>)
    .sort()
    .reduce<Record<string, unknown>>((result, key) => {
      result[key] = canonicalizeJson((value as Record<string, unknown>)[key]);
      return result;
    }, {});
}

function hashJson(value: unknown) {
  return createHash('sha256').update(JSON.stringify(canonicalizeJson(value))).digest('hex');
}

function findDigest(value: unknown): string | null {
  if (!value || typeof value !== 'object') {
    return null;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key.toLowerCase() === 'digest' && typeof child === 'string' && child.trim()) {
      return child.trim();
    }
    const nested = findDigest(child);
    if (nested) {
      return nested;
    }
  }
  return null;
}

async function resolveEmbeddingVersion(): Promise<string> {
  if (OLLAMA_EMBEDDING_VERSION) {
    return OLLAMA_EMBEDDING_VERSION;
  }

  try {
    const data: unknown = await ollamaClient.show({ model: OLLAMA_MODEL });
    const digest = findDigest(data);
    if (digest) {
      return digest;
    }
    return hashJson(data);
  } catch {
    return hashJson({ model: OLLAMA_MODEL });
  }
}

export function buildDocumentEmbeddingText(input: EmbeddingDocumentInput): string {
  const searchableText = buildSearchableText(input);
  return `${MULTILINGUAL_DOCUMENT_PREFIX}${searchableText}`;
}

export function buildQueryEmbeddingText(query: string): string {
  return `${MULTILINGUAL_QUERY_PREFIX}${requireTrimmed(query, 'query')}`;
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
    activeEmbeddingTuplePromise = (async () => ({
      embeddingModel: OLLAMA_MODEL,
      embeddingVersion: await resolveEmbeddingVersion(),
    }))();
  }
  return activeEmbeddingTuplePromise;
}
