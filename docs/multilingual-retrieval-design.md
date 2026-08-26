## Multilingual Retrieval Design

Status: implemented. This document describes the current simplified retrieval contract in `cli-memory`.

### Goal

`cli-memory` should support cross-lingual semantic retrieval for natural-language memories about decisions, logic, constraints, and rationale.

Example:

- Query: `如何更新快取？`
- Memory: `How to invalidate the cache after configuration changes`

This should work because the embedding stack is intentionally configured for multilingual or cross-lingual retrieval, not merely because the tokenizer accepts multiple languages.

### Non-goals

- Treating source code as the main memory payload
- Adding source-code similarity heuristics
- Automatically guessing that old vectors are still compatible

### Retrieval Contract

`cli-memory` uses one internal retrieval contract per active embedding backend.
For non-EmbeddingGemma models the default contract remains:

- document embeddings: `passage: <searchable memory text>`
- query embeddings: `query: <user query>`

EmbeddingGemma-family models use their retrieval prompts internally instead.

### Provenance

Each stored vector persists only:

```json
{
  "embeddingModel": "model-name",
  "embeddingVersion": "sha256-or-ollama-digest"
}
```

### Query / Document Formatting

Some retrieval models perform best only when query and passage follow the format used during training.

Example target behavior:

```text
query: 如何處理 token 過期？
passage: The API returns 401 when the token expires.
```

### Provenance Requirements

Every newly generated vector must store:

- `embeddingModel`: active embedding model identifier
- `embeddingVersion`: immutable identity for the actual local model build

`embeddingVersion` must not rely on a mutable alias alone such as `nomic-embed-text`.

Recommended resolution order:

1. Resolved model revision or digest if available
2. Stable hash of canonicalized local model metadata and runtime settings as fallback

### Search Compatibility Rules

Vector search must only compare a query vector with rows whose provenance exactly matches the active tuple:

- `embeddingModel`
- `embeddingVersion`

Behavior by mode:

1. `vector`
   Search compatible rows only. Do not silently fall back to FTS.
2. `fts`
   Unchanged.
3. `hybrid`
   Vector candidates come from compatible rows only. FTS can still surface legacy rows.

This avoids comparing embeddings from different vector spaces.

### Legacy Rows

Existing rows should migrate additively:

- add provenance columns
- leave old rows with null provenance
- keep them readable and exportable
- keep them searchable by FTS and therefore hybrid
- exclude them from vector search until reindexed
- report `vectorCompatibility` counts and a `reindexHint` in list/search responses

Do not guess historical provenance from current environment variables.

If a topic table itself is older than the current required schema, normal reads
do not repair it implicitly. The user must run:

```bash
cli-memory migrate-schema --topic <topic>
```

### Reindex

Add an explicit reindex path rather than silently rewriting vectors on startup.
This is separate from schema migration.

Proposed CLI:

```bash
cli-memory reindex --topic project --mode stale
cli-memory reindex --topic project --mode all
```

Proposed machine-call tool:

```bash
cli-memory call reindex-topic '{"topicKey":"project","mode":"stale"}'
```

Modes:

- `stale`: rows with missing or incompatible provenance
- `all`: full topic re-embedding

Reindex should preserve logical memory identity and lifecycle fields. It should update only the embedding payload and provenance fields.

### Schema Migration

`migrate-schema` is the explicit topic-level repair path for bringing older topic
tables to the latest required schema.

It currently covers both:

- additive field migration when latest required columns are missing
- topic table rebuilds when an older schema used incompatible provenance columns

Normal read commands fail with a migration hint instead of mutating schema implicitly.

### Export / Import

Exports should include provenance fields and a top-level format version.

Imports should remain logical imports:

- accept old exports without provenance
- accept new exports with provenance
- regenerate vectors locally under the active environment
- not trust exported raw vectors as portable snapshots

### Config

Supported embedding configuration is now centered on:

- `EMBEDDING_MODEL`

Legacy `OLLAMA_*` configuration remains supported through the Ollama
compatibility backend. `embeddingVersion` is derived automatically from the
active local model metadata and runtime settings.

### Minimal File Plan

- `src/lib/memory-backend/config.ts`
- `src/lib/memory-backend/ollama.ts`
- `src/lib/memory-backend/types.ts`
- `src/lib/memory-backend/db.ts`
- `src/lib/memory-backend/row.ts`
- `src/lib/memory-backend/search.ts`
- `src/lib/memory.ts`
- `src/cli-memory.ts`
- `src/lib/memory-server.ts`
- `README.md`
- `docs/README.md`
- `docs/memory-server.md`

New file recommended:

- `src/lib/memory-backend/embedding.ts`

### Acceptance Criteria

1. A multilingual retrieval-qualified model can retrieve equivalent memories across languages.
2. Document writes and queries use the fixed passage/query formatting contract.
3. Every stored vector has `embeddingModel` and `embeddingVersion`.
4. Vector search ignores incompatible or legacy vectors.
5. Hybrid search still works during migration by combining compatible vectors with FTS.
6. Legacy data remains readable immediately after upgrade.
7. Schema mismatch is handled through explicit `migrate-schema`, not implicit read-time mutation.
8. Reindex upgrades stale rows without forcing destructive table recreation for normal cases.
9. Export/import remains backward-compatible at the logical memory level.

### Testing Implications

Implementation should add coverage for:

- fixed query/document passage formatting
- provenance persistence in stored rows and API DTOs
- compatibility filtering in `vector` and `hybrid` search
- legacy row behavior before reindex
- schema migration detection for missing fields and incompatible old schemas
- reindex behavior for `stale` and `all`
- cross-lingual positive and negative retrieval fixtures
