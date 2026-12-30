# Memory maintenance

List topics before reads or writes and use the same explicit `topicKey` throughout.

## Curation

```sh
cli-memory call review-memories '{"topicKey":"project-name","limit":3}'
cli-memory call mark-memory-reviewed '{"topicKey":"project-name","memoryId":"mem_002"}'
cli-memory call supersede-memory '{"topicKey":"project-name","oldId":"mem_001","content":"Use Go for standalone CLI tools.","memoryType":"Preference","importance":9}'
```

Present a small `review-memories` batch in readable prose. Map the user's
decision to the matching operation: keep → `mark-memory-reviewed`, edit →
`update-memory`, delete → `delete-memory`, duplicate → `merge-memory`,
replaced state → `supersede-memory`. Do not simulate superseding by setting a
status through a generic update. If a write conflicts, preserve the existing
record and identify the canonical memory before updating or merging. Preview
destructive operations where supported and apply them only with explicit intent.

## Schema and vector compatibility

- If a read requires schema migration, stop normal operations on that topic,
  run `cli-memory migrate-schema --topic <topicKey>` (or the
  `migrate-topic-schema` tool), then retry the original read only after it succeeds.
- Legacy or incompatible vector counts are not a failed read. Continue with
  available results when useful, explain the limitation if relevant, and use
  `reindex-topic` or `cli-memory reindex --topic <topicKey> --mode stale` when
  compatibility matters. Reindexing is unrelated to enabling a reranker.
