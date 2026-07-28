const assert = require('node:assert/strict');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { installSkill, SKILL_TARGET_PATHS } = require('../bin/lib/skill-installer');

const sourcePath = path.resolve(__dirname, '../skills/cli-memory/SKILL.md');
const cliPath = path.resolve(__dirname, '../bin/cli-memory.js');

async function temporaryHome(t) {
  const homeDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cli-memory-skill-'));
  t.after(() => fs.promises.rm(homeDir, { recursive: true, force: true }));
  return homeDir;
}

function destinationFor(homeDir, target) {
  return path.join(homeDir, ...SKILL_TARGET_PATHS[target]);
}

test('installs the bundled skill for every supported target', async (t) => {
  const source = await fs.promises.readFile(sourcePath);

  for (const target of Object.keys(SKILL_TARGET_PATHS)) {
    await t.test(target, async () => {
      const homeDir = await temporaryHome(t);
      const result = await installSkill(target, { homeDir, sourcePath });
      assert.deepEqual(result, { status: 'installed', destination: destinationFor(homeDir, target) });
      assert.deepEqual(await fs.promises.readFile(result.destination), source);
    });
  }
});

test('returns unchanged for a byte-identical installation', async (t) => {
  const homeDir = await temporaryHome(t);
  await installSkill('codex', { homeDir, sourcePath });
  const result = await installSkill('codex', { homeDir, sourcePath });
  assert.equal(result.status, 'unchanged');
});

test('rejects different content without changing it', async (t) => {
  const homeDir = await temporaryHome(t);
  const destination = destinationFor(homeDir, 'claude');
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  await fs.promises.writeFile(destination, 'custom skill\n');

  await assert.rejects(installSkill('claude', { homeDir, sourcePath }), /Use --force/);
  assert.equal(await fs.promises.readFile(destination, 'utf8'), 'custom skill\n');
});

test('force atomically overwrites only SKILL.md and preserves unrelated files', async (t) => {
  const homeDir = await temporaryHome(t);
  const destination = destinationFor(homeDir, 'copilot');
  const unrelated = path.join(path.dirname(destination), 'notes.txt');
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  await fs.promises.writeFile(destination, 'old skill\n');
  await fs.promises.writeFile(unrelated, 'keep me\n');

  const result = await installSkill('copilot', { homeDir, sourcePath, force: true });
  assert.equal(result.status, 'overwritten');
  assert.deepEqual(await fs.promises.readFile(destination), await fs.promises.readFile(sourcePath));
  assert.equal(await fs.promises.readFile(unrelated, 'utf8'), 'keep me\n');
});

test('rejects a symlink destination directory even with force', async (t) => {
  const homeDir = await temporaryHome(t);
  const destination = destinationFor(homeDir, 'opencode');
  const actualDirectory = path.join(homeDir, 'actual-skill');
  await fs.promises.mkdir(path.dirname(path.dirname(destination)), { recursive: true });
  await fs.promises.mkdir(actualDirectory);
  await fs.promises.symlink(actualDirectory, path.dirname(destination));

  await assert.rejects(installSkill('opencode', { homeDir, sourcePath, force: true }), /symlink directory/);
  await assert.rejects(fs.promises.access(path.join(actualDirectory, 'SKILL.md')));
});

test('rejects a symlinked ancestor under home without writing outside home', async (t) => {
  const homeDir = await temporaryHome(t);
  const outsideDirectory = await temporaryHome(t);
  await fs.promises.symlink(outsideDirectory, path.join(homeDir, '.codex'));

  await assert.rejects(installSkill('codex', { homeDir, sourcePath }), /symlink directory/);
  await assert.rejects(fs.promises.access(path.join(outsideDirectory, 'skills', 'cli-memory', 'SKILL.md')));
  assert.deepEqual(await fs.promises.readdir(outsideDirectory), []);
});

test('rejects a symlinked home without writing into its target', async (t) => {
  const parentDirectory = await temporaryHome(t);
  const outsideDirectory = await temporaryHome(t);
  const homeDir = path.join(parentDirectory, 'linked-home');
  await fs.promises.symlink(outsideDirectory, homeDir);

  await assert.rejects(installSkill('codex', { homeDir, sourcePath }), /symlink home directory/);
  assert.deepEqual(await fs.promises.readdir(outsideDirectory), []);
});

test('rejects a non-directory or missing home path', async (t) => {
  const parentDirectory = await temporaryHome(t);
  const fileHome = path.join(parentDirectory, 'home-file');
  const missingHome = path.join(parentDirectory, 'missing-home');
  await fs.promises.writeFile(fileHome, 'not a directory\n');

  await assert.rejects(installSkill('codex', { homeDir: fileHome, sourcePath }), /Home path is not a directory/);
  await assert.rejects(installSkill('codex', { homeDir: missingHome, sourcePath }), /Home directory does not exist/);
  await assert.rejects(fs.promises.access(missingHome));
});

test('rejects a symlink SKILL.md even with force', async (t) => {
  const homeDir = await temporaryHome(t);
  const destination = destinationFor(homeDir, 'codex');
  const linkedFile = path.join(homeDir, 'linked-skill.md');
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  await fs.promises.writeFile(linkedFile, 'do not replace\n');
  await fs.promises.symlink(linkedFile, destination);

  await assert.rejects(installSkill('codex', { homeDir, sourcePath, force: true }), /Refusing to replace symlink/);
  assert.equal(await fs.promises.readFile(linkedFile, 'utf8'), 'do not replace\n');
});

test('rejects an invalid target', async (t) => {
  const homeDir = await temporaryHome(t);
  await assert.rejects(installSkill('cursor', { homeDir, sourcePath }), /Invalid skill target/);
});

test('CLI preserves successful JSON output', async (t) => {
  const homeDir = await temporaryHome(t);
  const result = runCli(homeDir, 'skill', 'install', 'codex');

  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    status: 'installed',
    destination: destinationFor(homeDir, 'codex'),
  });
});

test('CLI emits error JSON for an invalid target', async (t) => {
  const homeDir = await temporaryHome(t);
  const result = runCli(homeDir, 'skill', 'install', 'cursor');

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(JSON.parse(result.stderr).error, /Invalid skill target/);
  assert.equal(JSON.parse(result.stderr).ok, false);
});

test('CLI emits error JSON for an existing-content conflict', async (t) => {
  const homeDir = await temporaryHome(t);
  const destination = destinationFor(homeDir, 'claude');
  await fs.promises.mkdir(path.dirname(destination), { recursive: true });
  await fs.promises.writeFile(destination, 'custom skill\n');
  const result = runCli(homeDir, 'skill', 'install', 'claude');

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(JSON.parse(result.stderr).error, /Use --force/);
  assert.equal(JSON.parse(result.stderr).ok, false);
  assert.equal(await fs.promises.readFile(destination, 'utf8'), 'custom skill\n');
});

test('CLI emits error JSON for an unknown tool', async (t) => {
  const homeDir = await temporaryHome(t);
  const result = runCli(homeDir, 'call', 'unknown-tool', '{}');

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), { ok: false, error: 'Unknown tool: unknown-tool' });
});

test('CLI emits one error JSON object when skill install target is missing', async (t) => {
  const homeDir = await temporaryHome(t);
  const result = runCli(homeDir, 'skill', 'install');

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), {
    ok: false,
    error: "error: missing required argument 'target'",
  });
});

test('CLI emits one error JSON object for an unknown option', async (t) => {
  const homeDir = await temporaryHome(t);
  const result = runCli(homeDir, 'skill', 'install', 'codex', '--unknown-option');

  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.deepEqual(JSON.parse(result.stderr), {
    ok: false,
    error: "error: unknown option '--unknown-option'",
  });
  await assert.rejects(fs.promises.access(destinationFor(homeDir, 'codex')));
});

test('CLI help remains normal text on stdout', async (t) => {
  const homeDir = await temporaryHome(t);
  const result = runCli(homeDir, 'skill', 'install', '--help');

  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  assert.match(result.stdout, /^Usage: cli-memory skill install/);
});

function runCli(homeDir, ...args) {
  return childProcess.spawnSync(process.execPath, [cliPath, ...args], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, HOME: homeDir },
    encoding: 'utf8',
  });
}
