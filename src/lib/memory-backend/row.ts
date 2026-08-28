import { randomUUID } from 'crypto';
import { buildDocumentEmbeddingText, embed, getActiveEmbeddingTuple } from './embedding';
import type { MemoryRow } from './types';
import {
  buildSearchableText,
  makeDelimitedText,
  normalizeAccessCount,
  normalizeConfidence,
  normalizeDecay,
  normalizeImportance,
  normalizeMemoryType,
  normalizePeople,
  normalizeStatus,
  normalizeTags,
  normalizeVersion,
  requireTrimmed,
  summarizeContent,
} from './utils';

export type PreparedMemoryFields = {
  content: string;
  summary: string;
  memoryType: string;
  importance: number;
  tags: string[];
  people: string[];
  status: string;
  supersedes: string[];
  supersededBy: string[];
  confidence: number;
  sourceConversation: string | null;
  source: string | null;
  validFrom: string | null;
  validTo: string | null;
  lastReviewedAt: string | null;
  accessCount: number;
  decay: number;
  version: number;
};

type PrepareMemoryFieldArgs = {
  content: string;
  summary?: string;
  memoryType?: string;
  importance?: number;
  tags?: string[];
  people?: string[];
  status?: string;
  supersedes?: string[];
  supersededBy?: string[];
  confidence?: number;
  sourceConversation?: string | null;
  source?: string | null;
  validFrom?: string | null;
  validTo?: string | null;
  lastReviewedAt?: string | null;
  accessCount?: number;
  decay?: number;
  version?: number;
};

export function prepareMemoryFields(args: PrepareMemoryFieldArgs): PreparedMemoryFields {
  const content = requireTrimmed(args.content, 'content');
  return {
    content,
    summary: args.summary?.trim() || summarizeContent(content),
    memoryType: normalizeMemoryType(args.memoryType),
    importance: normalizeImportance(args.importance),
    tags: normalizeTags(args.tags),
    people: normalizePeople(args.people),
    status: normalizeStatus(args.status),
    supersedes: normalizeTags(args.supersedes),
    supersededBy: normalizeTags(args.supersededBy),
    confidence: normalizeConfidence(args.confidence),
    sourceConversation: args.sourceConversation?.trim() || null,
    source: args.source?.trim() || null,
    validFrom: args.validFrom?.trim() || null,
    validTo: args.validTo?.trim() || null,
    lastReviewedAt: args.lastReviewedAt?.trim() || null,
    accessCount: normalizeAccessCount(args.accessCount),
    decay: normalizeDecay(args.decay),
    version: normalizeVersion(args.version),
  };
}

export async function buildMemoryEmbeddingPayload(
  fields: PreparedMemoryFields,
): Promise<Pick<MemoryRow, 'searchableText' | 'vector' | 'embeddingModel' | 'embeddingVersion'>> {
  const searchableText = buildSearchableText({
    summary: fields.summary,
    content: fields.content,
    memoryType: fields.memoryType,
    tags: fields.tags,
    people: fields.people,
    status: fields.status,
    sourceConversation: fields.sourceConversation,
  });
  const embeddingText = buildDocumentEmbeddingText({
    summary: fields.summary,
    content: fields.content,
    memoryType: fields.memoryType,
    tags: fields.tags,
    people: fields.people,
    status: fields.status,
    sourceConversation: fields.sourceConversation,
  });
  const [vector, provenance] = await Promise.all([embed(embeddingText), getActiveEmbeddingTuple()]);
  return {
    searchableText,
    vector,
    embeddingModel: provenance.embeddingModel,
    embeddingVersion: provenance.embeddingVersion,
  };
}

export async function buildMemoryRow(
  topicKey: string,
  fields: PreparedMemoryFields,
  options: { createdAt?: string; updatedAt?: string; lastAccess?: string; id?: string } = {},
): Promise<MemoryRow> {
  const now = new Date().toISOString();
  const createdAt = options.createdAt ?? now;
  const embeddingPayload = await buildMemoryEmbeddingPayload(fields);

  return {
    id: options.id ?? randomUUID(),
    topicKey,
    content: fields.content,
    summary: fields.summary,
    memoryType: fields.memoryType,
    importance: fields.importance,
    tagsJson: JSON.stringify(fields.tags),
    tagsText: makeDelimitedText(fields.tags),
    peopleJson: JSON.stringify(fields.people),
    peopleText: makeDelimitedText(fields.people),
    status: fields.status,
    supersedesJson: JSON.stringify(fields.supersedes),
    supersededByJson: JSON.stringify(fields.supersededBy),
    confidence: fields.confidence,
    sourceConversation: fields.sourceConversation ?? '',
    source: fields.source ?? '',
    validFrom: fields.validFrom ?? createdAt,
    validTo: fields.validTo ?? '',
    createdAt,
    updatedAt: options.updatedAt ?? now,
    lastReviewedAt: fields.lastReviewedAt ?? '',
    lastAccess: options.lastAccess ?? options.updatedAt ?? now,
    accessCount: fields.accessCount,
    decay: fields.decay,
    version: fields.version,
    ...embeddingPayload,
  };
}

export function buildMemoryUpdateValues(row: MemoryRow, options?: { lastAccess?: string }) {
  return {
    content: row.content,
    summary: row.summary,
    memoryType: row.memoryType,
    importance: row.importance,
    tagsJson: row.tagsJson,
    tagsText: row.tagsText,
    peopleJson: row.peopleJson,
    peopleText: row.peopleText,
    status: row.status,
    supersedesJson: row.supersedesJson,
    supersededByJson: row.supersededByJson,
    confidence: row.confidence,
    sourceConversation: row.sourceConversation,
    source: row.source,
    validFrom: row.validFrom,
    validTo: row.validTo,
    updatedAt: row.updatedAt,
    lastReviewedAt: row.lastReviewedAt,
    lastAccess: options?.lastAccess ?? row.lastAccess,
    accessCount: row.accessCount,
    decay: row.decay,
    version: row.version,
    embeddingModel: row.embeddingModel,
    embeddingVersion: row.embeddingVersion,
    searchableText: row.searchableText,
    vector: row.vector,
  };
}
