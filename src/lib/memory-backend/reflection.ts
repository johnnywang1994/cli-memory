import type { MemoryRecord } from './types';
import { DEFAULT_DECAY, summarizeContent, uniqueJoin } from './utils';

const REFLECTION_SECTION_ORDER = ['Goal', 'Decision', 'Task', 'Preference', 'Relationship', 'Fact'];

export function buildReflectionCandidate(topicKey: string, memories: MemoryRecord[], minImportance: number) {
  const grouped = new Map<string, string[]>();
  for (const memory of memories.filter((item) => item.importance >= minImportance)) {
    const list = grouped.get(memory.memoryType) ?? [];
    if (!list.includes(memory.summary)) {
      list.push(memory.summary);
    }
    grouped.set(memory.memoryType, list);
  }

  const contentLines = [
    `Topic Reflection: ${topicKey}`,
    `GeneratedAt: ${new Date().toISOString()}`,
  ];

  for (const section of REFLECTION_SECTION_ORDER) {
    const entries = (grouped.get(section) ?? []).slice(0, 5);
    if (entries.length === 0) {
      continue;
    }
    contentLines.push('', `${section}:`);
    for (const entry of entries) {
      contentLines.push(`- ${entry}`);
    }
  }

  const summary = summarizeContent(
    uniqueJoin(REFLECTION_SECTION_ORDER.map((section) => {
      const count = grouped.get(section)?.length ?? 0;
      return count > 0 ? `${section} ${count}` : null;
    }), ', ') || `Reflection for ${topicKey}`,
    200,
  );

  return {
    topicKey,
    summary,
    content: contentLines.join('\n'),
    memoryType: 'Reflection',
    importance: Math.max(minImportance, 8),
    tags: ['reflection', 'summary', topicKey],
    people: [],
    status: 'active',
    confidence: 0.7,
    sourceConversation: null,
    source: 'reflect-topic',
    decay: DEFAULT_DECAY / 2,
  };
}
