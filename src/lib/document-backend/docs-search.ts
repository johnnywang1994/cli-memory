import { buildQueryEmbeddingText, embed, getActiveEmbeddingDimension } from '../memory-backend/embedding';
import { RERANK_LIMIT, rerankResults } from '../reranker';
import { DOC_CHUNK_COLUMNS, escapeSqlString, getDocsVectorDimension, getReadyDocsTable, toDocChunkRecord, type DocChunkRecord } from './docs-db';

export type DocSourceMatch = {
  source: string;
  matchedChunkIndexes: number[];
  includedChunkIndexes: number[];
  totalChunks: number;
  chunks: DocChunkRecord[];
  text: string;
};

export type SearchDocsResult = {
  topicKey: string;
  query: string;
  total: number;
  sourceTotal: number;
  siblings: number;
  full: boolean;
  rerankApplied?: boolean;
  chunks: DocChunkRecord[];
  sources: DocSourceMatch[];
};

export type SearchDocsOptions = {
  limit?: number;
  source?: string;
  siblings?: number;
  full?: boolean;
  rerank?: boolean;
};

export async function searchDocs(topicKey: string, query: string, options: SearchDocsOptions = {}): Promise<SearchDocsResult> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    throw new Error('query is required');
  }

  const table = await getReadyDocsTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, query: normalizedQuery, total: 0, sourceTotal: 0, siblings: clampSiblings(options.siblings), full: options.full === true, ...(options.rerank ? { rerankApplied: false } : {}), chunks: [], sources: [] };
  }

  const limit = Math.max(1, Math.floor(options.limit ?? 10));
  const siblings = clampSiblings(options.siblings);
  const full = options.full === true;
  const baseCandidates = Math.max(limit * 3, limit);
  const candidateLimit = Math.min(500, Math.max(baseCandidates, options.source ? 100 : 50));
  const [storedVectorDimension, activeVectorDimension] = await Promise.all([
    getDocsVectorDimension(table),
    getActiveEmbeddingDimension(),
  ]);
  const ftsPromise = table.search(normalizedQuery, 'fts', 'text')
    .limit(candidateLimit)
    .select([...DOC_CHUNK_COLUMNS, '_score'] as unknown as string[])
    .toArray();
  const vectorPromise = storedVectorDimension !== null && storedVectorDimension !== activeVectorDimension
    ? Promise.resolve([] as Record<string, unknown>[])
    : embed(buildQueryEmbeddingText(normalizedQuery)).then((queryVector) => table.vectorSearch(queryVector)
      .column('vector')
      .limit(candidateLimit)
      .select([...DOC_CHUNK_COLUMNS, '_distance'] as unknown as string[])
      .toArray());
  const [vectorRows, ftsRows] = await Promise.all([vectorPromise, ftsPromise]) as [Record<string, unknown>[], Record<string, unknown>[]];

  const sourceFiltered = (rows: Record<string, unknown>[]) => {
    if (!options.source) {
      return rows;
    }
    const needle = options.source.toLowerCase();
    return rows.filter((row) => String(row.source ?? '').toLowerCase().includes(needle));
  };

  const ranked = mergeChunks(sourceFiltered(vectorRows), sourceFiltered(ftsRows), options.rerank ? Math.max(limit, RERANK_LIMIT) : limit);
  const reranked = options.rerank ? await rerankResults(normalizedQuery, ranked, ({ text }) => text) : undefined;
  const chunks = reranked ? reranked.results.slice(0, limit) : ranked;
  const sources = await assembleSources(table, chunks, { siblings, full });

  return { topicKey: normalizedTopicKey, query: normalizedQuery, total: chunks.length, sourceTotal: sources.length, siblings, full, ...(reranked ? { rerankApplied: reranked.rerankApplied } : {}), chunks, sources };
}

function mergeChunks(vectorRows: Record<string, unknown>[], ftsRows: Record<string, unknown>[], limit: number): DocChunkRecord[] {
  const merged = new Map<string, { row: Record<string, unknown>; vectorRank?: number; ftsRank?: number; reciprocalRank: number }>();

  const applyRanks = (rows: Record<string, unknown>[], key: 'vectorRank' | 'ftsRank') => {
    rows.forEach((row, index) => {
      const id = String(row.id ?? '');
      if (!id) {
        return;
      }
      const existing = merged.get(id) ?? { row, reciprocalRank: 0 };
      existing.row ??= row;
      existing[key] = index + 1;
      existing.reciprocalRank += 1 / (60 + index + 1);
      merged.set(id, existing);
    });
  };

  applyRanks(vectorRows, 'vectorRank');
  applyRanks(ftsRows, 'ftsRank');

  return [...merged.values()]
    .map((entry) => ({
      ...toDocChunkRecord(entry.row),
      vectorRank: entry.vectorRank,
      ftsRank: entry.ftsRank,
      hybridScore: entry.reciprocalRank,
    }))
    .sort((left, right) => (right.hybridScore ?? 0) - (left.hybridScore ?? 0))
    .slice(0, limit);
}

function requireTopicKey(topicKey?: string | null): string {
  const normalizedTopicKey = topicKey?.trim();
  if (!normalizedTopicKey) {
    throw new Error('topicKey is required. Pass --topic <topicKey>.');
  }
  return normalizedTopicKey;
}

function clampSiblings(value?: number): number {
  if (value === undefined) {
    return 1;
  }
  if (!Number.isFinite(value)) {
    return 1;
  }
  return Math.max(0, Math.min(10, Math.floor(value)));
}

async function assembleSources(
  table: NonNullable<Awaited<ReturnType<typeof getReadyDocsTable>>>,
  chunks: DocChunkRecord[],
  options: { siblings: number; full: boolean },
): Promise<DocSourceMatch[]> {
  const matchesBySource = new Map<string, number[]>();
  for (const chunk of chunks) {
    const current = matchesBySource.get(chunk.source) ?? [];
    current.push(chunk.chunkIndex);
    matchesBySource.set(chunk.source, current);
  }

  const results: DocSourceMatch[] = [];
  for (const [source, matchedChunkIndexes] of matchesBySource.entries()) {
    const sourceRows = await table
      .query()
      .where(`source = '${escapeSqlString(source)}'`)
      .select(DOC_CHUNK_COLUMNS as unknown as string[])
      .toArray();
    const sourceChunks = sourceRows
      .map((row) => toDocChunkRecord(row as Record<string, unknown>))
      .sort((left, right) => left.chunkIndex - right.chunkIndex);
    const includedChunks = options.full ? sourceChunks : sliceSiblingChunks(sourceChunks, matchedChunkIndexes, options.siblings);
    results.push({
      source,
      matchedChunkIndexes: [...new Set(matchedChunkIndexes)].sort((left, right) => left - right),
      includedChunkIndexes: includedChunks.map((chunk) => chunk.chunkIndex),
      totalChunks: sourceChunks.length,
      chunks: includedChunks,
      text: includedChunks.map((chunk) => chunk.text).join('\n\n'),
    });
  }
  return results;
}

function sliceSiblingChunks(chunks: DocChunkRecord[], matchedChunkIndexes: number[], siblings: number): DocChunkRecord[] {
  const matched = new Set(matchedChunkIndexes);
  const included = new Set<number>();
  for (const chunk of chunks) {
    if (!matched.has(chunk.chunkIndex)) {
      continue;
    }
    for (let index = chunk.chunkIndex - siblings; index <= chunk.chunkIndex + siblings; index += 1) {
      included.add(index);
    }
  }
  return chunks.filter((chunk) => included.has(chunk.chunkIndex));
}
