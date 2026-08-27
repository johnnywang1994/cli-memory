export type Topic = { topicKey: string; memoryCount: number; updatedAt: string | null; lastMemoryAt: string | null };
export type EmbeddingRuntime = { backend: 'transformers' | 'ollama'; embeddingModel: string; embeddingVersion: string; dimension: number };
export type EmbeddingStatus = { state: 'idle' | 'loading' | 'ready' | 'error'; backend: 'transformers' | 'ollama'; embeddingModel: string; phase: string; message: string; file?: string; progress?: number; loaded?: number; total?: number; updatedAt: string; error?: string };

export type Memory = {
  id: string;
  topic: string;
  topicKey: string;
  content: string;
  summary: string;
  memoryType: string;
  importance: number;
  tier: 'working' | 'long-term';
  tags: string[];
  people: string[];
  status: string;
  supersedes: string[];
  supersededBy: string[];
  confidence: number;
  source: string | null;
  sourceConversation: string | null;
  validFrom: string | null;
  validTo: string | null;
  createdAt: string;
  updatedAt: string;
  lastAccess: string;
  accessCount: number;
  version: number;
  decay: number;
};

export type MemoryInput = Pick<Memory, 'content' | 'summary' | 'memoryType' | 'importance' | 'tags' | 'people' | 'status' | 'confidence' | 'source' | 'sourceConversation'>;
export type VectorCompatibility = {
  activeEmbedding: { embeddingModel: string; embeddingVersion: string };
  compatibleCount: number;
  incompatibleCount: number;
  legacyCount: number;
  storedVectorDimension?: number;
  activeVectorDimension?: number;
};

export type MemoryListResult = {
  memories: Memory[];
  total: number;
  limit: number;
  offset: number;
  vectorCompatibility?: VectorCompatibility;
  reindexHint?: string;
};

export type MemorySearchResult = {
  memories: Memory[];
  total: number;
  vectorCompatibility?: VectorCompatibility;
  reindexHint?: string;
};

export type MemoryTierFilter = 'working' | 'long-term' | 'all';

export type TopicMigrationResult = { topicKey: string; migrated: boolean; reason: string };
export type TopicReindexResult = {
  topicKey: string;
  mode: 'stale' | 'all';
  limit: number;
  offset: number;
  total: number;
  reindexed: number;
  activeEmbedding: { embeddingModel: string; embeddingVersion: string };
};

export type DocCollection = { topicKey: string; chunkCount: number; updatedAt: string };
export type DocSourceSummary = { source: string; chunkCount: number; updatedAt: string };
export type DocListResult = { topicKey: string; total: number; sources: DocSourceSummary[]; vectorCompatibility?: VectorCompatibility };
export type DocChunk = {
  id: string;
  topicKey: string;
  source: string;
  chunkIndex: number;
  text: string;
  metadata: Record<string, unknown>;
  distance?: number;
  hybridScore?: number;
  vectorRank?: number;
  ftsRank?: number;
};
export type DocSourceMatch = {
  source: string;
  matchedChunkIndexes: number[];
  includedChunkIndexes: number[];
  totalChunks: number;
  chunks: DocChunk[];
  text: string;
};
export type DocSourceBundle = {
  source: string;
  chunkCount: number;
  updatedAt: string;
  chunkIndexes: number[];
  chunks: DocChunk[];
  text: string;
};
export type DocBrowseResult = { topicKey: string; total: number; sources: DocSourceBundle[]; vectorCompatibility?: VectorCompatibility };
export type DocSearchResult = {
  topicKey: string;
  query: string;
  total: number;
  sourceTotal: number;
  siblings: number;
  full: boolean;
  chunks: DocChunk[];
  sources: DocSourceMatch[];
};
export type DocIndexResult = {
  topicKey: string;
  inputs: string[];
  filesScanned: number;
  chunksStored: number;
  unchanged: number;
  skipped: Array<{ source: string; reason: string }>;
};
type Envelope<T> = { success: true; data: T } | { success: false; error: { code: string; message: string } };

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string) { super(message); }
}

let apiKey = sessionStorage.getItem('cli-memory-api-key') ?? '';
export function setApiKey(value: string) {
  apiKey = value.trim();
  if (apiKey) sessionStorage.setItem('cli-memory-api-key', apiKey);
  else sessionStorage.removeItem('cli-memory-api-key');
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), ...options?.headers },
  });
  const body = await response.json().catch(() => null) as Envelope<T> | null;
  if (!response.ok || !body?.success) {
    const error = body && !body.success ? body.error : undefined;
    throw new ApiError(error?.message ?? `Request failed (${response.status})`, response.status, error?.code);
  }
  return body.data;
}

const topicUrl = (topic: string) => `/api/topics/${encodeURIComponent(topic)}`;

function appendTierQuery(url: string, tier: MemoryTierFilter): string {
  if (tier === 'all') {
    return url;
  }
  return `${url}&tiers=${encodeURIComponent(tier)}`;
}

export const api = {
  embedding: () => request<EmbeddingRuntime>('/api/embedding'),
  embeddingStatus: () => request<EmbeddingStatus>('/api/embedding/status'),
  topics: () => request<Topic[]>('/api/topics'),
  list: (topic: string, offset = 0, tier: MemoryTierFilter = 'all', signal?: AbortSignal) => request<MemoryListResult>(appendTierQuery(`${topicUrl(topic)}/memories?limit=50&offset=${offset}`, tier), { signal }),
  search: (topic: string, query: string, tier: MemoryTierFilter = 'all', signal?: AbortSignal) => request<MemorySearchResult>(`${topicUrl(topic)}/search`, { method: 'POST', body: JSON.stringify({ query, limit: 20, ...(tier === 'all' ? {} : { tiers: [tier] }) }), signal }),
  get: (topic: string, id: string) => request<Memory>(`${topicUrl(topic)}/memories/${encodeURIComponent(id)}`),
  create: (topic: string, input: MemoryInput) => request<Memory>(`${topicUrl(topic)}/memories`, { method: 'POST', body: JSON.stringify(input) }),
  update: (topic: string, id: string, input: MemoryInput) => request<Memory>(`${topicUrl(topic)}/memories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteMemory: (topic: string, id: string) => request<null>(`${topicUrl(topic)}/memories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteTopic: (topic: string) => request<null>(`${topicUrl(topic)}?confirm=${encodeURIComponent(topic)}`, { method: 'DELETE' }),
  migrateSchema: (topic: string) => request<TopicMigrationResult>(`${topicUrl(topic)}/migrate-schema`, { method: 'POST' }),
  reindex: (topic: string, mode: 'stale' | 'all' = 'stale') => request<TopicReindexResult>(`${topicUrl(topic)}/reindex`, { method: 'POST', body: JSON.stringify({ mode }) }),
  docCollections: () => request<DocCollection[]>('/api/docs/collections'),
  docSources: (topic: string, signal?: AbortSignal) => request<DocListResult>(`/api/docs/${encodeURIComponent(topic)}/sources`, { signal }),
  docBrowse: (topic: string, signal?: AbortSignal) => request<DocBrowseResult>(`/api/docs/${encodeURIComponent(topic)}/browse`, { signal }),
  docSearch: (topic: string, query: string, signal?: AbortSignal) => request<DocSearchResult>(`/api/docs/${encodeURIComponent(topic)}/search`, { method: 'POST', body: JSON.stringify({ query, limit: 20 }), signal }),
  docIndex: (topic: string, paths: string[], replace: boolean) => request<DocIndexResult>(`/api/docs/${encodeURIComponent(topic)}/index`, { method: 'POST', body: JSON.stringify({ paths, replace }) }),
  docDeleteSource: (topic: string, source: string) => request<{ topicKey: string; source: string; deleted: boolean }>(`/api/docs/${encodeURIComponent(topic)}/source`, { method: 'DELETE', body: JSON.stringify({ source }) }),
  docDeleteCollection: (topic: string) => request<{ topicKey: string; deleted: boolean }>(`/api/docs/${encodeURIComponent(topic)}?confirm=${encodeURIComponent(topic)}`, { method: 'DELETE' }),
};
