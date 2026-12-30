# Memory retrieval and storage

Use this reference to recall or store durable context. Before any memory read
or write, list topics and choose an explicit scope:

```sh
cli-memory call list-topics '{}'
cli-memory call search-memories '{"topicKey":"project-name","query":"deployment decisions"}'
cli-memory call retrieve-context '{"topicKey":"project-name","query":"constraints and prior decisions"}'
```

Reuse a topic only if its durable scope matches the current project, account or
subject. If none matches, choose a stable descriptive `topicKey`; the first write
creates it. If listing topics fails, do not guess an existing topic. If scope
cannot be inferred safely, ask for the one blocking detail.

- Use `retrieve-context` for multi-hop retrieval: it favors long-term memories
  and supplements with working-tier memories. Use `search-memories` for
  focused queries.
- Filter time windows with `createdAfter`, `createdBefore`, `updatedAfter`, or
  `updatedBefore` (ISO 8601) on `search-memories` or `list-memories`:

  ```sh
  cli-memory call search-memories '{"topicKey":"project-name","query":"","createdAfter":"2026-06-01T00:00:00Z","createdBefore":"2026-07-01T00:00:00Z"}'
  ```

- If the topic requires migration or returns a vector compatibility warning,
  read [maintenance](maintenance.md). For optional relevance reranking, see
  [code navigation and reranking](code-navigation.md).

## Store durable context

Search the same topic for an existing record before storing. Edit better wording
with `update-memory`, merge duplicates with `merge-memory`, and use
`supersede-memory` for changed facts that should remain historical. Read
[maintenance](maintenance.md) for curation and conflict handling.

Choose importance before writing: under 5 is skipped, 5–6 is working-tier, and
7 or higher is long-term. Provide `summary`, `memoryType`, `importance`, and
useful `tags`, `people`, or `confidence` when known. Valid types are
`Preference`, `Fact`, `Relationship`, `Goal`, `Decision`, `Task`, and `Reflection`.

```sh
cli-memory call store-memory '{"topicKey":"project-name","content":"The team chose rolling deployments for this service.","summary":"Use rolling deployments","memoryType":"Decision","importance":8,"tags":["deployment"]}'
```

For longer dialogue, run `extract-conversation` and independently classify
each candidate. Use `capture-conversation` only if every candidate should have
the same explicit metadata. Do not store transcripts or transient details.
