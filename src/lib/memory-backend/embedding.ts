import { createHash } from 'crypto';
import { OLLAMA_BASE_URL, OLLAMA_EMBEDDING_VERSION, OLLAMA_MODEL } from './config';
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

const MULTILINGUAL_DOCUMENT_PREFIX = 'passage: ';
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

  const showResponse = await fetch(`${OLLAMA_BASE_URL}/api/show`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: OLLAMA_MODEL }),
  });

  if (showResponse.ok) {
    const data = await showResponse.json() as Record<string, unknown>;
    const digest = findDigest(data);
    if (digest) {
      return digest;
    }
    return hashJson(data);
  }

  return hashJson({ model: OLLAMA_MODEL });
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
