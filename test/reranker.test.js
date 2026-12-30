const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { limitRerankQuery } = require('../bin/lib/reranker');
const { cxInstallHint } = require('../bin/lib/code-locator');

test('missing cx installation hints distinguish Windows from Linux and WSL', () => {
  assert.match(cxInstallHint('win32'), /PowerShell: `irm .*\/install\.ps1 \| iex`/);
  assert.match(cxInstallHint('linux'), /including WSL.*`curl .*\/install\.sh \| sh`/);
  assert.match(cxInstallHint('darwin'), /brew tap ind-igo\/cx && brew install cx/);
});

test('reranking bounds long queries by tokens, not characters', () => {
  const tokenizer = { encode: (text) => [...text].map(() => 1) };
  const query = '快取清理'.repeat(200);
  assert.equal(tokenizer.encode(limitRerankQuery(query, tokenizer)).length, 128);
  assert.equal(limitRerankQuery('快取清理', tokenizer), '快取清理');
});

test('cached reranker assets are loaded without probing Hugging Face', (t) => {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-rerank-'));
  t.after(() => fs.rmSync(cache, { recursive: true, force: true }));
  const snapshot = path.join(cache, 'hindsight-ai', 'hs-rerank-1', '6bc7caf42bfcd5873ed76309cd0785cb1f550f51');
  fs.mkdirSync(path.join(snapshot, 'onnx'), { recursive: true });
  // Dummy assets stop loading locally; the test checks for remote probes, not model quality.
  for (const file of ['config.json', 'onnx/model.onnx', 'tokenizer.json', 'tokenizer_config.json']) {
    fs.writeFileSync(path.join(snapshot, file), '{}');
  }

  const script = `
    const assert = require('node:assert/strict');
    (async () => {
      let requests = 0;
      global.fetch = async () => { requests += 1; throw new Error('offline'); };
      const { rankCandidates } = require('./bin/lib/reranker');
      const result = await rankCandidates('快取', ['report', 'cache']);
      assert.deepEqual(result, { indices: [0, 1], applied: false });
      assert.equal(requests, 0);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, EMBEDDING_CACHE_DIR: cache },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
});

test('code locate keeps cx definition snippets out of the CLI result', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-code-locate-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const cx = path.join(directory, 'cx');
  fs.writeFileSync(cx, `#!/usr/bin/env node
    if (process.argv.includes('symbols')) {
      console.log(JSON.stringify([
        {file:'src/settings.ts', name:'mergeSettings', signature:'function mergeSettings()'},
        {file:'tests/settings.ts', name:'mergeSettings', signature:'function mergeSettings()'}
      ]));
    } else {
      console.log(JSON.stringify([{file:'src/settings.ts', line:42, body:'fixture candidate snippet'}]));
    }
  `, { mode: 0o755 });
  const child = spawnSync(process.execPath, [
    'bin/cli-memory.js', 'code', 'locate', '哪裡合併設定？', '--keywords', 'merge settings', '--path', 'src', '--no-rg',
  ], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PATH: `${directory}${path.delimiter}${process.env.PATH}` },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.equal(child.stdout, 'reranked: no (original candidate order)\nsrc/settings.ts:42\n  1. 42 mergeSettings\n');
});

test('code locate resolves same-name definitions and ranks before limiting output', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-code-overloads-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'cx'), `#!/usr/bin/env node
    if (process.argv.includes('symbols')) {
      console.log(JSON.stringify(['listen', 'listen', 'listenEarly', 'listenLate'].map((name, index) => ({
        file:'src/server.ts', name, signature:'function ' + name + '(variant' + index + ')'
      }))));
    } else if (process.argv.includes('overview')) {
      const names = ['listen', 'listen', 'listenEarly', 'listenLate'];
      console.log(JSON.stringify([37, 496, 600, 700].map((line, index) => ({
        name: names[index], kind:'fn', range: String(line), signature:'candidate at ' + line,
      }))));
    }
  `, { mode: 0o755 });
  const script = `
    const assert = require('node:assert/strict');
    const { locateCode } = require('./bin/lib/code-locator');
    require('./bin/lib/reranker').rankCandidates = async (_query, candidates) => {
      assert.equal(new Set(candidates).size, 4);
      assert.ok(candidates.some(text => text.includes('candidate at 37')));
      assert.ok(candidates.some(text => text.includes('candidate at 496')));
      const best = candidates.findIndex(text => text.includes('candidate at 700'));
      return {applied:true, indices:[best, ...candidates.map((_, i) => i).filter(i => i !== best)]};
    };
    (async () => {
      const first = await locateCode('listen', 'listen', 'src', 1, { useRg: false });
      const all = await locateCode('listen', 'listen', 'src', 4, { useRg: false });
      assert.equal(first.results[0].line, 700);
      assert.deepEqual(first.results, all.results.slice(0, 1));
      assert.deepEqual(all.results.filter(row => row.symbol === 'listen').map(row => row.line), [37, 496]);
    })().catch((error) => { console.error(error); process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PATH: `${directory}${path.delimiter}${process.env.PATH}` },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
});

test('code locate merges repeatable literal hits and prints copyable text ranges', {
  skip: process.platform === 'win32' && 'fixture uses POSIX executable scripts',
}, t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-hybrid-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'cx'), `#!${process.execPath}
    const file = 'src/settings.ts';
    if (process.argv.includes('symbols')) console.log(JSON.stringify([{file, name:'mergeSettings'}]));
    else if (process.argv.includes('overview')) console.log(JSON.stringify([
      {name:'mergeSettings', kind:'class', range:'1-50'},
      {name:'mergeSettings', kind:'fn', range:'10-40'}
    ]));
  `, { mode: 0o755 });
  fs.writeFileSync(path.join(directory, 'rg'), `#!${process.execPath}
    if (!['--fixed-strings', '  CACHE_MISS', 'CACHE_STALE', '--literal-value'].every(arg => process.argv.includes(arg))) process.exit(2);
    const path = {text:'src/settings.ts'};
    for (const [line_number, text] of [[17, 'CACHE_MISS'], [31, 'CACHE_STALE'], [80, 'CACHE_MISS']]) {
      console.log(JSON.stringify({type:'match',data:{path,line_number,lines:{text:text + ' fixture source'},submatches:[{match:{text}}]}}));
    }
  `, { mode: 0o755 });
  const offline = path.join(directory, 'offline.cjs');
  fs.writeFileSync(offline, 'global.fetch = async () => { throw new Error("offline"); };');
  const options = {
    cwd: directory,
    env: { ...process.env, PATH: directory, EMBEDDING_CACHE_DIR: directory },
    encoding: 'utf8',
    timeout: 10_000,
  };
  const cli = path.join(__dirname, '..', 'bin', 'cli-memory.js');
  const child = spawnSync(process.execPath, [
    '--require', offline, cli, 'code', 'locate', 'Where are settings merged?',
    '--keywords', 'merge settings', '--literal', '  CACHE_MISS', '--literal', 'CACHE_STALE',
    '--literal=--literal-value', '--format', 'text',
  ], options);
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.match(child.stdout, /^src\/settings\.ts:10-40,80$/m);
  assert.match(child.stdout, /^  1\. 10-40 mergeSettings \[cx\+rg\]$/m);
  assert.match(child.stdout, /cache_miss@17/);
  assert.match(child.stdout, /cache_stale@31/);
  assert.match(child.stdout, /^  2\. 80 \[text match\]$/m);
  assert.doesNotMatch(child.stdout, /fixture source/);

  const oldFormat = spawnSync(process.execPath, [cli, 'code', 'locate', 'find code', '--format', 'json'], options);
  assert.equal(oldFormat.status, 1);
  assert.equal(oldFormat.stderr, 'Error: format must be text\n');
  const extra = spawnSync(process.execPath, [cli, 'code', 'locate', 'find code', 'extra'], options);
  assert.equal(extra.status, 1);
  assert.match(extra.stderr, /too many arguments/);
  const ambiguous = spawnSync(process.execPath, [cli, 'code', 'locate', 'find code', '--literal', '--no-rg'], options);
  assert.equal(ambiguous.status, 1);
  assert.match(ambiguous.stderr, /Use --literal=VALUE/);
});

test('code read uses the bundled reader without a plugin or locator', t => {
  if (!['darwin', 'linux'].includes(process.platform)
    || spawnSync('bun', ['--version'], { encoding: 'utf8', timeout: 5_000 }).status !== 0) {
    t.skip('requires Bun on macOS or Linux');
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-memory-range-reader-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'a.ts'), 'first\nsecond\nthird\n');
  fs.writeFileSync(path.join(directory, 'b.ts'), 'fourth\n');
  fs.mkdirSync(path.join(directory, '-src'));
  fs.writeFileSync(path.join(directory, '-src', 'sample.ts'), 'dash-prefixed path\n');
  const child = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'bin', 'cli-memory.js'), 'code', 'read', '--max-bytes', '1024',
    'a.ts:1,3\nb.ts:1',
  ], { cwd: directory, encoding: 'utf8', timeout: 10_000 });
  if (/require Bun on a supported macOS or Linux kernel/.test(child.stderr)) {
    t.skip('kernel checkout confinement is unavailable');
    return;
  }
  assert.equal(child.status, 0, child.error?.message ?? child.stderr);
  assert.equal(child.stdout, 'a.ts:1-1\n1: first\na.ts:3-3\n3: third\nb.ts:1-1\n1: fourth');
  const leadingDash = spawnSync(process.execPath, [
    path.join(__dirname, '..', 'bin', 'cli-memory.js'), 'code', 'read', '--', '-src/sample.ts:1',
  ], { cwd: directory, encoding: 'utf8', timeout: 10_000 });
  assert.equal(leadingDash.status, 0, leadingDash.error?.message ?? leadingDash.stderr);
  assert.equal(leadingDash.stdout, '-src/sample.ts:1-1\n1: dash-prefixed path');
});

test('code group reports plain-text errors without changing general CLI errors', () => {
  const cli = path.join(__dirname, '..', 'bin', 'cli-memory.js');
  const options = { encoding: 'utf8', timeout: 10_000 };
  for (const args of [['code'], ['code', 'unknown'], ['--', 'code', 'read', 'file.ts:1', 'extra']]) {
    const child = spawnSync(process.execPath, [cli, ...args], options);
    assert.equal(child.status, 1);
    assert.doesNotMatch(child.stderr, /"ok": false/);
    assert.match(child.stderr, /(?:Usage:|Error:)/);
  }
  const other = spawnSync(process.execPath, [cli, 'unknown'], options);
  assert.equal(other.status, 1);
  assert.equal(JSON.parse(other.stderr).ok, false);
});
