import * as os from 'os';
import * as path from 'path';

export const TABLE_PREFIX = 'topic_memory_';

function firstNonEmpty(...values: Array<string | undefined>) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

export const DB_URI = firstNonEmpty(process.env.MEMORY_LANCEDB_URI)
  ?? path.join(os.homedir(), '.config', 'cli-memory', 'memory-lancedb');

export const OLLAMA_BASE_URL = (firstNonEmpty(process.env.OLLAMA_BASE_URL) ?? 'http://127.0.0.1:11434').replace(/\/$/, '');

export const OLLAMA_MODEL = firstNonEmpty(process.env.OLLAMA_EMBEDDING_MODEL) ?? 'nomic-embed-text';

export const OLLAMA_EMBEDDING_VERSION = firstNonEmpty(process.env.OLLAMA_EMBEDDING_VERSION);
