import { escapeSqlString, toMemoryRecord } from './db';
import { buildCompatibilityClause, type ActiveEmbeddingTuple } from './embedding';
import { LONG_TERM_IMPORTANCE_THRESHOLD, type MemoryFilterInput, type MemoryRecord } from './types';
import {
  computeAccessWeight,
  computeRecencyWeight,
  normalizeImportance,
  normalizeMemoryType,
  normalizeMemoryTier,
  normalizePeople,
  normalizeStatus,
  normalizeTags,
} from './utils';

function buildTierClause(tiers: string[]): string | undefined {
  if (tiers.length !== 1) {
    return undefined;
  }

  if (tiers[0] === 'working') {
    return `importance < ${LONG_TERM_IMPORTANCE_THRESHOLD}`;
  }

  return `importance >= ${LONG_TERM_IMPORTANCE_THRESHOLD}`;
}

export function buildFilterClause(input: MemoryFilterInput): string | undefined {
  const clauses: string[] = [];
  const memoryTypes = normalizeTags(input.memoryTypes).map((memoryType) => normalizeMemoryType(memoryType));
  const tiers = [...new Set(normalizeTags(input.tiers).map((tier) => normalizeMemoryTier(tier)))];
  const tags = normalizeTags(input.tags);
  const people = normalizePeople(input.people);
  const statuses = normalizeTags(input.status).map((status) => normalizeStatus(status));

  if (memoryTypes.length > 0) {
    clauses.push(`(${memoryTypes.map((memoryType) => `memoryType = '${escapeSqlString(memoryType)}'`).join(' OR ')})`);
  }
  if (statuses.length > 0) {
    clauses.push(`(${statuses.map((status) => `status = '${escapeSqlString(status)}'`).join(' OR ')})`);
  }
  const tierClause = buildTierClause(tiers);
  if (tierClause) {
    clauses.push(tierClause);
  }
  if (input.minImportance !== undefined) {
    clauses.push(`importance >= ${normalizeImportance(input.minImportance)}`);
  }
  for (const tag of tags) {
    clauses.push(`tagsText LIKE '%|${escapeSqlString(tag.toLowerCase())}|%'`);
  }
  for (const person of people) {
    clauses.push(`peopleText LIKE '%|${escapeSqlString(person.toLowerCase())}|%'`);
  }
  if (input.createdAfter) {
    clauses.push(`createdAt >= '${escapeSqlString(input.createdAfter)}'`);
  }
  if (input.createdBefore) {
    clauses.push(`createdAt <= '${escapeSqlString(input.createdBefore)}'`);
  }
  if (input.updatedAfter) {
    clauses.push(`updatedAt >= '${escapeSqlString(input.updatedAfter)}'`);
  }
  if (input.updatedBefore) {
    clauses.push(`updatedAt <= '${escapeSqlString(input.updatedBefore)}'`);
  }

  return clauses.length > 0 ? clauses.join(' AND ') : undefined;
}

export function rerankSearchResults(vectorRows: Record<string, unknown>[], ftsRows: Record<string, unknown>[], limit: number): MemoryRecord[] {
  const merged = new Map<string, { row: Record<string, unknown>; vectorRank?: number; ftsRank?: number; reciprocalRank: number }>();

  const applyRanks = (rows: Record<string, unknown>[], key: 'vectorRank' | 'ftsRank') => {
    rows.forEach((row, index) => {
      const id = String(row.id ?? '');
      if (!id) {
        return;
      }
      const existing = merged.get(id) ?? { row, reciprocalRank: 0 };
      existing.row = row;
      existing[key] = index + 1;
      existing.reciprocalRank += 1 / (60 + index + 1);
      merged.set(id, existing);
    });
  };

  applyRanks(vectorRows, 'vectorRank');
  applyRanks(ftsRows, 'ftsRank');

  return [...merged.values()]
    .map((entry) => {
      const record = toMemoryRecord(entry.row);
      const importanceWeight = 0.5 + record.importance / 10;
      const confidenceWeight = 0.5 + record.confidence / 2;
      const recencyWeight = computeRecencyWeight(record.updatedAt || record.createdAt, record.decay);
      const accessWeight = computeAccessWeight(record.accessCount);
      const hybridScore = entry.reciprocalRank * importanceWeight * confidenceWeight * recencyWeight * accessWeight;
      return {
        ...record,
        hybridScore,
        vectorRank: entry.vectorRank,
        ftsRank: entry.ftsRank,
      };
    })
    .sort((left, right) => (right.hybridScore ?? 0) - (left.hybridScore ?? 0))
    .slice(0, limit);
}

export function combineFilterClauses(...clauses: Array<string | undefined>): string | undefined {
  const filtered = clauses.filter((clause): clause is string => Boolean(clause));
  return filtered.length > 0 ? filtered.map((clause) => `(${clause})`).join(' AND ') : undefined;
}

export function buildVectorCompatibilityFilter(active: ActiveEmbeddingTuple) {
  return buildCompatibilityClause(active);
}
