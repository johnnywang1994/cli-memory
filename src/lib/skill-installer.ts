import fs from 'fs';
import os from 'os';
import path from 'path';

export const SKILL_TARGET_PATHS = {
  opencode: ['.config', 'opencode', 'skills', 'cli-memory', 'SKILL.md'],
  claude: ['.claude', 'skills', 'cli-memory', 'SKILL.md'],
  codex: ['.codex', 'skills', 'cli-memory', 'SKILL.md'],
  copilot: ['.copilot', 'skills', 'cli-memory', 'SKILL.md'],
} as const;

export type SkillTarget = keyof typeof SKILL_TARGET_PATHS;
export type SkillInstallStatus = 'installed' | 'unchanged' | 'overwritten';

export type SkillInstallOptions = {
  force?: boolean;
  homeDir?: string;
  sourcePath?: string;
};

export type SkillInstallResult = {
  status: SkillInstallStatus;
  destination: string;
};

const BUNDLED_SKILL = path.resolve(__dirname, '../../skills/cli-memory/SKILL.md');
const REFERENCES = ['memory.md', 'maintenance.md', 'documents.md', 'code-navigation.md'];

export async function installSkill(target: string, options: SkillInstallOptions = {}): Promise<SkillInstallResult> {
  if (!isSkillTarget(target)) {
    throw new Error(`Invalid skill target: ${target}. Expected one of: ${Object.keys(SKILL_TARGET_PATHS).join(', ')}`);
  }

  const homeDir = options.homeDir ?? os.homedir();
  const sourcePath = path.resolve(options.sourcePath ?? BUNDLED_SKILL);
  const destination = path.join(homeDir, ...SKILL_TARGET_PATHS[target]);
  const directory = SKILL_TARGET_PATHS[target].slice(0, -1);
  const references = sourcePath === BUNDLED_SKILL ? REFERENCES.map(file => path.join('references', file)) : [];
  const files = await Promise.all(references.map(async (file) => ({
    destination: path.join(path.dirname(destination), file),
    content: await fs.promises.readFile(path.join(path.dirname(sourcePath), file)),
  })));
  files.push({ destination, content: await fs.promises.readFile(sourcePath) });

  await createSafeDirectoryPath(homeDir, directory);
  const referencesDirectory = path.join(path.dirname(destination), 'references');
  if (references.length > 0 && await lstatIfExists(referencesDirectory)) {
    await createSafeDirectoryPath(homeDir, [...directory, 'references']);
  }

  // Check the whole bundle before replacing anything; write SKILL.md last.
  const checked = await Promise.all(files.map(async (file) => ({
    ...file, ...await checkSkillFile(file.destination, file.content, options.force),
  })));
  const changes = checked.filter(file => file.changed);
  if (changes.length === 0) return { status: 'unchanged', destination };

  if (references.length > 0) await createSafeDirectoryPath(homeDir, [...directory, 'references']);
  await installBundle(changes);
  return { status: checked[checked.length - 1].exists ? 'overwritten' : 'installed', destination };
}

async function checkSkillFile(destination: string, content: Buffer, force?: boolean) {
  const stat = await lstatIfExists(destination);
  if (!stat) return { exists: false, changed: true };
  if (stat.isSymbolicLink()) {
    throw new Error(`Refusing to replace symlink: ${destination}`);
  }
  if (!stat.isFile()) {
    throw new Error(`Skill destination is not a file: ${destination}`);
  }
  const existing = await fs.promises.readFile(destination);
  const changed = !existing.equals(content);
  if (changed && !force) {
    throw new Error(`Skill already exists with different content: ${destination}. Use --force to overwrite it.`);
  }
  return { exists: true, changed };
}

function isSkillTarget(target: string): target is SkillTarget {
  return Object.prototype.hasOwnProperty.call(SKILL_TARGET_PATHS, target);
}

async function createSafeDirectoryPath(homeDir: string, components: readonly string[]) {
  const homeStat = await lstatIfExists(homeDir);
  if (!homeStat) {
    throw new Error(`Home directory does not exist: ${homeDir}`);
  }
  if (homeStat.isSymbolicLink()) {
    throw new Error(`Refusing to install through symlink home directory: ${homeDir}`);
  }
  if (!homeStat.isDirectory()) {
    throw new Error(`Home path is not a directory: ${homeDir}`);
  }

  let currentPath = homeDir;

  for (const component of components) {
    currentPath = path.join(currentPath, component);
    let stat = await lstatIfExists(currentPath);

    if (!stat) {
      try {
        await fs.promises.mkdir(currentPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
      }
      stat = await fs.promises.lstat(currentPath);
    }

    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to install through symlink directory: ${currentPath}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Skill destination path is not a directory: ${currentPath}`);
    }
  }
}

async function lstatIfExists(filePath: string) {
  try {
    return await fs.promises.lstat(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw error;
  }
}

async function installBundle(changes: { destination: string; content: Buffer; exists: boolean }[]) {
  type StagedFile = { destination: string; staging: string; replacement: string; backup?: string };
  const staged: StagedFile[] = [];
  const installed: StagedFile[] = [];
  const retainedBackups = new Set<string>();
  try {
    for (const { destination, content, exists } of changes) {
      const staging = await fs.promises.mkdtemp(path.join(path.dirname(destination), '.cli-memory-skill-'));
      const replacement = path.join(staging, 'replacement');
      const backup = exists ? path.join(staging, 'original') : undefined;
      staged.push({ destination, staging, replacement, backup });
      await fs.promises.writeFile(replacement, content, { flag: 'wx' });
      if (backup) await fs.promises.copyFile(destination, backup, fs.constants.COPYFILE_EXCL);
    }

    for (const file of staged) {
      if (file.backup) await fs.promises.rename(file.replacement, file.destination);
      else await publishNewFile(file.replacement, file.destination);
      installed.push(file);
    }
  } catch (error) {
    for (const file of installed.reverse()) {
      try {
        if (file.backup) await fs.promises.rename(file.backup, file.destination);
        else await fs.promises.unlink(file.destination);
      } catch {
        retainedBackups.add(file.staging);
      }
    }
    if (retainedBackups.size > 0) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${message}. Skill rollback incomplete; recovery files are in: ${[...retainedBackups].join(', ')}`);
    }
    throw error;
  } finally {
    await Promise.all(staged.filter(file => !retainedBackups.has(file.staging))
      .map(file => fs.promises.rm(file.staging, { recursive: true, force: true }).catch(() => undefined)));
  }
}

async function publishNewFile(source: string, destination: string) {
  try {
    await fs.promises.link(source, destination);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'ENOSYS'
      && code !== 'EPERM' && code !== 'EMLINK' && code !== 'EXDEV') {
      throw error;
    }
    // Some filesystems do not support hard links. Still refuse to overwrite a
    // destination that appeared after preflight.
    await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
  }
}
