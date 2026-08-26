import * as lancedb from '@lancedb/lancedb';
import { DOCS_DB_URI, DOCS_TABLE_PREFIX } from '../memory-backend/config';

export type DocChunkRow = {
  id: string;
  topicKey: string;
  source: string;
  chunkIndex: number;
  text: string;
  metadata: string;
  vector: number[];
  embeddingModel: string;
  embeddingVersion: string;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
};

export type DocChunkRecord = {
  id: string;
  topicKey: string;
  source: string;
  chunkIndex: number;
  text: string;
  metadata: Record<string, unknown>;
  distance?: number;
  hybridScore?: number;
};

export const DOC_CHUNK_COLUMNS = [
  'id',
  'topicKey',
  'source',
  'chunkIndex',
  'text',
  'metadata',
  'embeddingModel',
  'embeddingVersion',
  'contentHash',
  'createdAt',
  'updatedAt',
] as const;

const REQUIRED_FIELDS: Array<lancedb.AddColumnsSql> = [
  { name: 'metadata', valueSql: "'{}'" },
  { name: 'embeddingModel', valueSql: "''" },
  { name: 'embeddingVersion', valueSql: "''" },
  { name: 'contentHash', valueSql: "''" },
  { name: 'createdAt', valueSql: "coalesce(updatedAt, '')" },
];

const INDEX_BUILDERS: Array<{ name: string; create: (table: lancedb.Table) => Promise<void> }> = [
  { name: 'doc_text_idx', create: (table) => table.createIndex('text', { config: lancedb.Index.fts() }) },
  { name: 'doc_source_idx', create: (table) => table.createIndex('source') },
];

let docsDbPromise: Promise<lancedb.Connection> | null = null;

function encodeTopicKey(topicKey: string): string {
  return Buffer.from(topicKey, 'utf8').toString('hex');
}

function decodeTopicKey(encoded: string): string {
  return Buffer.from(encoded, 'hex').toString('utf8');
}

function getDocsTableName(topicKey: string): string {
  return `${DOCS_TABLE_PREFIX}${encodeTopicKey(topicKey.trim())}`;
}

export function getDocsDb(): Promise<lancedb.Connection> {
  if (!docsDbPromise) {
    docsDbPromise = lancedb.connect(DOCS_DB_URI);
  }
  return docsDbPromise;
}

export async function getDocsTable(topicKey: string): Promise<lancedb.Table | null> {
  const db = await getDocsDb();
  const tableName = getDocsTableName(topicKey);
  const tableNames = await db.tableNames();
  if (!tableNames.includes(tableName)) {
    return null;
  }
  return db.openTable(tableName);
}

export async function listDocsTables(): Promise<Array<{ topicKey: string; tableName: string }>> {
  const db = await getDocsDb();
  const tableNames = await db.tableNames();
  return tableNames
    .filter((name) => name.startsWith(DOCS_TABLE_PREFIX))
    .map((tableName) => ({
      tableName,
      topicKey: decodeTopicKey(tableName.slice(DOCS_TABLE_PREFIX.length)),
    }))
    .sort((left, right) => left.topicKey.localeCompare(right.topicKey));
}

export function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

function listMissingFields(schema: { fields: Array<{ name: string }> }): Array<lancedb.AddColumnsSql> {
  const existing = new Set(schema.fields.map((field) => field.name));
  return REQUIRED_FIELDS.filter((field) => !existing.has(field.name));
}

async function ensureDocsSchema(table: lancedb.Table): Promise<void> {
  const schema = await table.schema();
  const missing = listMissingFields(schema);
  if (missing.length > 0) {
    await table.addColumns(missing);
  }
}

async function ensureDocsIndices(table: lancedb.Table): Promise<void> {
  const existing = new Set((await table.listIndices()).map((index) => index.name));
  for (const indexBuilder of INDEX_BUILDERS) {
    if (existing.has(indexBuilder.name)) {
      continue;
    }
    try {
      await indexBuilder.create(table);
    } catch (error) {
      console.error(`Failed to create index ${indexBuilder.name}:`, error);
    }
  }
}

export async function getReadyDocsTable(topicKey: string): Promise<lancedb.Table | null> {
  const table = await getDocsTable(topicKey);
  if (!table) {
    return null;
  }
  await ensureDocsSchema(table);
  await ensureDocsIndices(table);
  return table;
}

export async function ensureDocsTable(topicKey: string, rows: DocChunkRow[]): Promise<lancedb.Table> {
  const db = await getDocsDb();
  const tableName = getDocsTableName(topicKey);
  const existing = await getDocsTable(topicKey);
  if (existing) {
    await ensureDocsSchema(existing);
    return existing;
  }
  const table = await db.createTable(tableName, rows, { mode: 'create' });
  await ensureDocsSchema(table);
  await ensureDocsIndices(table);
  return table;
}

export async function dropDocsTable(topicKey: string): Promise<void> {
  const db = await getDocsDb();
  const tableName = getDocsTableName(topicKey);
  await db.dropTable(tableName);
}

export async function getDocsVectorDimension(table: lancedb.Table): Promise<number | null> {
  const rows = await table.query().select(['vector'] as string[]).limit(1).toArray();
  const vector = rows[0]?.vector;
  if (Array.isArray(vector)) {
    return vector.length;
  }
  if (vector && typeof vector === 'object' && 'length' in vector && typeof vector.length === 'number') {
    return vector.length;
  }
  if (ArrayBuffer.isView(vector) && 'length' in vector && typeof vector.length === 'number') {
    return vector.length;
  }
  return null;
}

export function toDocChunkRecord(row: Record<string, unknown>): DocChunkRecord {
  const record: DocChunkRecord = {
    id: String(row.id ?? ''),
    topicKey: String(row.topicKey ?? ''),
    source: String(row.source ?? ''),
    chunkIndex: parseNumber(row.chunkIndex, 0),
    text: String(row.text ?? ''),
    metadata: parseMetadata(row.metadata),
    distance: typeof row._distance === 'number' ? row._distance : undefined,
    hybridScore: typeof row.hybridScore === 'number' ? row.hybridScore : undefined,
  };
  return record;
}

function parseNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

function parseMetadata(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || value.length === 0) {
    return {};
  }
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
