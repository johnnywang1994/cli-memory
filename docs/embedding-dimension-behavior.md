# Embedding Dimension Behavior

`cli-memory` stores embedding provenance (`embeddingModel`, `embeddingVersion`) on
memory rows and doc chunks. It also derives an active embedding dimension from
the active local embedding backend at process startup time.

The default backend is the built-in local Transformers runtime with
`onnx-community/embeddinggemma-300m-ONNX`. Legacy `OLLAMA_*` configuration or
`EMBEDDING_BACKEND=ollama` switches the active backend to the local Ollama
compatibility path.

In a long-lived daemon process, `transformers` and `ollama` differ in what the
daemon is actually keeping warm. The local `transformers` backend retains the
model runtime inside `cli-memory` until the inactivity timeout unloads it. The
`ollama` backend keeps `cli-memory` warm but delegates model lifetime to the
external Ollama service.

When the active model emits a different vector dimension than the dimension
already stored in a LanceDB table, the table is treated as dimension-
incompatible even if the stored `embeddingModel` and `embeddingVersion` strings
match the active configuration.

## Memory Topics

- `list` and `list-memories` continue to read rows and may return
  `vectorCompatibility` with `storedVectorDimension` and
  `activeVectorDimension`.
- `get` and `get-memory` continue to read a memory by id because they do not run
  vector search.
- `search`, `search-memories`, and `retrieve-context` skip vector search when a
  topic dimension mismatch is detected. Hybrid retrieval continues through FTS
  candidates only. Explicit `vector` mode returns no vector candidates.
- `store`, `update`, `merge`, `capture`, and merge-mode `import` require the
  topic table dimension to match the active model output. These writes fail with
  a reindex instruction instead of mixing new vectors into an incompatible
  table.
- `reindex --topic <topicKey> --mode stale` rebuilds the whole topic table when
  the stored vector dimension differs from the active model output. Lifecycle
  fields (`createdAt`, `updatedAt`, `lastAccess`, `accessCount`, `decay`,
  `version`) are preserved while vectors and provenance are regenerated.

## Doc Collections

- `doc list` and `list-docs` may return `vectorCompatibility` with
  `storedVectorDimension` and `activeVectorDimension`.
- `doc search` and `search-docs` skip vector search when a collection dimension
  mismatch is detected. Search continues through FTS candidates and still
  returns assembled `sources` output.
- `doc index` treats a dimension mismatch as a table-level incompatibility. If
  the provided inputs cover the entire collection, the collection table is
  rebuilt under the active vector dimension. If the inputs cover only part of
  the existing collection, indexing fails with a rebuild instruction instead of
  mixing dimensions in one table.

## Observable Compatibility Fields

When compatibility metadata is present, these fields describe the active and
stored embedding state:

- `activeEmbedding.embeddingModel`
- `activeEmbedding.embeddingVersion`
- `compatibleCount`
- `incompatibleCount`
- `legacyCount`
- `storedVectorDimension`
- `activeVectorDimension`

`compatibleCount` is reported as `0` when the stored table dimension differs
from the active model output, because vector search cannot safely treat any row
in that table as dimension-compatible.
