const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.join(__dirname, '..');
const binLibRoot = path.join(repoRoot, 'bin', 'lib');

function clearBackendModules() {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(binLibRoot)) {
      delete require.cache[key];
    }
  }
}

function loadModules(env = {}) {
  clearBackendModules();
  const dbDir = env.dbDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-db-'));
  process.env.MEMORY_LANCEDB_URI = dbDir;
  process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
  process.env.OLLAMA_EMBEDDING_MODEL = env.OLLAMA_EMBEDDING_MODEL ?? 'test-embed';
  if (env.OLLAMA_EMBEDDING_VERSION === undefined) {
    delete process.env.OLLAMA_EMBEDDING_VERSION;
  } else {
    process.env.OLLAMA_EMBEDDING_VERSION = env.OLLAMA_EMBEDDING_VERSION;
  }
  return {
    dbDir,
    embedding: require('../bin/lib/memory-backend/embedding'),
    db: require('../bin/lib/memory-backend/db'),
    memory: require('../bin/lib/memory'),
    server: require('../bin/lib/memory-server'),
  };
}

function withFetchStub(resolver) {
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    const result = await resolver(String(url), options);
    return {
      ok: result.ok,
      status: result.status ?? (result.ok ? 200 : 500),
      async json() { return result.json ?? {}; },
      async text() { return result.text ?? JSON.stringify(result.json ?? {}); },
    };
  };
  return () => {
    global.fetch = originalFetch;
  };
}

function semanticVector(input) {
  const text = String(input).toLowerCase();
  if (text.includes('如何更新快取') || text.includes('invalidate the cache')) {
    return [1, 0];
  }
  if (text.includes('token expires') || text.includes('token 過期')) {
    return [0.75, 0.25];
  }
  return [0, 1];
}

test('embedding text uses the fixed multilingual retrieval contract and exposes the active tuple', async () => {
  const loaded = loadModules({ OLLAMA_EMBEDDING_VERSION: 'override-v1' });
  assert.equal(
    loaded.embedding.buildDocumentEmbeddingText({
      summary: 'Reset cache',
      content: 'How to invalidate the cache after config changes',
      memoryType: 'Decision',
      tags: ['cache'],
      people: [],
      status: 'active',
      sourceConversation: null,
    }),
    'passage: Reset cache\nHow to invalidate the cache after config changes\ntype Decision\nstatus active\ncache',
  );
  assert.equal(loaded.embedding.buildQueryEmbeddingText('如何更新快取？'), 'query: 如何更新快取？');
  assert.deepEqual(await loaded.embedding.getActiveEmbeddingTuple(), {
    embeddingModel: 'test-embed',
    embeddingVersion: 'override-v1',
  });
});

test('stored memories persist model/version provenance and export/DTOs expose it', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory, server } = loadModules({ OLLAMA_EMBEDDING_VERSION: 'override-v1' });
    const stored = await memory.storeMemory('project', {
      content: 'Keep the cache invalidation step after config deploys.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });

    assert.equal(stored.embeddingModel, 'test-embed');
    assert.equal(stored.embeddingVersion, 'override-v1');

    const dto = server.toMemoryDto(stored);
    assert.equal(dto.embeddingModel, 'test-embed');
    assert.equal(dto.embeddingVersion, 'override-v1');
    assert.ok(!Object.hasOwn(dto, 'embeddingProfile'));
    assert.ok(!Object.hasOwn(dto.metadata, 'embeddingProfile'));

    const exported = await memory.exportTopic('project');
    assert.equal(exported.formatVersion, 2);
    assert.equal(exported.memories[0].embeddingVersion, 'override-v1');
    assert.ok(!Object.hasOwn(exported.memories[0], 'embeddingProfile'));
  } finally {
    restoreFetch();
  }
});

test('vector search only uses compatible provenance while hybrid still returns incompatible and legacy rows', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory, db } = loadModules({ OLLAMA_EMBEDDING_VERSION: 'override-v1' });
    const compatible = await memory.storeMemory('project', {
      content: 'How to invalidate the cache after configuration changes for the API service',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });
    const incompatible = await memory.storeMemory('project', {
      content: 'How to invalidate the cache after configuration changes for the worker service',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });
    const legacy = await memory.storeMemory('project', {
      content: 'How to invalidate the cache after configuration changes for the admin console',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });

    const table = await db.getReadyTopicTable('project');
    await table.update({
      where: `id = '${incompatible.id}'`,
      values: { embeddingVersion: 'stale-version' },
    });
    await table.update({
      where: `id = '${legacy.id}'`,
      values: { embeddingModel: null, embeddingVersion: null },
    });

    const listed = await memory.listMemories('project', { limit: 10, touch: false });
    assert.deepEqual(listed.vectorCompatibility, {
      activeEmbedding: { embeddingModel: 'test-embed', embeddingVersion: 'override-v1' },
      compatibleCount: 1,
      incompatibleCount: 1,
      legacyCount: 1,
    });
    assert.equal(listed.reindexHint, 'Run: cli-memory reindex --topic project --mode stale');

    const vector = await memory.searchMemories('project', '如何更新快取？', { mode: 'vector', limit: 10, touch: false });
    assert.deepEqual(vector.memories.map((item) => item.id), [compatible.id]);
    assert.equal(vector.vectorCandidates, 1);
    assert.equal(vector.ftsCandidates, 0);
    assert.deepEqual(vector.vectorCompatibility, {
      activeEmbedding: { embeddingModel: 'test-embed', embeddingVersion: 'override-v1' },
      compatibleCount: 1,
      incompatibleCount: 1,
      legacyCount: 1,
    });
    assert.equal(vector.reindexHint, 'Run: cli-memory reindex --topic project --mode stale');

    const hybridForIncompatible = await memory.searchMemories('project', 'worker service', { mode: 'hybrid', limit: 10, touch: false });
    const incompatibleIds = hybridForIncompatible.memories.map((item) => item.id);
    assert.ok(incompatibleIds.includes(compatible.id));
    assert.ok(incompatibleIds.includes(incompatible.id));
    assert.equal(hybridForIncompatible.vectorCandidates, 1);
    assert.ok(hybridForIncompatible.ftsCandidates >= 1);
    assert.equal(hybridForIncompatible.reindexHint, 'Run: cli-memory reindex --topic project --mode stale');

    const hybridForLegacy = await memory.searchMemories('project', 'admin console', { mode: 'hybrid', limit: 10, touch: false });
    const legacyIds = hybridForLegacy.memories.map((item) => item.id);
    assert.ok(legacyIds.includes(compatible.id));
    assert.ok(legacyIds.includes(legacy.id));
  } finally {
    restoreFetch();
  }
});

test('reindex preserves lifecycle fields while refreshing provenance for stale rows', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 7]] } };
  });
  try {
    const first = loadModules({ OLLAMA_EMBEDDING_VERSION: 'override-v1' });
    const stored = await first.memory.storeMemory('project', {
      content: 'Keep cache invalidation after deploy.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
      accessCount: 4,
      decay: 0.15,
      version: 5,
    });
    const firstTable = await first.db.getReadyTopicTable('project');
    await firstTable.update({
      where: `id = '${stored.id}'`,
      values: {
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-03T00:00:00.000Z',
        lastAccess: '2026-01-04T00:00:00.000Z',
        accessCount: 9,
        decay: 0.22,
        version: 11,
        embeddingModel: null,
        embeddingVersion: null,
      },
    });

    const second = loadModules({
      dbDir: first.dbDir,
      OLLAMA_EMBEDDING_VERSION: 'override-v2',
    });
    const result = await second.memory.reindexTopic('project', { mode: 'stale', limit: 10, offset: 0 });
    assert.equal(result.reindexed, 1);

    const refreshed = await second.memory.getMemory('project', stored.id, false);
    assert.equal(refreshed.createdAt, '2026-01-01T00:00:00.000Z');
    assert.equal(refreshed.updatedAt, '2026-01-03T00:00:00.000Z');
    assert.equal(refreshed.lastAccess, '2026-01-04T00:00:00.000Z');
    assert.equal(refreshed.accessCount, 9);
    assert.equal(refreshed.decay, 0.22);
    assert.equal(refreshed.version, 11);
    assert.equal(refreshed.embeddingVersion, 'override-v2');
  } finally {
    restoreFetch();
  }
});

test('import regenerates vectors under the active embedding config for legacy and modern exports', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const source = loadModules({ OLLAMA_EMBEDDING_VERSION: 'source-v1' });
    const stored = await source.memory.storeMemory('source', {
      content: 'How to invalidate the cache after configuration changes.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });
    const modernExport = await source.memory.exportTopic('source');
    const legacyExport = {
      topicKey: 'legacy',
      memories: [{ ...stored, embeddingModel: null, embeddingVersion: null }],
    };

    const target = loadModules({
      dbDir: source.dbDir,
      OLLAMA_EMBEDDING_VERSION: 'target-v2',
    });
    await target.memory.importTopic(modernExport, { topicKey: 'imported-modern' });
    await target.memory.importTopic(legacyExport, { topicKey: 'imported-legacy' });

    const [modernImported] = (await target.memory.listMemories('imported-modern', { limit: 10, touch: false })).memories;
    const [legacyImported] = (await target.memory.listMemories('imported-legacy', { limit: 10, touch: false })).memories;
    for (const imported of [modernImported, legacyImported]) {
      assert.equal(imported.embeddingModel, 'test-embed');
      assert.equal(imported.embeddingVersion, 'target-v2');
      assert.ok(!Object.hasOwn(imported, 'embeddingProfile'));
    }
  } finally {
    restoreFetch();
  }
});

test('reindex mode all refreshes already-compatible rows under the active embedding version', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 3]] } };
  });
  try {
    const first = loadModules({ OLLAMA_EMBEDDING_VERSION: 'version-a' });
    const stored = await first.memory.storeMemory('project', {
      content: 'Explain the token expiry handling path.',
      memoryType: 'Decision',
      importance: 8,
    });

    const second = loadModules({
      dbDir: first.dbDir,
      OLLAMA_EMBEDDING_VERSION: 'version-b',
    });
    const result = await second.memory.reindexTopic('project', { mode: 'all', limit: 10, offset: 0 });
    assert.equal(result.total, 1);
    assert.equal(result.reindexed, 1);
    const refreshed = await second.memory.getMemory('project', stored.id, false);
    assert.equal(refreshed.embeddingVersion, 'version-b');
  } finally {
    restoreFetch();
  }
});

test('legacy schema requires explicit migration instead of mutating on read', async () => {
  const { dbDir } = loadModules({ OLLAMA_EMBEDDING_VERSION: 'schema-v1' });
  const lancedb = require('@lancedb/lancedb');
  const db = await lancedb.connect(dbDir);
  const topicKey = 'legacy-schema';
  const tableName = `topic_memory_${Buffer.from(topicKey, 'utf8').toString('hex')}`;
  await db.createTable(tableName, [{
    id: 'legacy-1',
    topicKey,
    content: 'How to invalidate the cache after configuration changes.',
    summary: 'Invalidate cache after configuration changes.',
    memoryType: 'Decision',
    importance: 8,
    tagsJson: '[]',
    tagsText: '',
    peopleJson: '[]',
    peopleText: '',
    status: 'active',
    confidence: 0.8,
    sourceConversation: '',
    source: 'test',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastAccess: '2026-01-01T00:00:00.000Z',
    accessCount: 0,
    decay: 0.01,
    version: 1,
    searchableText: 'Invalidate cache after configuration changes.',
    embeddingModelText: 'old-model',
    embeddingVersionText: 'old-version',
    vector: [1, 0],
  }], { mode: 'create' });

  const loaded = loadModules({ dbDir, OLLAMA_EMBEDDING_VERSION: 'schema-v1' });
  await assert.rejects(
    loaded.memory.listMemories(topicKey, { limit: 10, touch: false }),
    /requires schema migration/i,
  );

  const migration = await loaded.memory.migrateTopicSchema(topicKey);
  assert.equal(migration.migrated, true);
  assert.equal(migration.reason, 'rebuilt');

  const listed = await loaded.memory.listMemories(topicKey, { limit: 10, touch: false });
  assert.equal(listed.memories[0]?.embeddingModel, 'old-model');
  assert.equal(listed.memories[0]?.embeddingVersion, 'old-version');
});

test('missing latest schema fields also require explicit migration', async () => {
  const { dbDir } = loadModules({ OLLAMA_EMBEDDING_VERSION: 'schema-v2' });
  const lancedb = require('@lancedb/lancedb');
  const db = await lancedb.connect(dbDir);
  const topicKey = 'missing-fields';
  const tableName = `topic_memory_${Buffer.from(topicKey, 'utf8').toString('hex')}`;
  await db.createTable(tableName, [{
    id: 'legacy-2',
    topicKey,
    content: 'How to invalidate the cache after configuration changes.',
    summary: 'Invalidate cache after configuration changes.',
    memoryType: 'Decision',
    importance: 8,
    tagsJson: '[]',
    tagsText: '',
    peopleJson: '[]',
    peopleText: '',
    status: 'active',
    confidence: 0.8,
    sourceConversation: '',
    source: 'test',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    lastAccess: '2026-01-01T00:00:00.000Z',
    accessCount: 0,
    decay: 0.01,
    version: 1,
    vector: [1, 0],
  }], { mode: 'create' });

  const loaded = loadModules({ dbDir, OLLAMA_EMBEDDING_VERSION: 'schema-v2' });
  await assert.rejects(
    loaded.memory.listMemories(topicKey, { limit: 10, touch: false }),
    /requires schema migration/i,
  );

  const migration = await loaded.memory.migrateTopicSchema(topicKey);
  assert.equal(migration.migrated, true);
  assert.equal(migration.reason, 'updated');

  const listed = await loaded.memory.listMemories(topicKey, { limit: 10, touch: false });
  assert.equal(listed.memories[0]?.embeddingModel, null);
  assert.equal(listed.memories[0]?.embeddingVersion, null);
});

test('fixed multilingual retrieval formatting supports cross-lingual vector retrieval when the model maps equivalent texts together', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { memory } = loadModules({ OLLAMA_EMBEDDING_VERSION: 'multi-v1' });
    const cache = await memory.storeMemory('project', {
      content: 'How to invalidate the cache after configuration changes.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });
    await memory.storeMemory('project', {
      content: 'How to rotate credentials after a user leaves the team.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['security'],
    });

    const result = await memory.searchMemories('project', '如何更新快取？', { mode: 'vector', limit: 5, touch: false });
    assert.equal(result.memories[0]?.id, cache.id);
  } finally {
    restoreFetch();
  }
});

test('cli exposes the reindex tool and command surface', () => {
  const env = {
    ...process.env,
    MEMORY_LANCEDB_URI: fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-cli-')),
    OLLAMA_EMBEDDING_MODEL: 'test-embed',
    OLLAMA_EMBEDDING_VERSION: 'cli-v1',
  };

  const tools = spawnSync(process.execPath, ['bin/cli-memory.js', 'tools', 'reindex-topic'], {
    cwd: repoRoot,
    env,
    encoding: 'utf-8',
  });
  assert.equal(tools.status, 0, tools.stderr);
  const toolsJson = JSON.parse(tools.stdout);
  assert.equal(toolsJson.tools[0]?.name, 'reindex-topic');

  const reindex = spawnSync(process.execPath, ['bin/cli-memory.js', 'reindex', '--topic', 'empty-topic', '--mode', 'stale'], {
    cwd: repoRoot,
    env,
    encoding: 'utf-8',
  });
  assert.equal(reindex.status, 0, reindex.stderr);
  const reindexJson = JSON.parse(reindex.stdout);
  assert.equal(reindexJson.mode, 'stale');
  assert.equal(reindexJson.reindexed, 0);
  assert.equal(reindexJson.activeEmbedding.embeddingVersion, 'cli-v1');
});
