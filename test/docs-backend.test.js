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
  process.env.OLLAMA_EMBEDDING_MODEL = env.OLLAMA_EMBEDDING_MODEL ?? 'test-embed';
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
      headers: { get(name) { return result.headers?.[String(name).toLowerCase()] ?? null; } },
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

test('search-docs reranks chunks and reports rerankApplied', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-rerank-'));
    writeFixtureFile(dir, 'a.txt', 'cache invalidation alpha');
    writeFixtureFile(dir, 'b.txt', 'cache invalidation beta');
    await docs.indexDocs('project', [dir]);
    const initial = await docs.searchDocs('project', 'cache invalidation', { limit: 2 });
    assert.equal(initial.chunks.length, 2);
    const reranker = require('../bin/lib/reranker');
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
      const reranked = await docs.searchDocs('project', 'cache invalidation', { limit: 2, rerank: true });
      assert.equal(reranked.rerankApplied, true);
      assert.deepEqual(reranked.chunks.map((chunk) => chunk.id), [initial.chunks[1].id, initial.chunks[0].id]);
      assert.equal(calls.modelCalls, 1);
    } finally {
      reranker.resetRerankerStateForTests();
    }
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

test('search assembles matched chunks by source with sibling context by default', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-assemble-'));
    writeFixtureFile(
      dir,
      'guide.txt',
      'alpha setup intro paragraph\n\ncache invalidation target paragraph\n\nomega rollout closing paragraph\n\nappendix unrelated trailing paragraph',
    );

    await docs.indexDocs('project', [dir]);
    const searched = await docs.searchDocs('project', 'target paragraph', { limit: 1 });
    assert.equal(searched.total, 1);
    assert.equal(searched.sourceTotal, 1);
    assert.equal(searched.siblings, 1);
    assert.equal(searched.full, false);
    assert.equal(searched.sources.length, 1);
    assert.ok(searched.sources[0].matchedChunkIndexes.length >= 1);
    const matchedIndex = searched.sources[0].matchedChunkIndexes[0];
    assert.ok(searched.sources[0].includedChunkIndexes.includes(matchedIndex));
    assert.ok(searched.sources[0].includedChunkIndexes.every((index) => Math.abs(index - matchedIndex) <= 1));
    assert.match(searched.sources[0].text, /target paragraph/i);
    assert.doesNotMatch(searched.sources[0].text, /appendix unrelated trailing paragraph/i);
  } finally {
    restoreFetch();
  }
});

test('search full expands matched sources to the complete indexed file', async () => {
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-full-'));
    writeFixtureFile(
      dir,
      'guide.txt',
      'alpha setup intro paragraph\n\ncache invalidation target paragraph\n\nomega rollout closing paragraph\n\nappendix unrelated trailing paragraph',
    );

    await docs.indexDocs('project', [dir]);
    const searched = await docs.searchDocs('project', 'target paragraph', { limit: 1, full: true });
    assert.equal(searched.sourceTotal, 1);
    assert.equal(searched.full, true);
    assert.deepEqual(searched.sources[0].includedChunkIndexes, [0, 1, 2, 3]);
    assert.match(searched.sources[0].text, /appendix unrelated trailing paragraph/i);
    assert.equal(searched.sources[0].totalChunks, 4);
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

test('indexes a static HTML URL without launching a browser and preserves URL provenance', async () => {
  const url = 'https://example.test/guide';
  const restoreFetch = withFetchStub(async (requestUrl, options) => {
    if (requestUrl === url) {
      return {
        ok: true,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        text: '<html><head><title>Cache Guide</title></head><body><main>How to invalidate the cache safely after every configuration deployment in the API service.</main></body></html>',
      };
    }
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const result = await docs.indexDocs('web', [url]);
    assert.ok(result.chunksStored > 0);
    assert.deepEqual(result.skipped, []);

    const searched = await docs.searchDocs('web', 'cache invalidation', { limit: 10 });
    const chunk = searched.chunks.find((item) => item.source === url);
    assert.ok(chunk, 'expected indexed chunks to retain the original URL source');
    assert.equal(chunk.metadata.url, url);
    assert.equal(chunk.metadata.title, 'Cache Guide');
  } finally {
    restoreFetch();
  }
});

test('URL fetch errors are returned as skipped sources without failing the batch', async () => {
  const url = 'https://example.test/missing';
  const restoreFetch = withFetchStub(async (requestUrl) => {
    assert.equal(requestUrl, url);
    return { ok: false, status: 404, headers: { 'content-type': 'text/html' }, text: 'not found' };
  });
  try {
    const { docs } = loadDocsModules();
    const result = await docs.indexDocs('web-errors', [url]);
    assert.equal(result.chunksStored, 0);
    assert.deepEqual(result.skipped, [{ source: url, reason: 'fetch failed: HTTP 404' }]);
  } finally {
    restoreFetch();
  }
});

test('URL with insufficient HTML (SPA shell) is skipped without browser fallback', async () => {
  clearBackendModules();
  const { createUrlLoadSession } = require('../bin/lib/document-backend/docs-loader');
  const session = createUrlLoadSession({
    async fetchImpl() {
      return {
        ok: true,
        status: 200,
        headers: { get() { return 'text/html'; } },
        async text() { return '<html><body><div id="root"></div><script src="app.js"></script></body></html>'; },
      };
    },
  });

  const result = await session.load('https://example.test/app');
  assert.equal(result.skipped, true);
  assert.match(result.reason, /no extractable text/);
  await session.close();
});

test('URL indexing deduplicates stable extracted content and replaces changed content', async () => {
  const url = 'https://example.test/changing-guide';
  let version = 'How to invalidate the cache safely after configuration changes in the API service.';
  const restoreFetch = withFetchStub(async (requestUrl, options) => {
    if (requestUrl === url) {
      return {
        ok: true,
        headers: { 'content-type': 'text/html' },
        text: `<html><body><article>${version}</article></body></html>`,
      };
    }
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const first = await docs.indexDocs('web-change', [url]);
    assert.ok(first.chunksStored > 0);

    const unchanged = await docs.indexDocs('web-change', [url]);
    assert.equal(unchanged.chunksStored, 0);
    assert.equal(unchanged.unchanged, 1);

    version = 'How to invalidate the cache safely after configuration changes in the API service. This revised guide adds rollback checks.';
    const changed = await docs.indexDocs('web-change', [url]);
    assert.ok(changed.chunksStored > 0);
    assert.equal(changed.unchanged, 0);

    const listed = await docs.listDocs('web-change');
    assert.equal(listed.sources.length, 1);
    assert.equal(listed.sources[0].source, url);
  } finally {
    restoreFetch();
  }
});

test('replace preserves an existing URL when refreshing that source fails', async () => {
  const existingUrl = 'https://example.test/existing';
  const newUrl = 'https://example.test/new';
  let failExisting = false;
  const restoreFetch = withFetchStub(async (requestUrl, options) => {
    if (requestUrl === existingUrl) {
      return failExisting
        ? { ok: false, status: 503, headers: { 'content-type': 'text/html' } }
        : { ok: true, headers: { 'content-type': 'text/html' }, text: '<html><body>Existing documentation content remains available during a failed refresh.</body></html>' };
    }
    if (requestUrl === newUrl) {
      return { ok: true, headers: { 'content-type': 'text/html' }, text: '<html><body>New documentation content makes this a mixed successful replacement batch.</body></html>' };
    }
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    await docs.indexDocs('web-replace-failure', [existingUrl]);
    failExisting = true;

    const result = await docs.indexDocs('web-replace-failure', [existingUrl, newUrl], { replace: true });
    assert.equal(result.skipped.length, 1);
    const listed = await docs.listDocs('web-replace-failure');
    assert.deepEqual(listed.sources.map((source) => source.source), [existingUrl, newUrl]);
  } finally {
    restoreFetch();
  }
});

test('replace preserves existing directory children when rescanning that directory fails', async () => {
  const restoreFetch = withFetchStub(async (requestUrl, options) => {
    if (requestUrl === 'https://example.test/new-after-directory-failure') {
      return { ok: true, headers: { 'content-type': 'text/html' }, text: '<html><body>New web documentation keeps this replacement batch otherwise valid.</body></html>' };
    }
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const { docs } = loadDocsModules();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-failed-dir-'));
    writeFixtureFile(dir, 'existing.txt', 'Existing directory documentation must survive a failed refresh.');
    const relativeDir = path.relative(process.cwd(), dir);
    const childSource = path.join(relativeDir, 'existing.txt');
    await docs.indexDocs('failed-directory-refresh', [relativeDir]);
    fs.rmSync(dir, { recursive: true });

    const result = await docs.indexDocs('failed-directory-refresh', [relativeDir, 'https://example.test/new-after-directory-failure'], { replace: true });
    assert.equal(result.skipped.length, 1);
    const listed = await docs.listDocs('failed-directory-refresh');
    assert.ok(listed.sources.some((source) => source.source === childSource));
  } finally {
    restoreFetch();
  }
});

test('replace preserves current-directory children when an equivalent path fails to scan', async () => {
  const originalCwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-failed-cwd-'));
  const restoreFetch = withFetchStub(async (requestUrl, options) => {
    if (requestUrl === 'https://example.test/new-after-cwd-failure') {
      return { ok: true, headers: { 'content-type': 'text/html' }, text: '<html><body>Another valid source keeps the mixed replacement batch active.</body></html>' };
    }
    const body = JSON.parse(String(options.body));
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    process.chdir(dir);
    writeFixtureFile(dir, 'existing.txt', 'Current directory documentation must survive a failed equivalent path refresh.');
    const { docs } = loadDocsModules();
    await docs.indexDocs('failed-cwd-refresh', ['.']);

    const result = await docs.indexDocs('failed-cwd-refresh', [`missing${path.sep}..`, 'https://example.test/new-after-cwd-failure'], { replace: true });
    assert.equal(result.skipped.length, 1);
    const listed = await docs.listDocs('failed-cwd-refresh');
    assert.ok(listed.sources.some((source) => source.source === 'existing.txt'));
  } finally {
    process.chdir(originalCwd);
    fs.rmSync(dir, { recursive: true, force: true });
    restoreFetch();
  }
});

test('isInsufficientHtml detects SPA shells but static fetch does not use browser fallback', async () => {
  clearBackendModules();
  const { createUrlLoadSession, isInsufficientHtml } = require('../bin/lib/document-backend/docs-loader');
  assert.equal(isInsufficientHtml('<html><body><div id="root"></div><script src="app.js"></script></body></html>'), true);
  assert.equal(isInsufficientHtml('<html><body><nav>This navigation contains plenty of boilerplate words but no useful article content.</nav><div id="root"></div></body></html>'), true);
  assert.equal(isInsufficientHtml('<html><body><div id="root">Loading docs</div><script src="app.js"></script></body></html>'), true);
  assert.equal(isInsufficientHtml('<html><body><main id="root">Loading docs</main><script src="app.js"></script></body></html>'), true);
  assert.equal(isInsufficientHtml('<html><body><div id="app">Initializing application</div><script type="module">start()</script></body></html>'), true);
  assert.equal(isInsufficientHtml('<html><body><div id="root">Tiny useful note</div></body></html>'), false);
  assert.equal(isInsufficientHtml('<html><body><p>Loading data correctly is useful documentation.</p></body></html>'), false);
  assert.equal(isInsufficientHtml('<html><body><div id="root"></div><article>Useful content beside an unrelated empty application widget.</article></body></html>'), false);
  assert.equal(isInsufficientHtml('<html><body><p>Short useful note.</p></body></html>'), false);
  assert.equal(isInsufficientHtml('<html><body><article>This complete static page contains enough useful documentation text to index directly without browser rendering.</article></body></html>'), false);

  // Static fetch with insufficient HTML returns skipped, no browser launched
  const session = createUrlLoadSession({
    async fetchImpl() {
      return {
        ok: true,
        status: 200,
        headers: { get() { return 'text/html'; } },
        async text() { return '<html><body><div id="root"></div><script src="app.js"></script></body></html>'; },
      };
    },
  });

  const result = await session.load('https://example.test/app');
  assert.equal(result.skipped, true);
  assert.match(result.reason, /no extractable text/);

  // Static fetch with sufficient HTML succeeds
  const session2 = createUrlLoadSession({
    async fetchImpl() {
      return {
        ok: true,
        status: 200,
        headers: { get() { return 'text/html'; } },
        async text() { return '<html><body><article>This complete static page contains enough useful documentation text to index directly without browser rendering.</article></body></html>'; },
      };
    },
  });
  const result2 = await session2.load('https://example.test/static');
  assert.equal(result2.skipped, false);
  assert.ok(result2.documents.length > 0);

  await session.close();
  await session2.close();
});

test('URL loader rejects oversized responses before browser fallback', async () => {
  clearBackendModules();
  const previousLimit = process.env.CLI_MEMORY_MAX_WEB_BYTES;
  process.env.CLI_MEMORY_MAX_WEB_BYTES = '32';
  const { createUrlLoadSession } = require('../bin/lib/document-backend/docs-loader');
  let launches = 0;
  const session = createUrlLoadSession({
    async fetchImpl() {
      return {
        ok: true,
        status: 200,
        headers: { get(name) { return name === 'content-length' ? '100' : 'text/html'; } },
        async text() { return '<html><body>This response is too large.</body></html>'; },
      };
    },
    async launchBrowser() { launches += 1; throw new Error('must not launch'); },
  });
  try {
    const result = await session.load('https://example.test/oversized');
    assert.equal(result.skipped, true);
    assert.match(result.reason, /32-byte web document limit/);
    assert.equal(launches, 0);
  } finally {
    await session.close();
    if (previousLimit === undefined) delete process.env.CLI_MEMORY_MAX_WEB_BYTES;
    else process.env.CLI_MEMORY_MAX_WEB_BYTES = previousLimit;
  }
});

test('URL loader enforces streamed response and fetched HTML limits', async () => {
  clearBackendModules();
  const previousLimit = process.env.CLI_MEMORY_MAX_WEB_BYTES;
  process.env.CLI_MEMORY_MAX_WEB_BYTES = '32';
  const { createUrlLoadSession } = require('../bin/lib/document-backend/docs-loader');
  const encoder = new TextEncoder();
  const streamSession = createUrlLoadSession({
    async fetchImpl() {
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('12345678901234567890'));
          controller.enqueue(encoder.encode('12345678901234567890'));
          controller.close();
        },
      }), { headers: { 'content-type': 'text/plain' } });
    },
  });
  try {
    const streamed = await streamSession.load('https://example.test/oversized-stream');
    assert.equal(streamed.skipped, true);
    assert.match(streamed.reason, /32-byte web document limit/);
    await streamSession.close();

    // Test oversized HTML response (no browser fallback)
    process.env.CLI_MEMORY_MAX_WEB_BYTES = '100';
    const htmlSession = createUrlLoadSession({
      async fetchImpl() {
        return {
          ok: true,
          status: 200,
          headers: { get(name) { return name === 'content-type' ? 'text/html' : null; } },
          async text() { return `<html><body>${'x'.repeat(120)}</body></html>`; },
        };
      },
    });
    const oversizedHtml = await htmlSession.load('https://example.test/oversized-html');
    assert.equal(oversizedHtml.skipped, true);
    assert.match(oversizedHtml.reason, /100-byte web document limit/);
    await htmlSession.close();
  } finally {
    if (previousLimit === undefined) delete process.env.CLI_MEMORY_MAX_WEB_BYTES;
    else process.env.CLI_MEMORY_MAX_WEB_BYTES = previousLimit;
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

test('same model provenance with changed vector dimension is detected and full reindex rebuilds the docs table', async () => {
  const dims = [768, 1024];
  let currentDim = dims[0];
  const restoreFetch = withFetchStub(async (_url, options) => {
    const body = JSON.parse(String(options.body));
    if (String(body.model) === 'bge-m3') {
      return { ok: true, json: { embeddings: [Array.from({ length: currentDim }, (_, index) => (index === 0 ? 1 : 0))] } };
    }
    return { ok: true, json: { embeddings: [semanticVector(body.input)] } };
  });
  try {
    const env = { OLLAMA_EMBEDDING_MODEL: 'bge-m3', OLLAMA_EMBEDDING_VERSION: 'stable-bge-version' };
    const firstLoad = loadDocsModules(env);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-docs-dim-change-'));
    writeFixtureFile(dir, 'guide.txt', 'How to invalidate the cache after configuration changes.');

    await firstLoad.docs.indexDocs('project', [dir]);
    const docsDbFirst = require('../bin/lib/document-backend/docs-db');
    const firstTable = await docsDbFirst.getReadyDocsTable('project');
    assert.equal(await docsDbFirst.getDocsVectorDimension(firstTable), 768);

    currentDim = dims[1];
    const secondLoad = loadDocsModules({ ...env, docsDbDir: firstLoad.docsDbDir });
    const listed = await secondLoad.docs.listDocs('project');
    assert.deepEqual(listed.vectorCompatibility, {
      activeEmbedding: { embeddingModel: 'bge-m3', embeddingVersion: 'stable-bge-version' },
      compatibleCount: 0,
      incompatibleCount: 3,
      legacyCount: 0,
      storedVectorDimension: 768,
      activeVectorDimension: 1024,
    });

    const searched = await secondLoad.docs.searchDocs('project', 'invalidate the cache', { limit: 10 });
    assert.ok(searched.total > 0, 'search should fall back to FTS when vector dims mismatch');

    const rebuilt = await secondLoad.docs.indexDocs('project', [dir]);
    assert.ok(rebuilt.chunksStored > 0, 'full-source reindex should rebuild the table with the new vector dimension');

    const docsDbSecond = require('../bin/lib/document-backend/docs-db');
    const rebuiltTable = await docsDbSecond.getReadyDocsTable('project');
    assert.equal(await docsDbSecond.getDocsVectorDimension(rebuiltTable), 1024);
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
  assert.equal(searchJson.sourceTotal, 0);
  assert.deepEqual(searchJson.sources, []);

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
