import { createHash } from 'crypto';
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
  const rawText = body.length > 0 ? body.text() : $.text();
  const pageContent = normalizeWhitespace(rawText);
  return [new Document({
    pageContent: title ? `${title}\n\n${pageContent}` : pageContent,
    metadata: { source: filePath, format: 'html', title: title || undefined },
  })];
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