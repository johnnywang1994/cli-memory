---
name: cli-memory
description: >
  Use cli-memory proactively to recall and maintain durable, topic-scoped context.
  Trigger when starting or continuing work that may depend on earlier decisions,
  preferences, goals, tasks, relationships, or facts; when the user refers to
  previous work or asks to remember something; and when current work produces
  information worth carrying forward. Loading this Skill does not imply a write:
  store candidates with importance 5 or higher, using working-tier memory for
  5-6 and long-term memory for 7 or higher. Do not use for transient current-
  turn details, raw transcripts, sensitive data, or conceptual questions about
  memory.
---

# cli-memory

## Objective

Use `cli-memory` safely as durable, topic-scoped memory while keeping stored memories concise, canonical, and useful for future work.

## Usage Boundaries

- Prior durable context may change the current answer or action.
- A durable preference, fact, relationship, goal, decision, task, or reflection should be recalled, created, or maintained.
- Work is starting or continuing and earlier project context, pending tasks, conventions, or user preferences may be relevant.

Do not use this Skill for current-chat summarization, transient notes, sensitive data, or conceptual questions about memory.
The Skill may trigger for retrieval even when nothing from the current turn qualifies for storage.

## Inputs and Outputs

Inputs are the current query or memory candidate, the available topics, a stable `topicKey`, and explicit metadata for writes. Outputs are verified retrieval results, a confirmed memory operation, or a clear failure or no-result report.

## Workflow

1. Before any memory read or write, list all available topics:

   ```bash
   cli-memory call list-topics '{}'
   ```

2. Review the returned topics and reuse one only when its durable scope clearly matches the current subject, project, product area, workspace, or account. If none matches, choose a new stable, descriptive `topicKey`; a new topic is created naturally by its first write. Never force unrelated work into an existing topic merely because it is available or similarly named.
3. Reuse the selected `topicKey` for every related operation in the current task.
4. Discover the current machine-call interface when needed:

   ```bash
   cli-memory tools
   cli-memory tools <toolName>
   ```

5. Before answering when durable context may matter, call `search-memories`. For complex or multi-hop questions, prefer `retrieve-context`; it should favor long-term memories first and only supplement from working-tier memories when needed.
6. If `list-memories`, `search-memories`, or another read fails with a message that the topic requires schema migration, stop normal memory operations for that topic and run:

   ```bash
   cli-memory migrate-schema --topic <topicKey>
   ```

   Retry the original memory read only after migration succeeds.
7. For time-window queries (e.g. "what happened this week"), pass `createdAfter`, `createdBefore`, `updatedAfter`, or `updatedBefore` as ISO 8601 strings to `search-memories` or `list-memories`:

   ```bash
   cli-memory call search-memories '{"topicKey":"project-name","query":"","createdAfter":"2026-06-01T00:00:00Z","createdBefore":"2026-07-01T00:00:00Z"}'
   cli-memory call list-memories '{"topicKey":"health","createdAfter":"2026-06-01T00:00:00Z"}'
   ```

8. Before storing, search the same `topicKey` for an existing related memory. Update or merge the canonical memory instead of creating a duplicate.
9. If a memory describes the same underlying fact with better wording, use `update-memory`. If two memories are duplicates, use `merge-memory`. If an older memory was previously valid but a newer state replaced it, use `supersede-memory` so the old one becomes historical rather than disappearing. Do not try to simulate this by setting `status` to `superseded` through a generic update.
10. For periodic curation, prefer `review-memories` to surface a small batch of high-value candidates. Present them naturally to the user instead of dumping raw JSON. Map decisions back onto existing commands: keep -> `mark-memory-reviewed`, edit -> `update-memory`, delete -> `delete-memory`, duplicate -> `merge-memory`, replaced state -> `supersede-memory`.
11. Before every write, score the candidate's durability and future usefulness from 0 to 10. If `importance < 5`, skip the write and do not call `store-memory`. Use `importance` 5-6 for working-tier memories and 7 or higher for long-term memories; Skill activation alone is never permission to persist data.
12. If `list-memories` or `search-memories` returns `vectorCompatibility` with a `reindexHint`, treat that as maintenance guidance for the topic. Continue with current results when possible, and use `reindex-topic` or `cli-memory reindex --topic <topicKey> --mode stale` when vector compatibility matters for the task.
13. For qualifying writes, explicitly choose `summary`, `memoryType`, `importance`, and useful `tags`, `people`, or `confidence` when known. Valid memory types are `Preference`, `Fact`, `Relationship`, `Goal`, `Decision`, `Task`, and `Reflection`.
14. Report only results actually returned by the command. Keep tool output separate from conclusions.

Prefer JSON machine calls:

```bash
cli-memory call list-topics '{}'
cli-memory call search-memories '{"topicKey":"project-name","query":"deployment decisions"}'
cli-memory call retrieve-context '{"topicKey":"project-name","query":"constraints and prior decisions"}'
cli-memory call review-memories '{"topicKey":"project-name","limit":3}'
cli-memory call migrate-topic-schema '{"topicKey":"project-name"}'
cli-memory call reindex-topic '{"topicKey":"project-name","mode":"stale"}'
cli-memory call store-memory '{"topicKey":"project-name","content":"The team chose rolling deployments for this service.","summary":"Use rolling deployments","memoryType":"Decision","importance":8,"tags":["deployment"]}'
cli-memory call supersede-memory '{"topicKey":"project-name","oldId":"mem_001","content":"The user now prefers Go for standalone CLI tools.","memoryType":"Preference","importance":9}'
cli-memory call mark-memory-reviewed '{"topicKey":"project-name","memoryId":"mem_002"}'
```

For longer dialogue, use `extract-conversation` to produce neutral sentence-level candidates, then classify and store qualifying candidates individually. Use `capture-conversation` only when every candidate should share the same explicit metadata.

### Document collections

For retrieval from local files or HTTP(S) URLs instead of memories, use the doc tools. Each collection is scoped by `topicKey` and stored separately from memories.

```bash
cli-memory call index-docs '{"topicKey":"project-name","paths":["./docs","https://example.com/guide"],"replace":false}'
cli-memory call search-docs '{"topicKey":"project-name","query":"cache invalidation","limit":5}'
cli-memory call list-docs '{"topicKey":"project-name"}'
cli-memory call delete-docs '{"topicKey":"project-name"}'
```

When updating doc collections, always re-index the **original directory scope**, never a single edited file with `replace: true`:

- To refresh one changed file, pass that file path *without* `replace` (it is updated in place).
- `replace: true` should only be used when re-scanning a **directory** so the index can drop files deleted from that directory. Passing only individual files with `replace: true` declares no directory scope and must not be used to "re-sync" a folder.

Doc content is retrieval context, not durable memory: do not copy it into `store-memory` unless a genuine durable fact, decision, or preference is extracted.

### Dynamic content via MCP Chrome

The built-in `index-docs` fetches static HTML only. For JavaScript-rendered pages, SPAs, Cloudflare-protected sites, or pages requiring authentication:

1. Use your MCP Chrome tool to navigate and extract the article/main content (e.g., `document.querySelector('article')?.innerText || document.body.innerText`)
2. Pass the extracted text to `index-doc-content` with the source URL for provenance:

```bash
cli-memory call index-doc-content '{"topicKey":"project-name","content":"...extracted article text...","source":"https://example.com/article","title":"Article Title"}'
```

Or via stdin for longer content:
```bash
cat extracted.txt | cli-memory doc index-content -t project-name --source "https://example.com/article" --title "Article Title" --format text --stdin
```

Use `--format html` when the extracted content contains HTML tags you want preserved for structure; `--format text` (default) for plain text.

This keeps the URL indexer simple (static fetch only) while giving you full browser automation via MCP Chrome.

## Guardrails

- Never store raw conversation transcripts, secrets, credentials, sensitive personal data, or transient details.
- Do not store low-signal memories merely because the system now accepts lower-importance writes. Scores below 5 should still be skipped.
- Do not assign a higher score merely because the Skill was triggered. Retrieval relevance and write durability are separate decisions.
- Keep each memory concise and retrieval-friendly. Consolidate overlapping facts into one canonical memory.
- Do not reuse an existing topic unless its scope genuinely matches the current context. Prefer a new descriptive topic over contaminating an unrelated one.
- Require explicit user intent before destructive actions, including deletion, replacement imports, applied pruning, or applied consolidation. Preview destructive operations when supported.
- Never invent a memory, tool result, identifier, write, update, merge, or deletion. Never claim success if a command failed or its result is unknown.

## Failure Handling

- If `cli-memory` is unavailable, tool discovery fails, or the backend cannot be reached, continue with available conversation context and clearly state that durable memory was not read or written.
- If `topicKey` is missing or ambiguous, determine a stable scope from the request or ask for the one blocking detail; do not use an implicit global topic.
- If listing topics fails, do not guess which existing topic to reuse. Report the failure and continue only when an explicit established `topicKey` is available and the requested operation remains safe.
- If a topic requires schema migration, run `migrate-topic-schema` or instruct the user to run `cli-memory migrate-schema --topic <topicKey>` before retrying normal reads or writes.
- If a topic returns `vectorCompatibility` with legacy or incompatible counts, do not treat that as a failure. Use the available results, explain the limitation if it matters, and follow the `reindexHint` when vector compatibility is required.
- If a search returns no result, say that no relevant durable memory was found. Do not infer stored facts from absence.
- If a write conflicts with an existing memory, preserve the existing record and use `update-memory` or `merge-memory` only after identifying the correct record.

## Success Criteria

- Available topics are inspected before memory operations, and an existing topic is reused only when its scope clearly matches.
- Every memory operation uses an explicit stable `topicKey`; when no existing topic matches, a new descriptive one is used.
- Relevant durable context is retrieved before it is needed.
- New writes are explicitly classified, concise, non-duplicative, and scored appropriately: 5-6 for working-tier memories, 7 or higher for long-term memories.
- Candidates below importance 5 are skipped without attempting a write.
- Failures and destructive actions are handled transparently without fabricated success.

## Validation

Check the command's JSON response before reporting a result. A successful operation must return `ok: true` and the expected memory or operation result; otherwise report the exact failure or uncertainty and do not claim completion.
