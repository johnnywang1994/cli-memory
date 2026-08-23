import { randomUUID } from 'crypto';
import * as path from 'path';
import { stat } from 'fs/promises';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { DOCS_CHUNK_OVERLAP, DOCS_CHUNK_SIZE } from '../memory-backend/config';
import { buildDocChunkEmbeddingText, embed, getActiveEmbeddingDimension, getActiveEmbeddingTuple } from '../memory-backend/embedding';
import { dropDocsTable, escapeSqlString, ensureDocsTable, getDocsVectorDimension, getReadyDocsTable, type DocChunkRow } from './docs-db';
import { createUrlLoadSession, isHttpUrl, loadDocumentsFromPath, type LoadedSource } from './docs-loader';

export type IndexDocsResult = {
  topicKey: string;
  inputs: string[];
  filesScanned: number;
  chunksStored: number;
  unchanged: number;
  skipped: Array<{ source: string; reason: string }>;
};

export type IndexChunkOptions = {
  topicKey: string;
  source: string;
  content: string;
  metadata: Record<string, unknown>;
  contentHash: string;
  replace?: boolean;
};

export async function indexChunks(options: IndexChunkOptions): Promise<{ chunksStored: number; unchanged: boolean }> {
  const { topicKey, source, content, metadata, contentHash, replace } = options;
  const normalizedTopicKey = requireTopicKey(topicKey);
  const active = await getActiveEmbeddingTuple();
  const activeVectorDimension = await getActiveEmbeddingDimension();
  const existingKey = `${contentHash}|${active.embeddingModel}|${active.embeddingVersion}|${activeVectorDimension}`;

  const table = await getReadyDocsTable(normalizedTopicKey);
  if (table) {
    const tableVectorDimension = await getDocsVectorDimension(table);
    const rows = await table.query().select(['source', 'contentHash', 'embeddingModel', 'embeddingVersion'] as string[]).toArray();
    for (const row of rows) {
      if (String(row.source) === source) {
        const existing = `${String(row.contentHash)}|${String(row.embeddingModel ?? '')}|${String(row.embeddingVersion ?? '')}|${tableVectorDimension ?? ''}`;
        if (existing === existingKey && !replace) {
          return { chunksStored: 0, unchanged: true };
        }
      }
    }
  }

  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: Math.max(DOCS_CHUNK_SIZE, DOCS_CHUNK_OVERLAP + 1),
    chunkOverlap: DOCS_CHUNK_OVERLAP,
    separators: ['\n\n', '\n', '.', '。', '!', '！', '?', '？', ' ', ''],
  });

  const parts = await splitter.splitText(content);
  if (parts.length === 0) {
    return { chunksStored: 0, unchanged: false };
  }

  const now = new Date().toISOString();
  const rows: DocChunkRow[] = [];

  for (let i = 0; i < parts.length; i++) {
    const vector = await embed(buildDocChunkEmbeddingText({ text: parts[i].trim(), title: String(metadata.title ?? '') }));
    rows.push({
      id: randomUUID(),
      topicKey: normalizedTopicKey,
      source,
      chunkIndex: i,
      text: parts[i].trim(),
      metadata: JSON.stringify(metadata),
      vector,
      embeddingModel: active.embeddingModel,
      embeddingVersion: active.embeddingVersion,
      contentHash,
      createdAt: now,
      updatedAt: now,
    });
  }

  if (table) {
    await table.delete(`source = '${escapeSqlString(source)}'`);
  }
  const targetTable = table || await ensureDocsTable(normalizedTopicKey, rows);
  await targetTable.add(rows);

  return { chunksStored: rows.length, unchanged: false };
}

export async function indexDocs(topicKey: string, inputs: string[], options: { replace?: boolean } = {}): Promise<IndexDocsResult> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const sources: LoadedSource[] = [];
  const urlSession = createUrlLoadSession();
  try {
    for (const input of inputs) {
      if (isHttpUrl(input)) {
        sources.push(await urlSession.load(input));
        continue;
      }
      try {
        sources.push(...await loadDocumentsFromPath(input));
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sources.push({ source: input, contentHash: '', documents: [], skipped: true, reason: `failed to read path: ${message}` });
      }
    }
    return await indexLoadedSources(normalizedTopicKey, inputs, sources, options);
  } finally {
    await urlSession.close();
  }
}

async function indexLoadedSources(
  normalizedTopicKey: string,
  inputs: string[],
  sources: LoadedSource[],
  options: { replace?: boolean },
): Promise<IndexDocsResult> {
  const skipped = sources
    .filter((source) => source.skipped)
    .map((source) => ({ source: source.source, reason: source.reason ?? 'unknown' }));
  const valid = sources.filter((source) => !source.skipped);

  if (valid.length === 0) {
    return {
      topicKey: normalizedTopicKey,
      inputs,
      filesScanned: sources.length,
      chunksStored: 0,
      unchanged: 0,
      skipped,
    };
  }

  const active = await getActiveEmbeddingTuple();
  const activeVectorDimension = await getActiveEmbeddingDimension();
  const seen = new Set<string>();
  const uniqueValid = valid.filter((source) => {
    if (seen.has(source.source)) {
      return false;
    }
    seen.add(source.source);
    return true;
  });

  const table = await getReadyDocsTable(normalizedTopicKey);
  const existingHashes = new Map<string, string>();
  const existingSources = new Set<string>();
  const tableVectorDimension = table ? await getDocsVectorDimension(table) : null;
  if (table) {
    const rows = await table.query().select(['source', 'contentHash', 'embeddingModel', 'embeddingVersion'] as string[]).toArray();
    for (const row of rows) {
      const source = String(row.source);
      existingSources.add(source);
      existingHashes.set(source, `${String(row.contentHash)}|${String(row.embeddingModel ?? '')}|${String(row.embeddingVersion ?? '')}|${tableVectorDimension ?? ''}`);
    }
  }

  const dedupKey = (source: LoadedSource) => `${source.contentHash}|${active.embeddingModel}|${active.embeddingVersion}|${activeVectorDimension}`;
  const toIndex = uniqueValid.filter((source) => options.replace || existingHashes.get(source.source) !== dedupKey(source));
  const unchanged = uniqueValid.length - toIndex.length;

  const dimensionMismatch = tableVectorDimension !== null && tableVectorDimension !== activeVectorDimension;
  if (dimensionMismatch && table) {
    const incomingSources = new Set(uniqueValid.map((source) => source.source));
    const coversExistingCollection = [...existingSources].every((source) => incomingSources.has(source));
    if (!options.replace && !coversExistingCollection) {
      throw new Error(
        `Doc collection '${normalizedTopicKey}' uses vector dim ${tableVectorDimension} but active model emits ${activeVectorDimension}. ` +
        `Reindex the full collection or rerun with --replace.`
      );
    }
    await dropDocsTable(normalizedTopicKey);
  }

  if (options.replace && table) {
    const retainedSources = new Set(sources.map((source) => source.source));

    // `--replace` keeps a directory index in sync. A stale source is purged only
    // when a *successfully scanned* directory in THIS call is its ancestor scope
    // and it is no longer present. Descendants of failed directory scans are
    // protected (never purged), and passing only individual file paths declares
    // no directory scope — so re-indexing one edited file must not wipe out
    // unchanged sibling files.
    const directoryRoots = new Set<string>();
    for (const input of inputs) {
      if (isHttpUrl(input)) {
        continue;
      }
      try {
        if ((await stat(input)).isDirectory()) {
          directoryRoots.add(path.resolve(input));
        }
      } catch {
        // Unreadable/deleted path: existing descendants stay protected via failedPathRoots below.
      }
    }
    const failedPathRoots = sources
      .filter((source) => source.skipped && !isHttpUrl(source.source) && source.reason?.startsWith('failed to read path:'))
      .map((source) => path.resolve(source.source));

    const staleSources = [...existingHashes.keys()].filter((source) => (
      !retainedSources.has(source)
      && !failedPathRoots.some((root) => isPathWithin(source, root))
      && directoryRoots.size > 0
      && [...directoryRoots].some((root) => isPathWithin(source, root))
    ));
    for (const staleSource of staleSources) {
      await table.delete(`source = '${escapeSqlString(staleSource)}'`);
    }
  }

  if (toIndex.length === 0) {
    return {
      topicKey: normalizedTopicKey,
      inputs,
      filesScanned: sources.length,
      chunksStored: 0,
      unchanged,
      skipped,
    };
  }

  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: Math.max(DOCS_CHUNK_SIZE, DOCS_CHUNK_OVERLAP + 1),
    chunkOverlap: DOCS_CHUNK_OVERLAP,
    separators: ['\n\n', '\n', '.', '。', '!', '！', '?', '？', ' ', ''],
  });
  const now = new Date().toISOString();

  let chunksStored = 0;
  let targetTable = dimensionMismatch ? null : table;
  for (const source of toIndex) {
    const chunks = await splitSourceIntoChunks(source, splitter);
    if (existingHashes.has(source.source) && targetTable) {
      await targetTable.delete(`source = '${escapeSqlString(source.source)}'`);
    }

    const rows: DocChunkRow[] = [];
    for (let chunkIndex = 0; chunkIndex < chunks.length; chunkIndex += 1) {
      const title = chunks[chunkIndex].metadata.title;
      const vector = await embed(buildDocChunkEmbeddingText({
        text: chunks[chunkIndex].text,
        title: typeof title === 'string' ? title : path.basename(source.source),
      }));
      rows.push({
        id: randomUUID(),
        topicKey: normalizedTopicKey,
        source: source.source,
        chunkIndex,
        text: chunks[chunkIndex].text,
        metadata: JSON.stringify(chunks[chunkIndex].metadata),
        vector,
        embeddingModel: active.embeddingModel,
        embeddingVersion: active.embeddingVersion,
        contentHash: source.contentHash,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (rows.length > 0) {
      if (targetTable) {
        await targetTable.add(rows);
      } else {
        targetTable = await ensureDocsTable(normalizedTopicKey, rows);
      }
      chunksStored += rows.length;
    }
  }

  return {
    topicKey: normalizedTopicKey,
    inputs,
    filesScanned: sources.length,
    chunksStored,
    unchanged,
    skipped,
  };
}

function isPathWithin(source: string, root: string): boolean {
  if (isHttpUrl(source)) {
    return false;
  }
  const relative = path.relative(root, path.resolve(source));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function splitSourceIntoChunks(source: LoadedSource, splitter: RecursiveCharacterTextSplitter): Promise<Array<{ text: string; metadata: Record<string, unknown> }>> {
  const chunks: Array<{ text: string; metadata: Record<string, unknown> }> = [];
  for (const document of source.documents) {
    const metadata = { ...document.metadata };
    if (metadata.format === 'csv') {
      const text = document.pageContent.trim();
      if (text) {
        chunks.push({ text, metadata });
      }
      continue;
    }
    const parts = await splitter.splitText(document.pageContent);
    for (const part of parts) {
      const text = part.trim();
      if (text) {
        chunks.push({ text, metadata });
      }
    }
  }
  return chunks;
}

function requireTopicKey(topicKey?: string | null): string {
  const normalizedTopicKey = topicKey?.trim();
  if (!normalizedTopicKey) {
    throw new Error('topicKey is required. Pass --topic <topicKey>.');
  }
  return normalizedTopicKey;
}
