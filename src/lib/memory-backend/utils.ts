import { ACTIVE_MEMORY_STATUS, LONG_TERM_IMPORTANCE_THRESHOLD, MEMORY_TIER_VALUES, MEMORY_TYPE_VALUES, SUPERSEDED_MEMORY_STATUS, type MemoryTier } from './types';

export const DEFAULT_IMPORTANCE = 8;
export const DEFAULT_CONFIDENCE = 0.8;
export const DEFAULT_DECAY = 0.01;
export const DEFAULT_STATUS = ACTIVE_MEMORY_STATUS;
export const MEMORY_LIFECYCLE_STATUS_VALUES = [ACTIVE_MEMORY_STATUS, SUPERSEDED_MEMORY_STATUS] as const;

export function normalizeStringArray(values: string[] | undefined): string[] {
  return [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
}

export function normalizeTags(tags: string[] | undefined): string[] {
  return normalizeStringArray(tags);
}

export function normalizePeople(people: string[] | undefined): string[] {
  return normalizeStringArray(people);
}

export function normalizeMemoryType(value: string | undefined): string {
  const normalized = (value ?? 'Fact').trim().toLowerCase();
  const match = MEMORY_TYPE_VALUES.find((candidate) => candidate.toLowerCase() === normalized);
  if (!match) {
    throw new Error(`memoryType must be one of: ${MEMORY_TYPE_VALUES.join(', ')}`);
  }
  return match;
}

export function normalizeMemoryTier(value: string | undefined): MemoryTier {
  const normalized = (value ?? 'long-term').trim().toLowerCase().replace(/[\s_]+/g, '-');
  const match = MEMORY_TIER_VALUES.find((candidate) => candidate === normalized);
  if (!match) {
    throw new Error(`tier must be one of: ${MEMORY_TIER_VALUES.join(', ')}`);
  }
  return match;
}

export function normalizeStatus(value: string | undefined): string {
  return (value ?? DEFAULT_STATUS).trim().toLowerCase() || DEFAULT_STATUS;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    throw new Error(`Expected a finite number between ${min} and ${max}`);
  }
  return Math.min(max, Math.max(min, value));
}

export function normalizeImportance(value: number | undefined): number {
  return clampNumber(value ?? DEFAULT_IMPORTANCE, 0, 10);
}

export function getMemoryTierForImportance(importance: number): MemoryTier {
  return normalizeImportance(importance) >= LONG_TERM_IMPORTANCE_THRESHOLD ? 'long-term' : 'working';
}

export function normalizeConfidence(value: number | undefined): number {
  return clampNumber(value ?? DEFAULT_CONFIDENCE, 0, 1);
}

export function normalizeDecay(value: number | undefined): number {
  return clampNumber(value ?? DEFAULT_DECAY, 0, 1);
}

export function normalizeVersion(value: number | undefined): number {
  return Math.max(1, Math.trunc(value ?? 1));
}

export function normalizeAccessCount(value: number | undefined): number {
  return Math.max(0, Math.trunc(value ?? 0));
}

export function makeDelimitedText(values: string[]): string {
  const normalized = values.map((value) => value.trim().toLowerCase()).filter(Boolean);
  return normalized.length > 0 ? `|${normalized.join('|')}|` : '';
}

export function buildSearchableText(input: {
  summary: string;
  content: string;
  memoryType: string;
  tags: string[];
  people: string[];
  status: string;
  sourceConversation?: string | null;
}): string {
  return [
    input.summary,
    input.content,
    `type ${input.memoryType}`,
    `status ${input.status}`,
    input.tags.join(' '),
    input.people.join(' '),
    input.sourceConversation ?? '',
  ].filter(Boolean).join('\n');
}

export function summarizeContent(content: string, maxLength = 160): string {
  const collapsed = content.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, Math.max(0, maxLength - 3)).trimEnd()}...`;
}

export function computeRecencyWeight(updatedAt: string, decay: number): number {
  const updated = Date.parse(updatedAt);
  if (Number.isNaN(updated)) {
    return 1;
  }
  const ageDays = Math.max(0, (Date.now() - updated) / 86400000);
  return Math.max(0.2, Math.exp(-decay * ageDays));
}

export function computeAccessWeight(accessCount: number): number {
  return 1 + Math.min(0.35, Math.log1p(Math.max(0, accessCount)) / 10);
}

export function uniqueJoin(values: Array<string | null | undefined>, separator: string): string {
  const unique = [...new Set(values.map((value) => value?.trim()).filter(Boolean) as string[])];
  return unique.join(separator);
}

export function requireTrimmed(value: string, fieldName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${fieldName} must not be empty`);
  }
  return trimmed;
}
