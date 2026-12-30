import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { rankCandidates, RERANK_LIMIT } from './reranker';
import { MAX_CODE_FILE_BYTES, textMatches, type TextMatch } from './code-text-search';

const exec = promisify(execFile);
const RANGES_PER_HEADER = 8;
const DECLARATION_FILE = /\.d\.[cm]?ts$/i;
const SYMBOL_NOISE = new RegExp([
  '(?:^|/)(?:generated|node_modules|dist|build|out|coverage|\\.next|\\.nuxt|\\.output|target)(?:/|$)',
  '\\.min\\.(?:js|mjs|cjs|css)$',
  '(?:^|/)(?:package-lock\\.json|npm-shrinkwrap\\.json|pnpm-lock\\.yaml|yarn\\.lock|bun\\.lockb?|Cargo\\.lock|poetry\\.lock|Pipfile\\.lock|composer\\.lock|Gemfile\\.lock)$',
].join('|'), 'i');
const TEST_NOISE = new RegExp([
  '(?:^|/)(?:e2e|fixtures|specs?|tests?|__tests__|__mocks__|__snapshots__|testdata)(?:/|$)',
  '(?:^|/)(?:test_[^/]+|[^/]*[._-](?:test|tests|spec|specs)\\.[^/]+)',
  '\\.stories\\.',
].join('|'), 'i');
// Case-sensitive so production files such as Contest.java are not mistaken for tests.
const CAMEL_TEST_FILE = /(?:Test|Tests|IT|Spec)\.(?:java|kt|kts|cs|php|swift|scala|groovy)$/;
const TEXT_NOISE = /(?:^|\/)(?:openspec|docs)(?:\/|$)|\.mdx?$/i;
type CodeSymbol = { file: string; name: string; signature?: string; kind?: string; range?: string };
type CodeDefinition = { file: string; line: number };
type CodeLocation = { file: string; line: number; endLine?: number; symbol: string | null; signature?: string };
type SymbolRange = CodeLocation & { kind: string; endLine: number };
type LocatedCode = {
  rerankApplied: boolean;
  textSearchTruncated?: boolean;
  results: (Omit<CodeLocation, 'signature'> & {
    sources?: string[];
    matches?: Pick<TextMatch, 'line' | 'keywords'>[];
  })[];
};

export function cxInstallHint(platform: NodeJS.Platform = process.platform) {
  const upstream = 'https://raw.githubusercontent.com/ind-igo/cx/master';
  switch (platform) {
    case 'win32':
      return `Windows PowerShell: \`irm ${upstream}/install.ps1 | iex\`. Open a new terminal after installation.`;
    case 'linux':
      return `Ubuntu/Linux (including WSL): run \`curl -fsSL ${upstream}/install.sh | sh\` in the same Linux shell used for cli-memory.`;
    case 'darwin':
      return 'macOS: `brew tap ind-igo/cx && brew install cx`.';
    default:
      return 'See https://github.com/ind-igo/cx#install for platform-specific instructions.';
  }
}

async function cx<T>(args: string[]): Promise<T[]> {
  let output;
  try {
    output = await exec('cx', ['--root', process.cwd(), '--json', ...args], {
      maxBuffer: 16 * 1024 * 1024, timeout: 20_000,
    });
  } catch (error) {
    if (['ENOENT', 'ENOEXEC'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      throw new Error(`cx was not found on PATH. ${cxInstallHint()} With Rust installed, use \`cargo install cx-cli\`. Or use rg without cx.`);
    }
    throw new Error('cx could not search this checkout. Run `cx overview .` to check the workspace and language grammars.');
  }
  if (output.stderr.includes('no language grammars installed')) {
    throw new Error('No cx language grammars are available. Run `cx overview .` to see which `cx lang add` command this checkout needs.');
  }
  if (!output.stdout.trim()) return [];
  const parsed = JSON.parse(output.stdout) as T[] | { results: T[] };
  return Array.isArray(parsed) ? parsed : parsed.results;
}

function words(text: string) {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

async function symbolRanges(file: string): Promise<SymbolRange[]> {
  try {
    const symbols = await cx<CodeSymbol>(['overview', '--', file]);
    return symbols.flatMap(({ name, kind, range, signature }) => {
      const lines = /^(\d+)(?:-(\d+))?$/.exec(range ?? '');
      if (!name || !kind || !['fn', 'class', 'struct', 'trait'].includes(kind) || !lines) return [];
      const line = Number(lines[1]);
      const endLine = Number(lines[2] ?? lines[1]);
      return endLine >= line && line > 0 ? [{ file, line, endLine, symbol: name, kind, signature }] : [];
    });
  } catch {
    // Files without an overview still have direct text hits or definitions.
    return [];
  }
}

function enclosingSymbol(ranges: SymbolRange[], line: number) {
  return ranges.reduce<SymbolRange | null>((nearest, range) => {
    if (line < range.line || line > range.endLine) return nearest;
    return !nearest || range.endLine - range.line < nearest.endLine - nearest.line ? range : nearest;
  }, null);
}

function selectAnchors(matches: TextMatch[], exactPatterns: string[]) {
  const anchors = matches.slice(0, 1);
  for (const pattern of exactPatterns) {
    if (anchors.length === 3) break;
    // Keep evidence from separate branches when the same identifier repeats.
    const distance = (match: TextMatch) => Math.min(...anchors.map(anchor => Math.abs(match.line - anchor.line)));
    const matching = matches.filter(match => match.keywords.includes(pattern) && distance(match) > 5);
    matching.sort((left, right) => distance(right) - distance(left));
    if (matching.length > 0) anchors.push(matching[0]);
  }
  for (const match of matches) {
    if (anchors.length === 3) break;
    if (!anchors.some(anchor => Math.abs(anchor.line - match.line) <= 5)) anchors.push(match);
  }
  return anchors;
}

export async function locateCode(
  query: string,
  keywords: string,
  directory: string,
  limit: number,
  { literals = [], useRg = true, includeDeclarations = false, includeTests = false }: {
    literals?: string[]; useRg?: boolean; includeDeclarations?: boolean; includeTests?: boolean;
  } = {},
): Promise<LocatedCode> {
  const keywordText = keywords || query;
  const terms = [...new Set(words(keywordText))];
  const patterns = [...new Set(literals.filter(literal => literal.trim()))];
  if (terms.length === 0 && (!useRg || patterns.length === 0)) {
    throw new Error('No identifier keywords found. Pass --keywords, or --literal with rg enabled.');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > RERANK_LIMIT) {
    throw new Error(`limit must be an integer from 1 to ${RERANK_LIMIT}`);
  }
  const scope = path.relative(process.cwd(), path.resolve(directory)).split(path.sep).join('/');
  if (scope === '..' || scope.startsWith('../') || path.isAbsolute(scope)) {
    throw new Error('path must be inside the current checkout');
  }
  const score = (text: string) => {
    const normalized = words(text).join(' ');
    return terms.filter(term => normalized.includes(term)).length;
  };
  const inScope = (file: string) => !scope || file === scope || file.startsWith(`${scope}/`);
  const acceptSymbol = (file: string) => file === scope || (inScope(file)
    && !SYMBOL_NOISE.test(file)
    && (includeDeclarations || !DECLARATION_FILE.test(file))
    && (includeTests || !(TEST_NOISE.test(file) || CAMEL_TEST_FILE.test(file))));
  const acceptText = (file: string) => file === scope || (acceptSymbol(file)
    && !TEXT_NOISE.test(file));
  const fileSizeCache = new Map<string, Promise<boolean>>();
  const withinSizeLimit = (file: string) => {
    if (file === scope) return Promise.resolve(true);
    let cached = fileSizeCache.get(file);
    if (!cached) {
      cached = fs.promises.stat(path.resolve(file)).then(
        info => info.isFile() && info.size <= MAX_CODE_FILE_BYTES,
        () => true,
      );
      fileSizeCache.set(file, cached);
    }
    return cached;
  };
  const identifiers = (keywordText.match(/[a-z0-9_]+/gi) ?? []).filter(word => word.includes('_'));
  const textPatterns = patterns.length > 0 ? patterns : [...new Set([...identifiers, ...terms])];
  const exactPatterns = (patterns.length > 0 ? patterns : identifiers).map(pattern => pattern.toLowerCase());
  const [symbols, { matches, textSearchTruncated }] = await Promise.all([
    cx<CodeSymbol>(['symbols', '--kind', 'fn', ...(includeTests ? [] : ['--no-tests']), '--all']),
    useRg ? textMatches(textPatterns, scope, acceptText, score) : { matches: [], textSearchTruncated: false },
  ]);
  const occurrences = new Map<string, number>();
  const rankedSymbols = symbols
    .map(symbol => {
      // cx lists same-file definitions in source order. Count before filtering
      // or ranking so an overload keeps its original definition offset.
      const file = symbol.file.split(path.sep).join('/');
      const key = `${file}\0${symbol.name}`;
      const offset = occurrences.get(key) ?? 0;
      occurrences.set(key, offset + 1);
      return { ...symbol, file, offset };
    })
    .filter(({ file }) => acceptSymbol(file))
    .map(symbol => ({
      ...symbol,
      score: 4 * score(symbol.name) + 3 * score(symbol.file) + score(symbol.signature ?? ''),
    }))
    .filter(symbol => symbol.score > 0)
    .sort((left, right) => right.score - left.score);
  const shortlist: typeof rankedSymbols = [];
  for (const symbol of rankedSymbols) {
    if (await withinSizeLimit(symbol.file)) {
      shortlist.push(symbol);
      if (shortlist.length === RERANK_LIMIT) break;
    }
  }

  const files = new Set([...shortlist.map(({ file }) => file), ...matches.map(({ file }) => file)]);
  const ranges = new Map(await Promise.all([...files].map(async file => [file, await symbolRanges(file)] as const)));
  const symbolsWithLocations = await Promise.all(shortlist.map(async ({ file, name, signature, offset, score }) => {
    const definitions = (ranges.get(file) ?? [])
      .filter(range => range.kind === 'fn' && range.symbol === name)
      .sort((left, right) => left.line - right.line);
    if (definitions[offset]) return { range: definitions[offset], score };

    const [definition] = await cx<CodeDefinition>([
      'definition', `--name=${name}`, `--from=${file}`, '--kind', 'fn',
      '--offset', String(offset), '--limit', '1', '--max-lines', '1',
    ]);
    if (!definition || definition.file?.split(path.sep).join('/') !== file
      || !Number.isInteger(definition.line) || definition.line < 1) return null;
    return {
      range: { file, line: definition.line, symbol: name, signature },
      score,
    };
  }));

  const merged = new Map<string, CodeLocation & { cxScore: number; matches: TextMatch[] }>();
  const getCandidate = ({ file, line, endLine, symbol, signature }: CodeLocation) => {
    const key = `${file}\0${line}\0${endLine ?? line}`;
    const previous = merged.get(key);
    if (previous) return previous;
    const candidate = { file, line, endLine, symbol, signature, cxScore: 0, matches: [] as TextMatch[] };
    merged.set(key, candidate);
    return candidate;
  };
  for (const candidate of symbolsWithLocations) {
    if (candidate) getCandidate(candidate.range).cxScore = candidate.score;
  }
  for (const match of matches) {
    const range = enclosingSymbol(ranges.get(match.file) ?? [], match.line);
    getCandidate(range ?? { file: match.file, line: match.line, symbol: null }).matches.push(match);
  }
  const candidates = [...merged.values()].map(({ file, line, endLine, symbol, signature, cxScore, matches }) => {
    matches.sort((left, right) => right.weight - left.weight);
    const keywords = new Set(matches.flatMap(match => match.keywords));
    const anchors = selectAnchors(matches, exactPatterns);
    const location: LocatedCode['results'][number] = { file, line, symbol };
    if (endLine !== undefined) location.endLine = endLine;
    if (symbol && anchors.length > 0) {
      location.sources = cxScore > 0 ? ['cx', 'rg'] : ['rg'];
      location.matches = anchors.map(({ line, keywords }) => ({ line, keywords }));
    }
    return {
      location,
      score: Math.max(cxScore, matches[0]?.weight ?? 0) + keywords.size,
      text: [file, signature ?? symbol, ...anchors.map(anchor => anchor.text)].filter(Boolean).join('\n'),
    };
  }).sort((left, right) => right.score - left.score).slice(0, RERANK_LIMIT);

  const { indices, applied } = await rankCandidates(query.trim(), candidates.map(candidate => candidate.text));
  return {
    rerankApplied: applied,
    ...(textSearchTruncated ? { textSearchTruncated: true } : {}),
    results: indices.slice(0, limit).map(index => candidates[index].location),
  };
}

export function formatCodeLocations({ rerankApplied, textSearchTruncated, results }: LocatedCode) {
  const lines = [rerankApplied ? 'reranked: yes' : 'reranked: no (original candidate order)'];
  if (textSearchTruncated) lines.push('Warning: rg timed out; text results are incomplete.');
  if (results.length === 0) lines.push('No locations found.');

  const files = new Map<string, { range: string; detail: string[] }[]>();
  for (const [index, { file, line, endLine, symbol, sources, matches }] of results.entries()) {
    const range = endLine !== undefined && endLine > line ? `${line}-${endLine}` : `${line}`;
    const source = sources ? ` [${sources.join('+')}]` : '';
    const detail = [`  ${index + 1}. ${range} ${symbol ?? '[text match]'}${source}`];
    if (matches) {
      const anchors = matches.map(match => `${match.keywords.join('/').slice(0, 48) || 'match'}@${match.line}`);
      detail.push(`     matches: ${anchors.join(', ')}`);
    }
    const locations = files.get(file) ?? [];
    locations.push({ range, detail });
    files.set(file, locations);
  }
  for (const [file, locations] of files) {
    for (let start = 0; start < locations.length; start += RANGES_PER_HEADER) {
      const batch = locations.slice(start, start + RANGES_PER_HEADER);
      lines.push(`${file}:${batch.map(location => location.range).join(',')}`);
      lines.push(...batch.flatMap(location => location.detail));
    }
  }
  return lines.join('\n');
}
