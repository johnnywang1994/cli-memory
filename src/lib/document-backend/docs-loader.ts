import { createHash } from 'crypto';
import { existsSync } from 'fs';
import { readFile, readdir, realpath, stat } from 'fs/promises';
import * as path from 'path';
import { Document } from '@langchain/core/documents';

export type LoadedSource = {
  source: string;
  contentHash: string;
  documents: Document[];
  skipped: boolean;
  reason?: string;
};

export type DocFormat = 'text' | 'html' | 'csv' | 'docx';

type FetchLike = typeof fetch;

export type UrlLoadSession = {
  load(url: string): Promise<LoadedSource>;
  close(): Promise<void>;
};

const TEXT_EXTENSIONS = new Set(['.txt', '.md', '.markdown', '.text']);
const HTML_EXTENSIONS = new Set(['.html', '.htm']);
const CSV_EXTENSIONS = new Set(['.csv']);
const DOCX_EXTENSIONS = new Set(['.docx']);

const SKIP_HINTS: Record<string, string> = {
  '.doc': 'legacy Word binary is not supported. Convert first: libreoffice --convert-to docx <file>',
  '.xls': 'Excel is not supported. Save the sheet as CSV first, then index the CSV.',
  '.xlsx': 'Excel is not supported. Save the sheet as CSV first, then index the CSV.',
};

export function getSupportedExtensions(): string[] {
  return [...TEXT_EXTENSIONS, ...HTML_EXTENSIONS, ...CSV_EXTENSIONS, ...DOCX_EXTENSIONS];
}

export async function loadDocumentsFromPath(input: string): Promise<LoadedSource[]> {
  const inputStat = await stat(input);
  if (inputStat.isDirectory()) {
    const files = await collectFiles(input);
    return Promise.all(files.map(loadFile));
  }
  return [await loadFile(input)];
}

export function isHttpUrl(input: string): boolean {
  try {
    const protocol = new URL(input).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

export function createUrlLoadSession(options: { fetchImpl?: FetchLike } = {}): UrlLoadSession {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const maxBytes = getMaxWebBytes();

  return {
    async load(url: string): Promise<LoadedSource> {
      try {
        const response = await fetchImpl(url, {
          headers: {
            accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
            'user-agent': 'cli-memory/1.1 document indexer',
          },
          signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) {
          return skippedUrl(url, `fetch failed: HTTP ${response.status}`);
        }

        const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
        const raw = await readResponseText(response, maxBytes);
        const looksHtml = contentType.includes('text/html')
          || contentType.includes('application/xhtml+xml')
          || /^\s*<(?:!doctype\s+html|html|head|body)\b/i.test(raw);
        if (!looksHtml && contentType && !contentType.startsWith('text/')) {
          return skippedUrl(url, `unsupported URL content type: ${contentType.split(';')[0]}`);
        }

        if (!looksHtml) {
          const pageContent = normalizeWhitespace(raw);
          if (!pageContent) {
            return skippedUrl(url, 'fetched URL contained no text');
          }
          return loadedUrl(url, pageContent, 'text');
        }

        const extracted = extractUrlHtml(raw);
        if (!extracted.pageContent.trim()) {
          return skippedUrl(url, 'fetched HTML contained no extractable text');
        }
        return loadedUrl(url, extracted.pageContent, 'html', extracted.title);
      } catch (error) {
        return skippedUrl(url, `fetch failed: ${errorMessage(error)}`);
      }
    },
    async close(): Promise<void> {
      // No browser to close for static fetch only
    },
  };
}

export async function collectFiles(directory: string, visitedDirs = new Set<string>()): Promise<string[]> {
  const results: string[] = [];
  const realDir = await realpath(directory);
  if (visitedDirs.has(realDir)) {
    return results;
  }
  visitedDirs.add(realDir);

  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue;
    }
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      results.push(...await collectFiles(fullPath, visitedDirs));
    } else if (entry.isFile()) {
      results.push(fullPath);
    } else if (entry.isSymbolicLink()) {
      const targetStat = await stat(fullPath);
      if (targetStat.isDirectory()) {
        results.push(...await collectFiles(fullPath, visitedDirs));
      } else if (targetStat.isFile()) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

async function loadFile(filePath: string): Promise<LoadedSource> {
  const extension = path.extname(filePath).toLowerCase();
  if (SKIP_HINTS[extension]) {
    return { source: filePath, contentHash: '', documents: [], skipped: true, reason: SKIP_HINTS[extension] };
  }
  if (!isSupportedExtension(extension)) {
    return { source: filePath, contentHash: '', documents: [], skipped: true, reason: `unsupported file type: ${extension || '(no extension)'}` };
  }

  try {
    const raw = await readFile(filePath);
    const contentHash = createHash('sha256').update(raw).digest('hex');
    const documents = await parseFile(filePath, extension, raw);
    return { source: filePath, contentHash, documents, skipped: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { source: filePath, contentHash: '', documents: [], skipped: true, reason: `failed to read: ${message}` };
  }
}

function isSupportedExtension(extension: string): boolean {
  return TEXT_EXTENSIONS.has(extension)
    || HTML_EXTENSIONS.has(extension)
    || CSV_EXTENSIONS.has(extension)
    || DOCX_EXTENSIONS.has(extension);
}

async function parseFile(filePath: string, extension: string, raw: Buffer): Promise<Document[]> {
  if (DOCX_EXTENSIONS.has(extension)) {
    return parseDocx(filePath, raw);
  }
  const text = raw.toString('utf-8');
  if (HTML_EXTENSIONS.has(extension)) {
    return parseHtml(filePath, text);
  }
  if (CSV_EXTENSIONS.has(extension)) {
    return parseCsv(filePath, text);
  }
  return [new Document({ pageContent: text, metadata: { source: filePath, format: 'text' } })];
}

function parseHtml(filePath: string, html: string): Document[] {
  const cheerio = require('cheerio') as typeof import('cheerio');
  const $ = cheerio.load(html);
  const title = $('title').first().text().trim();
  const body = $('body');
  $('script, style, noscript, template, svg').remove();
  const rawText = body.length > 0 ? body.text() : $.text();
  const pageContent = normalizeWhitespace(rawText);
  return [new Document({
    pageContent: title ? `${title}\n\n${pageContent}` : pageContent,
    metadata: { source: filePath, format: 'text', originalFormat: 'html', title: title || undefined },
  })];
}

function extractUrlHtml(html: string): { pageContent: string; title: string } {
  const cheerio = require('cheerio') as typeof import('cheerio');
  const $ = cheerio.load(html);
  $('script, style, noscript, template, svg').remove();
  const title = $('title').first().text().trim();
  const body = $('body');
  const rawText = body.length > 0 ? body.text() : $.text();
  const pageContent = normalizeWhitespace(rawText);
  return { pageContent: title ? `${title}\n\n${pageContent}`.trim() : pageContent, title };
}

export function isInsufficientHtml(html: string): boolean {
  const cheerio = require('cheerio') as typeof import('cheerio');
  const $ = cheerio.load(html);
  const hasAppScripts = $('script[src], script[type="module"]').length > 0;
  $('script, style, noscript, template, svg').remove();
  const body = $('body');
  const text = normalizeWhitespace(body.length > 0 ? body.text() : $.text());
  const appRoot = $('#root, #app, #__next, [data-reactroot]').first();
  const appRootText = normalizeWhitespace(appRoot.text());
  const appRootIsLoading = appRoot.length > 0 && hasAppScripts && isAppLoadingText(appRootText);
  const mainText = normalizeWhitespace($('main, article, [role="main"]').first().text());
  if (mainText && !isShellText(mainText) && !appRootIsLoading) {
    return false;
  }
  if (appRoot.length > 0 && (!appRootText || isShellText(appRootText) || appRootIsLoading)) {
    $('nav, header, footer, aside, #root, #app, #__next, [data-reactroot]').remove();
    const remainingText = normalizeWhitespace($('body').text());
    return isInsufficientText(remainingText);
  }
  return isInsufficientText(text);
}

function isInsufficientText(text: string): boolean {
  if (text.length < 10) {
    return true;
  }
  return isShellText(text);
}

function isShellText(text: string): boolean {
  const shellText = text.toLowerCase().replace(/[.!…\s-]+/g, ' ').trim();
  return /^(loading(?: please wait| content)?|please wait|enable javascript|please enable javascript)(?: to run this app)?$/.test(shellText);
}

function isAppLoadingText(text: string): boolean {
  const normalized = text.toLowerCase().replace(/[.!…\s-]+/g, ' ').trim();
  return normalized.length < 80 && /^(loading|initializing|booting|starting)\b/.test(normalized);
}

function parseCsv(filePath: string, csv: string): Document[] {
  const { parse } = require('csv-parse/sync') as typeof import('csv-parse/sync');
  const rows = parse(csv, { columns: true, skip_empty_lines: true, bom: true }) as Array<Record<string, string>>;
  return rows.map((row, index) => {
    const pageContent = Object.entries(row)
      .filter(([, value]) => value !== undefined && value !== '')
      .map(([key, value]) => `${key}: ${value}`)
      .join('\n');
    return new Document({
      pageContent: pageContent || '(empty row)',
      metadata: { source: filePath, format: 'csv', row: index },
    });
  });
}

async function parseDocx(filePath: string, raw: Buffer): Promise<Document[]> {
  const mammoth = require('mammoth') as typeof import('mammoth');
  const result = await mammoth.extractRawText({ buffer: raw });
  const pageContent = normalizeWhitespace(result.value);
  return [new Document({ pageContent, metadata: { source: filePath, format: 'docx' } })];
}

function normalizeWhitespace(value: string): string {
  return value.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function loadedUrl(source: string, pageContent: string, originalFormat: 'text' | 'html', title?: string): LoadedSource {
  return {
    source,
    contentHash: createHash('sha256').update(pageContent, 'utf-8').digest('hex'),
    documents: [new Document({ pageContent, metadata: { source, format: 'text', originalFormat, title: title || undefined, url: source } })],
    skipped: false,
  };
}

function skippedUrl(source: string, reason: string): LoadedSource {
  return { source, contentHash: '', documents: [], skipped: true, reason };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function getMaxWebBytes(): number {
  const configured = Number(process.env.CLI_MEMORY_MAX_WEB_BYTES);
  return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : 5_000_000;
}

async function readResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error(`response exceeds the ${maxBytes}-byte web document limit`);
  }
  if (!response.body) {
    const text = await response.text();
    ensureWithinSize(text, maxBytes, 'response');
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`response exceeds the ${maxBytes}-byte web document limit`);
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

function ensureWithinSize(value: string, maxBytes: number, label: string): void {
  if (Buffer.byteLength(value, 'utf-8') > maxBytes) {
    throw new Error(`${label} exceeds the ${maxBytes}-byte web document limit`);
  }
}
