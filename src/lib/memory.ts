import { randomUUID } from 'crypto';
import { DB_URI } from './memory-backend/config';
import { buildQueryEmbeddingText, embed, getActiveEmbeddingDimension, getActiveEmbeddingTuple, isCompatibleEmbeddingProvenance } from './memory-backend/embedding';
import {
  dropTopicTable,
  ensureTopicTable,
  escapeSqlString,
  getDb,
  getMemoryById,
  getReadyTopicTable,
  getTopicVectorDimension,
  migrateTopicTableSchema,
  listTopicTables,
  MEMORY_SELECT_COLUMNS,
  touchMemoryRecords,
  toMemoryRecord,
} from './memory-backend/db';
import { mergeMemoryRecords, scorePair } from './memory-backend/merge';
import { buildReflectionCandidate } from './memory-backend/reflection';
import { buildMemoryEmbeddingPayload, buildMemoryRow, buildMemoryUpdateValues, prepareMemoryFields } from './memory-backend/row';
import { buildFilterClause, buildVectorCompatibilityFilter, combineFilterClauses, rerankSearchResults } from './memory-backend/search';
import { ACTIVE_MEMORY_STATUS, LONG_TERM_IMPORTANCE_THRESHOLD, MEMORY_TIER_VALUES, MEMORY_TYPE_VALUES, SUPERSEDED_MEMORY_STATUS, type MemoryRecord } from './memory-backend/types';
export { ACTIVE_MEMORY_STATUS, LONG_TERM_IMPORTANCE_THRESHOLD, MEMORY_TIER_VALUES, MEMORY_TYPE_VALUES, SUPERSEDED_MEMORY_STATUS };
import { buildSearchableText, normalizeImportance, normalizeTags, requireTrimmed } from './memory-backend/utils';
import { extractConversationCandidates } from './memory-extraction';
import { RERANK_LIMIT, rerankResults } from './reranker';

// ---------------------------------------------------------------------------
// Types (moved from memory-contract.ts)
// ---------------------------------------------------------------------------

export type MemoryInput = {
  content: string;
  summary?: string;
  memoryType?: string;
  importance?: number;
  tags?: string[];
  people?: string[];
  status?: string;
  supersedes?: string[];
  supersededBy?: string[];
  confidence?: number;
  sourceConversation?: string | null;
  source?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  lastReviewedAt?: string | null;
  accessCount?: number;
  decay?: number;
  version?: number;
};

export type MemoryUpdateInput = Partial<MemoryInput>;

export type MemoryFilter = {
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
  limit?: number;
  offset?: number;
  touch?: boolean;
  mode?: 'vector' | 'fts' | 'hybrid';
  rerank?: boolean;
};

export type MergeMemoryInput = {
  summary?: string;
  memoryType?: string;
  importance?: number;
  tags?: string[];
  people?: string[];
  status?: string;
  confidence?: number;
  sourceConversation?: string | null;
  source?: string | null;
  decay?: number;
};

export type ConsolidateMemoriesInput = {
  limit?: number;
  minSimilarity?: number;
  dryRun?: boolean;
  maxMerges?: number;
};

export type StoreMemoryOptions = { allowLowImportance?: boolean; allowLifecycleMutation?: boolean };
export type UpdateMemoryOptions = { allowLifecycleMutation?: boolean };

export type SupersedeMemoryInput = {
  content?: string;
  newId?: string;
  memoryType?: string;
  importance?: number;
  tags?: string[];
  people?: string[];
  confidence?: number;
  validFrom?: string;
};

export type ImportTopicInput = {
  topicKey?: string;
  mode?: 'merge' | 'replace';
  regenerateIds?: boolean;
  skipSimilar?: number;
  allowLowImportance?: boolean;
};

export type ExportTopicData = {
  formatVersion: number;
  topicKey: string;
  exportedAt: string;
  memoryCount: number;
  memories: MemoryRecord[];
};

export type ReindexTopicInput = {
  mode?: 'stale' | 'all';
  limit?: number;
  offset?: number;
};

export async function migrateTopicSchema(topicKey: string) {
  return migrateTopicTableSchema(requireTopicKey(topicKey));
}

export type VectorCompatibility = {
  activeEmbedding: {
    embeddingModel: string;
    embeddingVersion: string;
  };
  compatibleCount: number;
  incompatibleCount: number;
  legacyCount: number;
  storedVectorDimension?: number;
  activeVectorDimension?: number;
};

export type PruneMemoriesInput = {
  maxImportance?: number;
  maxAgeDays?: number;
  maxAccessCount?: number;
  memoryTypes?: string[];
  excludeMemoryTypes?: string[];
  dryRun?: boolean;
};

export type ExtractConversationInput = {
  sourceConversation?: string | null;
  source?: string | null;
  minImportance?: number;
  limit?: number;
  skipSimilar?: number;
  allowLowImportance?: boolean;
  memoryType?: string;
  importance?: number;
  tags?: string[];
  people?: string[];
  status?: string;
  confidence?: number;
};

export type MemoryCandidate = {
  content: string;
  summary: string;
  memoryType: string | null;
  importance: number | null;
  tags: string[];
  people: string[];
  status: string | null;
  confidence: number | null;
  sourceConversation: string | null;
  source: string | null;
  reason: string;
  similarity?: number;
};

export type RetrieveContextInput = {
  anchorLimit?: number;
  followupLimit?: number;
  minImportance?: number;
  tiers?: string[];
  touch?: boolean;
  rerank?: boolean;
};

export const REVIEW_MODE_VALUES = ['default', 'stale'] as const;
export const REVIEW_REASON_VALUES = ['never_reviewed', 'old', 'low_confidence', 'high_importance_low_usage'] as const;

export type ReviewMode = typeof REVIEW_MODE_VALUES[number];
export type ReviewReason = typeof REVIEW_REASON_VALUES[number];

export type ReviewMemoriesInput = {
  limit?: number;
  offset?: number;
  mode?: ReviewMode;
  reasons?: ReviewReason[];
  olderThanDays?: number;
  minImportance?: number;
  memoryTypes?: string[];
  tiers?: string[];
  status?: string[];
  includeReviewed?: boolean;
};

export type ReviewCandidate = MemoryRecord & {
  review: {
    priority: number;
    reasons: ReviewReason[];
  };
};

export type SupersedeMemoryResult = {
  changed: boolean;
  reason?: string;
  superseded: MemoryRecord;
  replacement: MemoryRecord;
};

export type MarkMemoryReviewedResult = {
  id: string;
  reviewed: true;
  lastReviewedAt: string;
};

export const EXPORT_FORMAT_VERSION = 2;
const LEGACY_VECTOR_PROVENANCE_CLAUSE = "(embeddingModel IS NULL OR embeddingModel = '' OR embeddingVersion IS NULL OR embeddingVersion = '')";
const REVIEW_DEFAULT_LIMIT = 5;
const REVIEW_OLD_THRESHOLD_DAYS = 90;
const REVIEW_COOLDOWN_DAYS = 30;
const REVIEW_LOW_USAGE_AGE_DAYS = 30;
const REVIEW_LOW_USAGE_MAX_ACCESS = 1;
const REVIEW_LOW_CONFIDENCE_THRESHOLD = 0.7;

export const MEMORY_ROOT = DB_URI;

function buildSearchStatusFilter(filter: MemoryFilter): MemoryFilter {
  if ((filter.status?.length ?? 0) > 0) {
    return filter;
  }
  return { ...filter, status: [ACTIVE_MEMORY_STATUS] };
}

function buildLifecycleUpdateValues(memory: MemoryRecord, overrides: Partial<MemoryRecord> = {}) {
  const next = { ...memory, ...overrides };
  return {
    status: next.status,
    supersedesJson: JSON.stringify(next.supersedes),
    supersededByJson: JSON.stringify(next.supersededBy),
    validFrom: next.validFrom,
    validTo: next.validTo ?? '',
    updatedAt: next.updatedAt,
    lastReviewedAt: next.lastReviewedAt ?? '',
    version: next.version,
    searchableText: buildSearchableText({
      summary: next.summary,
      content: next.content,
      memoryType: next.memoryType,
      tags: next.tags,
      people: next.people,
      status: next.status,
      sourceConversation: next.sourceConversation,
    }),
  };
}

function uniqueIds(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.map((value) => value?.trim()).filter(Boolean) as string[])];
}

function memoryParticipatesInSupersedeHistory(memory: MemoryRecord): boolean {
  return memory.status === SUPERSEDED_MEMORY_STATUS || memory.supersedes.length > 0 || memory.supersededBy.length > 0;
}

function hasLifecycleMutation(input: Pick<MemoryInput, 'supersedes' | 'supersededBy' | 'validFrom' | 'validTo'>): boolean {
  return input.supersedes !== undefined || input.supersededBy !== undefined || input.validFrom !== undefined || input.validTo !== undefined;
}

function buildMemoryError(code: string, message: string, details: Record<string, unknown>): Error {
  return Object.assign(new Error(message), { code, details });
}

function buildMemoryNotFoundError(memoryId: string): Error {
  return buildMemoryError('memory_not_found', `Memory '${memoryId}' was not found.`, { memoryId });
}

function buildInvalidSupersedeError(reason: string): Error {
  return buildMemoryError('invalid_supersede', reason, { reason });
}

function buildAlreadySupersededError(memory: MemoryRecord): Error {
  return buildMemoryError('memory_already_superseded', `Memory '${memory.id}' is already superseded.`, {
    memoryId: memory.id,
    supersededBy: memory.supersededBy,
    hint: 'Supersede the current active replacement instead.',
  });
}

function parseIsoTimestamp(value: string, fieldName: string): number {
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    throw buildInvalidSupersedeError(`${fieldName} must be a valid ISO 8601 timestamp.`);
  }
  return parsed;
}

function assertAllowedGenericStatus(status: string | undefined): void {
  if (status === undefined || status === ACTIVE_MEMORY_STATUS || status === 'completed') {
    return;
  }
  throw new Error('status must be one of: active, completed');
}

function normalizeReviewMode(mode: ReviewMode | undefined): ReviewMode {
  if (!mode) {
    return 'default';
  }
  if ((REVIEW_MODE_VALUES as readonly string[]).includes(mode)) {
    return mode;
  }
  throw new Error(`mode must be one of: ${REVIEW_MODE_VALUES.join(', ')}`);
}

function normalizeReviewReasons(reasons: string[] | undefined): ReviewReason[] | undefined {
  if (!reasons || reasons.length === 0) {
    return undefined;
  }
  const normalized = normalizeTags(reasons).map((reason: string) => reason.toLowerCase()) as ReviewReason[];
  for (const reason of normalized) {
    if (!(REVIEW_REASON_VALUES as readonly string[]).includes(reason)) {
      throw new Error(`reason must be one of: ${REVIEW_REASON_VALUES.join(', ')}`);
    }
  }
  return normalized;
}

function normalizeReviewLimit(value: number | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  return Math.min(100, Math.max(1, Math.trunc(value)));
}

function normalizeReviewOffset(value: number | undefined): number {
  if (value === undefined) {
    return 0;
  }
  return Math.max(0, Math.trunc(value));
}

function normalizeReviewDays(value: number | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }
  return Math.max(0, Math.trunc(value));
}

function getReviewAgeStart(memory: MemoryRecord): string {
  return memory.lastReviewedAt ?? memory.updatedAt ?? memory.createdAt;
}

function getAgeDaysSince(iso: string, now: number): number {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) {
    return 0;
  }
  return Math.max(0, (now - parsed) / 86400000);
}

function clampPriority(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function scoreReviewCandidate(memory: MemoryRecord, input: Required<Pick<ReviewMemoriesInput, 'olderThanDays' | 'includeReviewed'>> & { mode: ReviewMode; reasons?: ReviewReason[] }, now: number): ReviewCandidate | null {
  const reviewAgeDays = getAgeDaysSince(getReviewAgeStart(memory), now);
  if (!input.includeReviewed && memory.lastReviewedAt && reviewAgeDays < REVIEW_COOLDOWN_DAYS) {
    return null;
  }

  const modeReasons = input.mode === 'stale'
    ? new Set<ReviewReason>(['never_reviewed', 'old', 'high_importance_low_usage'])
    : new Set<ReviewReason>(REVIEW_REASON_VALUES);
  const explicitReasons = input.reasons ? new Set<ReviewReason>(input.reasons) : null;

  const weightedReasons: Array<{ reason: ReviewReason; weight: number }> = [];
  if (memory.lastReviewedAt === null) {
    weightedReasons.push({ reason: 'never_reviewed', weight: 0.15 });
  }
  if (reviewAgeDays >= input.olderThanDays) {
    weightedReasons.push({ reason: 'old', weight: 0.30 });
  }
  if (memory.confidence < REVIEW_LOW_CONFIDENCE_THRESHOLD) {
    weightedReasons.push({ reason: 'low_confidence', weight: 0.25 });
  }
  if (memory.importance >= LONG_TERM_IMPORTANCE_THRESHOLD && reviewAgeDays >= REVIEW_LOW_USAGE_AGE_DAYS && memory.accessCount <= REVIEW_LOW_USAGE_MAX_ACCESS) {
    weightedReasons.push({ reason: 'high_importance_low_usage', weight: 0.20 });
  }

  const filtered = weightedReasons.filter(({ reason }) => modeReasons.has(reason) && (!explicitReasons || explicitReasons.has(reason)));
  if (filtered.length === 0) {
    return null;
  }

  let priority = filtered.reduce((total, item) => total + item.weight, 0);
  priority += Math.min(0.10, reviewAgeDays / Math.max(1, input.olderThanDays * 4) * 0.10);
  if (memory.tier === 'long-term') {
    priority += 0.05;
  }

  return {
    ...memory,
    review: {
      priority: clampPriority(priority),
      reasons: filtered.map((item) => item.reason),
    },
  };
}

async function findMemoryByIdInOtherTopic(currentTopicKey: string, memoryId: string): Promise<MemoryRecord | null> {
  for (const topic of await listTopicTables()) {
    if (topic.topicKey === currentTopicKey) {
      continue;
    }
    const memory = await getMemoryById(topic.topicKey, memoryId);
    if (memory) {
      return memory;
    }
  }
  return null;
}

export function requireTopicKey(topicKey?: string | null) {
  const normalizedTopicKey = topicKey?.trim();
  if (!normalizedTopicKey) {
    throw new Error('topicKey is required. Pass --topic <topicKey>.');
  }
  return normalizedTopicKey;
}

async function buildVectorCompatibilityMetadata(
  table: Awaited<ReturnType<typeof getReadyTopicTable>>,
  topicKey: string,
  activeEmbedding: { embeddingModel: string; embeddingVersion: string },
) {
  if (!table) {
    return { metadata: {}, dimensionMismatch: false };
  }

  const [totalCount, compatibleCount, legacyCount, storedVectorDimension, activeVectorDimension] = await Promise.all([
    table.countRows(),
    table.countRows(buildVectorCompatibilityFilter(activeEmbedding)),
    table.countRows(LEGACY_VECTOR_PROVENANCE_CLAUSE),
    getTopicVectorDimension(table),
    getActiveEmbeddingDimension(),
  ]);
  const dimensionMismatch = storedVectorDimension !== null && storedVectorDimension !== activeVectorDimension;
  const incompatibleCount = dimensionMismatch
    ? Math.max(0, totalCount - legacyCount)
    : Math.max(0, totalCount - compatibleCount - legacyCount);
  if (legacyCount === 0 && incompatibleCount === 0 && !dimensionMismatch) {
    return { metadata: {}, dimensionMismatch: false };
  }

  return {
    metadata: {
      vectorCompatibility: {
        activeEmbedding,
        compatibleCount: dimensionMismatch ? 0 : compatibleCount,
        incompatibleCount,
        legacyCount,
        storedVectorDimension: storedVectorDimension ?? undefined,
        activeVectorDimension,
      } satisfies VectorCompatibility,
      reindexHint: `Run: cli-memory reindex --topic ${topicKey} --mode stale`,
    },
    dimensionMismatch,
  };
}

async function assertWritableVectorDimension(topicKey: string, table: Awaited<ReturnType<typeof getReadyTopicTable>>) {
  if (!table) {
    return;
  }
  const storedVectorDimension = await getTopicVectorDimension(table);
  if (storedVectorDimension === null) {
    return;
  }
  const activeVectorDimension = await getActiveEmbeddingDimension();
  if (storedVectorDimension === activeVectorDimension) {
    return;
  }
  throw new Error(
    `Topic '${topicKey}' uses vector dim ${storedVectorDimension} but active model emits ${activeVectorDimension}. ` +
    `Run: cli-memory reindex --topic ${topicKey} --mode stale`
  );
}

async function rebuildTopicEmbeddings(topicKey: string, memories: MemoryRecord[]) {
  const rows = await Promise.all(memories.map(async (memory) => {
    const fields = prepareMemoryFields({
      content: memory.content,
      summary: memory.summary,
      memoryType: memory.memoryType,
      importance: memory.importance,
      tags: memory.tags,
      people: memory.people,
      status: memory.status,
      supersedes: memory.supersedes,
      supersededBy: memory.supersededBy,
      confidence: memory.confidence,
      sourceConversation: memory.sourceConversation,
      source: memory.source,
      validFrom: memory.validFrom,
      validTo: memory.validTo,
      lastReviewedAt: memory.lastReviewedAt,
      accessCount: memory.accessCount,
      decay: memory.decay,
      version: memory.version,
    });
    return buildMemoryRow(topicKey, fields, {
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
      lastAccess: memory.lastAccess,
      id: memory.id,
    });
  }));
  await dropTopicTable(topicKey);
  if (rows.length === 0) {
    return;
  }
  const [first, ...rest] = rows;
  const table = await ensureTopicTable(topicKey, first);
  if (rest.length > 0) {
    await table.add(rest);
  }
}

export async function listTopics() {
  const topicTables = await listTopicTables();
  const db = await getDb();
  const topics = await Promise.all(
    topicTables.map(async ({ topicKey, tableName }) => {
      const table = await db.openTable(tableName);
      const memoryCount = await table.countRows();
      const latestRows = await table
        .query()
        .select(['updatedAt'] as string[])
        .orderBy({ columnName: 'updatedAt', ascending: false })
        .limit(1)
        .toArray();
      const updatedAt = typeof latestRows[0]?.updatedAt === 'string' ? latestRows[0].updatedAt : null;
      return {
        topicKey,
        memoryCount,
        updatedAt,
        lastMemoryAt: updatedAt,
      };
    }),
  );
  return topics.sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
}

export async function storeMemory(topicKey: string, input: MemoryInput, options: StoreMemoryOptions = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const importance = normalizeImportance(input.importance);
  if (!options.allowLifecycleMutation && hasLifecycleMutation(input)) {
    throw buildInvalidSupersedeError('Lifecycle fields are reserved for supersede-memory and import/migration paths.');
  }
  if (input.status === SUPERSEDED_MEMORY_STATUS) {
    throw buildInvalidSupersedeError('status superseded is reserved for supersede-memory');
  }
  assertAllowedGenericStatus(input.status);

  const fields = prepareMemoryFields({
    content: requireTrimmed(input.content, 'content'),
    summary: input.summary,
    memoryType: input.memoryType,
    importance,
    tags: input.tags,
    people: input.people,
    status: input.status,
    supersedes: input.supersedes,
    supersededBy: input.supersededBy,
    confidence: input.confidence,
    sourceConversation: input.sourceConversation,
    source: input.source,
    validFrom: input.validFrom,
    validTo: input.validTo,
    lastReviewedAt: input.lastReviewedAt,
    accessCount: input.accessCount,
    decay: input.decay,
    version: input.version,
  });
  const row = await buildMemoryRow(normalizedTopicKey, fields);
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (table) {
    await assertWritableVectorDimension(normalizedTopicKey, table);
    await table.add([row]);
  } else {
    await ensureTopicTable(normalizedTopicKey, row);
  }
  return toMemoryRecord(row as unknown as Record<string, unknown>);
}

export async function listMemories(topicKey: string, filter: MemoryFilter = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return {
      topicKey: normalizedTopicKey,
      total: 0,
      limit: filter.limit ?? 20,
      offset: filter.offset ?? 0,
      memories: [] as MemoryRecord[],
    };
  }

  const limit = filter.limit ?? 20;
  const offset = filter.offset ?? 0;
  const clause = buildFilterClause(filter);
  const activeEmbedding = await getActiveEmbeddingTuple();
  const compatibility = await buildVectorCompatibilityMetadata(table, normalizedTopicKey, activeEmbedding);
  const compatibilityMetadata = compatibility.metadata;
  let query = table
    .query()
    .withRowId()
    .select(MEMORY_SELECT_COLUMNS as unknown as string[])
    .orderBy({ columnName: 'updatedAt', ascending: false })
    .offset(offset)
    .limit(limit);
  if (clause) {
    query = query.where(clause);
  }

  const rows = await query.toArray();
  const total = await table.countRows(clause);
  const memories = rows.map((row) => toMemoryRecord(row as Record<string, unknown>));
  if (filter.touch && memories.length > 0) {
    await touchMemoryRecords(table, memories);
    memories.forEach((memory) => {
      memory.lastAccess = new Date().toISOString();
      memory.accessCount += 1;
    });
  }

  return { topicKey: normalizedTopicKey, total, limit, offset, ...compatibilityMetadata, memories };
}

export async function searchMemories(topicKey: string, queryText: string, filter: MemoryFilter = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const queryValue = requireTrimmed(queryText, 'query');
  const table = await getReadyTopicTable(normalizedTopicKey);
  const mode = filter.mode ?? 'hybrid';
  if (!table) {
    return {
      topicKey: normalizedTopicKey,
      query: queryValue,
      mode,
      vectorCandidates: 0,
      ftsCandidates: 0,
      total: 0,
      ...(filter.rerank ? { rerankApplied: false } : {}),
      memories: [] as MemoryRecord[],
    };
  }

  const searchFilter = buildSearchStatusFilter(filter);
  const clause = buildFilterClause(searchFilter);
  const candidateLimit = Math.min(50, Math.max((searchFilter.limit ?? 10) * 3, searchFilter.limit ?? 10));
  const activeEmbedding = mode === 'fts' ? null : await getActiveEmbeddingTuple();
  const compatibility = activeEmbedding
    ? await buildVectorCompatibilityMetadata(table, normalizedTopicKey, activeEmbedding)
    : { metadata: {}, dimensionMismatch: false };
  const compatibilityMetadata = compatibility.metadata;
  const vectorClause = activeEmbedding ? buildVectorCompatibilityFilter(activeEmbedding) : undefined;
  const [vectorRows, ftsRows] = await Promise.all([
    mode === 'fts' || compatibility.dimensionMismatch
      ? Promise.resolve([] as Record<string, unknown>[])
      : (async () => {
          const embedding = await embed(buildQueryEmbeddingText(queryValue));
          let vectorQuery = table
            .vectorSearch(embedding)
            .column('vector')
            .limit(candidateLimit)
            .select([...MEMORY_SELECT_COLUMNS, '_distance'] as unknown as string[]);
          const combinedClause = combineFilterClauses(clause, vectorClause);
          if (combinedClause) {
            vectorQuery = vectorQuery.where(combinedClause);
          }
          return vectorQuery.toArray() as Promise<Record<string, unknown>[]>;
        })(),
    mode === 'vector'
      ? Promise.resolve([] as Record<string, unknown>[])
      : (async () => {
          let ftsQuery = table
            .search(queryValue, 'fts', 'searchableText')
            .limit(candidateLimit)
            .select([...MEMORY_SELECT_COLUMNS, '_score'] as unknown as string[]);
          if (clause) {
            ftsQuery = ftsQuery.where(clause);
          }
          return ftsQuery.toArray() as Promise<Record<string, unknown>[]>;
        })(),
  ]);

  const limit = searchFilter.limit ?? 10;
  const ranked = rerankSearchResults(vectorRows, ftsRows, filter.rerank ? Math.max(limit, RERANK_LIMIT) : limit);
  const reranked = filter.rerank
    ? await rerankResults(queryValue, ranked, ({ summary, content }) => `${summary}\n${content}`)
    : undefined;
  const memories = reranked ? reranked.results.slice(0, limit) : ranked;
  if (searchFilter.touch && memories.length > 0) {
    await touchMemoryRecords(table, memories);
    memories.forEach((memory) => {
      memory.lastAccess = new Date().toISOString();
      memory.accessCount += 1;
    });
  }

  return {
    topicKey: normalizedTopicKey,
    query: queryValue,
    mode,
    filter: clause,
    vectorCandidates: vectorRows.length,
    ftsCandidates: ftsRows.length,
    total: memories.length,
    ...(reranked ? { rerankApplied: reranked.rerankApplied } : {}),
    ...compatibilityMetadata,
    memories,
  };
}

export async function getMemory(topicKey: string, id: string, touch = true) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const memory = await getMemoryById(normalizedTopicKey, requireTrimmed(id, 'id'));
  if (!memory || !touch) {
    return memory;
  }

  const table = await getReadyTopicTable(normalizedTopicKey);
  if (table) {
    await touchMemoryRecords(table, [memory]);
    memory.lastAccess = new Date().toISOString();
    memory.accessCount += 1;
  }
  return memory;
}

export async function updateMemory(topicKey: string, id: string, input: MemoryUpdateInput, options: UpdateMemoryOptions = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const memoryId = requireTrimmed(id, 'id');
  if (!options.allowLifecycleMutation && hasLifecycleMutation(input)) {
    throw buildInvalidSupersedeError('Lifecycle fields are reserved for supersede-memory and import/migration paths.');
  }
  if (input.status === SUPERSEDED_MEMORY_STATUS) {
    throw buildInvalidSupersedeError('status superseded is reserved for supersede-memory');
  }
  assertAllowedGenericStatus(input.status);
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return null;
  }
  await assertWritableVectorDimension(normalizedTopicKey, table);

  const existing = await getMemoryById(normalizedTopicKey, memoryId);
  if (!existing) {
    return null;
  }
  if (!options.allowLifecycleMutation && memoryParticipatesInSupersedeHistory(existing) && input.status !== undefined && input.status !== existing.status) {
    throw buildInvalidSupersedeError('Cannot change status on memories that participate in supersede history.');
  }

  const fields = prepareMemoryFields({
    content: input.content ?? existing.content,
    summary: input.summary ?? existing.summary,
    memoryType: input.memoryType ?? existing.memoryType,
    importance: input.importance ?? existing.importance,
    tags: input.tags ?? existing.tags,
    people: input.people ?? existing.people,
    status: input.status ?? existing.status,
    supersedes: input.supersedes ?? existing.supersedes,
    supersededBy: input.supersededBy ?? existing.supersededBy,
    confidence: input.confidence ?? existing.confidence,
    sourceConversation: input.sourceConversation === undefined ? existing.sourceConversation : input.sourceConversation,
    source: input.source === undefined ? existing.source : input.source,
    validFrom: input.validFrom === undefined ? existing.validFrom : input.validFrom,
    validTo: input.validTo === undefined ? existing.validTo : input.validTo,
    lastReviewedAt: input.lastReviewedAt === undefined ? existing.lastReviewedAt : input.lastReviewedAt,
    accessCount: input.accessCount ?? existing.accessCount,
    decay: input.decay ?? existing.decay,
    version: input.version ?? existing.version + 1,
  });
  const updatedRow = await buildMemoryRow(normalizedTopicKey, fields, {
    createdAt: existing.createdAt,
    id: existing.id,
  });
  await table.update({
    where: `id = '${escapeSqlString(memoryId)}'`,
    values: buildMemoryUpdateValues(updatedRow, { lastAccess: existing.lastAccess }),
  });
  return getMemoryById(normalizedTopicKey, memoryId);
}

export async function deleteMemory(topicKey: string, id: string) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const memoryId = requireTrimmed(id, 'id');
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return false;
  }

  const existing = await getMemoryById(normalizedTopicKey, memoryId);
  if (!existing) {
    return false;
  }
  if (memoryParticipatesInSupersedeHistory(existing)) {
    throw buildInvalidSupersedeError('Cannot delete memories that participate in supersede history.');
  }
  await table.delete(`id = '${escapeSqlString(memoryId)}'`);
  return true;
}

export async function deleteTopic(topicKey: string) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return false;
  }
  await dropTopicTable(normalizedTopicKey);
  return true;
}

export async function mergeMemory(topicKey: string, targetId: string, sourceId: string, input: MergeMemoryInput = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const normalizedTargetId = requireTrimmed(targetId, 'targetId');
  const normalizedSourceId = requireTrimmed(sourceId, 'sourceId');
  if (normalizedTargetId === normalizedSourceId) {
    throw new Error('targetId and sourceId must be different');
  }
  if (input.status === SUPERSEDED_MEMORY_STATUS) {
    throw buildInvalidSupersedeError('status superseded is reserved for supersede-memory');
  }
  assertAllowedGenericStatus(input.status);

  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return null;
  }
  await assertWritableVectorDimension(normalizedTopicKey, table);

  const target = await getMemoryById(normalizedTopicKey, normalizedTargetId);
  const source = await getMemoryById(normalizedTopicKey, normalizedSourceId);
  if (!target || !source) {
    return null;
  }
  if (memoryParticipatesInSupersedeHistory(target) || memoryParticipatesInSupersedeHistory(source)) {
    throw buildInvalidSupersedeError('Cannot merge memories that participate in supersede history.');
  }
  return mergeMemoryRecords(table, target, source, input);
}

export async function supersedeMemory(topicKey: string, oldId: string, input: SupersedeMemoryInput): Promise<SupersedeMemoryResult> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const normalizedOldId = requireTrimmed(oldId, 'oldId');
  const replacementContent = input.content?.trim();
  const replacementId = input.newId?.trim();
  const hasContent = Boolean(replacementContent);
  const hasReplacementId = Boolean(replacementId);

  if (hasContent === hasReplacementId) {
    throw buildInvalidSupersedeError('Provide exactly one replacement source: content or newId');
  }
  if (replacementId && replacementId === normalizedOldId) {
    throw buildInvalidSupersedeError('A memory cannot supersede itself.');
  }

  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    throw buildMemoryNotFoundError(normalizedOldId);
  }
  await assertWritableVectorDimension(normalizedTopicKey, table);

  const oldMemory = await getMemoryById(normalizedTopicKey, normalizedOldId);
  if (!oldMemory) {
    throw buildMemoryNotFoundError(normalizedOldId);
  }

  let replacement = replacementId ? await getMemoryById(normalizedTopicKey, replacementId) : null;
  let createdReplacement = false;
  if (replacementId && !replacement) {
    const crossTopic = await findMemoryByIdInOtherTopic(normalizedTopicKey, replacementId);
    if (crossTopic) {
      throw buildInvalidSupersedeError(`Supersede relationships are topic-local. Replacement memory '${replacementId}' belongs to topic '${crossTopic.topicKey}'.`);
    }
    throw buildMemoryNotFoundError(replacementId);
  }
  if (replacementId && (input.memoryType !== undefined || input.importance !== undefined || input.tags !== undefined || input.people !== undefined || input.confidence !== undefined || input.validFrom !== undefined)) {
    throw buildInvalidSupersedeError('Replacement metadata options cannot be used together with newId.');
  }

  if (replacement && oldMemory.supersededBy.includes(replacement.id) && replacement.supersedes.includes(oldMemory.id)) {
    return { changed: false, reason: 'relationship_already_exists', superseded: oldMemory, replacement };
  }

  const partialRelationship = replacement && (oldMemory.supersededBy.includes(replacement.id) || replacement.supersedes.includes(oldMemory.id));

  if (!partialRelationship && (oldMemory.status === SUPERSEDED_MEMORY_STATUS || oldMemory.supersededBy.length > 0)) {
    throw buildAlreadySupersededError(oldMemory);
  }
  if (!partialRelationship && oldMemory.status !== ACTIVE_MEMORY_STATUS) {
    throw buildInvalidSupersedeError(`Only active memories can be superseded. Current status: ${oldMemory.status}.`);
  }
  if (replacement && replacement.status !== ACTIVE_MEMORY_STATUS) {
    throw buildInvalidSupersedeError(`Replacement memory must be active. Current status: ${replacement.status}.`);
  }

  const oldValidFrom = oldMemory.validFrom ?? oldMemory.createdAt;
  const oldValidFromTime = parseIsoTimestamp(oldValidFrom, 'old validFrom');
  const requestedReplacementValidFrom = replacement ? undefined : (input.validFrom ?? new Date().toISOString());
  if (requestedReplacementValidFrom) {
    const requestedValidFromTime = parseIsoTimestamp(requestedReplacementValidFrom, 'validFrom');
    if (requestedValidFromTime < oldValidFromTime) {
      throw buildInvalidSupersedeError(`Replacement validFrom must be at or after the superseded memory validFrom (${oldValidFrom}).`);
    }
  }

  if (!replacement) {
    const changedAt = new Date().toISOString();
    replacement = await storeMemory(normalizedTopicKey, {
      content: replacementContent as string,
      memoryType: input.memoryType,
      importance: input.importance,
      tags: input.tags,
      people: input.people,
      confidence: input.confidence,
      validFrom: requestedReplacementValidFrom,
      status: ACTIVE_MEMORY_STATUS,
      supersedes: [oldMemory.id],
      supersededBy: [],
      validTo: null,
      lastReviewedAt: changedAt,
    }, { allowLifecycleMutation: true });
    createdReplacement = true;
  }

  const changedAt = new Date().toISOString();
  const replacementValidFrom = replacement.validFrom ?? replacement.createdAt;
  const replacementValidFromTime = parseIsoTimestamp(replacementValidFrom, 'validFrom');
  if (replacementValidFromTime < oldValidFromTime) {
    throw buildInvalidSupersedeError(`Replacement validFrom must be at or after the superseded memory validFrom (${oldValidFrom}).`);
  }
  const originalReplacement = replacement;
  const nextOld: MemoryRecord = {
    ...oldMemory,
    status: SUPERSEDED_MEMORY_STATUS,
    supersededBy: uniqueIds([...oldMemory.supersededBy, replacement.id]),
    validTo: replacementValidFrom,
    updatedAt: changedAt,
    version: oldMemory.version + 1,
  };
  const nextReplacement: MemoryRecord = {
    ...replacement,
    status: ACTIVE_MEMORY_STATUS,
    supersedes: uniqueIds([...replacement.supersedes, oldMemory.id]),
    lastReviewedAt: changedAt,
    updatedAt: createdReplacement ? replacement.updatedAt : changedAt,
    version: createdReplacement ? replacement.version : replacement.version + 1,
  };

  try {
    if (!createdReplacement) {
      await table.update({
        where: `id = '${escapeSqlString(replacement.id)}'`,
        values: buildLifecycleUpdateValues(nextReplacement),
      });
    }
    await table.update({
      where: `id = '${escapeSqlString(oldMemory.id)}'`,
      values: buildLifecycleUpdateValues(nextOld),
    });
  } catch (error) {
    const latestTable = await getReadyTopicTable(normalizedTopicKey);
    if (createdReplacement) {
      await latestTable?.delete(`id = '${escapeSqlString(replacement.id)}'`);
    } else {
      await latestTable?.update({
        where: `id = '${escapeSqlString(originalReplacement.id)}'`,
        values: buildLifecycleUpdateValues(originalReplacement),
      });
    }
    throw error;
  }

  return {
    changed: true,
    superseded: (await getMemoryById(normalizedTopicKey, oldMemory.id)) ?? nextOld,
    replacement: (await getMemoryById(normalizedTopicKey, replacement.id)) ?? nextReplacement,
  };
}

export async function consolidateMemories(topicKey: string, input: ConsolidateMemoriesInput = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, dryRun: input.dryRun ?? true, candidates: [], merged: [] };
  }

  const rows = await table
    .query()
    .withRowId()
    .select(MEMORY_SELECT_COLUMNS as unknown as string[])
    .orderBy({ columnName: 'updatedAt', ascending: false })
    .limit(input.limit ?? 100)
    .toArray();
  const memories = rows.map((row) => toMemoryRecord(row as Record<string, unknown>));

  const candidates: Array<{ targetId: string; sourceId: string; score: number; reason: string }> = [];
  for (let index = 0; index < memories.length; index += 1) {
    for (let inner = index + 1; inner < memories.length; inner += 1) {
      const left = memories[index];
      const right = memories[inner];
      if (
        left.memoryType !== right.memoryType
        || left.memoryType === 'Reflection'
        || memoryParticipatesInSupersedeHistory(left)
        || memoryParticipatesInSupersedeHistory(right)
      ) {
        continue;
      }
      const pair = scorePair(left, right);
      if (pair.score < (input.minSimilarity ?? 0.55)) {
        continue;
      }
      const [target, source] = left.updatedAt >= right.updatedAt ? [left, right] : [right, left];
      candidates.push({ targetId: target.id, sourceId: source.id, score: pair.score, reason: pair.reason });
    }
  }

  candidates.sort((left, right) => right.score - left.score);
  if (input.dryRun ?? true) {
    return { topicKey: normalizedTopicKey, dryRun: true, candidates, merged: [] };
  }

  const usedIds = new Set<string>();
  const merged: Array<{ targetId: string; sourceId: string; mergedId: string | null; score: number }> = [];
  for (const candidate of candidates) {
    if (merged.length >= (input.maxMerges ?? 10)) {
      break;
    }
    if (usedIds.has(candidate.targetId) || usedIds.has(candidate.sourceId)) {
      continue;
    }
    const target = await getMemoryById(normalizedTopicKey, candidate.targetId);
    const source = await getMemoryById(normalizedTopicKey, candidate.sourceId);
    if (!target || !source) {
      continue;
    }
    const result = await mergeMemoryRecords(table, target, source, { source: 'consolidate' });
    usedIds.add(candidate.targetId);
    usedIds.add(candidate.sourceId);
    merged.push({ targetId: candidate.targetId, sourceId: candidate.sourceId, mergedId: result?.id ?? null, score: candidate.score });
  }
  return { topicKey: normalizedTopicKey, dryRun: false, candidates, merged };
}

export async function reflectTopic(topicKey: string, minImportance = LONG_TERM_IMPORTANCE_THRESHOLD, save = false, limit = 100) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, reflection: null, memoryCount: 0, saved: false };
  }

  const clause = buildFilterClause({ minImportance, status: ['active', 'completed'] });
  let query = table
    .query()
    .withRowId()
    .select(MEMORY_SELECT_COLUMNS as unknown as string[])
    .orderBy({ columnName: 'updatedAt', ascending: false })
    .limit(limit);
  if (clause) {
    query = query.where(clause);
  }

  const memories = (await query.toArray()).map((row) => toMemoryRecord(row as Record<string, unknown>));
  const candidate = buildReflectionCandidate(normalizedTopicKey, memories, minImportance);
  if (!candidate) {
    return { topicKey: normalizedTopicKey, reflection: null, memoryCount: memories.length, saved: false };
  }
  if (!save) {
    return { topicKey: normalizedTopicKey, reflection: candidate, memoryCount: memories.length, saved: false };
  }

  const existingRows = await table
    .query()
    .where(`memoryType = 'Reflection'`)
    .withRowId()
    .select(MEMORY_SELECT_COLUMNS as unknown as string[])
    .orderBy({ columnName: 'updatedAt', ascending: false })
    .limit(1)
    .toArray();
  const existing = existingRows.length > 0 ? toMemoryRecord(existingRows[0] as Record<string, unknown>) : null;
  const reflection = existing
    ? await updateMemory(normalizedTopicKey, existing.id, {
        ...candidate,
        source: 'reflect-topic',
        version: existing.version + 1,
      })
    : await storeMemory(normalizedTopicKey, { ...candidate, source: 'reflect-topic' });
  return { topicKey: normalizedTopicKey, reflection, memoryCount: memories.length, saved: true, updatedExisting: Boolean(existing) };
}

export async function extractConversationMemories(topicKey: string, conversation: string, options: ExtractConversationInput = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const existingMemories = (await listMemories(normalizedTopicKey, { limit: 500 })).memories;
  const candidates = extractConversationCandidates(conversation, options, existingMemories, scorePair);
  return { topicKey: normalizedTopicKey, candidateCount: candidates.length, candidates };
}

export async function captureConversationMemories(topicKey: string, conversation: string, options: ExtractConversationInput = {}) {
  if (!options.memoryType || options.importance === undefined) {
    throw new Error('capture-conversation requires explicit memoryType and importance. Use extract-conversation first when per-candidate judgment is needed.');
  }

  const extraction = await extractConversationMemories(topicKey, conversation, options);
  const stored: MemoryRecord[] = [];
  for (const candidate of extraction.candidates) {
    stored.push(await storeMemory(topicKey, {
      content: candidate.content,
      summary: candidate.summary,
      memoryType: options.memoryType,
      importance: options.importance,
      tags: options.tags,
      people: options.people,
      status: options.status,
      confidence: options.confidence,
      sourceConversation: candidate.sourceConversation,
      source: candidate.source,
    }, { allowLowImportance: options.allowLowImportance }));
  }
  return { topicKey: extraction.topicKey, candidateCount: extraction.candidateCount, storedCount: stored.length, stored };
}

export async function exportTopic(topicKey: string): Promise<ExportTopicData> {
  const result = await listMemories(requireTopicKey(topicKey), { limit: 1000, offset: 0, touch: false });
  return {
    formatVersion: EXPORT_FORMAT_VERSION,
    topicKey: result.topicKey,
    exportedAt: new Date().toISOString(),
    memoryCount: result.total,
    memories: result.memories,
  };
}

export async function importTopic(
  data: ExportTopicData | { formatVersion?: number; topicKey?: string; memories?: MemoryRecord[] },
  input: ImportTopicInput = {},
) {
  const targetTopicKey = requireTopicKey(input.topicKey ?? data.topicKey ?? '');
  const importedMemories = Array.isArray(data.memories) ? data.memories : [];

  if ((input.mode ?? 'merge') === 'replace') {
    const existing = await getReadyTopicTable(targetTopicKey);
    if (existing) {
      await dropTopicTable(targetTopicKey);
    }
  }
  const existingTable = await getReadyTopicTable(targetTopicKey);
  if (existingTable) {
    await assertWritableVectorDimension(targetTopicKey, existingTable);
  }

  let storedCount = 0;
  let skippedCount = 0;
  const regeneratedIds = new Map<string, string>();
  if (input.regenerateIds) {
    importedMemories.forEach((memory) => {
      regeneratedIds.set(memory.id, randomUUID());
    });
  }
  const existingMemories = (await listMemories(targetTopicKey, { limit: 1000, touch: false })).memories;
  const planningMemories = [...existingMemories];
  const resolvedIds = new Map<string, string>();
  const skippedImports: Array<{ memory: MemoryRecord; targetId: string }> = [];
  const pendingImports: Array<{ memory: MemoryRecord; targetId: string }> = [];
  for (const memory of importedMemories) {
    const targetId = input.regenerateIds ? (regeneratedIds.get(memory.id) ?? memory.id) : memory.id;
    const candidateMemory = { ...memory, id: targetId };
    const duplicate = planningMemories.find((existing) => existing.id === targetId || scorePair(existing, candidateMemory).score >= (input.skipSimilar ?? 0.92));
    if ((input.mode ?? 'merge') === 'merge' && duplicate) {
      resolvedIds.set(memory.id, duplicate.id);
      skippedImports.push({ memory, targetId: duplicate.id });
      skippedCount += 1;
      continue;
    }
    resolvedIds.set(memory.id, targetId);
    planningMemories.push(candidateMemory);
    pendingImports.push({ memory, targetId });
  }

  for (const { memory, targetId } of pendingImports) {
    const fields = prepareMemoryFields({
      content: memory.content,
      summary: memory.summary,
      memoryType: memory.memoryType,
      importance: memory.importance,
      tags: memory.tags,
      people: memory.people,
      status: memory.status,
      supersedes: memory.supersedes.map((id) => resolvedIds.get(id) ?? regeneratedIds.get(id) ?? id),
      supersededBy: memory.supersededBy.map((id) => resolvedIds.get(id) ?? regeneratedIds.get(id) ?? id),
      confidence: memory.confidence,
      sourceConversation: memory.sourceConversation,
      source: memory.source,
      validFrom: memory.validFrom,
      validTo: memory.validTo,
      lastReviewedAt: memory.lastReviewedAt,
      accessCount: memory.accessCount,
      decay: memory.decay,
      version: memory.version,
    });
    const row = await buildMemoryRow(targetTopicKey, fields, {
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
      lastAccess: memory.lastAccess,
      id: targetId,
    });
    const table = await getReadyTopicTable(targetTopicKey);
    if (table) {
      await table.add([row]);
    } else {
      await ensureTopicTable(targetTopicKey, row);
    }
    existingMemories.push(toMemoryRecord(row as unknown as Record<string, unknown>));
    storedCount += 1;
  }

  const table = await getReadyTopicTable(targetTopicKey);
  for (const skipped of skippedImports) {
    const existing = await getMemoryById(targetTopicKey, skipped.targetId);
    if (!existing) {
      continue;
    }
    const remappedSupersedes = skipped.memory.supersedes.map((id) => resolvedIds.get(id) ?? regeneratedIds.get(id) ?? id);
    const remappedSupersededBy = skipped.memory.supersededBy.map((id) => resolvedIds.get(id) ?? regeneratedIds.get(id) ?? id);
    const next: MemoryRecord = {
      ...existing,
      supersedes: uniqueIds([...existing.supersedes, ...remappedSupersedes]),
      supersededBy: uniqueIds([...existing.supersededBy, ...remappedSupersededBy]),
      validFrom: existing.validFrom ?? skipped.memory.validFrom,
      validTo: existing.validTo ?? skipped.memory.validTo,
      lastReviewedAt: existing.lastReviewedAt ?? skipped.memory.lastReviewedAt,
      updatedAt: new Date().toISOString(),
      version: existing.version + 1,
    };
    if (table) {
      await table.update({
        where: `id = '${escapeSqlString(existing.id)}'`,
        values: buildLifecycleUpdateValues(next),
      });
    }
  }

  return {
    topicKey: targetTopicKey,
    mode: input.mode ?? 'merge',
    formatVersion: typeof data.formatVersion === 'number' ? data.formatVersion : 1,
    importedCount: importedMemories.length,
    storedCount,
    skippedCount,
  };
}

export async function reindexTopic(topicKey: string, input: ReindexTopicInput = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const mode = input.mode ?? 'stale';
  const limit = input.limit ?? 100;
  const offset = input.offset ?? 0;
  const table = await getReadyTopicTable(normalizedTopicKey);
  const activeEmbedding = await getActiveEmbeddingTuple();
  if (!table) {
    return { topicKey: normalizedTopicKey, mode, limit, offset, total: 0, reindexed: 0, activeEmbedding };
  }

  const memories = (await table
    .query()
    .select(MEMORY_SELECT_COLUMNS as unknown as string[])
    .orderBy({ columnName: 'updatedAt', ascending: false })
    .toArray()).map((row) => toMemoryRecord(row as Record<string, unknown>));
  const matching = mode === 'all'
    ? memories
    : memories.filter((memory) => !isCompatibleEmbeddingProvenance(memory, activeEmbedding));
  const compatibility = await buildVectorCompatibilityMetadata(table, normalizedTopicKey, activeEmbedding);
  if (compatibility.dimensionMismatch) {
    await rebuildTopicEmbeddings(normalizedTopicKey, memories);
    return {
      topicKey: normalizedTopicKey,
      mode,
      limit,
      offset,
      total: memories.length,
      reindexed: memories.length,
      activeEmbedding,
    };
  }
  const candidates = matching.slice(offset, offset + limit);

  for (const memory of candidates) {
    const fields = prepareMemoryFields({
      content: memory.content,
      summary: memory.summary,
      memoryType: memory.memoryType,
      importance: memory.importance,
      tags: memory.tags,
      people: memory.people,
      status: memory.status,
      supersedes: memory.supersedes,
      supersededBy: memory.supersededBy,
      confidence: memory.confidence,
      sourceConversation: memory.sourceConversation,
      source: memory.source,
      validFrom: memory.validFrom,
      validTo: memory.validTo,
      accessCount: memory.accessCount,
      decay: memory.decay,
      version: memory.version,
    });
    await table.update({
      where: `id = '${escapeSqlString(memory.id)}'`,
      values: await buildMemoryEmbeddingPayload(fields),
    });
  }

  return {
    topicKey: normalizedTopicKey,
    mode,
    limit,
    offset,
    total: matching.length,
    reindexed: candidates.length,
    activeEmbedding,
  };
}

export async function pruneMemories(topicKey: string, input: PruneMemoriesInput = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, dryRun: input.dryRun ?? true, candidateCount: 0, candidates: [], prunedCount: 0 };
  }
  if (
    input.maxImportance === undefined &&
    input.maxAgeDays === undefined &&
    input.maxAccessCount === undefined &&
    (input.memoryTypes?.length ?? 0) === 0 &&
    (input.excludeMemoryTypes?.length ?? 0) === 0
  ) {
    throw new Error('At least one prune condition is required');
  }

  const now = Date.now();
  const result = await listMemories(normalizedTopicKey, { limit: 1000, touch: false });
  const candidates = result.memories
    .filter((memory) => memory.memoryType !== 'Reflection')
    .filter((memory) => !(input.memoryTypes?.length) || input.memoryTypes.includes(memory.memoryType))
    .filter((memory) => !(input.excludeMemoryTypes?.length) || !input.excludeMemoryTypes.includes(memory.memoryType))
    .filter((memory) => input.maxImportance === undefined || memory.importance <= input.maxImportance)
    .filter((memory) => input.maxAccessCount === undefined || memory.accessCount <= input.maxAccessCount)
    .filter((memory) => input.maxAgeDays === undefined || (now - Date.parse(memory.updatedAt)) / 86400000 >= input.maxAgeDays)
    .map((memory) => ({
      id: memory.id,
      summary: memory.summary,
      memoryType: memory.memoryType,
      importance: memory.importance,
      accessCount: memory.accessCount,
      updatedAt: memory.updatedAt,
    }));

  if (input.dryRun ?? true) {
    return { topicKey: normalizedTopicKey, dryRun: true, candidateCount: candidates.length, candidates, prunedCount: 0 };
  }
  for (const candidate of candidates) {
    await table.delete(`id = '${escapeSqlString(candidate.id)}'`);
  }
  return { topicKey: normalizedTopicKey, dryRun: false, candidateCount: candidates.length, candidates, prunedCount: candidates.length };
}

export async function reviewMemories(topicKey: string, input: ReviewMemoriesInput = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyTopicTable(normalizedTopicKey);
  const mode = normalizeReviewMode(input.mode);
  const limit = normalizeReviewLimit(input.limit, REVIEW_DEFAULT_LIMIT);
  const offset = normalizeReviewOffset(input.offset);
  const olderThanDays = normalizeReviewDays(input.olderThanDays, REVIEW_OLD_THRESHOLD_DAYS);
  const reasons = normalizeReviewReasons(input.reasons);
  const status = input.status?.length ? input.status : [ACTIVE_MEMORY_STATUS];

  if (!table) {
    return {
      topic: normalizedTopicKey,
      topicKey: normalizedTopicKey,
      mode,
      returned: 0,
      remainingCandidates: 0,
      items: [] as ReviewCandidate[],
    };
  }

  let query = table
    .query()
    .select(MEMORY_SELECT_COLUMNS as unknown as string[])
    .orderBy({ columnName: 'updatedAt', ascending: false });
  const clause = buildFilterClause({
    memoryTypes: input.memoryTypes,
    tiers: input.tiers,
    status,
    minImportance: input.minImportance,
  });
  if (clause) {
    query = query.where(clause);
  }

  const now = Date.now();
  const memories = (await query.toArray()).map((row) => toMemoryRecord(row as Record<string, unknown>));
  const candidates = memories
    .map((memory) => scoreReviewCandidate(memory, { mode, reasons, olderThanDays, includeReviewed: input.includeReviewed === true }, now))
    .filter((memory): memory is ReviewCandidate => Boolean(memory))
    .sort((left, right) => {
      if (left.review.priority !== right.review.priority) {
        return right.review.priority - left.review.priority;
      }
      const leftReviewAge = Date.parse(getReviewAgeStart(left));
      const rightReviewAge = Date.parse(getReviewAgeStart(right));
      if (leftReviewAge !== rightReviewAge) {
        return leftReviewAge - rightReviewAge;
      }
      return right.importance - left.importance;
    });

  const items = candidates.slice(offset, offset + limit);
  return {
    topic: normalizedTopicKey,
    topicKey: normalizedTopicKey,
    mode,
    returned: items.length,
    remainingCandidates: Math.max(0, candidates.length - offset - items.length),
    items,
  };
}

export async function markMemoryReviewed(topicKey: string, memoryId: string): Promise<MarkMemoryReviewedResult> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const normalizedMemoryId = requireTrimmed(memoryId, 'memoryId');
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    throw buildMemoryNotFoundError(normalizedMemoryId);
  }

  const existing = await getMemoryById(normalizedTopicKey, normalizedMemoryId);
  if (!existing) {
    throw buildMemoryNotFoundError(normalizedMemoryId);
  }

  const lastReviewedAt = new Date().toISOString();
  await table.update({
    where: `id = '${escapeSqlString(normalizedMemoryId)}'`,
    values: { lastReviewedAt },
  });
  return { id: normalizedMemoryId, reviewed: true, lastReviewedAt };
}

async function searchMemoriesWithTierPreference(topicKey: string, query: string, filter: MemoryFilter, limit: number): Promise<MemoryRecord[]> {
  const requestedTiers = filter.tiers?.filter(Boolean);
  if (requestedTiers && requestedTiers.length > 0) {
    return (await searchMemories(topicKey, query, { ...filter, tiers: requestedTiers, limit })).memories;
  }

  const longTerm = (await searchMemories(topicKey, query, { ...filter, tiers: ['long-term'], limit })).memories;
  if (longTerm.length >= limit) {
    return longTerm;
  }

  const working = (await searchMemories(topicKey, query, { ...filter, tiers: ['working'], limit: limit - longTerm.length })).memories;
  return dedupeMemoriesById([...longTerm, ...working]).slice(0, limit);
}

function dedupeMemoriesById(memories: MemoryRecord[]): MemoryRecord[] {
  return memories.filter((memory, index, array) => array.findIndex((item) => item.id === memory.id) === index);
}

export async function retrieveContext(topicKey: string, query: string, input: RetrieveContextInput = {}) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const anchorLimit = input.anchorLimit ?? 3;
  const followupLimit = input.followupLimit ?? 3;
  const shouldRerank = input.rerank === true;
  const anchorCandidates = await searchMemoriesWithTierPreference(normalizedTopicKey, query, {
    minImportance: input.minImportance,
    tiers: input.tiers,
    touch: false,
    mode: 'hybrid',
    rerank: false,
  }, shouldRerank ? Math.max(anchorLimit, RERANK_LIMIT) : anchorLimit);
  const anchorRerank = shouldRerank
    ? await rerankResults(query, anchorCandidates, ({ summary, content }) => `${summary}\n${content}`)
    : { results: anchorCandidates, rerankApplied: false };
  const anchors = anchorRerank.results.slice(0, anchorLimit);
  if ((input.touch ?? true) && anchors.length > 0) {
    const table = await getReadyTopicTable(normalizedTopicKey);
    if (table) {
      await touchMemoryRecords(table, anchors);
      anchors.forEach((memory) => {
        memory.lastAccess = new Date().toISOString();
        memory.accessCount += 1;
      });
    }
  }

  const anchorTags = [...new Set(anchors.flatMap((memory) => memory.tags))].slice(0, 6);
  const anchorPeople = [...new Set(anchors.flatMap((memory) => memory.people))].slice(0, 6);
  const followupTypes = ['Decision', 'Task', 'Goal', 'Relationship', 'Preference', 'Reflection'];
  const followups: Array<{ memoryType: string; result: MemoryRecord[] }> = [];

  for (const memoryType of followupTypes) {
    const result = await searchMemoriesWithTierPreference(normalizedTopicKey, query, {
      minImportance: input.minImportance,
      tiers: input.tiers,
      touch: false,
      mode: 'hybrid',
      // Reranking is applied once to the anchor candidate pool; follow-up
      // expansions stay in their deterministic hybrid order.
      rerank: false,
      memoryTypes: [memoryType],
      tags: anchorTags.length > 0 ? anchorTags : undefined,
      people: anchorPeople.length > 0 ? anchorPeople : undefined,
    }, followupLimit);
    if (result.length > 0) {
      followups.push({ memoryType, result });
    }
  }

  const memories = dedupeMemoriesById([...anchors, ...followups.flatMap((item) => item.result)]);
  return {
    topicKey: normalizedTopicKey,
    query,
    anchors,
    anchorTags,
    anchorPeople,
    followups,
    memories,
    ...(shouldRerank ? { rerankApplied: anchorRerank.rerankApplied } : {}),
  };
}
