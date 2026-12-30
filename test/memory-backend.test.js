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
  if (env.disableOllama) {
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.OLLAMA_EMBEDDING_MODEL;
    delete process.env.OLLAMA_EMBEDDING_VERSION;
  } else {
    process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
    process.env.OLLAMA_EMBEDDING_MODEL = env.OLLAMA_EMBEDDING_MODEL ?? 'test-embed';
    if (env.OLLAMA_EMBEDDING_VERSION === undefined) {
      delete process.env.OLLAMA_EMBEDDING_VERSION;
    } else {
      process.env.OLLAMA_EMBEDDING_VERSION = env.OLLAMA_EMBEDDING_VERSION;
    }
  }
  if (env.EMBEDDING_BACKEND === undefined) delete process.env.EMBEDDING_BACKEND;
  else process.env.EMBEDDING_BACKEND = env.EMBEDDING_BACKEND;
  if (env.EMBEDDING_MODEL === undefined) delete process.env.EMBEDDING_MODEL;
  else process.env.EMBEDDING_MODEL = env.EMBEDDING_MODEL;
  if (env.EMBEDDING_MODEL_REVISION === undefined) delete process.env.EMBEDDING_MODEL_REVISION;
  else process.env.EMBEDDING_MODEL_REVISION = env.EMBEDDING_MODEL_REVISION;
  if (env.EMBEDDING_INACTIVITY_TIMEOUT_MS === undefined) delete process.env.EMBEDDING_INACTIVITY_TIMEOUT_MS;
  else process.env.EMBEDDING_INACTIVITY_TIMEOUT_MS = String(env.EMBEDDING_INACTIVITY_TIMEOUT_MS);
  return {
    dbDir,
    config: require('../bin/lib/memory-backend/config'),
    embedding: require('../bin/lib/memory-backend/embedding'),
    provider: require('../bin/lib/memory-backend/provider'),
    db: require('../bin/lib/memory-backend/db'),
    memory: require('../bin/lib/memory'),
    toolRegistry: require('../bin/lib/tool-registry'),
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

/** Build an injectable @huggingface/transformers module whose load attempts
 * and disposals are observable, for testing the provider's model lifecycle. */
function buildTransformersMock() {
  const calls = { tokenizerLoads: 0, modelLoads: 0, tokenizerDisposes: 0, modelDisposes: 0 };
  const makeTokenizer = () => {
    calls.tokenizerLoads += 1;
    return async (texts) => ({ texts });
  };
  const makeModel = () => {
    calls.modelLoads += 1;
    return async (inputs) => ({
      sentence_embedding: {
        dims: [inputs.texts.length, 3],
        data: Float32Array.from(inputs.texts.flatMap((_text, index) => [index + 1, 2, 3])),
      },
    });
  };
  return {
    calls,
    install({ failLoads = 0 } = {}) {
      let failuresRemaining = failLoads;
      const previous = global.__cliMemoryTransformersModule;
      global.__cliMemoryTransformersModule = {
        env: {},
        AutoTokenizer: {
          from_pretrained: async () => {
            if (failuresRemaining > 0) {
              // Tokenizer loads first; fail that and leave model untouched.
              failuresRemaining -= 1;
              throw new Error('download failed');
            }
            const tokenizer = makeTokenizer();
            tokenizer.dispose = async () => { calls.tokenizerDisposes += 1; };
            return tokenizer;
          },
        },
        AutoModel: {
          from_pretrained: async () => {
            const model = makeModel();
            model.dispose = async () => { calls.modelDisposes += 1; };
            return model;
          },
        },
      };
      return { previous, restore: () => { global.__cliMemoryTransformersModule = previous; } };
    },
  };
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
    assert.equal(dto.lastReviewedAt, null);
    assert.ok(!Object.hasOwn(dto, 'embeddingProfile'));
    assert.ok(!Object.hasOwn(dto.metadata, 'embeddingProfile'));

    const exported = await memory.exportTopic('project');
    assert.equal(exported.formatVersion, 2);
    assert.equal(exported.memories[0].embeddingVersion, 'override-v1');
    assert.equal(exported.memories[0].lastReviewedAt, null);
    assert.ok(!Object.hasOwn(exported.memories[0], 'embeddingProfile'));
  } finally {
    restoreFetch();
  }
});

test('lower-importance memories are stored as working tier instead of being rejected', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory } = loadModules();
    const working = await memory.storeMemory('project', {
      content: 'Temporary investigation note for this week.',
      memoryType: 'Task',
      importance: 6,
    });
    const durable = await memory.storeMemory('project', {
      content: 'The team decided to keep the cache invalidation step.',
      memoryType: 'Decision',
      importance: 8,
    });

    assert.equal(working.tier, 'working');
    assert.equal(durable.tier, 'long-term');
  } finally {
    restoreFetch();
  }
});

test('list and search can filter logical working and long-term tiers', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { memory } = loadModules();
    await memory.storeMemory('project', {
      content: 'Temporary cache debugging note.',
      memoryType: 'Task',
      importance: 6,
      tags: ['cache'],
    });
    await memory.storeMemory('project', {
      content: 'Permanent cache invalidation decision.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });

    const listedWorking = await memory.listMemories('project', { tiers: ['working'], limit: 10, touch: false });
    const listedLongTerm = await memory.listMemories('project', { tiers: ['long-term'], limit: 10, touch: false });
    const searchedWorking = await memory.searchMemories('project', 'cache', { tiers: ['working'], limit: 10, touch: false, mode: 'hybrid' });
    const searchedLongTerm = await memory.searchMemories('project', 'cache', { tiers: ['long-term'], limit: 10, touch: false, mode: 'hybrid' });

    assert.deepEqual(listedWorking.memories.map((item) => item.tier), ['working']);
    assert.deepEqual(listedLongTerm.memories.map((item) => item.tier), ['long-term']);
    assert.deepEqual(searchedWorking.memories.map((item) => item.tier), ['working']);
    assert.deepEqual(searchedLongTerm.memories.map((item) => item.tier), ['long-term']);
  } finally {
    restoreFetch();
  }
});

test('retrieve-context prefers long-term anchors and only supplements with working memories when needed', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { memory } = loadModules();
    await memory.storeMemory('project', {
      content: 'Temporary cache debugging note.',
      memoryType: 'Task',
      importance: 6,
      tags: ['cache'],
    });
    await memory.storeMemory('project', {
      content: 'Permanent cache invalidation decision.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });

    const longTermOnly = await memory.retrieveContext('project', 'cache', { anchorLimit: 1, touch: false });
    const supplemented = await memory.retrieveContext('project', 'cache', { anchorLimit: 3, touch: false });
    const workingOnly = await memory.retrieveContext('project', 'cache', { anchorLimit: 3, tiers: ['working'], touch: false });

    assert.deepEqual(longTermOnly.anchors.map((item) => item.tier), ['long-term']);
    assert.deepEqual(supplemented.anchors.map((item) => item.tier), ['long-term', 'working']);
    assert.deepEqual(workingOnly.anchors.map((item) => item.tier), ['working']);
  } finally {
    restoreFetch();
  }
});

test('retrieve-context reranks anchors once and reports rerankApplied', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { memory } = loadModules();
    const reranker = require('../bin/lib/reranker');
    await memory.storeMemory('project', {
      content: 'Ordinary cache policy for requests.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });
    await memory.storeMemory('project', {
      content: 'Preferred cache policy for requests.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });
    const calls = { modelCalls: 0 };
    const tokenizer = Object.assign(
      (_texts, options) => ({ pairs: options.text_pair }),
      { encode: (text) => Array.from(String(text)).map(() => 1) },
    );
    const model = async (inputs) => {
      calls.modelCalls += 1;
      return {
        logits: {
          data: Float32Array.from(inputs.pairs.map((text) => text.includes('Preferred') ? 2 : 0)),
        },
      };
    };
    reranker.resetRerankerStateForTests({ loadRuntime: async () => ({ tokenizer, model }) });
    try {
      const result = await memory.retrieveContext('project', 'cache', {
        anchorLimit: 2,
        followupLimit: 1,
        touch: false,
        rerank: true,
      });
      assert.equal(result.rerankApplied, true);
      assert.match(result.anchors[0].content, /Preferred cache policy/);
      assert.equal(calls.modelCalls, 1);
    } finally {
      reranker.resetRerankerStateForTests();
    }
  } finally {
    restoreFetch();
  }
});

test('search-memories reranks hybrid results and reports rerankApplied', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { memory } = loadModules();
    const reranker = require('../bin/lib/reranker');
    await memory.storeMemory('project', { content: 'Alpha cache invalidation rule.', memoryType: 'Decision', importance: 8 });
    await memory.storeMemory('project', { content: 'Beta cache invalidation rule.', memoryType: 'Decision', importance: 8 });
    const initial = await memory.searchMemories('project', 'cache invalidation', { limit: 2, touch: false });
    assert.equal(initial.memories.length, 2);
    const calls = { modelCalls: 0 };
    const tokenizer = Object.assign(
      (_texts, options) => ({ pairs: options.text_pair }),
      { encode: (text) => Array.from(String(text)).map(() => 1) },
    );
    const model = async (inputs) => {
      calls.modelCalls += 1;
      return {
        logits: {
          data: Float32Array.from(inputs.pairs.map((_text, index) => index === 1 ? 10 : index === 0 ? 1 : -1)),
        },
      };
    };
    reranker.resetRerankerStateForTests({ loadRuntime: async () => ({ tokenizer, model }) });
    try {
      const reranked = await memory.searchMemories('project', 'cache invalidation', { limit: 2, touch: false, rerank: true });
      assert.equal(reranked.rerankApplied, true);
      assert.deepEqual(reranked.memories.map((item) => item.id), [initial.memories[1].id, initial.memories[0].id]);
      assert.equal(calls.modelCalls, 1);
    } finally {
      reranker.resetRerankerStateForTests();
    }
  } finally {
    restoreFetch();
  }
});

test('review surfaces stale candidates without touching usage signals', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory, db } = loadModules();
    const old = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
      confidence: 0.6,
      accessCount: 1,
    });
    const fresh = await memory.storeMemory('project', {
      content: 'The user prefers small CLI dependencies.',
      memoryType: 'Preference',
      importance: 8,
      accessCount: 0,
    });
    const recentlyReviewed = await memory.storeMemory('project', {
      content: 'The user prefers TypeScript for internal tools.',
      memoryType: 'Preference',
      importance: 8,
      accessCount: 0,
    });
    await memory.storeMemory('other-topic', {
      content: 'Other topic memory should not appear.',
      memoryType: 'Fact',
      importance: 9,
    });

    const table = await db.getReadyTopicTable('project');
    await table.update({
      where: `id = '${old.id}'`,
      values: {
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastAccess: '2026-01-15T00:00:00.000Z',
      },
    });
    await table.update({
      where: `id = '${recentlyReviewed.id}'`,
      values: {
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastReviewedAt: new Date().toISOString(),
        lastAccess: '2026-01-20T00:00:00.000Z',
      },
    });

    const before = await memory.listMemories('project', { limit: 10, touch: false, status: ['active'] });
    const review = await memory.reviewMemories('project', { limit: 5 });
    const after = await memory.listMemories('project', { limit: 10, touch: false, status: ['active'] });

    assert.equal(review.topicKey, 'project');
    assert.deepEqual(review.items.map((item) => item.id), [old.id, fresh.id]);
    assert.deepEqual(review.items[0].review.reasons.sort(), ['high_importance_low_usage', 'low_confidence', 'never_reviewed', 'old'].sort());
    assert.deepEqual(review.items[1].review.reasons, ['never_reviewed']);
    assert.equal(review.items[0].lastAccess, before.memories.find((item) => item.id === old.id).lastAccess);
    assert.equal(review.items[0].accessCount, before.memories.find((item) => item.id === old.id).accessCount);
    assert.equal(review.remainingCandidates, 0);
    assert.equal(after.memories.find((item) => item.id === old.id).accessCount, before.memories.find((item) => item.id === old.id).accessCount);
    assert.equal(after.memories.find((item) => item.id === old.id).lastAccess, before.memories.find((item) => item.id === old.id).lastAccess);
    assert.ok(!review.items.some((item) => item.id === recentlyReviewed.id));
  } finally {
    restoreFetch();
  }
});

test('mark reviewed updates only lastReviewedAt and suppresses the next normal review', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory, db } = loadModules();
    const stored = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
      accessCount: 1,
    });
    const table = await db.getReadyTopicTable('project');
    await table.update({
      where: `id = '${stored.id}'`,
      values: {
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        lastAccess: '2026-01-08T00:00:00.000Z',
      },
    });

    const before = await memory.getMemory('project', stored.id, false);
    const reviewBefore = await memory.reviewMemories('project', { limit: 5 });
    const marked = await memory.markMemoryReviewed('project', stored.id);
    const after = await memory.getMemory('project', stored.id, false);
    const reviewAfter = await memory.reviewMemories('project', { limit: 5 });

    assert.deepEqual(reviewBefore.items.map((item) => item.id), [stored.id]);
    assert.equal(marked.id, stored.id);
    assert.equal(marked.reviewed, true);
    assert.ok(marked.lastReviewedAt);
    assert.equal(after.content, before.content);
    assert.equal(after.updatedAt, before.updatedAt);
    assert.equal(after.lastAccess, before.lastAccess);
    assert.equal(after.accessCount, before.accessCount);
    assert.equal(after.lastReviewedAt, marked.lastReviewedAt);
    assert.equal(reviewAfter.items.length, 0);
  } finally {
    restoreFetch();
  }
});

test('reviewed merge and supersede outputs stamp the surviving active memory', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory } = loadModules();
    const mergeTarget = await memory.storeMemory('project', {
      content: 'The user prefers Go for CLI applications.',
      memoryType: 'Preference',
      importance: 8,
    });
    const mergeSource = await memory.storeMemory('project', {
      content: 'Go is preferred for standalone CLI tooling.',
      memoryType: 'Preference',
      importance: 8,
    });
    const merged = await memory.mergeMemory('project', mergeTarget.id, mergeSource.id);
    assert.ok(merged.lastReviewedAt);

    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });
    const superseded = await memory.supersedeMemory('project', oldMemory.id, {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });
    assert.equal(superseded.superseded.lastReviewedAt, null);
    assert.ok(superseded.replacement.lastReviewedAt);
  } finally {
    restoreFetch();
  }
});

test('supersede with new content preserves old memory history and default search returns only the active replacement', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { memory } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
      tags: ['cli'],
    });

    const result = await memory.supersedeMemory('project', oldMemory.id, {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    assert.equal(result.changed, true);
    assert.equal(result.superseded.id, oldMemory.id);
    assert.equal(result.superseded.status, 'superseded');
    assert.equal(result.superseded.content, oldMemory.content);
    assert.deepEqual(result.superseded.supersededBy, [result.replacement.id]);
    assert.equal(result.superseded.validTo, result.replacement.validFrom);
    assert.equal(result.replacement.status, 'active');
    assert.deepEqual(result.replacement.supersedes, [oldMemory.id]);
    assert.ok(result.replacement.lastReviewedAt);
    assert.equal(result.superseded.lastReviewedAt, null);

    const normalSearch = await memory.searchMemories('project', 'preferred CLI tools', { touch: false });
    const historicalSearch = await memory.searchMemories('project', 'preferred CLI tools', { touch: false, status: ['active', 'superseded'] });

    assert.deepEqual(normalSearch.memories.map((item) => item.id), [result.replacement.id]);
    assert.deepEqual(historicalSearch.memories.map((item) => item.id).sort(), [oldMemory.id, result.replacement.id].sort());
  } finally {
    restoreFetch();
  }
});

test('supersede can link an existing active replacement without regenerating embeddings and is idempotent', async () => {
  let embedCalls = 0;
  const restoreFetch = withFetchStub(async (_url, options) => {
    embedCalls += 1;
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });
    const replacement = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    const callsBeforeLink = embedCalls;
    const linked = await memory.supersedeMemory('project', oldMemory.id, { newId: replacement.id });
    assert.equal(embedCalls, callsBeforeLink);
    assert.equal(linked.changed, true);
    assert.deepEqual(linked.superseded.supersededBy, [replacement.id]);
    assert.deepEqual(linked.replacement.supersedes, [oldMemory.id]);

    const retried = await memory.supersedeMemory('project', oldMemory.id, { newId: replacement.id });
    assert.equal(retried.changed, false);
    assert.equal(retried.reason, 'relationship_already_exists');
    assert.equal(embedCalls, callsBeforeLink);
  } finally {
    restoreFetch();
  }
});

test('supersede can repair a partial existing relationship on retry with newId', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory, db } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });
    const replacement = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    const table = await db.getReadyTopicTable('project');
    await table.update({
      where: `id = '${replacement.id}'`,
      values: { supersedesJson: JSON.stringify([oldMemory.id]) },
    });

    const repaired = await memory.supersedeMemory('project', oldMemory.id, { newId: replacement.id });
    assert.equal(repaired.changed, true);
    assert.deepEqual(repaired.superseded.supersededBy, [replacement.id]);
    assert.deepEqual(repaired.replacement.supersedes, [oldMemory.id]);
  } finally {
    restoreFetch();
  }
});

test('supersede rejects self-supersede and branching from an already superseded memory', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });
    const replacement = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    await assert.rejects(
      () => memory.supersedeMemory('project', oldMemory.id, { newId: oldMemory.id }),
      (error) => error && error.code === 'invalid_supersede'
    );

    await memory.supersedeMemory('project', oldMemory.id, { newId: replacement.id });
    await assert.rejects(
      () => memory.supersedeMemory('project', oldMemory.id, { content: 'The user prefers Rust for standalone CLI tools.', memoryType: 'Preference', importance: 9 }),
      (error) => error && error.code === 'memory_already_superseded'
    );
  } finally {
    restoreFetch();
  }
});

test('supersede rejects cross-topic existing replacements and metadata overrides with newId', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });
    const otherTopicReplacement = await memory.storeMemory('personal', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    await assert.rejects(
      () => memory.supersedeMemory('project', oldMemory.id, { newId: otherTopicReplacement.id }),
      (error) => error && error.code === 'invalid_supersede'
    );

    const sameTopicReplacement = await memory.storeMemory('project', {
      content: 'The user prefers Rust for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });
    await assert.rejects(
      () => memory.supersedeMemory('project', oldMemory.id, { newId: sameTopicReplacement.id, importance: 7 }),
      (error) => error && error.code === 'invalid_supersede'
    );

    await assert.rejects(
      () => memory.supersedeMemory('project', oldMemory.id, { content: 'The user prefers Zig for standalone CLI tools.', memoryType: 'Preference', importance: 9, validFrom: '2000-01-01T00:00:00.000Z' }),
      (error) => error && error.code === 'invalid_supersede'
    );
    const projectMemories = await memory.listMemories('project', { touch: false, status: ['active', 'superseded'] });
    assert.equal(projectMemories.total, 2);
  } finally {
    restoreFetch();
  }
});

test('supersede rejects chronologically invalid replacements before inserting a new memory', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
      validFrom: '2099-01-01T00:00:00.000Z',
    }, { allowLifecycleMutation: true });

    await assert.rejects(
      () => memory.supersedeMemory('project', oldMemory.id, { content: 'The user prefers Go for standalone CLI tools.', memoryType: 'Preference', importance: 9 }),
      (error) => error && error.code === 'invalid_supersede'
    );

    const projectMemories = await memory.listMemories('project', { touch: false, status: ['active', 'superseded'] });
    assert.equal(projectMemories.total, 1);
    assert.equal(projectMemories.memories[0].id, oldMemory.id);
  } finally {
    restoreFetch();
  }
});

test('merge rejects memories that participate in supersede history', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });
    const replacement = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });
    const duplicate = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    await memory.supersedeMemory('project', oldMemory.id, { newId: replacement.id });
    await assert.rejects(
      () => memory.mergeMemory('project', replacement.id, duplicate.id),
      /participate in supersede history/i,
    );
    await assert.rejects(
      () => memory.mergeMemory('project', duplicate.id, replacement.id, { status: 'superseded' }),
      (error) => error && error.code === 'invalid_supersede'
    );
  } finally {
    restoreFetch();
  }
});

test('generic store, update, and delete reject supersede lifecycle mutations', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory } = loadModules();
    await assert.rejects(
      () => memory.storeMemory('project', {
        content: 'Invalid lifecycle injection',
        memoryType: 'Fact',
        importance: 8,
        supersededBy: ['fake-id'],
      }),
      /Lifecycle fields are reserved/i,
    );
    await assert.rejects(
      () => memory.storeMemory('project', {
        content: 'Paused memory',
        memoryType: 'Fact',
        importance: 8,
        status: 'paused',
      }),
      /status must be one of: active, completed/i,
    );

    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });
    const replacement = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    await assert.rejects(
      () => memory.updateMemory('project', oldMemory.id, { supersededBy: [replacement.id] }),
      /Lifecycle fields are reserved/i,
    );
    await assert.rejects(
      () => memory.updateMemory('project', oldMemory.id, { supersededBy: [] }),
      /Lifecycle fields are reserved/i,
    );

    const result = await memory.supersedeMemory('project', oldMemory.id, { newId: replacement.id });
    await assert.rejects(
      () => memory.updateMemory('project', result.superseded.id, { status: 'active' }),
      /participate in supersede history/i,
    );
    await assert.rejects(
      () => memory.deleteMemory('project', result.superseded.id),
      /participate in supersede history/i,
    );
    await assert.rejects(
      () => memory.deleteMemory('project', result.replacement.id),
      /participate in supersede history/i,
    );
  } finally {
    restoreFetch();
  }
});

test('supersede rolls back a newly created replacement when the old-memory update fails', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory, db } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });

    const table = await db.getReadyTopicTable('project');
    const prototype = Object.getPrototypeOf(table);
    const originalUpdate = prototype.update;
    prototype.update = async function updateWithFailure(...args) {
      const where = args[0]?.where;
      if (typeof where === 'string' && where.includes(oldMemory.id)) {
        throw new Error('simulated old-memory update failure');
      }
      return originalUpdate.apply(this, args);
    };

    try {
      await assert.rejects(
        () => memory.supersedeMemory('project', oldMemory.id, { content: 'The user prefers Go for standalone CLI tools.', memoryType: 'Preference', importance: 9 }),
        /simulated old-memory update failure/
      );
    } finally {
      prototype.update = originalUpdate;
    }

    const memories = await memory.listMemories('project', { touch: false, status: ['active', 'superseded'] });
    assert.equal(memories.total, 1);
    assert.equal(memories.memories[0].id, oldMemory.id);
    assert.equal(memories.memories[0].status, 'active');
  } finally {
    restoreFetch();
  }
});

test('supersede rolls back an existing replacement lifecycle when the old-memory update fails', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory, db } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });
    const replacement = await memory.storeMemory('project', {
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    const table = await db.getReadyTopicTable('project');
    const prototype = Object.getPrototypeOf(table);
    const originalUpdate = prototype.update;
    let updateCalls = 0;
    prototype.update = async function updateWithFailure(...args) {
      updateCalls += 1;
      const where = args[0]?.where;
      if (updateCalls >= 2 && typeof where === 'string' && where.includes(oldMemory.id)) {
        throw new Error('simulated existing-replacement old-memory update failure');
      }
      return originalUpdate.apply(this, args);
    };

    try {
      await assert.rejects(
        () => memory.supersedeMemory('project', oldMemory.id, { newId: replacement.id }),
        /simulated existing-replacement old-memory update failure/
      );
    } finally {
      prototype.update = originalUpdate;
    }

    const memories = await memory.listMemories('project', { touch: false, status: ['active', 'superseded'] });
    const repairedOld = memories.memories.find((item) => item.id === oldMemory.id);
    const repairedReplacement = memories.memories.find((item) => item.id === replacement.id);
    assert.equal(repairedOld.status, 'active');
    assert.deepEqual(repairedOld.supersededBy, []);
    assert.equal(repairedReplacement.status, 'active');
    assert.deepEqual(repairedReplacement.supersedes, []);
  } finally {
    restoreFetch();
  }
});

test('supersede-memory tool matches the shared lifecycle implementation', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
    const { memory, toolRegistry } = loadModules();
    const oldMemory = await memory.storeMemory('project', {
      content: 'The user prefers Node.js for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 8,
    });

    const result = await toolRegistry.invokeTool('supersede-memory', {
      topicKey: 'project',
      oldId: oldMemory.id,
      content: 'The user prefers Go for standalone CLI tools.',
      memoryType: 'Preference',
      importance: 9,
    });

    assert.equal(result.changed, true);
    assert.equal(result.superseded.status, 'superseded');
    assert.equal(result.replacement.status, 'active');
  } finally {
    restoreFetch();
  }
});

test('schema migration initializes supersede lifecycle defaults without rewriting embeddings', async () => {
  const restoreFetch = withFetchStub(async () => {
    throw new Error('migration should not regenerate embeddings');
  });
  try {
    const loaded = loadModules();
    const tableName = `${loaded.config.TABLE_PREFIX}${Buffer.from('legacy-topic', 'utf8').toString('hex')}`;
    const db = await loaded.db.getDb();
    await db.createTable(tableName, [{
      id: 'legacy-1',
      topicKey: 'legacy-topic',
      content: 'Legacy memory content',
      createdAt: '2026-01-10T10:00:00.000Z',
      updatedAt: '2026-01-10T10:00:00.000Z',
      tagsJson: '[]',
      vector: [1, 2],
    }], { mode: 'create' });

    const result = await loaded.memory.migrateTopicSchema('legacy-topic');
    assert.equal(result.migrated, true);

    const migrated = await loaded.memory.getMemory('legacy-topic', 'legacy-1', false);
    assert.equal(migrated.status, 'active');
    assert.deepEqual(migrated.supersedes, []);
    assert.deepEqual(migrated.supersededBy, []);
    assert.equal(migrated.validFrom, '2026-01-10T10:00:00.000Z');
    assert.equal(migrated.validTo, null);
    assert.equal(migrated.lastReviewedAt, null);
    const reviewed = await loaded.memory.markMemoryReviewed('legacy-topic', 'legacy-1');
    assert.equal(reviewed.reviewed, true);
    const table = await loaded.db.getReadyTopicTable('legacy-topic');
    const vectors = await table.query().select(['vector']).limit(1).toArray();
    assert.deepEqual(Array.from(vectors[0].vector), [1, 2]);
  } finally {
    restoreFetch();
  }
});

test('schema migration rebuilds broken null-typed review fields so reviewed writes succeed', async () => {
  const restoreFetch = withFetchStub(async () => {
    throw new Error('migration should not regenerate embeddings');
  });
  try {
    const loaded = loadModules();
    const tableName = `${loaded.config.TABLE_PREFIX}${Buffer.from('broken-review-topic', 'utf8').toString('hex')}`;
    const db = await loaded.db.getDb();
    await db.createTable(tableName, [{
      id: 'broken-1',
      topicKey: 'broken-review-topic',
      content: 'Legacy reviewable memory',
      summary: 'Legacy reviewable memory',
      memoryType: 'Fact',
      importance: 8,
      tagsJson: '[]',
      tagsText: '',
      peopleJson: '[]',
      peopleText: '',
      status: 'active',
      supersedesJson: '[]',
      supersededByJson: '[]',
      confidence: 0.8,
      source: '',
      validFrom: '2026-01-10T10:00:00.000Z',
      validTo: '',
      createdAt: '2026-01-10T10:00:00.000Z',
      updatedAt: '2026-01-10T10:00:00.000Z',
      lastAccess: '2026-01-10T10:00:00.000Z',
      accessCount: 0,
      decay: 0.01,
      version: 1,
      searchableText: 'Legacy reviewable memory',
      embeddingModel: '',
      embeddingVersion: '',
      vector: [1, 2],
    }], { mode: 'create' });
    const table = await db.openTable(tableName);
    await table.addColumns([
      { name: 'sourceConversation', valueSql: 'NULL' },
      { name: 'lastReviewedAt', valueSql: 'NULL' },
    ]);

    const result = await loaded.memory.migrateTopicSchema('broken-review-topic');
    assert.equal(result.migrated, true);
    assert.equal(result.reason, 'rebuilt');

    const reviewed = await loaded.memory.markMemoryReviewed('broken-review-topic', 'broken-1');
    assert.equal(reviewed.reviewed, true);
    assert.ok(reviewed.lastReviewedAt);
  } finally {
    restoreFetch();
  }
});

test('default embedding backend uses local transformers with embeddinggemma prompts and auto versioning', async () => {
  const originalModule = global.__cliMemoryTransformersModule;
  global.__cliMemoryTransformersModule = {
    env: {},
    AutoTokenizer: {
      from_pretrained: async () => async (texts) => ({ texts }),
    },
    AutoModel: {
      from_pretrained: async () => async (inputs) => ({
        sentence_embedding: {
          dims: [inputs.texts.length, 3],
          data: Float32Array.from(inputs.texts.flatMap((_text, index) => [index + 1, 2, 3])),
        },
      }),
    },
  };
  const restoreFetch = withFetchStub(async (url) => {
    if (url === 'https://huggingface.co/api/models/onnx-community/embeddinggemma-300m-ONNX') {
      return { ok: true, json: { sha: 'hf-commit-sha' } };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  try {
    const loaded = loadModules({ disableOllama: true });
    assert.equal(loaded.config.EMBEDDING_BACKEND, 'transformers');
    assert.equal(loaded.config.EMBEDDING_MODEL, 'onnx-community/embeddinggemma-300m-ONNX');
    assert.equal(loaded.embedding.buildQueryEmbeddingText('hello'), 'task: search result | query: hello');
    assert.equal(
      loaded.embedding.buildDocChunkEmbeddingText({ text: 'world', title: 'Doc title' }),
      'title: Doc title | text: world',
    );
    const active = await loaded.embedding.getActiveEmbeddingTuple();
    assert.equal(active.embeddingModel, 'onnx-community/embeddinggemma-300m-ONNX');
    assert.match(active.embeddingVersion, /^[a-f0-9]{64}$/);
    assert.equal(await loaded.embedding.getActiveEmbeddingDimension(), 3);
  } finally {
    restoreFetch();
    global.__cliMemoryTransformersModule = originalModule;
  }
});

test('transformers provider dedups concurrent model loads in one process', async () => {
  const mock = buildTransformersMock();
  const installed = mock.install();
  const restoreFetch = withFetchStub(async () => ({ ok: true, json: { sha: 'hf-commit-sha' } }));
  try {
    const { provider } = loadModules({ disableOllama: true });
    const p = await provider.getEmbeddingProvider();
    // Fire several entry points at once; the model must load exactly once.
    const results = await Promise.all([
      p.embed('alpha'),
      p.embed('beta'),
      p.getActiveEmbeddingInfo(),
      p.getActiveEmbeddingDimension(),
    ]);
    assert.ok(results[3] === 3);
    assert.equal(mock.calls.tokenizerLoads, 1);
    assert.equal(mock.calls.modelLoads, 1);
  } finally {
    installed.restore();
    restoreFetch();
    global.__cliMemoryTransformersModule = undefined;
  }
});

test('transformers provider retries after a transient load failure', async () => {
  const mock = buildTransformersMock();
  const installed = mock.install({ failLoads: 1 });
  const restoreFetch = withFetchStub(async () => ({ ok: true, json: { sha: 'hf-commit-sha' } }));
  try {
    const { provider } = loadModules({ disableOllama: true });
    const p = await provider.getEmbeddingProvider();
    await assert.rejects(() => p.embed('boom'));
    // Second call must retry (load resolved) rather than reusing a cached rejection.
    const vector = await p.embed('retry');
    assert.equal(vector.length, 3);
    assert.equal(mock.calls.modelLoads, 1);
  } finally {
    installed.restore();
    restoreFetch();
    global.__cliMemoryTransformersModule = undefined;
  }
});

test('transformers provider disposes the runtime after inactivity and reloads', async () => {
  const mock = buildTransformersMock();
  const installed = mock.install();
  const restoreFetch = withFetchStub(async () => ({ ok: true, json: { sha: 'hf-commit-sha' } }));
  try {
    const { provider } = loadModules({ disableOllama: true, EMBEDDING_INACTIVITY_TIMEOUT_MS: 50 });
    const p = await provider.getEmbeddingProvider();
    await p.embed('warm');
    assert.equal(mock.calls.modelLoads, 1);
    // Let the idle timer fire and dispose the runtime.
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(mock.calls.modelDisposes, 1);
    assert.equal(mock.calls.tokenizerDisposes, 1);
    // Next call triggers a fresh load.
    await p.embed('again');
    assert.equal(mock.calls.modelLoads, 2);
  } finally {
    installed.restore();
    restoreFetch();
    global.__cliMemoryTransformersModule = undefined;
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
      storedVectorDimension: 2,
      activeVectorDimension: 2,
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
      storedVectorDimension: 2,
      activeVectorDimension: 2,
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

    const superseded = await source.memory.supersedeMemory('source', stored.id, {
      content: 'How to invalidate the cache after configuration changes in the new service layout.',
      memoryType: 'Decision',
      importance: 8,
    });
    const chainExport = await source.memory.exportTopic('source');
    await target.memory.importTopic(chainExport, { topicKey: 'imported-chain', regenerateIds: true });

    const [modernImported] = (await target.memory.listMemories('imported-modern', { limit: 10, touch: false })).memories;
    const [legacyImported] = (await target.memory.listMemories('imported-legacy', { limit: 10, touch: false })).memories;
    for (const imported of [modernImported, legacyImported]) {
      assert.equal(imported.embeddingModel, 'test-embed');
      assert.equal(imported.embeddingVersion, 'target-v2');
      assert.ok(!Object.hasOwn(imported, 'embeddingProfile'));
    }

    const importedChain = (await target.memory.listMemories('imported-chain', { limit: 10, touch: false, status: ['active', 'superseded'] })).memories;
    const importedOld = importedChain.find((item) => item.status === 'superseded');
    const importedNew = importedChain.find((item) => item.status === 'active' && item.supersedes.length > 0);
    assert.ok(importedOld);
    assert.ok(importedNew);
    assert.deepEqual(importedOld.supersededBy, [importedNew.id]);
    assert.deepEqual(importedNew.supersedes, [importedOld.id]);
    assert.notEqual(importedOld.id, superseded.superseded.id);
    assert.notEqual(importedNew.id, superseded.replacement.id);

    await target.memory.storeMemory('imported-partial', {
      content: superseded.replacement.content,
      summary: superseded.replacement.summary,
      memoryType: superseded.replacement.memoryType,
      importance: superseded.replacement.importance,
      tags: superseded.replacement.tags,
      people: superseded.replacement.people,
    });
    await target.memory.importTopic(chainExport, { topicKey: 'imported-partial', mode: 'merge' });
    const importedPartial = (await target.memory.listMemories('imported-partial', { limit: 10, touch: false, status: ['active', 'superseded'] })).memories;
    const partialOld = importedPartial.find((item) => item.status === 'superseded');
    const partialExistingReplacement = importedPartial.find((item) => item.status === 'active' && item.content === superseded.replacement.content);
    assert.ok(partialOld);
    assert.ok(partialExistingReplacement);
    assert.deepEqual(partialOld.supersededBy, [partialExistingReplacement.id]);
    assert.deepEqual(partialExistingReplacement.supersedes, [partialOld.id]);

    await target.memory.storeMemory('imported-completed', {
      content: 'Completed task already present',
      memoryType: 'Task',
      importance: 8,
      status: 'completed',
    });
    const completedDuplicate = {
      topicKey: 'imported-completed',
      memories: [{
        ...modernImported,
        id: 'completed-1',
        content: 'Completed task already present',
        summary: 'Completed task already present',
        memoryType: 'Task',
        status: 'completed',
        supersedes: [],
        supersededBy: [],
      }],
    };
    const completedImport = await target.memory.importTopic(completedDuplicate, { topicKey: 'imported-completed', mode: 'merge' });
    assert.equal(completedImport.storedCount, 0);
    assert.equal(completedImport.skippedCount, 1);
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

test('memory topics detect vector dimension drift, fall back to FTS for hybrid search, and rebuild on reindex', async () => {
  let currentDim = 2;
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    if (String(body.model) === 'bge-m3') {
      return { ok: true, json: { embeddings: [Array.from({ length: currentDim }, (_, index) => (index === 0 ? 1 : 0))] } };
    }
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const env = { OLLAMA_EMBEDDING_MODEL: 'bge-m3', OLLAMA_EMBEDDING_VERSION: 'stable-bge-version' };
    const first = loadModules(env);
    const stored = await first.memory.storeMemory('project', {
      content: 'How to invalidate the cache after configuration changes.',
      memoryType: 'Decision',
      importance: 8,
      tags: ['cache'],
    });
    const firstTable = await first.db.getReadyTopicTable('project');
    assert.equal(await first.db.getTopicVectorDimension(firstTable), 2);

    currentDim = 3;
    const second = loadModules({ ...env, dbDir: first.dbDir });
    const listed = await second.memory.listMemories('project', { limit: 10, touch: false });
    assert.deepEqual(listed.vectorCompatibility, {
      activeEmbedding: { embeddingModel: 'bge-m3', embeddingVersion: 'stable-bge-version' },
      compatibleCount: 0,
      incompatibleCount: 1,
      legacyCount: 0,
      storedVectorDimension: 2,
      activeVectorDimension: 3,
    });

    const hybrid = await second.memory.searchMemories('project', 'invalidate the cache', { mode: 'hybrid', limit: 10, touch: false });
    assert.equal(hybrid.vectorCandidates, 0);
    assert.ok(hybrid.ftsCandidates >= 1);
    assert.equal(hybrid.memories[0]?.id, stored.id);

    await assert.rejects(
      second.memory.storeMemory('project', {
        content: 'Another cache note.',
        memoryType: 'Decision',
        importance: 8,
      }),
      /uses vector dim 2 but active model emits 3/i,
    );

    const rebuilt = await second.memory.reindexTopic('project', { mode: 'stale', limit: 10, offset: 0 });
    assert.equal(rebuilt.reindexed, 1);

    const rebuiltTable = await second.db.getReadyTopicTable('project');
    assert.equal(await second.db.getTopicVectorDimension(rebuiltTable), 3);

    const after = await second.memory.searchMemories('project', 'invalidate the cache', { mode: 'hybrid', limit: 10, touch: false });
    assert.ok(after.vectorCandidates >= 1);
    assert.equal(after.memories[0]?.id, stored.id);
  } finally {
    restoreFetch();
  }
});

test('legacy schema requires explicit migration instead of mutating on read', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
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
  } finally {
    restoreFetch();
  }
});

test('missing latest schema fields also require explicit migration', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [[String(body.input).length, 1]] } };
  });
  try {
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
  } finally {
    restoreFetch();
  }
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

test('cli exposes the review, reindex, and supersede tool surfaces', () => {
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

  const reviewTool = spawnSync(process.execPath, ['bin/cli-memory.js', 'tools', 'review-memories'], {
    cwd: repoRoot,
    env,
    encoding: 'utf-8',
  });
  assert.equal(reviewTool.status, 0, reviewTool.stderr);
  assert.equal(JSON.parse(reviewTool.stdout).tools[0]?.name, 'review-memories');

  const reviewedTool = spawnSync(process.execPath, ['bin/cli-memory.js', 'tools', 'mark-memory-reviewed'], {
    cwd: repoRoot,
    env,
    encoding: 'utf-8',
  });
  assert.equal(reviewedTool.status, 0, reviewedTool.stderr);
  assert.equal(JSON.parse(reviewedTool.stdout).tools[0]?.name, 'mark-memory-reviewed');

  const supersedeTool = spawnSync(process.execPath, ['bin/cli-memory.js', 'tools', 'supersede-memory'], {
    cwd: repoRoot,
    env,
    encoding: 'utf-8',
  });
  assert.equal(supersedeTool.status, 0, supersedeTool.stderr);
  assert.equal(JSON.parse(supersedeTool.stdout).tools[0]?.name, 'supersede-memory');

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

  const review = spawnSync(process.execPath, ['bin/cli-memory.js', 'review', '--topic', 'empty-topic', '--mode', 'stale'], {
    cwd: repoRoot,
    env,
    encoding: 'utf-8',
  });
  assert.equal(review.status, 0, review.stderr);
  const reviewJson = JSON.parse(review.stdout);
  assert.equal(reviewJson.mode, 'stale');
  assert.equal(reviewJson.returned, 0);
  assert.deepEqual(reviewJson.items, []);
});
