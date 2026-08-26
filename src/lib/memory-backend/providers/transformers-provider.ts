import { createHash } from 'crypto';
import { EMBEDDING_CACHE_DIR, EMBEDDING_MODEL, EMBEDDING_MODEL_REVISION } from '../config';
import { setEmbeddingRuntimeStatus } from '../embedding-status';
import type { ActiveEmbeddingInfo, EmbeddingProvider } from '../provider';

type TransformersModule = typeof import('@huggingface/transformers');
type AutoTokenizer = Awaited<ReturnType<TransformersModule['AutoTokenizer']['from_pretrained']>>;
type AutoModel = Awaited<ReturnType<TransformersModule['AutoModel']['from_pretrained']>>;

const dynamicImport = new Function('specifier', 'return import(specifier)') as (specifier: string) => Promise<unknown>;

export async function createTransformersEmbeddingProvider(): Promise<EmbeddingProvider> {
  let runtimePromise: Promise<TransformersRuntime> | null = null;
  const getRuntime = () => {
    if (!runtimePromise) {
      runtimePromise = loadRuntime().catch((error) => {
        setEmbeddingRuntimeStatus({
          state: 'error',
          phase: 'error',
          message: `Failed to load embedding model ${EMBEDDING_MODEL}.`,
          backend: 'transformers',
          embeddingModel: EMBEDDING_MODEL,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      });
    }
    return runtimePromise;
  };

  return {
    embed: async (text) => {
      const runtime = await getRuntime();
      return embedWithRuntime(runtime, text);
    },
    getActiveEmbeddingInfo: async () => {
      const runtime = await getRuntime();
      return runtime.activeEmbeddingInfo;
    },
    getActiveEmbeddingDimension: async () => {
      const runtime = await getRuntime();
      return runtime.dimension;
    },
  };
}

type TransformersRuntime = {
  tokenizer: AutoTokenizer;
  model: AutoModel;
  activeEmbeddingInfo: ActiveEmbeddingInfo;
  dimension: number;
};

async function loadRuntime(): Promise<TransformersRuntime> {
  setEmbeddingRuntimeStatus({
    state: 'loading',
    phase: 'initializing',
    message: `Loading local embedding model ${EMBEDDING_MODEL}.`,
    backend: 'transformers',
    embeddingModel: EMBEDDING_MODEL,
  });
  const { AutoModel, AutoTokenizer, env } = await loadTransformersModule();
  env.cacheDir = EMBEDDING_CACHE_DIR;

  const sharedOptions = compactObject({ revision: EMBEDDING_MODEL_REVISION, progress_callback: handleProgress });
  setEmbeddingRuntimeStatus({
    state: 'loading',
    phase: 'tokenizer',
    message: `Loading tokenizer for ${EMBEDDING_MODEL}.`,
    backend: 'transformers',
    embeddingModel: EMBEDDING_MODEL,
  });
  const tokenizer = await AutoTokenizer.from_pretrained(EMBEDDING_MODEL, sharedOptions);
  setEmbeddingRuntimeStatus({
    state: 'loading',
    phase: 'model',
    message: `Loading model weights for ${EMBEDDING_MODEL}.`,
    backend: 'transformers',
    embeddingModel: EMBEDDING_MODEL,
  });
  const model = await AutoModel.from_pretrained(EMBEDDING_MODEL, {
    ...sharedOptions,
    dtype: 'q8',
  });
  setEmbeddingRuntimeStatus({
    state: 'loading',
    phase: 'finalizing',
    message: `Finalizing embedding runtime for ${EMBEDDING_MODEL}.`,
    backend: 'transformers',
    embeddingModel: EMBEDDING_MODEL,
  });
  const dimension = (await embedWithRuntime({ tokenizer, model } as TransformersRuntime, 'dimension probe')).length;
  const revision = await resolveModelRevision();
  const embeddingVersion = hashJson({
    backend: 'transformers',
    model: EMBEDDING_MODEL,
    revision,
    dtype: 'q8',
    dimension,
  });

  const runtime = {
    tokenizer,
    model,
    activeEmbeddingInfo: {
      backend: 'transformers',
      embeddingModel: EMBEDDING_MODEL,
      embeddingVersion,
    },
    dimension,
  } satisfies TransformersRuntime;
  setEmbeddingRuntimeStatus({
    state: 'ready',
    phase: 'ready',
    message: `Embedding runtime ready: ${EMBEDDING_MODEL} (${dimension}d).`,
    backend: 'transformers',
    embeddingModel: EMBEDDING_MODEL,
    progress: 1,
    loaded: undefined,
    total: undefined,
    file: undefined,
  });
  return runtime;
}

async function loadTransformersModule(): Promise<TransformersModule> {
  const override = (globalThis as typeof globalThis & { __cliMemoryTransformersModule?: TransformersModule }).__cliMemoryTransformersModule;
  if (override) {
    return override;
  }
  return dynamicImport('@huggingface/transformers') as Promise<TransformersModule>;
}

async function embedWithRuntime(runtime: Pick<TransformersRuntime, 'tokenizer' | 'model'>, text: string): Promise<number[]> {
  const inputs = await runtime.tokenizer([text], { padding: true, truncation: true });
  const output = await runtime.model(inputs);
  const vector = tensorToVector((output as Record<string, unknown>).sentence_embedding ?? (output as Record<string, unknown>).last_hidden_state);
  if (!vector || vector.length === 0) {
    throw new Error(`Transformers embedding model returned an empty vector for ${EMBEDDING_MODEL}`);
  }
  return normalizeVector(vector);
}

function tensorToVector(value: unknown): number[] {
  if (!value || typeof value !== 'object') {
    throw new Error(`Transformers embedding model returned an invalid tensor for ${EMBEDDING_MODEL}`);
  }
  const tensor = value as { tolist?: () => unknown; data?: Iterable<number>; dims?: number[] };
  if (typeof tensor.tolist === 'function') {
    const listed = tensor.tolist();
    if (Array.isArray(listed)) {
      return Array.isArray(listed[0]) ? listed[0].map(Number) : listed.map(Number);
    }
  }
  if (tensor.data) {
    const raw = Array.from(tensor.data, Number);
    const dimension = Array.isArray(tensor.dims) && tensor.dims.length > 0
      ? Number(tensor.dims[tensor.dims.length - 1])
      : raw.length;
    return raw.slice(0, Number.isFinite(dimension) && dimension > 0 ? dimension : raw.length);
  }
  throw new Error(`Transformers embedding model returned a tensor without accessible data for ${EMBEDDING_MODEL}`);
}

function normalizeVector(vector: number[]): number[] {
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + (value * value), 0));
  if (!Number.isFinite(magnitude) || magnitude === 0) {
    return vector;
  }
  return vector.map((value) => value / magnitude);
}

async function resolveModelRevision(): Promise<string> {
  if (EMBEDDING_MODEL_REVISION) {
    return EMBEDDING_MODEL_REVISION;
  }
  try {
    const response = await fetch(`https://huggingface.co/api/models/${EMBEDDING_MODEL}`);
    if (response.ok) {
      const body = await response.json() as { sha?: string };
      if (typeof body.sha === 'string' && body.sha.trim()) {
        return body.sha.trim();
      }
    }
  } catch {}
  return hashJson({ model: EMBEDDING_MODEL, cacheDir: EMBEDDING_CACHE_DIR, revision: 'unknown' });
}

function handleProgress(data: { status?: string; file?: string; progress?: number; loaded?: number; total?: number }): void {
  const progress = typeof data.progress === 'number' ? data.progress / 100 : undefined;
  const file = typeof data.file === 'string' ? data.file : undefined;
  setEmbeddingRuntimeStatus({
    state: 'loading',
    phase: data.status === 'progress' ? 'downloading' : 'loading',
    message: file ? `Loading ${file} for ${EMBEDDING_MODEL}.` : `Loading ${EMBEDDING_MODEL}.`,
    backend: 'transformers',
    embeddingModel: EMBEDDING_MODEL,
    file,
    progress,
    loaded: data.loaded,
    total: data.total,
  });
}

function compactObject<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as Partial<T>;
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
