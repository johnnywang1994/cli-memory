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

export async function installSkill(target: string, options: SkillInstallOptions = {}): Promise<SkillInstallResult> {
  if (!isSkillTarget(target)) {
    throw new Error(`Invalid skill target: ${target}. Expected one of: ${Object.keys(SKILL_TARGET_PATHS).join(', ')}`);
  }

  const homeDir = options.homeDir ?? os.homedir();
  const sourcePath = options.sourcePath ?? path.resolve(__dirname, '../../skills/cli-memory/SKILL.md');
  const destination = path.join(homeDir, ...SKILL_TARGET_PATHS[target]);
  const destinationDirectory = path.dirname(destination);
  const source = await fs.promises.readFile(sourcePath);

  await createSafeDirectoryPath(homeDir, SKILL_TARGET_PATHS[target].slice(0, -1));

  const destinationStat = await lstatIfExists(destination);
  if (destinationStat?.isSymbolicLink()) {
    throw new Error(`Refusing to replace symlink: ${destination}`);
  }
  if (destinationStat && !destinationStat.isFile()) {
    throw new Error(`Skill destination is not a file: ${destination}`);
  }

  if (!destinationStat) {
    await fs.promises.writeFile(destination, source, { flag: 'wx' });
    return { status: 'installed', destination };
  }

  const existing = await fs.promises.readFile(destination);
  if (existing.equals(source)) {
    return { status: 'unchanged', destination };
  }
  if (!options.force) {
    throw new Error(`Skill already exists with different content: ${destination}. Use --force to overwrite it.`);
  }

  await atomicReplace(destination, source);
  return { status: 'overwritten', destination };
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

async function atomicReplace(destination: string, content: Buffer) {
  const temporaryPath = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${process.pid}.${Date.now()}.tmp`,
  );

  try {
    await fs.promises.writeFile(temporaryPath, content, { flag: 'wx' });
    await fs.promises.rename(temporaryPath, destination);
  } catch (error) {
    await fs.promises.rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
}
