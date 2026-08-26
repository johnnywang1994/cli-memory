import { createHash } from 'crypto';
import { OLLAMA_BASE_URL, OLLAMA_EMBEDDING_VERSION, OLLAMA_MODEL } from '../config';
import { setEmbeddingRuntimeStatus } from '../embedding-status';
import type { ActiveEmbeddingInfo, EmbeddingProvider } from '../provider';
import { describeOllamaError, embedWithOllama, ollamaClient } from '../ollama';

export async function createOllamaEmbeddingProvider(): Promise<EmbeddingProvider> {
  let activeEmbeddingInfoPromise: Promise<ActiveEmbeddingInfo> | null = null;
  let activeEmbeddingDimensionPromise: Promise<number> | null = null;

  const getActiveEmbeddingInfo = () => {
    if (!activeEmbeddingInfoPromise) {
      activeEmbeddingInfoPromise = (async () => {
        const embeddingVersion = await resolveEmbeddingVersion();
        return {
          backend: 'ollama',
          embeddingModel: OLLAMA_MODEL,
          embeddingVersion,
        } satisfies ActiveEmbeddingInfo;
      })();
    }
    return activeEmbeddingInfoPromise;
  };

  const getActiveEmbeddingDimension = () => {
    if (!activeEmbeddingDimensionPromise) {
      activeEmbeddingDimensionPromise = embedWithOllama(buildDimensionProbe()).then((vector) => vector.length);
    }
    return activeEmbeddingDimensionPromise;
  };

  return {
    embed: async (text) => {
      setEmbeddingRuntimeStatus({ state: 'loading', phase: 'embedding', message: `Requesting embedding from Ollama model ${OLLAMA_MODEL}.`, backend: 'ollama', embeddingModel: OLLAMA_MODEL });
      try {
        const vector = await embedWithOllama(text);
        setEmbeddingRuntimeStatus({ state: 'ready', phase: 'ready', message: `Embedding runtime ready: ${OLLAMA_MODEL} (${vector.length}d).`, backend: 'ollama', embeddingModel: OLLAMA_MODEL, progress: 1 });
        return vector;
      } catch (error) {
        setEmbeddingRuntimeStatus({ state: 'error', phase: 'error', message: `Failed to load embedding model ${OLLAMA_MODEL}.`, backend: 'ollama', embeddingModel: OLLAMA_MODEL, error: error instanceof Error ? error.message : String(error) });
        throw error;
      }
    },
    getActiveEmbeddingInfo,
    getActiveEmbeddingDimension,
  };
}

function buildDimensionProbe() {
  return 'query: dimension probe';
}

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
  } catch (error) {
    const { status, body } = describeOllamaError(error);
    return hashJson({ model: OLLAMA_MODEL, baseUrl: OLLAMA_BASE_URL, status, body });
  }
}
