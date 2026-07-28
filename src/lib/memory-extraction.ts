import { summarizeContent } from './memory-backend/utils';
import type { MemoryRecord } from './memory-backend/types';
import type { ExtractConversationInput, MemoryCandidate } from './memory';

function normalizeConversationText(conversation: string) {
  return conversation.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function splitConversationIntoSentences(conversation: string) {
  return normalizeConversationText(conversation)
    .split(/\n+/)
    .flatMap((line) => line.split(/(?<=[。！？!?\.])\s+/).map((part) => part.trim()).filter(Boolean));
}

function buildMemoryCandidate(sentence: string, options: ExtractConversationInput): MemoryCandidate | null {
  const normalizedSentence = sentence.trim();
  if (!normalizedSentence) {
    return null;
  }
  return {
    content: normalizedSentence,
    summary: summarizeContent(normalizedSentence),
    memoryType: null,
    importance: null,
    tags: [],
    people: [],
    status: null,
    confidence: null,
    sourceConversation: options.sourceConversation ?? null,
    source: options.source ?? 'conversation-extract',
    reason: 'sentence-candidate',
  };
}

function dedupeCandidates(candidates: MemoryCandidate[]) {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.memoryType}:${candidate.summary.toLowerCase()}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function similarityToExisting(
  candidate: MemoryCandidate,
  memories: MemoryRecord[],
  scorePair: (left: MemoryRecord, right: MemoryRecord) => { score: number },
) {
  let bestSimilarity = 0;
  for (const memory of memories) {
    if (memory.memoryType === 'Reflection') {
      continue;
    }
    const pair = scorePair(
      {
        ...memory,
        content: candidate.content,
        summary: candidate.summary,
        tags: candidate.tags,
        people: candidate.people,
        memoryType: candidate.memoryType ?? 'Fact',
        status: candidate.status ?? 'active',
      },
      memory,
    );
    bestSimilarity = Math.max(bestSimilarity, pair.score);
  }
  return bestSimilarity;
}

export function extractConversationCandidates(
  conversation: string,
  options: ExtractConversationInput,
  existingMemories: MemoryRecord[],
  scorePair: (left: MemoryRecord, right: MemoryRecord) => { score: number },
) {
  const normalizedConversation = normalizeConversationText(conversation);
  if (!normalizedConversation) {
    throw new Error('conversation is required');
  }

  return dedupeCandidates(
    splitConversationIntoSentences(normalizedConversation)
      .map((sentence) => buildMemoryCandidate(sentence, options))
      .filter((candidate): candidate is MemoryCandidate => Boolean(candidate)),
  )
    .map((candidate) => ({ ...candidate, similarity: similarityToExisting(candidate, existingMemories, scorePair) }))
    .filter((candidate) => (options.skipSimilar ?? 0.88) > (candidate.similarity ?? 0))
    .slice(0, options.limit ?? 10);
}
