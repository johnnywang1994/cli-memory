import { closeSync, fstat, read } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { MAX_RANGES, parseExpression } from './range-expression.mjs';
import { loadRootedFiles, openCheckout, openWithin } from './rooted-files.mjs';

const MAX_PATH_BYTES = 512;
// A path, colon, two safe integers, hyphen and a CRLF per range.
export const MAX_EXPRESSION_LENGTH = MAX_RANGES * (MAX_PATH_BYTES + 2 * String(Number.MAX_SAFE_INTEGER).length + 4);
const MAX_FILE_BYTES = 1024 * 1024;
const DEFAULT_OUTPUT_BYTES = 24 * 1024;
export const MAX_OUTPUT_BYTES = 48 * 1024;
const MAX_OUTPUT_LINES = 2000;
const statDescriptor = promisify(fstat);
const readDescriptor = promisify(read);

function isInside(root, file) {
  const relative = path.relative(root, file);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function readResource(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function mergeRanges(ranges) {
  const merged = [];
  for (const range of ranges.sort((left, right) => left.start - right.start)) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end + 1) {
      previous.end = Math.max(previous.end, range.end);
      previous.wholeFile = previous.wholeFile || range.wholeFile;
    } else merged.push({ ...range });
  }
  return merged;
}

async function readText(openSource, file, expected, signal) {
  signal?.throwIfAborted();
  const fd = openSource(file);
  try {
    const info = await statDescriptor(fd);
    if (!info.isFile() || info.size > MAX_FILE_BYTES
      || info.dev !== expected.dev || info.ino !== expected.ino) throw new Error('file changed after resolution');
    const bytes = Buffer.alloc(info.size);
    let length = 0;
    while (length < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await readDescriptor(fd, bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const content = bytes.subarray(0, length);
    if (content.includes(0)) throw new Error('not a text file');
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    return lines;
  } finally {
    closeSync(fd);
  }
}

async function sourceStat(openSource, relative) {
  let fd;
  try {
    fd = openSource(relative);
    return await statDescriptor(fd);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

async function readRanges({ ranges, maxBytes, directory, root, openSource, authorize, signal }) {
  const files = new Map();
  const permissions = new Set();

  for (const { path: requested, start, end } of ranges) {
    if (/[\x00-\x1f\x7f]/.test(requested) || Buffer.byteLength(requested) > MAX_PATH_BYTES) {
      throw new Error('Use a checkout path without control characters and at most 512 bytes.');
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
      throw new Error('Each range must use positive line numbers with start <= end.');
    }
    const absolute = path.resolve(directory, requested);
    if (!isInside(directory, absolute) && !isInside(root, absolute)) {
      throw new Error('read_ranges only reads within this checkout.');
    }
    // Authorize the requested path before resolving it and the target before reading it.
    permissions.add(readResource(isInside(directory, absolute) ? directory : root, absolute));
  }
  await authorize([...permissions]);

  const unavailable = [];
  const targets = new Set();
  for (const { path: requested, start, end, wholeFile } of ranges) {
    signal?.throwIfAborted();
    const absolute = path.resolve(directory, requested);
    const file = await realpath(absolute).catch(() => null);
    if (file && !isInside(root, file)) throw new Error('read_ranges only reads within this checkout.');
    const relative = file ? path.relative(root, file) : null;
    const expected = relative ? await sourceStat(openSource, relative) : null;
    if (!expected?.isFile() || expected.size > MAX_FILE_BYTES) {
      const label = wholeFile ? requested : `${requested}:${start}-${end}`;
      unavailable.push(`Omitted ${label} (file unavailable)\n`);
      continue;
    }
    const label = readResource(root, file);
    if (!permissions.has(label)) targets.add(label);
    if (!files.has(file)) files.set(file, { label, relative, expected, ranges: [] });
    files.get(file).ranges.push({ start, end, wholeFile });
  }
  if (targets.size > 0) await authorize([...targets]);
  signal?.throwIfAborted();

  const notes = [...unavailable];
  const sections = [];
  let remaining = maxBytes - Buffer.byteLength(unavailable.join(''));
  let remainingLines = MAX_OUTPUT_LINES - unavailable.length;
  for (const entry of files.values()) {
    const { label } = entry;
    if (Buffer.byteLength(label) > MAX_PATH_BYTES || /[\x00-\x1f\x7f]/.test(label)) {
      throw new Error('A resolved file path cannot be displayed as a checkout path.');
    }
    entry.ranges = mergeRanges(entry.ranges);
    // Reserve space to report any omitted range even if the source fills the response.
    for (const { end, wholeFile } of entry.ranges) {
      if (wholeFile) {
        remaining -= Math.max(
          Buffer.byteLength(`Omitted ${label} (file unavailable)\n`),
          Buffer.byteLength(`Omitted ${label} (empty file)\n`),
        );
      } else {
        remaining -= Buffer.byteLength(`Omitted ${label}:${end}-${end} (source output budget)\n`);
      }
      remainingLines--;
    }
  }
  if (remaining < 0) throw new Error('maxBytes is too small to report omitted ranges.');

  for (const { label, relative, expected, ranges } of files.values()) {
    let lines;
    try {
      lines = await readText(openSource, relative, expected, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    for (const { start, end, wholeFile } of ranges) {
      if (!lines) {
        notes.push(wholeFile
          ? `Omitted ${label} (file unavailable)\n`
          : `Omitted ${label}:${start}-${end} (file unavailable)\n`);
        continue;
      }
      if (wholeFile && lines.length === 0) {
        notes.push(`Omitted ${label} (empty file)\n`);
        continue;
      }
      const effectiveEnd = wholeFile ? lines.length : end;
      if (start > effectiveEnd) {
        notes.push(`Omitted ${label}:${start}-${effectiveEnd} (past end of file)\n`);
        continue;
      }
      const header = `${label}:${start}-${effectiveEnd}\n`;
      const excerpt = [];
      let used = Buffer.byteLength(header);
      let line = start;
      for (; line <= Math.min(effectiveEnd, lines.length); line++) {
        const row = `${line}: ${lines[line - 1]}\n`;
        const bytes = Buffer.byteLength(row);
        if (used + bytes > remaining || excerpt.length + 2 > remainingLines) break;
        used += bytes;
        excerpt.push(row);
      }
      if (excerpt.length > 0) {
        sections.push(`${label}:${start}-${line - 1}\n`, ...excerpt);
        remaining -= used;
        remainingLines -= excerpt.length + 1;
      }
      if (line <= effectiveEnd) {
        const reason = line > lines.length ? 'past end of file' : 'source output budget';
        notes.push(`Omitted ${label}:${line}-${effectiveEnd} (${reason})\n`);
      }
    }
  }

  signal?.throwIfAborted();
  return [...sections, ...notes].join('').replace(/\n$/, '');
}

export async function createRangeReader() {
  const openBeneath = await loadRootedFiles();
  if (!openBeneath) return null;

  return async (input, { directory, authorize = async () => {}, signal }) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(key => key !== 'expression' && key !== 'maxBytes')) {
      throw new Error('Pass only expression and optional maxBytes.');
    }
    const { expression, maxBytes = DEFAULT_OUTPUT_BYTES } = input;
    if (typeof expression !== 'string' || expression.length < 1 || expression.length > MAX_EXPRESSION_LENGTH) {
      throw new Error(`expression must be a string of 1 to ${MAX_EXPRESSION_LENGTH} characters.`);
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_OUTPUT_BYTES) {
      throw new Error(`maxBytes must be an integer from 1 to ${MAX_OUTPUT_BYTES}.`);
    }
    const ranges = parseExpression(expression);
    signal?.throwIfAborted();
    const location = path.resolve(directory);
    const root = await realpath(location);
    const checkout = openCheckout(openBeneath, root);
    try {
      const openSource = relative => openWithin(openBeneath, checkout, relative);
      return await readRanges({ ranges, maxBytes, directory: location, root, openSource, authorize, signal });
    } finally {
      closeSync(checkout);
    }
  };
}
