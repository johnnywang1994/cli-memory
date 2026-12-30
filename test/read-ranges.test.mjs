import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRangeReader } from '../runtime/read-ranges/core.mjs';

const supported = process.versions.bun && ['darwin', 'linux'].includes(process.platform);
const testReader = (name, run) => test(name, { skip: !supported && 'requires Bun on macOS or Linux' }, run);

test('does not enable the reader without checkout-rooted reads', { skip: !!supported }, async () => {
  assert.equal(await createRangeReader(), null);
});

testReader('reads ranges through the library without an OpenCode runtime or context', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'read-ranges-core-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'file with spaces.ts'), 'first\nsecond\nthird\n');
  const read = await createRangeReader();
  const input = { expression: 'file with spaces.ts:2-3' };
  assert.equal(await read(input, { directory: root }), 'file with spaces.ts:2-3\n2: second\n3: third');
  const signal = AbortSignal.abort(new Error('cancelled'));
  await assert.rejects(read(input, { directory: root, signal }), /cancelled/);
  await assert.rejects(read({ ...input, ranges: [] }, { directory: root }), /Pass only expression and optional maxBytes/);

  const controller = new AbortController();
  await assert.rejects(read({ expression: 'missing.ts:1' }, {
    directory: root,
    authorize: () => controller.abort(new Error('cancelled during approval')),
    signal: controller.signal,
  }), /cancelled during approval/);
});

async function setup(t, authorize = async () => {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'read-ranges-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const read = await createRangeReader();
  assert.ok(read);
  return { root, read: (expression, options) => read({ expression, ...options }, { directory: root, authorize }) };
}

testReader('reads disjoint ranges across files, merging overlaps and preserving exact lines', async t => {
  const checks = [];
  const { root, read } = await setup(t, async requested => { checks.push(requested); });
  await writeFile(path.join(root, 'a.ts'), 'first\r\n  second  \r\nthird\r\nfourth  \r\nfifth  \r\n');
  await writeFile(path.join(root, 'b.ts'), 'sixth\nseventh  \n');
  const result = await read('a.ts:2-3,3,5\r\nb.ts:2\r\n');
  assert.equal(result, 'a.ts:2-3\n2:   second  \n3: third\na.ts:5-5\n5: fifth  \nb.ts:2-2\n2: seventh  ');
  assert.deepEqual(checks, [['a.ts', 'b.ts']]);
});

testReader('reads whole files from bare paths and merges them with ranged requests', async t => {
  const { root, read } = await setup(t);
  await writeFile(path.join(root, 'a.ts'), 'one\ntwo\n');
  await writeFile(path.join(root, 'b.ts'), 'three\nfour\n');
  assert.equal(await read('a.ts'), 'a.ts:1-2\n1: one\n2: two');
  assert.equal(await read('a.ts\nb.ts:2'), 'a.ts:1-2\n1: one\n2: two\nb.ts:2-2\n2: four');
  assert.equal(await read('missing.ts'), 'Omitted missing.ts (file unavailable)');
});

testReader('reports empty and non-text whole-file reads without sentinel ranges', async t => {
  const { root, read } = await setup(t);
  await writeFile(path.join(root, 'empty.ts'), '');
  await writeFile(path.join(root, 'bin.dat'), Buffer.from([0, 1, 2]));
  assert.equal(await read('empty.ts'), 'Omitted empty.ts (empty file)');
  assert.equal(await read('bin.dat'), 'Omitted bin.dat (file unavailable)');
  assert.equal(await read('empty.ts:1-2'), 'Omitted empty.ts:1-2 (past end of file)');
});

testReader('reports unavailable lines and shares the byte budget without clipping source lines', async t => {
  const { root, read } = await setup(t);
  await writeFile(path.join(root, 'long.ts'), `${'字'.repeat(2000)}\n${'x'.repeat(6500)}\n`);
  await writeFile(path.join(root, 'small.ts'), 'keep this\n');
  const result = await read('long.ts:1-2\nmissing.ts:2-3\nsmall.ts:1-2', { maxBytes: 8192 });
  assert.ok(Buffer.byteLength(result) <= 8192);
  assert.match(result, /Omitted long\.ts:2-2 \(source output budget\)/);
  assert.match(result, /Omitted missing\.ts:2-3 \(file unavailable\)/);
  assert.match(result, /small\.ts:1-1\n1: keep this/);
  assert.match(result, /Omitted small\.ts:2-2 \(past end of file\)/);
  assert.doesNotMatch(result, /\bx{5}/);
});

testReader('defaults to 24 KiB and allows an explicit increase up to 48 KiB', async t => {
  const { root, read } = await setup(t);
  await writeFile(path.join(root, 'long.ts'), `${'x'.repeat(1000)}\n`.repeat(60));
  const expression = 'long.ts:1-60';
  const standard = await read(expression);
  const expanded = await read(expression, { maxBytes: 48 * 1024 });
  assert.ok(Buffer.byteLength(standard) > 23 * 1024);
  assert.ok(Buffer.byteLength(standard) <= 24 * 1024);
  assert.ok(Buffer.byteLength(expanded) > 47 * 1024);
  assert.ok(Buffer.byteLength(expanded) <= 48 * 1024);
  assert.match(standard, /Omitted long\.ts:25-60 \(source output budget\)/);
  assert.match(expanded, /Omitted long\.ts:49-60 \(source output budget\)/);
  await assert.rejects(read(expression, { maxBytes: 48 * 1024 + 1 }), /maxBytes must be an integer from 1 to 49152/);
});

testReader('keeps omission notices within the tool output line limit', async t => {
  const { root, read } = await setup(t);
  await writeFile(path.join(root, 'short.ts'), 'x\n'.repeat(3000));
  const result = await read('short.ts:1-3000', { maxBytes: 48 * 1024 });
  assert.equal(result.split('\n').length, 2000);
  assert.match(result, /Omitted short\.ts:1999-3000 \(source output budget\)$/);
});

testReader('rejects malformed expressions, reversed ranges, unsafe numbers and a ninth range', async t => {
  const { read } = await setup(t, () => assert.fail('invalid ranges must not reach permission checks'));
  await assert.rejects(read(''), /expression must be a string/);
  for (const expression of ['file.ts:', 'file.ts:0', 'file.ts:1,\nother.ts:2']) {
    await assert.rejects(read(expression), /Use one path:start-end/);
  }
  await assert.rejects(read('file.ts:5-2'), /start <= end/);
  await assert.rejects(read('file.ts:9007199254740992'), /positive line numbers/);
  await assert.rejects(read('file.ts:1,2,3,4,5\nother.ts:6,7,8,9'), /at most 8 ranges/);
});

testReader('honors permission denial and refuses paths outside the checkout', async t => {
  const denied = new Error('denied by read permission');
  const { read } = await setup(t, async () => { throw denied; });
  await assert.rejects(read('src/file.ts:1-2'), error => error === denied);
  await assert.rejects(read('../file.ts:1-2'), /only reads within this checkout/);
});

testReader('refuses symlinks that resolve outside the checkout', async t => {
  const { root, read } = await setup(t);
  await symlink(import.meta.filename, path.join(root, 'outside.ts'));
  await assert.rejects(read('outside.ts:1-2'), /only reads within this checkout/);
});

testReader('authorizes a symlink target by relative path and rejects a replaced file', async t => {
  const resources = [];
  const { root, read } = await setup(t, async check => {
    resources.push(...check);
    if (check.includes('target.ts')) {
      await rename(path.join(root, 'target.ts'), path.join(root, 'original.ts'));
      await writeFile(path.join(root, 'target.ts'), 'replacement\n');
    }
  });
  await writeFile(path.join(root, 'target.ts'), 'original\n');
  await symlink('target.ts', path.join(root, 'alias.ts'));
  const result = await read('alias.ts:1');
  assert.deepEqual(resources, ['alias.ts', 'target.ts']);
  assert.equal(result, 'Omitted target.ts:1-1 (file unavailable)');
});

testReader('does not follow a parent directory replaced by a symlink during approval', async t => {
  const outside = await mkdtemp(path.join(tmpdir(), 'read-ranges-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const { root, read } = await setup(t, async check => {
    if (check.includes('src/target.ts')) {
      await rename(path.join(root, 'src'), path.join(root, 'original'));
      await symlink(outside, path.join(root, 'src'));
    }
  });
  await mkdir(path.join(root, 'src'));
  await writeFile(path.join(root, 'src/target.ts'), 'original\n');
  await writeFile(path.join(outside, 'target.ts'), 'outside\n');
  await symlink('src/target.ts', path.join(root, 'alias.ts'));
  const result = await read('alias.ts:1');
  assert.equal(result, 'Omitted src/target.ts:1-1 (file unavailable)');
});
