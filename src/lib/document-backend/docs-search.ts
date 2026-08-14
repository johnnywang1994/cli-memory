import { buildQueryEmbeddingText } from '../memory-backend/embedding';
import { embed } from '../memory-backend/ollama';
import { DOC_CHUNK_COLUMNS, getReadyDocsTable, toDocChunkRecord, type DocChunkRecord } from './docs-db';

export type SearchDocsResult = {
  topicKey: string;
  query: string;
  total: number;
  chunks: DocChunkRecord[];
};

export type SearchDocsOptions = {
  limit?: number;
  source?: string;
};

export async function searchDocs(topicKey: string, query: string, options: SearchDocsOptions = {}): Promise<SearchDocsResult> {
  const normalizedTopicKey = requireTopicKey(topicKey);
  const normalizedQuery = query.trim();
  if (!normalizedQuery) {
    throw new Error('query is required');
  }

  const table = await getReadyDocsTable(normalizedTopicKey);
  if (!table) {
    return { topicKey: normalizedTopicKey, query: normalizedQuery, total: 0, chunks: [] };
  }

  const limit = Math.max(1, Math.floor(options.limit ?? 10));
  const baseCandidates = Math.max(limit * 3, limit);
  const candidateLimit = Math.min(500, Math.max(baseCandidates, options.source ? 100 : 50));
  const queryVector = await embed(buildQueryEmbeddingText(normalizedQuery));
  const [vectorRows, ftsRows] = await Promise.all([
    table.vectorSearch(queryVector)
      .column('vector')
      .limit(candidateLimit)
      .select([...DOC_CHUNK_COLUMNS, '_distance'] as unknown as string[])
      .toArray(),
    table.search(normalizedQuery, 'fts', 'text')
      .limit(candidateLimit)
      .select([...DOC_CHUNK_COLUMNS, '_score'] as unknown as string[])
      .toArray(),
  ]) as [Record<string, unknown>[], Record<string, unknown>[]];

  const sourceFiltered = (rows: Record<string, unknown>[]) => {
    if (!options.source) {
      return rows;
    }
    const needle = options.source.toLowerCase();
    return rows.filter((row) => String(row.source ?? '').toLowerCase().includes(needle));
  };

  const chunks = mergeChunks(sourceFiltered(vectorRows), sourceFiltered(ftsRows), limit);

  return { topicKey: normalizedTopicKey, query: normalizedQuery, total: chunks.length, chunks };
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