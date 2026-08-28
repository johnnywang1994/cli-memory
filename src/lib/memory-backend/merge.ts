import type * as lancedb from '@lancedb/lancedb';
import { escapeSqlString, getMemoryById } from './db';
import { DEFAULT_CONFIDENCE, DEFAULT_DECAY, DEFAULT_IMPORTANCE, summarizeContent, uniqueJoin } from './utils';
import { buildMemoryRow, buildMemoryUpdateValues, prepareMemoryFields } from './row';
import type { MemoryRecord } from './types';

function mergeContent(left: string, right: string): string {
  const leftTrimmed = left.trim();
  const rightTrimmed = right.trim();
  if (!leftTrimmed) return rightTrimmed;
  if (!rightTrimmed) return leftTrimmed;
  if (leftTrimmed === rightTrimmed || leftTrimmed.includes(rightTrimmed)) {
    return leftTrimmed;
  }
  if (rightTrimmed.includes(leftTrimmed)) {
    return rightTrimmed;
  }
  return `${leftTrimmed}\n\nRelated details:\n${rightTrimmed}`;
}

function similarityTokens(record: MemoryRecord): Set<string> {
  const raw = [record.summary, record.memoryType, ...record.tags, ...record.people]
    .join(' ')
    .toLowerCase()
    .split(/[^a-z0-9_\-]+/)
    .filter((token) => token.length >= 2);
  return new Set(raw);
}

export function scorePair(left: MemoryRecord, right: MemoryRecord): { score: number; reason: string } {
  const leftTokens = similarityTokens(left);
  const rightTokens = similarityTokens(right);
  const intersection = [...leftTokens].filter((token) => rightTokens.has(token)).length;
  const union = new Set([...leftTokens, ...rightTokens]).size || 1;
  const jaccard = intersection / union;
  const sharedTags = left.tags.filter((tag) => right.tags.includes(tag)).length;
  const sharedPeople = left.people.filter((person) => right.people.includes(person)).length;
  const summaryBoost = left.summary === right.summary || left.summary.includes(right.summary) || right.summary.includes(left.summary) ? 0.2 : 0;
  const score = Math.min(1, jaccard + Math.min(0.2, sharedTags * 0.08) + Math.min(0.2, sharedPeople * 0.1) + summaryBoost);
  return { score, reason: `jaccard=${jaccard.toFixed(2)}, sharedTags=${sharedTags}, sharedPeople=${sharedPeople}` };
}

export async function mergeMemoryRecords(
  table: lancedb.Table,
  target: MemoryRecord,
  source: MemoryRecord,
  overrides: Partial<{
    summary?: string;
    memoryType?: string;
    importance?: number;
    tags?: string[];
    people?: string[];
    status?: string;
    confidence?: number;
    sourceConversation?: string | null;
    source?: string | null;
    decay?: number;
  }> = {}
) {
  const mergedContent = mergeContent(target.content, source.content);
  const mergedFields = prepareMemoryFields({
    content: mergedContent,
    summary: overrides.summary ?? (uniqueJoin([target.summary, source.summary], ' | ') || summarizeContent(mergedContent)),
    memoryType: overrides.memoryType ?? target.memoryType,
    importance: overrides.importance ?? Math.max(target.importance, source.importance, DEFAULT_IMPORTANCE),
    tags: overrides.tags ?? [...new Set([...target.tags, ...source.tags])],
    people: overrides.people ?? [...new Set([...target.people, ...source.people])],
    status: overrides.status ?? (target.status === 'active' ? target.status : source.status),
    supersedes: [...new Set([...target.supersedes, ...source.supersedes])],
    supersededBy: [...new Set([...target.supersededBy, ...source.supersededBy])],
    confidence: overrides.confidence ?? Math.max(target.confidence, source.confidence, DEFAULT_CONFIDENCE),
    sourceConversation: overrides.sourceConversation ?? uniqueJoin([target.sourceConversation, source.sourceConversation], '\n\n'),
    source: overrides.source === undefined ? (target.source ?? source.source) : overrides.source,
    validFrom: target.validFrom ?? source.validFrom,
    validTo: target.validTo ?? source.validTo,
    lastReviewedAt: new Date().toISOString(),
    accessCount: target.accessCount + source.accessCount,
    decay: overrides.decay ?? Math.min(target.decay, source.decay, DEFAULT_DECAY),
    version: Math.max(target.version, source.version) + 1,
  });

  const updated = await buildMemoryRow(target.topicKey, mergedFields, {
    createdAt: target.createdAt,
    id: target.id,
  });
  await table.update({
    where: `id = '${escapeSqlString(target.id)}'`,
    values: buildMemoryUpdateValues(updated, { lastAccess: target.lastAccess }),
  });
  await table.delete(`id = '${escapeSqlString(source.id)}'`);
  return getMemoryById(target.topicKey, target.id);
}
