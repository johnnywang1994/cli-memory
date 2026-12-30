const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createServer, formatHttpUrl, startServer, validateServeOptions } = require('../bin/lib/memory-server');

const repoRoot = path.join(__dirname, '..');

const record = {
  id: 'm1', topicKey: 'project', content: 'Ship the console', summary: 'Ship console',
  memoryType: 'Task', importance: 8, tier: 'long-term', tags: ['mvp'], people: [], status: 'active', confidence: 0.8,
  supersedes: [], supersededBy: [], validFrom: '2026-01-01T00:00:00.000Z', validTo: null,
  source: 'test', sourceConversation: null, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z', lastReviewedAt: null, lastAccess: '2026-01-02T00:00:00.000Z',
  accessCount: 2, version: 3, decay: 0.01,
  embeddingModel: 'nomic-embed-text', embeddingVersion: 'sha256:test',
};

function service(overrides = {}) {
  return {
    listTopics: async () => [{ topicKey: 'project', memoryCount: 1, updatedAt: record.updatedAt, lastMemoryAt: record.updatedAt }],
    listMemories: async () => ({
      topicKey: 'project',
      total: 1,
      limit: 50,
      offset: 0,
      vectorCompatibility: {
        activeEmbedding: { embeddingModel: 'nomic-embed-text', embeddingVersion: 'sha256:test' },
        compatibleCount: 1,
        incompatibleCount: 2,
        legacyCount: 3,
      },
      reindexHint: 'Run: cli-memory reindex --topic project --mode stale',
      memories: [record],
    }),
    searchMemories: async () => ({
      topicKey: 'project',
      query: 'ship',
      mode: 'hybrid',
      total: 1,
      vectorCompatibility: {
        activeEmbedding: { embeddingModel: 'nomic-embed-text', embeddingVersion: 'sha256:test' },
        compatibleCount: 1,
        incompatibleCount: 2,
        legacyCount: 3,
      },
      reindexHint: 'Run: cli-memory reindex --topic project --mode stale',
      memories: [record],
    }),
    getMemory: async (_topic, id) => id === record.id ? record : null,
    supersedeMemory: async () => ({ changed: true, superseded: { ...record, status: 'superseded', supersededBy: ['m2'], validTo: '2026-02-01T00:00:00.000Z' }, replacement: { ...record, id: 'm2', content: 'New', summary: 'New', supersedes: ['m1'], validFrom: '2026-02-01T00:00:00.000Z' } }),
    storeMemory: async () => record,
    updateMemory: async (_topic, id) => id === record.id ? record : null,
    deleteMemory: async (_topic, id) => id === record.id,
    deleteTopic: async (topic) => topic === 'project',
    migrateTopicSchema: async (topic) => ({ topicKey: topic, migrated: true, reason: 'rebuilt' }),
    reindexTopic: async (topic, input) => ({ topicKey: topic, mode: input?.mode ?? 'stale', total: 1, reindexed: 1, limit: 100, offset: 0, activeEmbedding: { embeddingModel: 'nomic-embed-text', embeddingVersion: 'sha256:test' } }),
    ...overrides,
  };
}

function docsService(overrides = {}) {
  return {
    listDocCollections: async () => [{ topicKey: 'project', chunkCount: 10, updatedAt: record.updatedAt }],
    listDocs: async (topic) => ({
      topicKey: topic,
      total: 10,
      sources: [{ source: '/notes.md', chunkCount: 10, updatedAt: record.updatedAt }],
    }),
    browseDocs: async (topic) => ({
      topicKey: topic,
      total: 10,
      sources: [{ source: '/notes.md', chunkCount: 10, updatedAt: record.updatedAt, chunkIndexes: [0], chunks: [{ id: 'c1', topicKey: topic, source: '/notes.md', chunkIndex: 0, text: 'cache invalidation', metadata: {}, distance: 0.5, hybridScore: 0.02, vectorRank: 1, ftsRank: 1 }], text: 'cache invalidation' }],
    }),
    searchDocs: async (topic, query, options) => ({
      topicKey: topic,
      query,
      total: 1,
      sourceTotal: 1,
      siblings: options?.siblings ?? 1,
      full: options?.full === true,
      chunks: [{ id: 'c1', topicKey: topic, source: '/notes.md', chunkIndex: 0, text: 'cache invalidation', metadata: {}, distance: 0.5, hybridScore: 0.02, vectorRank: 1, ftsRank: 1 }],
      sources: [{ source: '/notes.md', matchedChunkIndexes: [0], includedChunkIndexes: [0], totalChunks: 1, chunks: [{ id: 'c1', topicKey: topic, source: '/notes.md', chunkIndex: 0, text: 'cache invalidation', metadata: {}, distance: 0.5, hybridScore: 0.02, vectorRank: 1, ftsRank: 1 }], text: 'cache invalidation' }],
    }),
    indexDocs: async (topic, paths, options) => ({
      topicKey: topic,
      inputs: paths,
      filesScanned: 2,
      chunksStored: 10,
      unchanged: 0,
      skipped: [],
    }),
    deleteDocs: async (topic) => ({ topicKey: topic, deleted: topic === 'project' }),
    deleteDocSource: async (topic, source) => ({ topicKey: topic, source, deleted: topic === 'project' && source === '/notes.md' }),
    ...overrides,
  };
}

async function withServer(t, options) {
  const server = createServer({
    embeddingRuntime: async () => ({ backend: 'transformers', embeddingModel: 'onnx-community/embeddinggemma-300m-ONNX', embeddingVersion: 'v1', dimension: 768 }),
    embeddingStatus: () => ({ state: 'ready', backend: 'transformers', embeddingModel: 'onnx-community/embeddinggemma-300m-ONNX', phase: 'ready', message: 'Embedding runtime ready.', updatedAt: '2026-01-01T00:00:00.000Z', progress: 1 }),
    ...options,
  }).listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('management detail returns the complete DTO and API misses stay JSON', async (t) => {
  const base = await withServer(t, { service: service(), apiOnly: true });
  const detail = await fetch(`${base}/api/topics/project/memories/m1`);
  assert.equal(detail.status, 200);
  const body = await detail.json();
  for (const field of ['id', 'topic', 'content', 'summary', 'memoryType', 'importance', 'tier', 'tags', 'people', 'status', 'supersedes', 'supersededBy', 'confidence', 'source', 'sourceConversation', 'validFrom', 'validTo', 'createdAt', 'updatedAt', 'lastReviewedAt', 'lastAccess', 'accessCount', 'version', 'decay', 'embeddingModel', 'embeddingVersion']) {
    assert.ok(Object.hasOwn(body.data, field), field);
  }
  assert.ok(!Object.hasOwn(body.data, 'embeddingProfile'));
  const missing = await fetch(`${base}/api/unknown`);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get('content-type'), /json/);
});

test('search responses preserve vector compatibility metadata', async (t) => {
  const base = await withServer(t, { service: service(), apiOnly: true });
  const response = await fetch(`${base}/api/topics/project/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'ship' }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.data.vectorCompatibility, {
    activeEmbedding: { embeddingModel: 'nomic-embed-text', embeddingVersion: 'sha256:test' },
    compatibleCount: 1,
    incompatibleCount: 2,
    legacyCount: 3,
  });
  assert.equal(body.data.reindexHint, 'Run: cli-memory reindex --topic project --mode stale');
});

test('embedding endpoints expose runtime and status', async (t) => {
  const base = await withServer(t, { service: service(), apiOnly: true });
  const runtime = await fetch(`${base}/api/embedding`);
  assert.equal(runtime.status, 200);
  assert.equal((await runtime.json()).data.embeddingModel, 'onnx-community/embeddinggemma-300m-ONNX');

  const status = await fetch(`${base}/api/embedding/status`);
  assert.equal(status.status, 200);
  assert.equal((await status.json()).data.state, 'ready');
});

test('memory and document search forward the optional reranking flag', async (t) => {
  const memorySearch = service().searchMemories;
  const docSearch = docsService().searchDocs;
  const base = await withServer(t, {
    service: service({
      searchMemories: async (topic, query, options) => ({
        ...await memorySearch(topic, query, options), rerankApplied: options.rerank === true,
      }),
    }),
    docsService: docsService({
      searchDocs: async (topic, query, options) => ({
        ...await docSearch(topic, query, options), rerankApplied: options.rerank === true,
      }),
    }),
    apiOnly: true,
  });
  for (const route of ['topics', 'docs']) {
    const response = await fetch(`${base}/api/${route}/project/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'cache', rerank: true }),
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).data.rerankApplied, true);
  }
});

test('rerank tool validates inputs and returns ranked indices over REST', async (t) => {
  const reranker = require('../bin/lib/reranker');
  const tokenizer = Object.assign(
    (_texts, options) => ({ pairs: options.text_pair }),
    { encode: (text) => Array.from(String(text)).map(() => 1) },
  );
  const model = async (inputs) => ({
    logits: {
      data: Float32Array.from(inputs.pairs.map((_text, index) => [1, 10, 5][index] ?? -1)),
    },
  });
  reranker.resetRerankerStateForTests({ loadRuntime: async () => ({ tokenizer, model }) });
  try {
    const base = await withServer(t, { service: service(), apiOnly: true });
    const response = await fetch(`${base}/api/tools/rerank`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'cache policy', candidates: ['first', 'second', 'third'] }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).data, { indices: [1, 2, 0], applied: true });

    for (const payload of [
      { query: 'cache', candidates: Array.from({ length: 13 }, (_, index) => `candidate ${index}`) },
      { query: 'cache', candidates: ['valid', '  '] },
      { query: '', candidates: ['a', 'b'] },
    ]) {
      const invalid = await fetch(`${base}/api/tools/rerank`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(invalid.status, 400);
      assert.equal((await invalid.json()).success, false);
    }
  } finally {
    reranker.resetRerankerStateForTests();
  }
});

test('list responses preserve vector compatibility metadata', async (t) => {
  const base = await withServer(t, { service: service(), apiOnly: true });
  const response = await fetch(`${base}/api/topics/project/memories`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.data.vectorCompatibility, {
    activeEmbedding: { embeddingModel: 'nomic-embed-text', embeddingVersion: 'sha256:test' },
    compatibleCount: 1,
    incompatibleCount: 2,
    legacyCount: 3,
  });
  assert.equal(body.data.reindexHint, 'Run: cli-memory reindex --topic project --mode stale');
});

test('list and search endpoints forward tier filters', async (t) => {
  const calls = [];
  const base = await withServer(t, {
    service: service({
      listMemories: async (_topic, filter) => {
        calls.push({ kind: 'list', filter });
        return { topicKey: 'project', total: 1, limit: 50, offset: 0, memories: [record] };
      },
      searchMemories: async (_topic, _query, filter) => {
        calls.push({ kind: 'search', filter });
        return { topicKey: 'project', query: 'ship', mode: 'hybrid', total: 1, memories: [record] };
      },
    }),
    apiOnly: true,
  });

  const list = await fetch(`${base}/api/topics/project/memories?tiers=working`);
  assert.equal(list.status, 200);

  const search = await fetch(`${base}/api/topics/project/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'ship', tiers: ['long-term'] }),
  });
  assert.equal(search.status, 200);

  assert.deepEqual(calls, [
    { kind: 'list', filter: { limit: 50, offset: 0, touch: false, status: undefined, tiers: ['working'], createdAfter: undefined, createdBefore: undefined, updatedAfter: undefined, updatedBefore: undefined } },
    { kind: 'search', filter: { limit: 20, touch: false, status: undefined, tiers: ['long-term'], createdAfter: undefined, createdBefore: undefined, updatedAfter: undefined, updatedBefore: undefined } },
  ]);
});

test('list and search endpoints forward status filters', async (t) => {
  const calls = [];
  const base = await withServer(t, {
    service: service({
      listMemories: async (_topic, filter) => {
        calls.push({ kind: 'list', filter });
        return { topicKey: 'project', total: 1, limit: 50, offset: 0, memories: [record] };
      },
      searchMemories: async (_topic, _query, filter) => {
        calls.push({ kind: 'search', filter });
        return { topicKey: 'project', query: 'ship', mode: 'hybrid', total: 1, memories: [record] };
      },
    }),
    apiOnly: true,
  });

  await fetch(`${base}/api/topics/project/memories?status=active,superseded`);
  await fetch(`${base}/api/topics/project/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'ship', status: ['active', 'superseded'] }),
  });

  assert.deepEqual(calls, [
    { kind: 'list', filter: { limit: 50, offset: 0, touch: false, status: ['active', 'superseded'], tiers: undefined, createdAfter: undefined, createdBefore: undefined, updatedAfter: undefined, updatedBefore: undefined } },
    { kind: 'search', filter: { limit: 20, touch: false, status: ['active', 'superseded'], tiers: undefined, createdAfter: undefined, createdBefore: undefined, updatedAfter: undefined, updatedBefore: undefined } },
  ]);
});

test('maintenance endpoints expose migrate-schema and reindex actions', async (t) => {
  const base = await withServer(t, { service: service(), apiOnly: true });
  const migrate = await fetch(`${base}/api/topics/project/migrate-schema`, { method: 'POST' });
  assert.equal(migrate.status, 200);
  assert.deepEqual((await migrate.json()).data, { topicKey: 'project', migrated: true, reason: 'rebuilt' });

  const reindex = await fetch(`${base}/api/topics/project/reindex`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'stale' }),
  });
  assert.equal(reindex.status, 200);
  assert.equal((await reindex.json()).data.mode, 'stale');
});

test('does not grant cross-origin access', async (t) => {
  const base = await withServer(t, { service: service(), apiOnly: true });
  const response = await fetch(`${base}/api/topics`, { headers: { Origin: 'https://attacker.example' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('access-control-allow-origin'), null);
});

test('rejects malformed memory fields before calling the service', async (t) => {
  let calls = 0;
  const base = await withServer(t, { service: service({ storeMemory: async () => { calls += 1; return record; } }), apiOnly: true });
  const invalidBodies = [
    { content: 'x', summary: 4 },
    { content: 'x', memoryType: 'Unknown' },
    { content: 'x', importance: '8' },
    { content: 'x', confidence: 2 },
    { content: 'x', tags: 'tag' },
    { content: 'x', people: [3] },
    { content: 'x', source: [] },
    { content: 'x', supersededBy: ['m2'] },
    { content: 'x', validFrom: '2026-01-01T00:00:00.000Z' },
    { content: 'x', lastReviewedAt: '2026-01-01T00:00:00.000Z' },
    { content: ['not', 'text'] },
  ];
  for (const body of invalidBodies) {
    const response = await fetch(`${base}/api/topics/project/memories`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal((await response.json()).error.code, 'INVALID_INPUT');
  }
  assert.equal(calls, 0);
});

test('rejects malformed search and override fields as INVALID_INPUT', async (t) => {
  const base = await withServer(t, { service: service(), apiOnly: true });
  for (const body of [{ query: [] }, { query: 'x', limit: 2.5 }]) {
    const response = await fetch(`${base}/api/topics/project/search`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_INPUT');
  }
  const override = await fetch(`${base}/api/topics/project/memories`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'x', allowLowImportance: 'yes' }),
  });
  assert.equal(override.status, 400);
});

test('supersede lifecycle domain errors map to 409 instead of 500', async (t) => {
  const invalidSupersede = Object.assign(new Error('status superseded is reserved for supersede-memory'), {
    code: 'invalid_supersede',
    details: { reason: 'status superseded is reserved for supersede-memory' },
  });
  const base = await withServer(t, {
    service: service({
      storeMemory: async () => { throw invalidSupersede; },
      deleteMemory: async () => { throw invalidSupersede; },
    }),
    apiOnly: true,
  });

  const create = await fetch(`${base}/api/topics/project/memories`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: 'x', status: 'superseded' }),
  });
  assert.equal(create.status, 409);
  assert.equal((await create.json()).error.code, 'invalid_supersede');

  const remove = await fetch(`${base}/api/topics/project/memories/m1`, { method: 'DELETE' });
  assert.equal(remove.status, 409);
  assert.equal((await remove.json()).error.code, 'invalid_supersede');
});

test('upsert and batch only pass an explicit low-importance override', async (t) => {
  const calls = [];
  const base = await withServer(t, { service: service({ storeMemory: async (_topic, _input, options) => { calls.push(options); return record; } }), apiOnly: true });
  await fetch(`${base}/api/memory/upsert`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ table: 'project', text: 'one', metadata: { importance: 6 } }) });
  await fetch(`${base}/api/memory/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ table: 'project', allowLowImportance: true, items: [{ text: 'two', metadata: { importance: 6 } }] }) });
  assert.deepEqual(calls, [{ allowLowImportance: false }, { allowLowImportance: true }]);
});

test('topic deletion requires the exact topic and missing deletes are 404', async (t) => {
  const base = await withServer(t, { service: service(), apiOnly: true });
  assert.equal((await fetch(`${base}/api/topics/project?confirm=true`, { method: 'DELETE' })).status, 400);
  assert.equal((await fetch(`${base}/api/topics/missing?confirm=missing`, { method: 'DELETE' })).status, 404);
});

test('docs endpoints expose collections, sources, search, index and delete', async (t) => {
  const base = await withServer(t, { service: service(), docsService: docsService(), apiOnly: true });

  const collections = await fetch(`${base}/api/docs/collections`);
  assert.equal(collections.status, 200);
  assert.deepEqual((await collections.json()).data, [{ topicKey: 'project', chunkCount: 10, updatedAt: record.updatedAt }]);

  const sources = await fetch(`${base}/api/docs/project/sources`);
  assert.equal(sources.status, 200);
  assert.equal((await sources.json()).data.total, 10);

  const browse = await fetch(`${base}/api/docs/project/browse`);
  assert.equal(browse.status, 200);
  assert.equal((await browse.json()).data.sources[0].source, '/notes.md');

  const search = await fetch(`${base}/api/docs/project/search`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'cache', limit: 5, siblings: 2, full: true }),
  });
  assert.equal(search.status, 200);
  const searchBody = await search.json();
  assert.equal(searchBody.data.total, 1);
  assert.equal(searchBody.data.sourceTotal, 1);
  assert.equal(searchBody.data.siblings, 2);
  assert.equal(searchBody.data.full, true);
  assert.equal(searchBody.data.chunks[0].source, '/notes.md');
  assert.equal(searchBody.data.sources[0].source, '/notes.md');

  const index = await fetch(`${base}/api/docs/project/index`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: ['/docs'], replace: true }),
  });
  assert.equal(index.status, 200);
  const indexBody = await index.json();
  assert.equal(indexBody.data.chunksStored, 10);
  assert.deepEqual(indexBody.data.inputs, ['/docs']);

  const missingConfirm = await fetch(`${base}/api/docs/project?confirm=nope`, { method: 'DELETE' });
  assert.equal(missingConfirm.status, 400);

  const deleted = await fetch(`${base}/api/docs/project?confirm=project`, { method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.deepEqual((await deleted.json()).data, { topicKey: 'project', deleted: true });

  const deletedSource = await fetch(`${base}/api/docs/project/source`, {
    method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: '/notes.md' }),
  });
  assert.equal(deletedSource.status, 200);
  assert.deepEqual((await deletedSource.json()).data, { topicKey: 'project', source: '/notes.md', deleted: true });
});

test('docs endpoints validate inputs before calling the service', async (t) => {
  let indexCalls = 0;
  let searchCalls = 0;
  const base = await withServer(t, {
    service: service(),
    docsService: docsService({
      indexDocs: async () => { indexCalls += 1; return { topicKey: 'p', inputs: [], filesScanned: 0, chunksStored: 0, unchanged: 0, skipped: [] }; },
      searchDocs: async () => { searchCalls += 1; return { topicKey: 'p', query: 'q', total: 0, sourceTotal: 0, siblings: 1, full: false, chunks: [], sources: [] }; },
    }),
    apiOnly: true,
  });

  const indexEmpty = await fetch(`${base}/api/docs/project/index`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: [] }),
  });
  assert.equal(indexEmpty.status, 400);
  assert.equal((await indexEmpty.json()).error.code, 'INVALID_INPUT');

  const indexBadPaths = await fetch(`${base}/api/docs/project/index`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths: ['/a', 3], replace: 'yes' }),
  });
  assert.equal(indexBadPaths.status, 400);

  const searchBadQuery = await fetch(`${base}/api/docs/project/search`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '' }),
  });
  assert.equal(searchBadQuery.status, 400);

  const searchBadLimit = await fetch(`${base}/api/docs/project/search`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'x', limit: 500 }),
  });
  assert.equal(searchBadLimit.status, 400);

  const searchBadSiblings = await fetch(`${base}/api/docs/project/search`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'x', siblings: 99 }),
  });
  assert.equal(searchBadSiblings.status, 400);

  const searchBadFull = await fetch(`${base}/api/docs/project/search`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: 'x', full: 'yes' }),
  });
  assert.equal(searchBadFull.status, 400);

  assert.equal(indexCalls, 0);
  assert.equal(searchCalls, 0);
});

test('SPA fallback serves non-API paths', async (t) => {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cli-memory-web-'));
  t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
  await fs.promises.writeFile(path.join(root, 'index.html'), '<main>memory console</main>');
  const base = await withServer(t, { service: service(), webRoot: root });
  assert.match(await (await fetch(`${base}/anything`)).text(), /memory console/);
  assert.equal((await fetch(`${base}/api/anything`)).status, 404);
});

test('serve options reject conflicts and invalid ports before startup', () => {
  assert.throws(() => validateServeOptions({ port: 0 }), /port/);
  assert.throws(() => validateServeOptions({ dev: true, apiOnly: true }), /cannot/);
  assert.throws(() => validateServeOptions({ uiPort: 5000 }), /requires --dev/);
  assert.throws(() => validateServeOptions({ dev: true, port: 5000, uiPort: 5000 }), /different/);
});

test('HTTP URL formatting brackets IPv6 without changing ordinary hosts', () => {
  assert.equal(formatHttpUrl('::1', 3456, '/api'), 'http://[::1]:3456/api');
  assert.equal(formatHttpUrl('127.0.0.1', 3456), 'http://127.0.0.1:3456');
});

test('daemon helper resolves an explicit daemon URL when the health endpoint is reachable', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-home-'));
  const originalHome = process.env.HOME;
  const env = {
    ...process.env,
    HOME: home,
    MEMORY_LANCEDB_URI: fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-cli-daemon-')),
      MEMORY_DOCS_LANCEDB_URI: fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-cli-daemon-docs-')),
      EMBEDDING_BACKEND: 'transformers',
      EMBEDDING_MODEL: 'onnx-community/embeddinggemma-300m-ONNX',
      EMBEDDING_CACHE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-cli-daemon-cache-')),
      EMBEDDING_INACTIVITY_TIMEOUT_MS: '300000',
      CLI_MEMORY_DAEMON_URL: '',
  };
  process.env.HOME = home;
  process.env.MEMORY_LANCEDB_URI = env.MEMORY_LANCEDB_URI;
  process.env.MEMORY_DOCS_LANCEDB_URI = env.MEMORY_DOCS_LANCEDB_URI;
  process.env.EMBEDDING_BACKEND = env.EMBEDDING_BACKEND;
  process.env.EMBEDDING_MODEL = env.EMBEDDING_MODEL;
  process.env.EMBEDDING_CACHE_DIR = env.EMBEDDING_CACHE_DIR;
  process.env.EMBEDDING_INACTIVITY_TIMEOUT_MS = env.EMBEDDING_INACTIVITY_TIMEOUT_MS;
  try {
    const daemonServer = http.createServer((req, res) => {
      if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === 'POST' && req.url === '/api/tools/list-topics') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ success: true, data: { topics: [{ topicKey: 'project', memoryCount: 1, updatedAt: record.updatedAt, lastMemoryAt: record.updatedAt }] } }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: { message: 'not found' } }));
    });
    await new Promise((resolve, reject) => { daemonServer.listen(0, '127.0.0.1', resolve); daemonServer.once('error', reject); });
    t.after(() => new Promise((resolve) => daemonServer.close(resolve)));
    const port = daemonServer.address().port;
    const { writeDaemonMetadata, getRuntimeConfigFingerprint, clearDaemonMetadata } = require('../bin/lib/daemon');
    t.after(() => clearDaemonMetadata());

    await writeDaemonMetadata({
      pid: process.pid,
      apiUrl: `http://127.0.0.1:${port}/api`,
      uiUrl: null,
      configFingerprint: getRuntimeConfigFingerprint(),
      startedAt: '2026-01-01T00:00:00.000Z',
    });
    process.env.CLI_MEMORY_DAEMON_URL = `http://127.0.0.1:${port}/api`;
    const daemon = await require('../bin/lib/daemon').getUsableDaemonMetadata();
    assert.equal(daemon?.apiUrl, `http://127.0.0.1:${port}/api`);
  } finally {
    delete process.env.CLI_MEMORY_DAEMON_URL;
    process.env.HOME = originalHome;
  }
});

test('server close keeps daemon metadata until the listener is actually closed', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-close-home-'));
  const originalHome = process.env.HOME;
  process.env.HOME = home;
  const { readDaemonMetadata, clearDaemonMetadata } = require('../bin/lib/daemon');
  t.after(async () => {
    await clearDaemonMetadata();
    process.env.HOME = originalHome;
  });

  const reserved = http.createServer();
  await new Promise((resolve, reject) => { reserved.listen(0, '127.0.0.1', resolve); reserved.once('error', reject); });
  const port = reserved.address().port;
  await new Promise((resolve) => reserved.close(resolve));

  const started = await startServer({ apiOnly: true, host: '127.0.0.1', port });
  const originalClose = started.apiServer.close.bind(started.apiServer);
  started.apiServer.close = (callback) => {
    setTimeout(() => originalClose(callback), 50);
    return started.apiServer;
  };

  assert.ok(await readDaemonMetadata());
  const closing = started.close();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(await readDaemonMetadata());
  await closing;
  assert.equal(await readDaemonMetadata(), null);
});
