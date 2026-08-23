import { DOC_CHUNK_COLUMNS, escapeSqlString, dropDocsTable, getDocsDb, getDocsVectorDimension, getReadyDocsTable, listDocsTables, toDocChunkRecord } from './document-backend/docs-db';
import { indexDocs as runIndexDocs, indexChunks } from './document-backend/docs-index';
import { searchDocs as runSearchDocs } from './document-backend/docs-search';
import { buildCompatibilityClause, getActiveEmbeddingDimension, getActiveEmbeddingTuple } from './memory-backend/embedding';

export type { IndexDocsResult } from './document-backend/docs-index';
export type { SearchDocsResult, SearchDocsOptions } from './document-backend/docs-search';
export type { DocChunkRecord } from './document-backend/docs-db';

export async function indexDocs(topicKey: string, inputs: string[], options: { replace?: boolean } = {}) {
  return runIndexDocs(topicKey, inputs, options);
}

export async function indexDocContent(topicKey: string, content: string, options: { source?: string; title?: string; format?: 'text' | 'html'; replace?: boolean } = {}): Promise<import('./document-backend/docs-index').IndexDocsResult> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const source = options.source ?? `raw-content:${Date.now()}`;
  const title = options.title ?? '';
  const format = options.format ?? 'text';

  if (!content.trim()) {
    throw new Error('content must not be empty');
  }

  const { createHash } = await import('crypto');
  const contentHash = createHash('sha256').update(content, 'utf-8').digest('hex');

  const result = await indexChunks({
    topicKey: normalizedTopicKey,
    source,
    content,
    metadata: { title, url: source, format },
    contentHash,
    replace: options.replace,
  });

  return {
    topicKey: normalizedTopicKey,
    inputs: [source],
    filesScanned: 1,
    chunksStored: result.chunksStored,
    unchanged: result.unchanged ? 1 : 0,
    skipped: [],
  };
}

export async function searchDocs(topicKey: string, query: string, options: import('./document-backend/docs-search').SearchDocsOptions = {}) {
  return runSearchDocs(topicKey, query, options);
}

export type DocSourceSummary = {
  source: string;
  chunkCount: number;
  updatedAt: string;
};

export type DocSourceBundle = {
  source: string;
  chunkCount: number;
  updatedAt: string;
  chunkIndexes: number[];
  chunks: import('./document-backend/docs-db').DocChunkRecord[];
  text: string;
};

export type DocVectorCompatibility = {
  activeEmbedding: { embeddingModel: string; embeddingVersion: string };
  compatibleCount: number;
  incompatibleCount: number;
  legacyCount: number;
  storedVectorDimension?: number;
  activeVectorDimension?: number;
};

const LEGACY_VECTOR_PROVENANCE_CLAUSE = "(embeddingModel IS NULL OR embeddingModel = '' OR embeddingVersion IS NULL OR embeddingVersion = '')";

export async function listDocs(topicKey: string): Promise<{
  topicKey: string;
  total: number;
  sources: DocSourceSummary[];
  vectorCompatibility?: DocVectorCompatibility;
}> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyDocsTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, total: 0, sources: [] };
  }

  const rows = await table.query().select(['source', 'updatedAt'] as string[]).toArray();
  const bySource = new Map<string, { count: number; updatedAt: string }>();
  for (const row of rows) {
    const source = String(row.source ?? '');
    if (!source) {
      continue;
    }
    const current = bySource.get(source) ?? { count: 0, updatedAt: '' };
    current.count += 1;
    const updatedAt = String(row.updatedAt ?? '');
    if (updatedAt > current.updatedAt) {
      current.updatedAt = updatedAt;
    }
    bySource.set(source, current);
  }

  const sources = [...bySource.entries()]
    .map(([source, summary]) => ({ source, chunkCount: summary.count, updatedAt: summary.updatedAt }))
    .sort((left, right) => left.source.localeCompare(right.source));
  return {
    topicKey: normalizedTopicKey,
    total: rows.length,
    sources,
    ...await buildVectorCompatibilityMetadata(table),
  };
}

export async function browseDocs(topicKey: string): Promise<{
  topicKey: string;
  total: number;
  sources: DocSourceBundle[];
  vectorCompatibility?: DocVectorCompatibility;
}> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyDocsTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, total: 0, sources: [] };
  }

  const rows = await table.query().select(DOC_CHUNK_COLUMNS as unknown as string[]).toArray();
  const bySource = new Map<string, { updatedAt: string; chunks: import('./document-backend/docs-db').DocChunkRecord[] }>();
  for (const row of rows) {
    const chunk = toDocChunkRecord(row as Record<string, unknown>);
    if (!chunk.source) {
      continue;
    }
    const current = bySource.get(chunk.source) ?? { updatedAt: '', chunks: [] };
    current.chunks.push(chunk);
    const updatedAt = String((row as Record<string, unknown>).updatedAt ?? '');
    if (updatedAt > current.updatedAt) {
      current.updatedAt = updatedAt;
    }
    bySource.set(chunk.source, current);
  }

  const sources = [...bySource.entries()]
    .map(([source, value]) => {
      const chunks = value.chunks.sort((left, right) => left.chunkIndex - right.chunkIndex);
      return {
        source,
        chunkCount: chunks.length,
        updatedAt: value.updatedAt,
        chunkIndexes: chunks.map((chunk) => chunk.chunkIndex),
        chunks,
        text: chunks.map((chunk) => chunk.text).join('\n\n'),
      } satisfies DocSourceBundle;
    })
    .sort((left, right) => left.source.localeCompare(right.source));
  return {
    topicKey: normalizedTopicKey,
    total: rows.length,
    sources,
    ...await buildVectorCompatibilityMetadata(table),
  };
}

export async function deleteDocs(topicKey: string): Promise<{ topicKey: string; deleted: boolean }> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const table = await getReadyDocsTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, deleted: false };
  }
  await dropDocsTable(normalizedTopicKey);
  return { topicKey: normalizedTopicKey, deleted: true };
}

export async function deleteDocSource(topicKey: string, source: string): Promise<{ topicKey: string; source: string; deleted: boolean }> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const normalizedSource = source.trim();
  if (!normalizedSource) {
    throw new Error('source is required');
  }
  const table = await getReadyDocsTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, source: normalizedSource, deleted: false };
  }
  await table.delete(`source = '${escapeSqlString(normalizedSource)}'`);
  return { topicKey: normalizedTopicKey, source: normalizedSource, deleted: true };
}

export type DocCollectionSummary = {
  topicKey: string;
  chunkCount: number;
  updatedAt: string;
};

export async function listDocCollections(): Promise<DocCollectionSummary[]> {
  const tables = await listDocsTables();
  const db = await getDocsDb();
  const collections = await Promise.all(
    tables.map(async ({ topicKey, tableName }) => {
      const table = await db.openTable(tableName);
      const chunkCount = await table.countRows();
      const updatedAtRows = await table.query().select(['updatedAt'] as string[]).toArray();
      const updatedAt = updatedAtRows.reduce((latest: string, row) => {
        const value = String(row.updatedAt ?? '');
        return value > latest ? value : latest;
      }, '');
      return { topicKey, chunkCount, updatedAt };
    }),
  );
  return collections.sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? ''));
}

function requireTopicKey(topicKey?: string | null): string {
  const normalizedTopicKey = topicKey?.trim();
  if (!normalizedTopicKey) {
    throw new Error('topicKey is required. Pass --topic <topicKey>.');
  }
  return normalizedTopicKey;
}

async function buildVectorCompatibilityMetadata(table: NonNullable<Awaited<ReturnType<typeof getReadyDocsTable>>>) {
  const activeEmbedding = await getActiveEmbeddingTuple();
  const [totalCount, compatibleCount, legacyCount, storedVectorDimension, activeVectorDimension] = await Promise.all([
    table.countRows(),
    table.countRows(buildCompatibilityClause(activeEmbedding)),
    table.countRows(LEGACY_VECTOR_PROVENANCE_CLAUSE),
    getDocsVectorDimension(table),
    getActiveEmbeddingDimension(),
  ]);
  const dimensionMismatch = storedVectorDimension !== null && storedVectorDimension !== activeVectorDimension;
  const incompatibleCount = dimensionMismatch
    ? Math.max(0, totalCount - legacyCount)
    : Math.max(0, totalCount - compatibleCount - legacyCount);
  if (legacyCount === 0 && incompatibleCount === 0 && !dimensionMismatch) {
    return {};
  }

  return {
    vectorCompatibility: {
      activeEmbedding,
      compatibleCount: dimensionMismatch ? 0 : compatibleCount,
      incompatibleCount,
      legacyCount,
      storedVectorDimension: storedVectorDimension ?? undefined,
      activeVectorDimension,
    } satisfies DocVectorCompatibility,
  };
}
