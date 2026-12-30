import {
  captureConversationMemories,
  consolidateMemories,
  deleteMemory,
  deleteTopic,
  exportTopic,
  extractConversationMemories,
  getMemory,
  importTopic,
  listMemories,
  listTopics,
  markMemoryReviewed,
  mergeMemory,
  migrateTopicSchema,
  pruneMemories,
  REVIEW_MODE_VALUES,
  REVIEW_REASON_VALUES,
  reflectTopic,
  reindexTopic,
  requireTopicKey,
  reviewMemories,
  retrieveContext,
  searchMemories,
  storeMemory,
  supersedeMemory,
  updateMemory,
} from './memory';
import { deleteDocSource, deleteDocs, indexDocContent, indexDocs, listDocCollections, listDocs, searchDocs } from './docs';
import { rankCandidates, RERANK_LIMIT } from './reranker';

export const MEMORY_TOOL_SPECS = [
  { name: 'list-topics', description: 'List all topic partitions', input: [] },
  { name: 'delete-topic', description: 'Delete one topic and all its memories', input: ['topicKey'] },
  { name: 'store-memory', description: 'Store one memory', input: ['topicKey', 'content'] },
  { name: 'list-memories', description: 'List memories under a topic', input: ['topicKey'] },
  { name: 'search-memories', description: 'Search memories under a topic', input: ['topicKey', 'query'] },
  { name: 'retrieve-context', description: 'Run anchor plus follow-up retrieval for complex queries', input: ['topicKey', 'query'] },
  { name: 'rerank', description: 'Rank up to 12 candidate strings by relevance using the local multilingual model', input: ['query', 'candidates'] },
  { name: 'review-memories', description: `Review memory candidates in ${REVIEW_MODE_VALUES.join('/')} mode`, input: ['topicKey'] },
  { name: 'mark-memory-reviewed', description: 'Mark one memory as explicitly reviewed', input: ['topicKey', 'memoryId'] },
  { name: 'get-memory', description: 'Get one memory by id', input: ['topicKey', 'id'] },
  { name: 'update-memory', description: 'Update one memory', input: ['topicKey', 'id'] },
  { name: 'supersede-memory', description: 'Supersede an old memory with a new or existing replacement', input: ['topicKey', 'oldId'] },
  { name: 'delete-memory', description: 'Delete one memory by id', input: ['topicKey', 'id'] },
  { name: 'merge-memory', description: 'Merge source memory into target memory', input: ['topicKey', 'targetId', 'sourceId'] },
  { name: 'consolidate-memories', description: 'Find or apply duplicate merges', input: ['topicKey'] },
  { name: 'reflect-topic', description: 'Generate reflection from durable memories', input: ['topicKey'] },
  { name: 'extract-conversation', description: 'Extract memory candidates from dialogue', input: ['topicKey', 'conversation'] },
  { name: 'capture-conversation', description: 'Extract and persist memories from dialogue', input: ['topicKey', 'conversation'] },
  { name: 'export-topic', description: 'Export one topic as JSON', input: ['topicKey'] },
  { name: 'import-topic', description: 'Import topic JSON backup', input: ['topicKey', 'memories'] },
  { name: 'migrate-topic-schema', description: 'Repair one topic table after a breaking schema change', input: ['topicKey'] },
  { name: 'reindex-topic', description: 'Rebuild vectors for one topic under the active embedding config', input: ['topicKey'] },
  { name: 'prune-memories', description: 'Preview or delete low-value memories', input: ['topicKey'] },
  { name: 'index-docs', description: 'Index local files, directories, or http/https URLs into a doc collection', input: ['topicKey', 'paths'] },
  { name: 'index-doc-content', description: 'Index raw text/HTML content into a doc collection (for MCP Chrome extracted content)', input: ['topicKey', 'content'] },
  { name: 'search-docs', description: 'Search chunks inside a doc collection', input: ['topicKey', 'query'] },
  { name: 'list-docs', description: 'List sources indexed in a doc collection', input: ['topicKey'] },
  { name: 'list-doc-collections', description: 'List all doc collections', input: [] },
  { name: 'delete-doc-source', description: 'Delete one source from a doc collection', input: ['topicKey', 'source'] },
  { name: 'delete-docs', description: 'Delete one doc collection and all its chunks', input: ['topicKey'] },
] as const;

const MEMORY_TOOL_HANDLERS: Record<string, (payload: Record<string, unknown>) => Promise<unknown>> = {
  'list-topics': async () => ({ topics: await listTopics() }),
  'delete-topic': async (p) => ({ topicKey: readString(p, 'topicKey', true), deleted: await deleteTopic(readString(p, 'topicKey', true) as string) }),
  'store-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return { memory: await storeMemory(topicKey, {
      content: readString(p, 'content', true) as string,
      summary: readString(p, 'summary'), memoryType: readString(p, 'memoryType'), importance: readNumber(p, 'importance'),
      tags: readStringArray(p, 'tags'), people: readStringArray(p, 'people'), status: readString(p, 'status'),
      confidence: readNumber(p, 'confidence'), sourceConversation: readString(p, 'sourceConversation'), source: readString(p, 'source'),
      accessCount: readNumber(p, 'accessCount'), decay: readNumber(p, 'decay'), version: readNumber(p, 'version'),
    }, { allowLowImportance: readBoolean(p, 'allowLowImportance') }) };
  },
  'list-memories': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return listMemories(topicKey, {
      limit: readNumber(p, 'limit'), offset: readNumber(p, 'offset'), memoryTypes: readStringArray(p, 'memoryTypes'),
      tiers: readStringArray(p, 'tiers'), tags: readStringArray(p, 'tags'), people: readStringArray(p, 'people'), status: readStringArray(p, 'status'),
      minImportance: readNumber(p, 'minImportance'), touch: readBoolean(p, 'touch'), createdAfter: readString(p, 'createdAfter'),
      createdBefore: readString(p, 'createdBefore'), updatedAfter: readString(p, 'updatedAfter'), updatedBefore: readString(p, 'updatedBefore'),
      mode: readString(p, 'mode') as 'vector' | 'fts' | 'hybrid' | undefined,
    });
  },
  'search-memories': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return searchMemories(topicKey, readString(p, 'query', true) as string, {
      limit: readNumber(p, 'limit'), memoryTypes: readStringArray(p, 'memoryTypes'), tiers: readStringArray(p, 'tiers'), tags: readStringArray(p, 'tags'),
      people: readStringArray(p, 'people'), status: readStringArray(p, 'status'), minImportance: readNumber(p, 'minImportance'),
      touch: readBoolean(p, 'touch'), createdAfter: readString(p, 'createdAfter'), createdBefore: readString(p, 'createdBefore'),
      updatedAfter: readString(p, 'updatedAfter'), updatedBefore: readString(p, 'updatedBefore'), mode: readString(p, 'mode') as 'vector' | 'fts' | 'hybrid' | undefined,
      rerank: readBoolean(p, 'rerank'),
    });
  },
  'retrieve-context': async (p) => retrieveContext(requireTopicKey(readString(p, 'topicKey', true)), readString(p, 'query', true) as string, {
    anchorLimit: readNumber(p, 'anchorLimit'), followupLimit: readNumber(p, 'followupLimit'), minImportance: readNumber(p, 'minImportance'), tiers: readStringArray(p, 'tiers'), touch: readBoolean(p, 'touch'), rerank: readBoolean(p, 'rerank'),
  }),
  'rerank': async (p) => {
    const query = readString(p, 'query')?.trim();
    const candidates = readStringArray(p, 'candidates');
    if (!query) throw new Error('query must not be empty');
    if (!candidates || candidates.length > RERANK_LIMIT || candidates.some((candidate) => !candidate.trim())) {
      throw new Error(`candidates must be an array of up to ${RERANK_LIMIT} non-empty strings`);
    }
    return rankCandidates(query, candidates);
  },
  'review-memories': async (p) => reviewMemories(requireTopicKey(readString(p, 'topicKey', true)), {
    limit: readNumber(p, 'limit'), offset: readNumber(p, 'offset'), mode: readString(p, 'mode') as 'default' | 'stale' | undefined,
    reasons: readStringArray(p, 'reasons') as ('never_reviewed' | 'old' | 'low_confidence' | 'high_importance_low_usage')[] | undefined,
    olderThanDays: readNumber(p, 'olderThanDays'), minImportance: readNumber(p, 'minImportance'), memoryTypes: readStringArray(p, 'memoryTypes'),
    tiers: readStringArray(p, 'tiers'), status: readStringArray(p, 'status'), includeReviewed: readBoolean(p, 'includeReviewed'),
  }),
  'mark-memory-reviewed': async (p) => markMemoryReviewed(requireTopicKey(readString(p, 'topicKey', true)), readString(p, 'memoryId', true) as string),
  'get-memory': async (p) => ({ memory: await getMemory(requireTopicKey(readString(p, 'topicKey', true)), readString(p, 'id', true) as string, readBoolean(p, 'touch') !== false) }),
  'update-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return { memory: await updateMemory(topicKey, readString(p, 'id', true) as string, {
      content: readString(p, 'content'), summary: readString(p, 'summary'), memoryType: readString(p, 'memoryType'), importance: readNumber(p, 'importance'),
      tags: readStringArray(p, 'tags'), people: readStringArray(p, 'people'), status: readString(p, 'status'), confidence: readNumber(p, 'confidence'),
      sourceConversation: readString(p, 'sourceConversation'), source: readString(p, 'source'), accessCount: readNumber(p, 'accessCount'),
      decay: readNumber(p, 'decay'), version: readNumber(p, 'version'),
    }) };
  },
  'supersede-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return await supersedeMemory(topicKey, readString(p, 'oldId', true) as string, {
      content: readString(p, 'content'),
      newId: readString(p, 'newId'),
      memoryType: readString(p, 'memoryType'),
      importance: readNumber(p, 'importance'),
      tags: readStringArray(p, 'tags'),
      people: readStringArray(p, 'people'),
      confidence: readNumber(p, 'confidence'),
      validFrom: readString(p, 'validFrom'),
    });
  },
  'delete-memory': async (p) => { const topicKey = requireTopicKey(readString(p, 'topicKey', true)); const id = readString(p, 'id', true) as string; return { id, deleted: await deleteMemory(topicKey, id) }; },
  'merge-memory': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    return { merged: await mergeMemory(topicKey, readString(p, 'targetId', true) as string, readString(p, 'sourceId', true) as string, {
      summary: readString(p, 'summary'), memoryType: readString(p, 'memoryType'), importance: readNumber(p, 'importance'), tags: readStringArray(p, 'tags'),
      people: readStringArray(p, 'people'), status: readString(p, 'status'), confidence: readNumber(p, 'confidence'), sourceConversation: readString(p, 'sourceConversation'),
      source: readString(p, 'source'), decay: readNumber(p, 'decay'),
    }) };
  },
  'consolidate-memories': async (p) => consolidateMemories(requireTopicKey(readString(p, 'topicKey', true)), {
    limit: readNumber(p, 'limit'), minSimilarity: readNumber(p, 'minSimilarity'), dryRun: readBoolean(p, 'dryRun'), maxMerges: readNumber(p, 'maxMerges'),
  }),
  'reflect-topic': async (p) => reflectTopic(requireTopicKey(readString(p, 'topicKey', true)), readNumber(p, 'minImportance'), readBoolean(p, 'save'), readNumber(p, 'limit')),
  'extract-conversation': async (p) => extractConversationMemories(requireTopicKey(readString(p, 'topicKey', true)), readString(p, 'conversation', true) as string, {
    sourceConversation: readString(p, 'sourceConversation'), source: readString(p, 'source'), minImportance: readNumber(p, 'minImportance'), limit: readNumber(p, 'limit'), skipSimilar: readNumber(p, 'skipSimilar'),
  }),
  'capture-conversation': async (p) => captureConversationMemories(requireTopicKey(readString(p, 'topicKey', true)), readString(p, 'conversation', true) as string, {
    memoryType: readString(p, 'memoryType'), importance: readNumber(p, 'importance'), tags: readStringArray(p, 'tags'), people: readStringArray(p, 'people'), status: readString(p, 'status'),
    confidence: readNumber(p, 'confidence'), sourceConversation: readString(p, 'sourceConversation'), source: readString(p, 'source'), minImportance: readNumber(p, 'minImportance'), limit: readNumber(p, 'limit'),
    skipSimilar: readNumber(p, 'skipSimilar'), allowLowImportance: readBoolean(p, 'allowLowImportance'),
  }),
  'export-topic': async (p) => exportTopic(requireTopicKey(readString(p, 'topicKey', true))),
  'import-topic': async (p) => importTopic(p as never, { topicKey: requireTopicKey(readString(p, 'topicKey', true)), mode: readString(p, 'mode') as 'merge' | 'replace' | undefined, regenerateIds: readBoolean(p, 'regenerateIds'), skipSimilar: readNumber(p, 'skipSimilar') }),
  'migrate-topic-schema': async (p) => migrateTopicSchema(requireTopicKey(readString(p, 'topicKey', true))),
  'reindex-topic': async (p) => reindexTopic(requireTopicKey(readString(p, 'topicKey', true)), { mode: readString(p, 'mode') as 'stale' | 'all' | undefined, limit: readNumber(p, 'limit'), offset: readNumber(p, 'offset') }),
  'prune-memories': async (p) => pruneMemories(requireTopicKey(readString(p, 'topicKey', true)), {
    maxImportance: readNumber(p, 'maxImportance'), maxAgeDays: readNumber(p, 'maxAgeDays'), maxAccessCount: readNumber(p, 'maxAccessCount'), memoryTypes: readStringArray(p, 'memoryTypes'),
    excludeMemoryTypes: readStringArray(p, 'excludeMemoryTypes'), dryRun: readBoolean(p, 'dryRun'),
  }),
  'index-docs': async (p) => {
    const topicKey = requireTopicKey(readString(p, 'topicKey', true));
    const paths = readStringArray(p, 'paths') ?? [];
    if (paths.length === 0) throw new Error('paths must be an array of file paths, directory paths, or http/https URLs');
    return indexDocs(topicKey, paths, { replace: readBoolean(p, 'replace') });
  },
  'index-doc-content': async (p) => indexDocContent(requireTopicKey(readString(p, 'topicKey', true)), readString(p, 'content', true) as string, {
    source: readString(p, 'source'), title: readString(p, 'title'), format: readString(p, 'format') as 'text' | 'html' | undefined, replace: readBoolean(p, 'replace'),
  }),
  'search-docs': async (p) => searchDocs(requireTopicKey(readString(p, 'topicKey', true)), readString(p, 'query', true) as string, {
    limit: readNumber(p, 'limit'), source: readString(p, 'source'), siblings: readNumber(p, 'siblings'), full: readBoolean(p, 'full'), rerank: readBoolean(p, 'rerank'),
  }),
  'list-docs': async (p) => listDocs(requireTopicKey(readString(p, 'topicKey', true))),
  'list-doc-collections': async () => ({ collections: await listDocCollections() }),
  'delete-doc-source': async (p) => deleteDocSource(requireTopicKey(readString(p, 'topicKey', true)), readString(p, 'source', true) as string),
  'delete-docs': async (p) => deleteDocs(requireTopicKey(readString(p, 'topicKey', true))),
};

export async function invokeTool(toolName: string, payload: Record<string, unknown>) {
  const handler = MEMORY_TOOL_HANDLERS[toolName];
  if (!handler) throw new Error(`Unknown tool: ${toolName}`);
  return handler(payload);
}

function readString(payload: Record<string, unknown>, key: string, required = false) {
  const value = payload[key];
  if (value === undefined || value === null) {
    if (required) throw new Error(`${key} is required`);
    return undefined;
  }
  if (typeof value !== 'string') throw new Error(`${key} must be a string`);
  return value;
}

function readNumber(payload: Record<string, unknown>, key: string) {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number') throw new Error(`${key} must be a number`);
  return value;
}

function readBoolean(payload: Record<string, unknown>, key: string) {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean`);
  return value;
}

function readStringArray(payload: Record<string, unknown>, key: string) {
  const value = payload[key];
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Error(`${key} must be an array of strings`);
  return value;
}
