import * as lancedb from '@lancedb/lancedb';
import { DB_URI, TABLE_PREFIX } from './config';
import type { MemoryRow, MemoryRecord } from './types';
import {
  DEFAULT_CONFIDENCE,
  DEFAULT_DECAY,
  DEFAULT_IMPORTANCE,
  DEFAULT_STATUS,
  buildSearchableText,
  makeDelimitedText,
  normalizeAccessCount,
  normalizeConfidence,
  normalizeDecay,
  getMemoryTierForImportance,
  normalizeImportance,
  normalizeMemoryType,
  normalizePeople,
  normalizeStatus,
  normalizeTags,
  normalizeVersion,
  summarizeContent,
} from './utils';

let dbPromise: Promise<lancedb.Connection> | null = null;

export const MEMORY_SELECT_COLUMNS = [
  'id',
  'topicKey',
  'content',
  'summary',
  'memoryType',
  'importance',
  'tagsJson',
  'peopleJson',
  'status',
  'supersedesJson',
  'supersededByJson',
  'confidence',
  'sourceConversation',
  'source',
  'validFrom',
  'validTo',
  'createdAt',
  'updatedAt',
  'lastReviewedAt',
  'lastAccess',
  'accessCount',
  'decay',
  'version',
  'embeddingModel',
  'embeddingVersion',
] as const;

const REQUIRED_FIELDS: Array<lancedb.AddColumnsSql> = [
  { name: 'summary', valueSql: "''" },
  { name: 'memoryType', valueSql: "'Fact'" },
  { name: 'importance', valueSql: `${DEFAULT_IMPORTANCE}` },
  { name: 'tagsText', valueSql: "''" },
  { name: 'peopleJson', valueSql: "'[]'" },
  { name: 'peopleText', valueSql: "''" },
  { name: 'status', valueSql: `'${DEFAULT_STATUS}'` },
  { name: 'supersedesJson', valueSql: "'[]'" },
  { name: 'supersededByJson', valueSql: "'[]'" },
  { name: 'confidence', valueSql: `${DEFAULT_CONFIDENCE}` },
  { name: 'sourceConversation', valueSql: "''" },
  { name: 'source', valueSql: "''" },
  { name: 'validFrom', valueSql: "coalesce(createdAt, '')" },
  { name: 'validTo', valueSql: "''" },
  { name: 'lastReviewedAt', valueSql: "''" },
  { name: 'lastAccess', valueSql: "coalesce(updatedAt, createdAt, '')" },
  { name: 'accessCount', valueSql: '0' },
  { name: 'decay', valueSql: `${DEFAULT_DECAY}` },
  { name: 'version', valueSql: '1' },
  { name: 'searchableText', valueSql: 'content' },
  { name: 'embeddingModel', valueSql: "''" },
  { name: 'embeddingVersion', valueSql: "''" },
];

const BROKEN_NULL_TYPE_ID = 1;

const INDEX_BUILDERS: Array<{ name: string; create: (table: lancedb.Table) => Promise<void> }> = [
  { name: 'searchableText_idx', create: (table) => table.createIndex('searchableText', { config: lancedb.Index.fts() }) },
  { name: 'memoryType_idx', create: (table) => table.createIndex('memoryType') },
  { name: 'status_idx', create: (table) => table.createIndex('status') },
  { name: 'importance_idx', create: (table) => table.createIndex('importance') },
];

function encodeTopicKey(topicKey: string): string {
  return Buffer.from(topicKey, 'utf8').toString('hex');
}

function decodeTopicKey(encoded: string): string {
  return Buffer.from(encoded, 'hex').toString('utf8');
}

function getTopicTableName(topicKey: string): string {
  return `${TABLE_PREFIX}${encodeTopicKey(topicKey.trim())}`;
}

export function getDb(): Promise<lancedb.Connection> {
  if (!dbPromise) {
    dbPromise = lancedb.connect(DB_URI);
  }
  return dbPromise;
}

export async function getTopicTable(topicKey: string): Promise<lancedb.Table | null> {
  const db = await getDb();
  const tableName = getTopicTableName(topicKey);
  const tableNames = await db.tableNames();
  if (!tableNames.includes(tableName)) {
    return null;
  }
  return db.openTable(tableName);
}

export async function getReadyTopicTable(topicKey: string): Promise<lancedb.Table | null> {
  const table = await getTopicTable(topicKey);
  if (!table) {
    return null;
  }
  return ensureTableReady(topicKey, table);
}

function buildSchemaMigrationError(topicKey: string) {
  return new Error(`Topic '${topicKey}' requires schema migration. Run: cli-memory migrate-schema --topic ${topicKey}`);
}

export async function ensureTopicTable(topicKey: string, row: MemoryRow): Promise<lancedb.Table> {
  const db = await getDb();
  const tableName = getTopicTableName(topicKey);
  const existing = await getTopicTable(topicKey);
  if (existing) {
    return ensureTableReady(topicKey, existing);
  }
  const table = await db.createTable(tableName, [row], { mode: 'create' });
  return ensureTableReady(topicKey, table);
}

export async function listTopicTables(): Promise<Array<{ topicKey: string; tableName: string }>> {
  const db = await getDb();
  const tableNames = await db.tableNames();
  return tableNames
    .filter((name) => name.startsWith(TABLE_PREFIX))
    .map((tableName) => ({
      tableName,
      topicKey: decodeTopicKey(tableName.slice(TABLE_PREFIX.length)),
    }))
    .sort((left, right) => left.topicKey.localeCompare(right.topicKey));
}

export async function getMemoryById(topicKey: string, id: string): Promise<MemoryRecord | null> {
  const table = await getReadyTopicTable(topicKey);
  if (!table) {
    return null;
  }
  const rows = await table
    .query()
    .where(`id = '${escapeSqlString(id)}'`)
    .select(MEMORY_SELECT_COLUMNS as unknown as string[])
    .limit(1)
    .toArray();
  return rows.length > 0 ? toMemoryRecord(rows[0] as Record<string, unknown>) : null;
}

export async function getTopicVectorDimension(table: lancedb.Table): Promise<number | null> {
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

export function escapeSqlString(value: string): string {
  return value.replace(/'/g, "''");
}

function parseTags(value: unknown): string[] {
  if (typeof value !== 'string' || value.length === 0) {
    return [];
  }
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function parsePeople(value: unknown): string[] {
  return parseTags(value);
}

function parseIdList(value: unknown): string[] {
  return parseTags(value);
}

function parseString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value == null) {
    return fallback;
  }
  return String(value);
}

function parseNullableString(value: unknown): string | null {
  if (value == null) {
    return null;
  }
  const normalized = String(value).trim();
  return normalized.length > 0 ? normalized : null;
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

function inferStructuredValue(content: string, label: string): string | null {
  const match = content.match(new RegExp(`^${label}:\\s*(.+)$`, 'im'));
  return match?.[1]?.trim() || null;
}

function buildMigratedValues(row: Record<string, unknown>) {
  const content = parseString(row.content);
  const tags = normalizeTags(parseTags(row.tagsJson));
  const people = normalizePeople(parsePeople(row.peopleJson));
  const inferredSummary = inferStructuredValue(content, 'Summary');
  const inferredType = inferStructuredValue(content, 'Type');
  const inferredImportance = inferStructuredValue(content, 'Importance');
  const rawSummary = parseString(row.summary).trim();
  const rawMemoryType = parseString(row.memoryType).trim();
  const rawImportance = parseNumber(row.importance, Number.NaN);
  const summary = rawSummary || inferredSummary || summarizeContent(content);
  const memoryType = normalizeMemoryType(inferredType && (!rawMemoryType || rawMemoryType === 'Fact') ? inferredType : rawMemoryType || 'Fact');
  const importance = normalizeImportance(
    Number.isFinite(rawImportance) && !(inferredImportance && rawImportance === DEFAULT_IMPORTANCE)
      ? rawImportance
      : Number(inferredImportance ?? DEFAULT_IMPORTANCE)
  );
  const status = normalizeStatus(parseString(row.status, DEFAULT_STATUS));
  const supersedes = normalizeTags(parseIdList((row as Record<string, unknown>).supersedesJson));
  const supersededBy = normalizeTags(parseIdList((row as Record<string, unknown>).supersededByJson));
  const confidence = normalizeConfidence(parseNumber(row.confidence, DEFAULT_CONFIDENCE));
  const sourceConversation = parseNullableString(row.sourceConversation);
  const createdAt = parseString(row.createdAt, new Date().toISOString());
  const validFrom = parseString((row as Record<string, unknown>).validFrom, createdAt);
  const validTo = parseNullableString((row as Record<string, unknown>).validTo);
  const updatedAt = parseString(row.updatedAt, createdAt);
  const lastReviewedAt = parseNullableString((row as Record<string, unknown>).lastReviewedAt);
  const lastAccess = parseString(row.lastAccess, updatedAt);
  const accessCount = normalizeAccessCount(parseNumber(row.accessCount, 0));
  const decay = normalizeDecay(parseNumber(row.decay, DEFAULT_DECAY));
  const version = normalizeVersion(parseNumber(row.version, 1));

  return {
    summary,
    memoryType,
    importance,
    tagsJson: JSON.stringify(tags),
    tagsText: makeDelimitedText(tags),
    peopleJson: JSON.stringify(people),
    peopleText: makeDelimitedText(people),
    status,
    supersedesJson: JSON.stringify(supersedes),
    supersededByJson: JSON.stringify(supersededBy),
    confidence,
    sourceConversation: sourceConversation ?? '',
    validFrom,
    validTo: validTo ?? '',
    lastReviewedAt: lastReviewedAt ?? '',
    lastAccess,
    accessCount,
    decay,
    version,
    embeddingModel: parseString((row as Record<string, unknown>).embeddingModel ?? (row as Record<string, unknown>).embeddingModelText, ''),
    embeddingVersion: parseString((row as Record<string, unknown>).embeddingVersion ?? (row as Record<string, unknown>).embeddingVersionText, ''),
    searchableText: buildSearchableText({
      summary,
      content,
      memoryType,
      tags,
      people,
      status,
      sourceConversation,
    }),
  };
}

function fieldHasBrokenNullType(field: { type?: { typeId?: number } }) {
  return field.type?.typeId === BROKEN_NULL_TYPE_ID;
}

function schemaNeedsTopicMigration(schema: { fields: Array<{ name: string; type?: { typeId?: number } }> }) {
  const fieldMap = new Map(schema.fields.map((field) => [field.name, field]));
  if (fieldMap.has('embeddingModelText') || fieldMap.has('embeddingVersionText')) {
    return true;
  }
  const embeddingModelField = fieldMap.get('embeddingModel');
  const embeddingVersionField = fieldMap.get('embeddingVersion');
  const sourceConversationField = fieldMap.get('sourceConversation');
  const lastReviewedAtField = fieldMap.get('lastReviewedAt');
  return Boolean(
    (embeddingModelField && fieldHasBrokenNullType(embeddingModelField))
    || (embeddingVersionField && fieldHasBrokenNullType(embeddingVersionField))
    || (sourceConversationField && fieldHasBrokenNullType(sourceConversationField))
    || (lastReviewedAtField && fieldHasBrokenNullType(lastReviewedAtField))
  );
}

function listMissingRequiredFields(schema: { fields: Array<{ name: string }> }) {
  const existingColumns = new Set(schema.fields.map((field) => field.name));
  return REQUIRED_FIELDS.filter((field) => !existingColumns.has(field.name));
}

function parseVector(value: unknown): number[] {
  const raw = Array.isArray(value)
    ? value
    : ArrayBuffer.isView(value)
      ? Array.from(value as unknown as ArrayLike<unknown>)
      : value && typeof (value as { [Symbol.iterator]?: () => Iterator<unknown> })[Symbol.iterator] === 'function'
        ? Array.from(value as Iterable<unknown>)
        : value && typeof (value as { toArray?: () => unknown[] }).toArray === 'function'
          ? Array.from((value as { toArray: () => unknown[] }).toArray())
          : [];
  return raw.filter((item): item is number => typeof item === 'number' && Number.isFinite(item));
}

function buildRecreatedRow(topicKey: string, row: Record<string, unknown>): MemoryRow {
  const migrated = buildMigratedValues(row);
  const createdAt = parseString(row.createdAt, new Date().toISOString());
  const updatedAt = parseString(row.updatedAt, createdAt);
  const lastAccess = parseString(row.lastAccess, updatedAt);
  return {
    id: parseString(row.id),
    topicKey: parseString(row.topicKey, topicKey),
    content: parseString(row.content),
    summary: migrated.summary,
    memoryType: migrated.memoryType,
    importance: migrated.importance,
    tagsJson: migrated.tagsJson,
    tagsText: migrated.tagsText,
    peopleJson: migrated.peopleJson,
    peopleText: migrated.peopleText,
    status: migrated.status,
    supersedesJson: migrated.supersedesJson,
    supersededByJson: migrated.supersededByJson,
    confidence: migrated.confidence,
    sourceConversation: migrated.sourceConversation ?? '',
    source: parseNullableString(row.source) ?? '',
    validFrom: migrated.validFrom,
    validTo: migrated.validTo ?? '',
    createdAt,
    updatedAt,
    lastReviewedAt: migrated.lastReviewedAt ?? '',
    lastAccess,
    accessCount: migrated.accessCount,
    decay: migrated.decay,
    version: migrated.version,
    searchableText: migrated.searchableText,
    embeddingModel: parseString((migrated as Record<string, unknown>).embeddingModel, ''),
    embeddingVersion: parseString((migrated as Record<string, unknown>).embeddingVersion, ''),
    vector: parseVector(row.vector),
  };
}

async function rebuildTopicTable(topicKey: string, table: lancedb.Table): Promise<lancedb.Table> {
  const rows = (await table.query().toArray()).map((row) => buildRecreatedRow(topicKey, row as Record<string, unknown>));
  const db = await getDb();
  const tableName = getTopicTableName(topicKey);
  await db.dropTable(tableName);
  return db.createTable(tableName, rows, { mode: 'create' });
}

export async function migrateTopicTableSchema(topicKey: string): Promise<{ topicKey: string; migrated: boolean; reason: string }> {
  const table = await getTopicTable(topicKey);
  if (!table) {
    return { topicKey, migrated: false, reason: 'missing' };
  }

  const schema = await table.schema();
  if (schemaNeedsTopicMigration(schema)) {
    await rebuildTopicTable(topicKey, table);
    const rebuilt = await getTopicTable(topicKey);
    if (!rebuilt) {
      throw new Error(`Failed to reopen rebuilt topic '${topicKey}'`);
    }
    await ensureTableReady(topicKey, rebuilt, { allowMigration: true });
    return { topicKey, migrated: true, reason: 'rebuilt' };
  }

  if (listMissingRequiredFields(schema).length > 0) {
    await ensureTableReady(topicKey, table, { allowMigration: true });
    return { topicKey, migrated: true, reason: 'updated' };
  }

  await ensureTableReady(topicKey, table, { allowMigration: true });
  return { topicKey, migrated: false, reason: 'up-to-date' };
}

async function ensureTableSchema(topicKey: string, table: lancedb.Table, options: { allowMigration?: boolean } = {}): Promise<lancedb.Table> {
  const schema = await table.schema();
  if (schemaNeedsTopicMigration(schema)) {
    if (!options.allowMigration) {
      throw buildSchemaMigrationError(topicKey);
    }
    return rebuildTopicTable(topicKey, table);
  }
  const missingFields = listMissingRequiredFields(schema);
  if (missingFields.length === 0) {
    return table;
  }

  if (!options.allowMigration) {
    throw buildSchemaMigrationError(topicKey);
  }

  await table.addColumns(missingFields);

  const rows = await table.query().toArray();
  for (const rawRow of rows) {
    const row = rawRow as Record<string, unknown>;
    const id = parseString(row.id);
    if (!id) {
      continue;
    }
    await table.update({
      where: `id = '${escapeSqlString(id)}'`,
      values: buildMigratedValues(row),
    });
  }
  return table;
}

async function ensureTableIndices(table: lancedb.Table): Promise<void> {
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

async function ensureTableReady(topicKey: string, table: lancedb.Table, options: { allowMigration?: boolean } = {}): Promise<lancedb.Table> {
  const readyTable = await ensureTableSchema(topicKey, table, options);
  await ensureTableIndices(readyTable);
  return readyTable;
}

export function toMemoryRecord(row: Record<string, unknown>): MemoryRecord {
  const distanceValue = row._distance;
  return {
    id: String(row.id ?? ''),
    topicKey: String(row.topicKey ?? ''),
    content: String(row.content ?? ''),
    summary: parseString(row.summary, summarizeContent(parseString(row.content))),
    memoryType: normalizeMemoryType(parseString(row.memoryType, 'Fact')),
    importance: normalizeImportance(parseNumber(row.importance, DEFAULT_IMPORTANCE)),
    tier: getMemoryTierForImportance(normalizeImportance(parseNumber(row.importance, DEFAULT_IMPORTANCE))),
    tags: parseTags(row.tagsJson),
    people: parsePeople(row.peopleJson),
    status: normalizeStatus(parseString(row.status, DEFAULT_STATUS)),
    supersedes: parseIdList(row.supersedesJson),
    supersededBy: parseIdList(row.supersededByJson),
    confidence: normalizeConfidence(parseNumber(row.confidence, DEFAULT_CONFIDENCE)),
    sourceConversation: parseNullableString(row.sourceConversation),
    source: parseNullableString(row.source),
    validFrom: parseNullableString(row.validFrom),
    validTo: parseNullableString(row.validTo),
    createdAt: String(row.createdAt ?? ''),
    updatedAt: String(row.updatedAt ?? ''),
    lastReviewedAt: parseNullableString(row.lastReviewedAt),
    lastAccess: parseString(row.lastAccess, String(row.updatedAt ?? '')),
    accessCount: normalizeAccessCount(parseNumber(row.accessCount, 0)),
    decay: normalizeDecay(parseNumber(row.decay, DEFAULT_DECAY)),
    version: normalizeVersion(parseNumber(row.version, 1)),
    embeddingModel: parseNullableString(row.embeddingModel),
    embeddingVersion: parseNullableString(row.embeddingVersion),
    distance: typeof distanceValue === 'number' ? distanceValue : undefined,
    hybridScore: typeof row.hybridScore === 'number' ? row.hybridScore : undefined,
    vectorRank: typeof row.vectorRank === 'number' ? row.vectorRank : undefined,
    ftsRank: typeof row.ftsRank === 'number' ? row.ftsRank : undefined,
  };
}

export async function touchMemoryRecords(table: lancedb.Table, records: MemoryRecord[]): Promise<void> {
  const now = new Date().toISOString();
  for (const record of records) {
    await table.update({
      where: `id = '${escapeSqlString(record.id)}'`,
      values: {
        lastAccess: now,
        accessCount: record.accessCount + 1,
      },
    });
  }
}

export async function dropTopicTable(topicKey: string): Promise<void> {
  const db = await getDb();
  const tableName = getTopicTableName(topicKey);
  await db.dropTable(tableName);
}
