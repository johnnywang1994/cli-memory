export const MEMORY_TYPE_VALUES = ['Preference', 'Fact', 'Relationship', 'Goal', 'Decision', 'Task', 'Reflection'] as const;
export const MEMORY_TIER_VALUES = ['working', 'long-term'] as const;
export const LONG_TERM_IMPORTANCE_THRESHOLD = 7;

export type MemoryTier = typeof MEMORY_TIER_VALUES[number];

export type MemoryRow = {
  id: string;
  topicKey: string;
  content: string;
  summary: string;
  memoryType: string;
  importance: number;
  tagsJson: string;
  tagsText: string;
  peopleJson: string;
  peopleText: string;
  status: string;
  confidence: number;
  sourceConversation: string | null;
  source: string | null;
  createdAt: string;
  updatedAt: string;
  lastAccess: string;
  accessCount: number;
  decay: number;
  version: number;
  searchableText: string;
  embeddingModel: string;
  embeddingVersion: string;
  vector: number[];
};

export type MemoryRecord = {
  id: string;
  topicKey: string;
  content: string;
  summary: string;
  memoryType: string;
  importance: number;
  tier: MemoryTier;
  tags: string[];
  people: string[];
  status: string;
  confidence: number;
  sourceConversation: string | null;
  source: string | null;
  createdAt: string;
  updatedAt: string;
  lastAccess: string;
  accessCount: number;
  decay: number;
  version: number;
  embeddingModel: string | null;
  embeddingVersion: string | null;
  distance?: number;
  hybridScore?: number;
  vectorRank?: number;
  ftsRank?: number;
};

export type MemoryFilterInput = {
  memoryTypes?: string[];
  tiers?: string[];
  tags?: string[];
  people?: string[];
  status?: string[];
  minImportance?: number;
  createdAfter?: string;
  createdBefore?: string;
  updatedAfter?: string;
  updatedBefore?: string;
};
