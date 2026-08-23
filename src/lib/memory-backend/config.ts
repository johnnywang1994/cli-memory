import * as os from 'os';
import * as path from 'path';

export const TABLE_PREFIX = 'topic_memory_';
export const DOCS_TABLE_PREFIX = 'doc_chunks_';
export const DEFAULT_TRANSFORMERS_EMBEDDING_MODEL = 'onnx-community/embeddinggemma-300m-ONNX';
export const DEFAULT_OLLAMA_EMBEDDING_MODEL = 'nomic-embed-text';

function firstNonEmpty(...values: Array<string | undefined>) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

function expandHome(value: string | undefined): string | undefined {
  if (!value || value === '~') {
    return value;
  }
  if (value.startsWith('~/')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function parsePositiveInt(value: string | undefined, fallback: number) {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(value: string | undefined, fallback: number) {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

export const DB_URI = firstNonEmpty(expandHome(process.env.MEMORY_LANCEDB_URI))
  ?? path.join(os.homedir(), '.config', 'cli-memory', 'memory-lancedb');

export const DOCS_DB_URI = firstNonEmpty(expandHome(process.env.MEMORY_DOCS_LANCEDB_URI))
  ?? path.join(os.homedir(), '.config', 'cli-memory', 'docs-lancedb');

export const DOCS_CHUNK_SIZE = parsePositiveInt(process.env.MEMORY_DOCS_CHUNK_SIZE, 1000);
export const DOCS_CHUNK_OVERLAP = parseNonNegativeInt(process.env.MEMORY_DOCS_CHUNK_OVERLAP, 100);

export type EmbeddingBackend = 'transformers' | 'ollama';

function parseEmbeddingBackend(value: string | undefined): EmbeddingBackend | undefined {
  if (value === 'transformers' || value === 'ollama') {
    return value;
  }
  return undefined;
}

function hasLegacyOllamaConfiguration(): boolean {
  return Boolean(firstNonEmpty(
    process.env.OLLAMA_BASE_URL,
    process.env.OLLAMA_EMBEDDING_MODEL,
    process.env.OLLAMA_EMBEDDING_VERSION,
  ));
}

export const EMBEDDING_BACKEND = parseEmbeddingBackend(firstNonEmpty(process.env.EMBEDDING_BACKEND))
  ?? (hasLegacyOllamaConfiguration() ? 'ollama' : 'transformers');

export const EMBEDDING_MODEL = EMBEDDING_BACKEND === 'transformers'
  ? firstNonEmpty(process.env.EMBEDDING_MODEL) ?? DEFAULT_TRANSFORMERS_EMBEDDING_MODEL
  : firstNonEmpty(process.env.OLLAMA_EMBEDDING_MODEL, process.env.EMBEDDING_MODEL) ?? DEFAULT_OLLAMA_EMBEDDING_MODEL;

export const EMBEDDING_MODEL_REVISION = firstNonEmpty(process.env.EMBEDDING_MODEL_REVISION);
export const EMBEDDING_CACHE_DIR = firstNonEmpty(expandHome(process.env.EMBEDDING_CACHE_DIR))
  ?? path.join(os.homedir(), '.cache', 'cli-memory', 'models');

/** Milliseconds of embedding inactivity before a long-lived transformers runtime
 * disposes its model+tokenizer to free memory (0 disables). Only relevant for
 * long-lived processes (serve); short CLI runs exit before it matters. */
export const EMBEDDING_INACTIVITY_TIMEOUT_MS = firstNonEmpty(process.env.EMBEDDING_INACTIVITY_TIMEOUT_MS)
  ? parseNonNegativeInt(process.env.EMBEDDING_INACTIVITY_TIMEOUT_MS!, 0)
  : 5 * 60 * 1000;

export const OLLAMA_BASE_URL = (firstNonEmpty(process.env.OLLAMA_BASE_URL) ?? 'http://127.0.0.1:11434').replace(/\/$/, '');

export const OLLAMA_MODEL = firstNonEmpty(process.env.OLLAMA_EMBEDDING_MODEL, process.env.EMBEDDING_MODEL) ?? DEFAULT_OLLAMA_EMBEDDING_MODEL;

export const OLLAMA_EMBEDDING_VERSION = firstNonEmpty(process.env.OLLAMA_EMBEDDING_VERSION);
