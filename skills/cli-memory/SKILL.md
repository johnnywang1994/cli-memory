---
name: cli-memory
description: >
  Recall and maintain durable, topic-scoped context with cli-memory. Use when
  starting or continuing work that depends on earlier decisions, preferences,
  goals, tasks, relationships, or facts; when the user refers to prior work or
  asks to remember something; or when work produces information worth keeping.
  Only store candidates with importance 5 or higher. Also use when explicitly
  asked to manage cli-memory documents, locate code, read source ranges, or
  rerank candidates with cli-memory. Do not use for transient notes, raw
  transcripts, sensitive data, conceptual memory questions, or direct cx/Read
  requests that do not need cli-memory.
---

# cli-memory

Read only the reference needed for the current operation:

| Task | Reference |
| --- | --- |
| Recall or store durable context, choose a topic, or set memory metadata | [Memory retrieval and storage](references/memory.md) |
| Review, update, merge or supersede memories; resolve schema or vector compatibility | [Memory maintenance](references/maintenance.md) |
| Index, refresh, or search documents; capture dynamic pages | [Document collections](references/documents.md) |
| Locate code by behavior, read source ranges, or rerank supplied candidates | [Code navigation, batch reading, and reranking](references/code-navigation.md) |

## Rules for every memory operation

1. Before any memory read or write, run `cli-memory call list-topics '{}'`. Use
   an explicit `topicKey`; reuse an existing topic only when its scope matches.
   If listing fails, continue only with an already established topic when safe.
2. Recall relevant durable context before answering. Use `search-memories` for
   a focused question and `retrieve-context` for a complex or multi-hop one.
3. Loading this skill does not authorize a write. Search for the canonical
   record before writing. Store importance 5–6 in working memory and 7 or higher
   in long-term memory; skip anything below 5. Keep records concise and never
   store secrets, sensitive personal data, raw transcripts, or transient notes.
4. Require explicit user intent for destructive operations, including deletion,
   replacement imports, applied pruning, and applied consolidation. Preview them
   when supported.

Document operations use their own collection `topicKey`. `code locate`,
`code read`, and `rerank --stdin` are standalone operations: do not list
memory topics or read or write Memory or Docs for these commands.

For Memory and Docs, prefer JSON machine calls and discover their interface
with `cli-memory tools <toolName>`. Verify `ok: true` and the expected result.
The `code` commands output text; verify claims against numbered source, not
locator hints alone. If the CLI or backend is unavailable, use the relevant
fallback and state what could not be verified. If a search finds no relevant
result, do not infer facts from absence.
