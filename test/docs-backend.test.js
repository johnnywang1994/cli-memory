const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const repoRoot = path.join(__dirname, '..');
const binLibRoot = path.join(repoRoot, 'bin', 'lib');
const fixturesDir = path.join(__dirname, 'fixtures');

function clearBackendModules() {
  for (const key of Object.keys(require.cache)) {
    if (key.startsWith(binLibRoot)) {
      delete require.cache[key];
    }
  }
}

function loadDocsModules(env = {}) {
  clearBackendModules();
  const docsDbDir = env.docsDbDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-'));
  process.env.MEMORY_DOCS_LANCEDB_URI = docsDbDir;
  process.env.MEMORY_DOCS_CHUNK_SIZE = '40';
  process.env.MEMORY_DOCS_CHUNK_OVERLAP = '0';
  process.env.OLLAMA_BASE_URL = 'http://127.0.0.1:11434';
  process.env.OLLAMA_EMBEDDING_MODEL = 'test-embed';
  process.env.OLLAMA_EMBEDDING_VERSION = env.OLLAMA_EMBEDDING_VERSION ?? 'doc-v1';
  return {
    docsDbDir,
    docs: require('../bin/lib/docs'),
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
  if (text.includes('invalidate the cache') || text.includes('cache invalidation') || text.includes('快取')) {
    return [1, 0];
  }
  if (text.includes('token expires') || text.includes('token 過期')) {
    return [0.75, 0.25];
  }
  return [0, 1];
}

function writeFixtureFile(directory, name, content) {
  const filePath = path.join(directory, name);
  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
}

test('indexes txt/md/html/csv/docx into a collection with provenance and searchable chunks', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs, docsDbDir } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-src-'));
    writeFixtureFile(dir, 'notes.txt', 'How to invalidate the cache after configuration changes for the API service.');
    writeFixtureFile(dir, 'readme.md', '# Setup\n\nInstall the CLI and configure the token cache.');
    writeFixtureFile(dir, 'page.html', '<html><head><title>Ops Runbook</title></head><body><p>Token <b>expiry</b> handling for refresh flows.</p></body></html>');
    writeFixtureFile(dir, 'data.csv', 'feature,description\ncache,How to invalidate the cache\nrecovery,How to handle token expiry\n');
    fs.copyFileSync(path.join(fixturesDir, 'sample.docx'), path.join(dir, 'sample.docx'));

    const result = await docs.indexDocs('project', [dir]);
    assert.equal(result.chunksStored, result.filesScanned > 0 ? result.chunksStored : 0);
    assert.ok(result.chunksStored >= 5, `expected at least 5 chunks, got ${result.chunksStored}`);
    assert.deepEqual(result.skipped, []);

    const listed = await docs.listDocs('project');
    assert.equal(listed.total, result.chunksStored);
    assert.ok(listed.sources.length >= 5);
    const sourceNames = listed.sources.map((item) => item.source);
    for (const expected of ['notes.txt', 'readme.md', 'page.html', 'data.csv', 'sample.docx']) {
      assert.ok(sourceNames.some((source) => source.endsWith(expected)), `missing source ${expected}`);
    }

    const searched = await docs.searchDocs('project', 'invalidate the cache', { limit: 10 });
    assert.ok(searched.total > 0);
    assert.ok(searched.chunks.some((chunk) => chunk.text.toLowerCase().includes('invalidate the cache')));

    const csvChunk = searched.chunks.find((chunk) => chunk.text.includes('How to invalidate the cache'));
    assert.ok(csvChunk, 'csv row should be searchable without chunk splitting');
  } finally {
    restoreFetch();
  }
});

test('doc collections are isolated by topicKey', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-isolate-'));
    writeFixtureFile(dir, 'a.txt', 'Cache invalidation steps for the API service.');

    await docs.indexDocs('alpha', [dir]);
    const empty = await docs.searchDocs('beta', 'cache', { limit: 10 });
    assert.equal(empty.total, 0);
    assert.deepEqual(empty.chunks, []);

    const alpha = await docs.searchDocs('alpha', 'cache', { limit: 10 });
    assert.ok(alpha.total > 0);
  } finally {
    restoreFetch();
  }
});

test('re-indexing unchanged sources is deduplicated by content hash and replace forces re-embedding', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-dedupe-'));
    const filePath = writeFixtureFile(dir, 'notes.txt', 'How to invalidate the cache after configuration changes.');

    const first = await docs.indexDocs('project', [dir]);
    assert.ok(first.chunksStored > 0);

    const second = await docs.indexDocs('project', [dir]);
    assert.equal(second.chunksStored, 0);
    assert.equal(second.unchanged, 1);

    fs.writeFileSync(filePath, 'How to invalidate the cache after configuration changes. Updated content.', 'utf-8');
    const third = await docs.indexDocs('project', [dir]);
    assert.ok(third.chunksStored > 0);
    assert.equal(third.unchanged, 0);

    const forced = await docs.indexDocs('project', [dir], { replace: true });
    assert.ok(forced.chunksStored > 0);
    assert.equal(forced.unchanged, 0);
  } finally {
    restoreFetch();
  }
});

test('unsupported and legacy office formats produce conversion hints instead of failing', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-skip-'));
    writeFixtureFile(dir, 'legacy.doc', 'binary junk');
    writeFixtureFile(dir, 'sheet.xlsx', 'not really xlsx');
    writeFixtureFile(dir, 'binary.bin', '\u0000\u0001');

    const result = await docs.indexDocs('project', [dir]);
    assert.equal(result.chunksStored, 0);
    const reasons = result.skipped.map((item) => item.reason);
    assert.ok(reasons.some((reason) => reason.includes('libreoffice')), `expected .doc hint, got ${JSON.stringify(reasons)}`);
    assert.ok(reasons.some((reason) => reason.includes('CSV')), `expected .xlsx hint, got ${JSON.stringify(reasons)}`);
    assert.ok(reasons.some((reason) => reason.includes('unsupported')), `expected unknown hint, got ${JSON.stringify(reasons)}`);
  } finally {
    restoreFetch();
  }
});

test('overlapping input paths do not duplicate chunks', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-overlap-'));
    writeFixtureFile(dir, 'notes.txt', 'How to invalidate the cache after configuration changes.');

    const single = await docs.indexDocs('project', [dir]);
    const overlapped = await docs.indexDocs('project', [dir, path.join(dir, 'notes.txt')]);
    assert.equal(overlapped.chunksStored, 0, 'overlapping paths should not re-store chunks');
    assert.equal(overlapped.unchanged, 1, 'overlapping paths should dedupe to one source');

    const searched = await docs.searchDocs('project', 'invalidate the cache', { limit: 10 });
    const perChunk = searched.chunks.filter((chunk) => chunk.text.includes('invalidate the cache'));
    assert.ok(perChunk.length <= 1, `expected no duplicated chunks, got ${perChunk.length}`);
  } finally {
    restoreFetch();
  }
});

test('embedding model change forces re-embedding of unchanged sources', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-model-'));
    writeFixtureFile(dir, 'notes.txt', 'How to invalidate the cache after configuration changes.');

    const first = await docs.indexDocs('project', [dir]);
    assert.ok(first.chunksStored > 0);

    const reloaded = loadDocsModules({ OLLAMA_EMBEDDING_VERSION: 'doc-v2' });
    const afterModelChange = await reloaded.docs.indexDocs('project', [dir]);
    assert.ok(afterModelChange.chunksStored > 0, 'model change should re-embed');
    assert.equal(afterModelChange.unchanged, 0, 'model change should not count as unchanged');

    const searched = await docs.searchDocs('project', 'invalidate the cache', { limit: 10 });
    const perChunk = searched.chunks.filter((chunk) => chunk.text.includes('invalidate the cache'));
    assert.ok(perChunk.length <= 1, 're-embed should replace old chunks, not duplicate them');
  } finally {
    restoreFetch();
  }
});

test('source filter applies before the result limit', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-source-'));
    writeFixtureFile(dir, 'routes.txt', 'How to invalidate the cache after configuration changes for the routes API service.');
    writeFixtureFile(dir, 'auth.txt', 'How to invalidate the cache after configuration changes for the auth API service.');

    await docs.indexDocs('project', [dir]);
    const filtered = await docs.searchDocs('project', 'invalidate the cache', { limit: 1, source: 'routes' });
    assert.ok(filtered.total > 0, 'source filter should return matching chunks even at limit 1');
    for (const chunk of filtered.chunks) {
      assert.ok(chunk.source.endsWith('routes.txt'), `expected only routes.txt chunks, got ${chunk.source}`);
    }
  } finally {
    restoreFetch();
  }
});

test('nested directories, empty directories and symlinks are handled', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-nested-'));
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'empty'));
    writeFixtureFile(path.join(dir, 'sub'), 'deep.txt', 'How to invalidate the cache after configuration changes.');
    fs.symlinkSync(path.join(dir, 'sub', 'deep.txt'), path.join(dir, 'link.txt'));

    const result = await docs.indexDocs('project', [dir]);
    assert.ok(result.chunksStored > 0, 'nested file and symlink target should be indexed');

    const listed = await docs.listDocs('project');
    assert.equal(listed.sources.length, 2);
    assert.ok(listed.sources.some((s) => s.source.endsWith('deep.txt')));
    assert.ok(listed.sources.some((s) => s.source.endsWith('link.txt')));
  } finally {
    restoreFetch();
  }
});

test('negative or zero limit is clamped and does not throw', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-clamp-'));
    writeFixtureFile(dir, 'notes.txt', 'How to invalidate the cache after configuration changes.');

    await docs.indexDocs('project', [dir]);
    const clamped = await docs.searchDocs('project', 'cache', { limit: -5 });
    assert.ok(clamped.total > 0, 'negative limit should clamp to a positive value');
  } finally {
    restoreFetch();
  }
});

test('replace:true purges stale sources no longer on disk', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-stale-'));
    writeFixtureFile(dir, 'keep.txt', 'How to invalidate the cache after configuration changes.');
    writeFixtureFile(dir, 'drop.txt', 'Token expiry handling for refresh flows.');

    await docs.indexDocs('project', [dir]);
    fs.unlinkSync(path.join(dir, 'drop.txt'));

    await docs.indexDocs('project', [dir], { replace: true });
    const listed = await docs.listDocs('project');
    assert.equal(listed.sources.length, 1, 'stale source should be purged on replace');
    assert.ok(listed.sources[0].source.endsWith('keep.txt'));
  } finally {
    restoreFetch();
  }
});

test('deleteDocs removes the whole collection', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-delete-'));
    writeFixtureFile(dir, 'a.txt', 'Cache invalidation steps.');

    await docs.indexDocs('project', [dir]);
    const before = await docs.searchDocs('project', 'cache', { limit: 10 });
    assert.ok(before.total > 0);

    const deleted = await docs.deleteDocs('project');
    assert.equal(deleted.deleted, true);

    const after = await docs.searchDocs('project', 'cache', { limit: 10 });
    assert.equal(after.total, 0);
  } finally {
    restoreFetch();
  }
});

test('docx loader extracts text from a real docx fixture', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const result = await docs.indexDocs('office', [path.join(fixturesDir, 'sample.docx')]);
    assert.ok(result.chunksStored > 0, 'docx fixture should produce chunks');

    const searched = await docs.searchDocs('office', 'quarterly planning', { limit: 10 });
    assert.ok(searched.chunks.some((chunk) => chunk.text.toLowerCase().includes('quarterly planning')));
  } finally {
    restoreFetch();
  }
});

test('cli exposes doc tools and empty-collection commands return clean JSON', () => {
  const env = {
    ...process.env,
    MEMORY_DOCS_LANCEDB_URI: fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-cli-')),
    OLLAMA_EMBEDDING_MODEL: 'test-embed',
    OLLAMA_EMBEDDING_VERSION: 'cli-v1',
  };

  const tools = spawnSync(process.execPath, ['bin/cli-memory.js', 'tools', 'search-docs'], { cwd: repoRoot, env, encoding: 'utf-8' });
  assert.equal(tools.status, 0, tools.stderr);
  assert.equal(JSON.parse(tools.stdout).tools[0]?.name, 'search-docs');

  const indexTool = spawnSync(process.execPath, ['bin/cli-memory.js', 'tools', 'index-docs'], { cwd: repoRoot, env, encoding: 'utf-8' });
  assert.equal(JSON.parse(indexTool.stdout).tools[0]?.name, 'index-docs');

  const listTool = spawnSync(process.execPath, ['bin/cli-memory.js', 'tools', 'list-docs'], { cwd: repoRoot, env, encoding: 'utf-8' });
  assert.equal(JSON.parse(listTool.stdout).tools[0]?.name, 'list-docs');

  const deleteTool = spawnSync(process.execPath, ['bin/cli-memory.js', 'tools', 'delete-docs'], { cwd: repoRoot, env, encoding: 'utf-8' });
  assert.equal(JSON.parse(deleteTool.stdout).tools[0]?.name, 'delete-docs');

  const search = spawnSync(process.execPath, ['bin/cli-memory.js', 'doc', 'search', 'anything', '--topic', 'empty'], { cwd: repoRoot, env, encoding: 'utf-8' });
  assert.equal(search.status, 0, search.stderr);
  const searchJson = JSON.parse(search.stdout);
  assert.equal(searchJson.ok, true);
  assert.equal(searchJson.total, 0);

  const list = spawnSync(process.execPath, ['bin/cli-memory.js', 'doc', 'list', '--topic', 'empty'], { cwd: repoRoot, env, encoding: 'utf-8' });
  assert.equal(list.status, 0, list.stderr);
  assert.equal(JSON.parse(list.stdout).total, 0);

  const collections = spawnSync(process.execPath, ['bin/cli-memory.js', 'doc', 'collections'], { cwd: repoRoot, env, encoding: 'utf-8' });
  assert.equal(collections.status, 0, collections.stderr);
  assert.ok(Array.isArray(JSON.parse(collections.stdout).collections));

  const del = spawnSync(process.execPath, ['bin/cli-memory.js', 'doc', 'delete', 'empty'], { cwd: repoRoot, env, encoding: 'utf-8' });
  assert.equal(del.status, 0, del.stderr);
  assert.equal(JSON.parse(del.stdout).deleted, false);
});