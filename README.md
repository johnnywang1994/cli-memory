# cli-memory

Local-first, private long-term memory for AI agents. Everything runs on your machine — data never leaves your disk.

```bash
npm install -g cli-memory
```

## Quick start

```bash
# First use will download the default local embedding model if needed.
# Optional override: export EMBEDDING_MODEL=onnx-community/embeddinggemma-300m-ONNX
cli-memory store "The user prefers warm water" --topic health --memory-type Preference --importance 8
cli-memory search "warm water" --topic health
cli-memory serve  # http://127.0.0.1:3456 — web console + REST API
```

## Why

LLM agents need durable, searchable long-term memory beyond the chat window.
`cli-memory` gives every agent a local-first, topic-partitioned memory backend
accessible via CLI, JSON-RPC (`cli-memory call`), REST API, or a built-in web admin console.

Your memories are stored in a local LanceDB database on your own disk.
No cloud, no telemetry, no third party — not even for vector embeddings.
The default embedding runtime downloads and runs the model locally. What you
write stays yours.

## Features

- **100% local-first** — all data stays on your disk, zero cloud dependencies
- **Topic-scoped** — separate contexts (health, family, career) don't interfere
- **Hybrid search** — vector similarity + full-text search reranked by importance, recency, and access frequency
- **Durable write gate** — only `importance >= 7` persists by default; avoids noise
- **Memory lifecycle** — extract, capture, merge, consolidate, reflect, prune
- **Document collections** — index local files (txt/md/html/csv/docx) and **http/https URLs** into topic-scoped LanceDB collections with hybrid chunk search
- **Web admin console** — browse, search, create, and edit memories and document collections from a built-in React UI (`/` Memory Console, `/docs` Docs Console)
- **Agent-ready** — JSON output, `cli-memory call` interface, REST API, bundled agent skill

## Requirements

- **Node.js >= 20**
- A writable directory for LanceDB (default: `~/.config/cli-memory/memory-lancedb`)

## Configuration

Set any of these via environment variables or `.env` files (searched in order:
`$(pwd)/.env`, then `~/.config/cli-memory/.env`, then package fallback):

| Variable | Default | Description |
|---|---|---|
| `MEMORY_LANCEDB_URI` | `~/.config/cli-memory/memory-lancedb` | LanceDB data directory |
| `MEMORY_DOCS_LANCEDB_URI` | `~/.config/cli-memory/docs-lancedb` | LanceDB directory for document collections |
| `EMBEDDING_MODEL` | `onnx-community/embeddinggemma-300m-ONNX` | Local embedding model id used by the built-in Transformers runtime |
| `EMBEDDING_MODEL_REVISION` | (auto-detected) | Optional pinned Hugging Face revision; otherwise resolved automatically |
| `EMBEDDING_CACHE_DIR` | `~/.cache/cli-memory/models` | Cache directory for downloaded local model files |
| `EMBEDDING_INACTIVITY_TIMEOUT_MS` | `300000` | Idle time (ms) before a long-lived Transformers runtime disposes its model+tokenizer to free memory; `0` keeps it loaded |
| `MEMORY_DOCS_CHUNK_SIZE` | `1000` | Target character size of doc chunks |
| `MEMORY_DOCS_CHUNK_OVERLAP` | `100` | Overlap characters between doc chunks |
| `CLI_MEMORY_MAX_WEB_BYTES` | `5000000` | Maximum fetched HTML size accepted for one web document |
| `MEMORY_API_KEY` | (none) | REST API auth key |

Legacy Ollama compatibility remains available. If `EMBEDDING_BACKEND=ollama` is
set, or if legacy `OLLAMA_*` variables are present, `cli-memory` uses the
existing local Ollama embedding path instead of the default Transformers
runtime.

Document and query embeddings use provider-managed prompt formatting. The
default EmbeddingGemma model uses its retrieval prompts automatically, while the
legacy multilingual passage/query contract remains in use for non-EmbeddingGemma
models. `embeddingVersion` is resolved automatically from the active local
model identity and runtime settings.
If a topic still contains legacy or incompatible vectors, `list`, `search`, and
their `cli-memory call` equivalents include `vectorCompatibility` counts plus a
`reindexHint` such as `Run: cli-memory reindex --topic health --mode stale`.
If a topic table itself is on an older schema, commands will prompt you to run
`cli-memory migrate-schema --topic <topic>`.

## Agent skill

Give any supported agent persistent long-term memory with one command:

```bash
cli-memory skill install opencode   # or: claude, codex, copilot
```

After installation, the agent automatically knows how to use `cli-memory` to
store facts, recall past context, retrieve preferences, and manage memory
topics — no manual prompting required. Restart the agent after installing.

## Commands

```bash
cli-memory --help
cli-memory tools         # discover all machine-callable operations
cli-memory call store-memory '{"topicKey":"health","content":"Prefers warm water","importance":8}'
cli-memory topic list
cli-memory list --topic health --limit 10
cli-memory migrate-schema --topic health
cli-memory reindex --topic health --mode stale
cli-memory reflect --topic health --save
cli-memory doc index ./docs --topic api --replace
cli-memory doc index https://example.com/guide --topic api   # static HTML URL
cli-memory doc search "cache invalidation" --topic api --source routes
cli-memory doc search "cache invalidation" --topic api --full
cli-memory doc list --topic api
cli-memory doc collections
```

## Document collections

Index local files **and http/https URLs** and search them with the same hybrid (vector + FTS) engine used
for memories. Each collection is scoped by `topicKey` and stored separately from
memories in `~/.config/cli-memory/docs-lancedb`.

```bash
cli-memory doc index ./notes.md ./guides/ --topic api        # files or directories
cli-memory doc index https://example.com/guide --topic api   # static or JavaScript-rendered URL
cli-memory doc search "cache invalidation" --topic api        # hybrid search with source assembly and sibling chunks
cli-memory doc search "快取失效" --topic api --limit 5 --source routes
cli-memory doc search "cache invalidation" --topic api --full # expand matching sources to full indexed files
cli-memory doc index-content -t news --source url --title Title --stdin # index raw text/stdin content
cli-memory doc list --topic api                               # per-source chunk counts
cli-memory doc collections                                    # all collections
cli-memory doc delete-source --topic api --source ./notes.md  # drop one source
cli-memory doc delete api                                     # drop the whole collection
```

Supported local formats: `txt`, `md`, `html`, `csv`, `docx`. HTTP(S) URLs are
fetched directly via static HTTP GET; JavaScript-rendered content (SPAs, Cloudflare challenges,
authenticated pages) is not executed. Re-indexing skips unchanged extracted content via content
hash; pass `--replace` to force. `.doc`/`.xlsx` files are skipped with a conversion hint
(LibreOffice / save-as-CSV).

### Dynamic content via MCP Chrome (recommended for SPAs/anti-bot sites)

For JavaScript-heavy pages, Cloudflare-protected sites, or pages behind login, use the agent's
Chrome MCP to extract content, then index it:

```bash
# 1. Agent uses Chrome MCP to navigate and extract article text
# 2. Pipe extracted content to cli-memory
cat article.txt | cli-memory doc index-content -t news --source "https://example.com/article" --title "Article Title" --stdin

# Or via JSON-RPC (agent tool call)
cli-memory call index-doc-content '{"topicKey":"news","content":"...extracted article text...","source":"https://example.com/article","title":"Article Title"}'
```

This keeps the built-in URL indexer simple (static fetch only) while giving agents full browser automation capability via MCP Chrome.

Machine-call equivalents are available under `cli-memory call`:

```bash
cli-memory call index-docs '{"topicKey":"api","paths":["./docs","https://example.com/guide"],"replace":true}'
cli-memory call search-docs '{"topicKey":"api","query":"cache invalidation","limit":5}'
cli-memory call search-docs '{"topicKey":"api","query":"cache invalidation","limit":5,"siblings":2,"full":true}'
cli-memory call list-docs '{"topicKey":"api"}'
cli-memory call delete-docs '{"topicKey":"api"}'
```

## REST API

```bash
cli-memory serve                # http://127.0.0.1:3456 — web admin console + REST API
cli-memory serve -p 5000        # serve on port 5000
cli-memory serve --api-only     # REST API only, no UI
curl http://127.0.0.1:3456/api/topics
curl http://127.0.0.1:3456/api/docs/collections
```

## Docs

- [Full CLI reference](docs/README.md)
- [REST API reference](docs/memory-server.md)
- [Multilingual retrieval design](docs/multilingual-retrieval-design.md)
