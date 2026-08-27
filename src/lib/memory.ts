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
import { LONG_TERM_IMPORTANCE_THRESHOLD, MEMORY_TIER_VALUES, MEMORY_TYPE_VALUES, type MemoryRecord } from './memory-backend/types';
export { LONG_TERM_IMPORTANCE_THRESHOLD, MEMORY_TIER_VALUES, MEMORY_TYPE_VALUES };
import { normalizeImportance, requireTrimmed } from './memory-backend/utils';
import { extractConversationCandidates } from './memory-extraction';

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
  confidence?: number;
  sourceConversation?: string | null;
  source?: string | null;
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

export type StoreMemoryOptions = { allowLowImportance?: boolean };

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
};

export const EXPORT_FORMAT_VERSION = 2;
const LEGACY_VECTOR_PROVENANCE_CLAUSE = "(embeddingModel IS NULL OR embeddingModel = '' OR embeddingVersion IS NULL OR embeddingVersion = '')";

export const MEMORY_ROOT = DB_URI;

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
      confidence: memory.confidence,
      sourceConversation: memory.sourceConversation,
      source: memory.source,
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

  const fields = prepareMemoryFields({
    ...input,
    content: requireTrimmed(input.content, 'content'),
    importance,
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
      memories: [] as MemoryRecord[],
    };
  }

  const clause = buildFilterClause(filter);
  const candidateLimit = Math.min(50, Math.max((filter.limit ?? 10) * 3, filter.limit ?? 10));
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

  const memories = rerankSearchResults(vectorRows, ftsRows, filter.limit ?? 10);
  if (filter.touch && memories.length > 0) {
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

export async function updateMemory(topicKey: string, id: string, input: MemoryUpdateInput) {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const memoryId = requireTrimmed(id, 'id');
  const table = await getReadyTopicTable(normalizedTopicKey);
  if (!table) {
    return null;
  }
  await assertWritableVectorDimension(normalizedTopicKey, table);

  const existing = await getMemoryById(normalizedTopicKey, memoryId);
  if (!existing) {
    return null;
  }

  const fields = prepareMemoryFields({
    content: input.content ?? existing.content,
    summary: input.summary ?? existing.summary,
    memoryType: input.memoryType ?? existing.memoryType,
    importance: input.importance ?? existing.importance,
    tags: input.tags ?? existing.tags,
    people: input.people ?? existing.people,
    status: input.status ?? existing.status,
    confidence: input.confidence ?? existing.confidence,
    sourceConversation: input.sourceConversation === undefined ? existing.sourceConversation : input.sourceConversation,
    source: input.source === undefined ? existing.source : input.source,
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
  return mergeMemoryRecords(table, target, source, input);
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
      if (left.memoryType !== right.memoryType || left.memoryType === 'Reflection') {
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
  const existingMemories = (await listMemories(targetTopicKey, { limit: 1000, touch: false })).memories;
  for (const memory of importedMemories) {
    const duplicated = existingMemories.some((existing) => existing.id === memory.id || scorePair(existing, memory).score >= (input.skipSimilar ?? 0.92));
    if ((input.mode ?? 'merge') === 'merge' && duplicated) {
      skippedCount += 1;
      continue;
    }

    const fields = prepareMemoryFields({
      content: memory.content,
      summary: memory.summary,
      memoryType: memory.memoryType,
      importance: memory.importance,
      tags: memory.tags,
      people: memory.people,
      status: memory.status,
      confidence: memory.confidence,
      sourceConversation: memory.sourceConversation,
      source: memory.source,
      accessCount: memory.accessCount,
      decay: memory.decay,
      version: memory.version,
    });
    const row = await buildMemoryRow(targetTopicKey, fields, {
      createdAt: memory.createdAt,
      updatedAt: memory.updatedAt,
      lastAccess: memory.lastAccess,
      id: input.regenerateIds ? undefined : memory.id,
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
      confidence: memory.confidence,
      sourceConversation: memory.sourceConversation,
      source: memory.source,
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
  const anchors = await searchMemoriesWithTierPreference(normalizedTopicKey, query, {
    minImportance: input.minImportance,
    tiers: input.tiers,
    touch: input.touch ?? true,
    mode: 'hybrid',
  }, anchorLimit);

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
      memoryTypes: [memoryType],
      tags: anchorTags.length > 0 ? anchorTags : undefined,
      people: anchorPeople.length > 0 ? anchorPeople : undefined,
    }, followupLimit);
    if (result.length > 0) {
      followups.push({ memoryType, result });
    }
  }

  const memories = dedupeMemoriesById([...anchors, ...followups.flatMap((item) => item.result)]);
  return { topicKey: normalizedTopicKey, query, anchors, anchorTags, anchorPeople, followups, memories };
}
