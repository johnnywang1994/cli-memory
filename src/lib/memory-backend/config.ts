import * as os from 'os';
import * as path from 'path';

export const TABLE_PREFIX = 'topic_memory_';
export const DOCS_TABLE_PREFIX = 'doc_chunks_';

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

export const OLLAMA_BASE_URL = (firstNonEmpty(process.env.OLLAMA_BASE_URL) ?? 'http://127.0.0.1:11434').replace(/\/$/, '');

export const OLLAMA_MODEL = firstNonEmpty(process.env.OLLAMA_EMBEDDING_MODEL) ?? 'nomic-embed-text';

export const OLLAMA_EMBEDDING_VERSION = firstNonEmpty(process.env.OLLAMA_EMBEDDING_VERSION);
