import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { RERANK_LIMIT } from './reranker';

const RG_RELEASES = 'https://github.com/BurntSushi/ripgrep/releases';
const MATCHES_PER_FILE = 256;
const RETAINED_MATCHES_PER_FILE = 64;
const CONTEXT_LINES = 5;
export const MAX_CODE_FILE_BYTES = 256 * 1024;

type MatchLocation = { line: number; keywords: string[]; weight: number; lineText: string };
export type TextMatch = MatchLocation & { file: string; text: string };
type RgEvent = {
  type: string;
  data: {
    path?: { text?: string };
    lines?: { text?: string };
    line_number?: number;
    submatches?: { match?: { text?: string } }[];
  };
};

export function rgInstallHint(platform: NodeJS.Platform = process.platform) {
  switch (platform) {
    case 'win32': return 'Windows: `winget install BurntSushi.ripgrep.MSVC`.';
    case 'linux': return 'Ubuntu/WSL: `sudo apt install ripgrep` in the same Linux environment.';
    case 'darwin': return 'macOS: `brew install ripgrep`.';
    default: return undefined;
  }
}

export async function textMatches(
  patterns: string[], scope: string, acceptFile: (file: string) => boolean, score: (text: string) => number,
): Promise<{ matches: TextMatch[]; textSearchTruncated?: boolean }> {
  const child = spawn('rg', [
    '--json', '--fixed-strings', '--ignore-case', '--max-count', String(MATCHES_PER_FILE),
    '--max-filesize', String(MAX_CODE_FILE_BYTES), '--context', String(CONTEXT_LINES), '--threads', '1',
    ...patterns.flatMap(pattern => ['-e', pattern]), '--', scope || '.',
  ], { stdio: ['ignore', 'pipe', 'ignore'] });
  const completion = new Promise<{ code?: number | null; error?: NodeJS.ErrnoException }>(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('close', code => resolve({ code }));
  });
  let truncated = false;
  const timer = setTimeout(() => {
    truncated = true;
    child.kill();
  }, 20_000);
  const files: { weight: number; matches: TextMatch[] }[] = [];
  const context = new Map<number, string>();
  const pending: MatchLocation[] = [];
  let activeFile: string | undefined;
  const finishFile = () => {
    if (activeFile && pending.length > 0) {
      const file = activeFile;
      const matches = pending.map(({ line, weight, keywords, lineText }) => {
        const text = Array.from({ length: 2 * CONTEXT_LINES + 1 }, (_, index) =>
          context.get(line + index - CONTEXT_LINES)).filter(Boolean).join('\n');
        return { file, line, keywords, lineText, text, weight: weight + 3 * score(text) };
      });
      matches.sort((left, right) => right.weight - left.weight).splice(RETAINED_MATCHES_PER_FILE);
      files.push({ weight: matches[0].weight, matches });
      files.sort((left, right) => right.weight - left.weight).splice(RERANK_LIMIT);
    }
    pending.length = 0;
    context.clear();
  };
  const stream = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    for await (const row of stream) {
      if (!row || truncated) continue;
      const { type, data } = JSON.parse(row) as RgEvent;
      if (type === 'end') {
        finishFile();
        activeFile = undefined;
        continue;
      }
      const line = data.line_number;
      if ((type !== 'match' && type !== 'context') || !data.path?.text
        || !data.lines?.text || line === undefined || !Number.isInteger(line)) continue;
      const file = path.relative(process.cwd(), path.resolve(data.path.text)).split(path.sep).join('/');
      if (!acceptFile(file)) continue;
      if (file !== activeFile) {
        finishFile();
        activeFile = file;
      }
      const text = data.lines.text.trim().slice(0, 400);
      context.set(line, text);
      if (type === 'match') {
        const keywords = [...new Set((data.submatches ?? []).flatMap(({ match }) =>
          match?.text ? [match.text.toLowerCase()] : []))];
        pending.push({ line, keywords, lineText: text, weight: score(file) + 4 * score(text) + keywords.length });
      }
    }
    finishFile();
    const { code, error } = await completion;
    if (error?.code === 'ENOENT' || error?.code === 'ENOEXEC') {
      const hint = rgInstallHint();
      if (!hint) return { matches: [] };
      throw new Error(`rg was not found or cannot run in this environment. ${hint} See ${RG_RELEASES}. If this environment cannot run rg, pass --no-rg.`);
    }
    if (!truncated && code !== 0 && code !== 1) {
      throw new Error('rg could not search this checkout. Check that the requested path exists and is readable.');
    }
    return { matches: files.flatMap(file => file.matches), ...(truncated ? { textSearchTruncated: true } : {}) };
  } finally {
    clearTimeout(timer);
    stream.close();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}
