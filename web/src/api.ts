export type Topic = { topicKey: string; memoryCount: number; updatedAt: string | null; lastMemoryAt: string | null };

export type Memory = {
  id: string;
  topic: string;
  topicKey: string;
  content: string;
  summary: string;
  memoryType: string;
  importance: number;
  tags: string[];
  people: string[];
  status: string;
  confidence: number;
  source: string | null;
  sourceConversation: string | null;
  createdAt: string;
  updatedAt: string;
  lastAccess: string;
  accessCount: number;
  version: number;
  decay: number;
};

export type MemoryInput = Pick<Memory, 'content' | 'summary' | 'memoryType' | 'importance' | 'tags' | 'people' | 'status' | 'confidence' | 'source' | 'sourceConversation'>;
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
export const api = {
  topics: () => request<Topic[]>('/api/topics'),
  list: (topic: string, offset = 0, signal?: AbortSignal) => request<{ memories: Memory[]; total: number; limit: number; offset: number }>(`${topicUrl(topic)}/memories?limit=50&offset=${offset}`, { signal }),
  search: (topic: string, query: string, signal?: AbortSignal) => request<{ memories: Memory[]; total: number }>(`${topicUrl(topic)}/search`, { method: 'POST', body: JSON.stringify({ query, limit: 20 }), signal }),
  get: (topic: string, id: string) => request<Memory>(`${topicUrl(topic)}/memories/${encodeURIComponent(id)}`),
  create: (topic: string, input: MemoryInput) => request<Memory>(`${topicUrl(topic)}/memories`, { method: 'POST', body: JSON.stringify(input) }),
  update: (topic: string, id: string, input: MemoryInput) => request<Memory>(`${topicUrl(topic)}/memories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteMemory: (topic: string, id: string) => request<null>(`${topicUrl(topic)}/memories/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  deleteTopic: (topic: string) => request<null>(`${topicUrl(topic)}?confirm=${encodeURIComponent(topic)}`, { method: 'DELETE' }),
};
