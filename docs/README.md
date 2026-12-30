# cli-memory

Local-first, private long-term memory for AI agents. Everything runs on your machine — data never leaves your disk.

## Install

```bash
npm install
npm run build
npm link
```

The installed binary is `cli-memory`.

## Requirements

- Node.js
- Local disk space for the default embedding model cache
- A writable LanceDB data directory

## Configuration

Create a `.env` file in one of these locations (listed by priority, later locations
won't override values already set):

| Priority | Location | Scope |
|---|---|---|
| 1 (highest) | Shell environment variables | Session |
| 2 | `$(pwd)/.env` | Per-project |
| 3 | `~/.config/cli-memory/.env` | Per-user global |
| 4 (fallback) | Package root `.env` (development only) | Package |

The CLI scans these locations at startup in reverse order so that project-level
settings override user defaults. Existing shell variables always win.

- `MEMORY_LANCEDB_URI`: LanceDB directory; defaults to `~/.config/cli-memory/memory-lancedb`.
- `EMBEDDING_MODEL`: defaults to `onnx-community/embeddinggemma-300m-ONNX`.
- `EMBEDDING_MODEL_REVISION`: optional pinned Hugging Face revision; otherwise resolved automatically.
- `EMBEDDING_CACHE_DIR`: local cache for Transformers.js models, including the optional reranker. Defaults to `~/.cache/cli-memory/models`.
- `MEMORY_API_KEY`: when set, REST requests require `Authorization: Bearer <key>`.

`cli-memory` uses the built-in local Transformers runtime by default. If
`EMBEDDING_BACKEND=ollama` is set, or if legacy `OLLAMA_*` variables are
present, the embedding backend switches to the local Ollama compatibility path.

Reranking uses the same pinned `hindsight-ai/hs-rerank-1` model for Memory,
Docs, and caller-provided candidates. Embedding backend settings only affect
embeddings. See [optional local reranking](../README.md#optional-local-reranking)
for examples and cache behavior.

Embedding text formatting is provider-managed. The default EmbeddingGemma model
uses its retrieval prompts automatically, while non-EmbeddingGemma models keep
the multilingual passage/query contract. `embeddingVersion` is derived
automatically from the active local model identity and runtime settings.
When `list`, `search`, or their machine-call equivalents see legacy rows
(missing provenance), rows from another model/version, or a table whose stored
vector dimension differs from the active model output, the JSON response
includes `vectorCompatibility` counts and a `reindexHint` like
`Run: cli-memory reindex --topic <topic> --mode stale`.
If a topic table itself is on an older schema or has incompatible column types,
commands fail with a prompt to run `cli-memory migrate-schema --topic <topic>`.

## Usage

```bash
cli-memory --help
cli-memory root
cli-memory tools
cli-memory skill install opencode
cli-memory topic list
cli-memory store "The user prefers warm water" --topic health --memory-type Preference --importance 8
cli-memory search "warm water" --topic health
cli-memory call store-memory '{"topicKey":"pokemon","content":"The favorite Pokémon is Gengar","memoryType":"Preference","importance":8}'
cli-memory serve
```

`serve` starts the production API and the web consoles on one origin at
`http://127.0.0.1:3456` (Memory Console at `/`, Docs Console at `/docs`). Use
`serve --dev` for Vite HMR and an API proxy, or `serve --api-only` to omit the
UI. Run `cli-memory serve --help` for host and port options. Set
`MEMORY_API_KEY` before binding to a non-loopback interface.

All commands emit JSON except the long-running server. Every memory read or write requires an explicit topic. Memories with importance `0-6` are stored as `working` tier, while `7-10` becomes `long-term` tier.

### Install the agent skill

Install the bundled `cli-memory` Agent Skill for one supported agent in user scope:

```bash
cli-memory skill install <opencode|claude|codex|copilot>
```

| Target | Destination |
|---|---|
| `opencode` | `~/.config/opencode/skills/cli-memory/SKILL.md` |
| `claude` | `~/.claude/skills/cli-memory/SKILL.md` |
| `codex` | `~/.codex/skills/cli-memory/SKILL.md` |
| `copilot` | `~/.copilot/skills/cli-memory/SKILL.md` |

The installer copies `SKILL.md` and its bundled `references/` pages, and returns
JSON with `installed`, `unchanged`, or `overwritten` status. If any bundled file
already exists with different content, the installer leaves the bundle unchanged
unless `--force` is supplied. The installer stages all changes before replacement
and restores files already changed if a replacement fails. Unrelated files are
preserved, and symlink destinations are rejected. Reload the target agent
after installation so it reads the updated skill.

### Agent workflow

```bash
cli-memory tools
cli-memory call store-memory '{"topicKey":"health","content":"The user prefers warm water","memoryType":"Preference","importance":8}'
cli-memory call search-memories '{"topicKey":"health","query":"warm water","limit":5}'
cli-memory call retrieve-context '{"topicKey":"health","query":"user health preferences"}'
```

### Main commands

- `root`
- `skill install <opencode|claude|codex|copilot> [--force]`
- `topic list`
- `topic delete <topicKey>`
- `serve [-p, --port <port=3456>] [--host <host>] [--dev] [--ui-port <port=5173>] [--api-only] [--daemon]`
- `status`
- `stop`
- `tools [toolName]`
- `call <toolName> [json]`
- `list --topic <topicKey> [--limit N] [--offset N] [--memory-types <csv>] [--tiers <csv>] [--tags <csv>] [--people <csv>] [--status <csv>] [--min-importance N] [--created-after <iso>] [--created-before <iso>] [--updated-after <iso>] [--updated-before <iso>] [--touch]`
- `search <query> --topic <topicKey> [--search-mode hybrid|vector|fts] [--limit N] [--memory-types <csv>] [--tiers <csv>] [--tags <csv>] [--people <csv>] [--status <csv>] [--min-importance N] [--created-after <iso>] [--created-before <iso>] [--updated-after <iso>] [--updated-before <iso>] [--no-touch]`
- `retrieve-context <query> --topic <topicKey> [--anchor-limit N] [--followup-limit N] [--min-importance N] [--tiers <csv>] [--no-touch]`
- `review --topic <topicKey> [--limit N] [--offset N] [--mode default|stale] [--reason <csv>] [--older-than-days N] [--min-importance N] [--memory-types <csv>] [--tiers <csv>] [--status <csv>] [--include-reviewed]`
- `get <id> --topic <topicKey>`
- `reviewed <id> --topic <topicKey>`
- `store [content] --topic <topicKey> [--memory-type <type>] [--importance N] [--tags <csv>] [--people <csv>] [--stdin]`
- `update <id> [content] --topic <topicKey> [--stdin]`
- `supersede <oldId> [content] --topic <topicKey> [--with <newId>] [--stdin] [--memory-type <type>] [--importance N] [--tags <csv>] [--people <csv>] [--confidence N] [--valid-from <iso>]`
- `delete <id> --topic <topicKey>`
- `extract [conversation] --topic <topicKey> [--limit N] [--min-importance N] [--skip-similar N] [--source-conversation <id>] [--stdin]`
- `capture [conversation] --topic <topicKey> [--limit N] [--min-importance N] [--skip-similar N] [--memory-type <type>] [--importance N] [--tags <csv>] [--people <csv>] [--confidence N] [--allow-low-importance] [--stdin]`
- `merge <targetId> <sourceId> --topic <topicKey> [--summary <text>] [--memory-type <type>] [--importance N] [--tags <csv>] [--people <csv>]`
- `consolidate --topic <topicKey> [--limit N] [--min-similarity N] [--max-merges N] [--apply]`
- `reflect --topic <topicKey> [--limit N] [--min-importance N] [--save]`
- `export --topic <topicKey> [--output <file>]`
- `import --topic <topicKey> [--file <file> | --stdin] [--mode merge|replace] [--regenerate-ids] [--skip-similar N]`
- `migrate-schema --topic <topicKey>`
- `reindex --topic <topicKey> [--mode stale|all] [--limit N] [--offset N]`
- `prune --topic <topicKey> [--max-importance N] [--max-age-days N] [--max-access-count N] [--memory-types <csv>] [--exclude-memory-types <csv>] [--apply]`
- `doc index <paths-or-urls...> --topic <topicKey> [--replace]`
- `doc search <query> --topic <topicKey> [--limit N] [--source <text>] [--siblings N] [--full]`
- `doc list --topic <topicKey>`
- `doc collections`
- `doc delete-source --topic <topicKey> --source <path>`
- `doc delete <topicKey>`

### Agent behavior

- Every command outputs JSON except the long-running REST server.
- Every memory read or write requires an explicit topic, so concurrent agents do not share implicit state.
- Importance now maps to logical memory tiers: `0-6` is `working`, `7-10` is `long-term`.
- Search defaults to `status=active`, so superseded memories do not appear in normal semantic retrieval unless you explicitly request them with `--status`.
- `review` returns a small ranked batch of candidates for human curation. It never mutates memory content, does not increment `accessCount`, and does not update `lastAccess`.
- `reviewed` updates only `lastReviewedAt`, so a kept memory can drop out of the next normal review batch without changing its content or usage signals.
- `list` and `search` accept `--tiers working` or `--tiers long-term` to narrow results.
- `retrieve-context` prefers `long-term` memories by default and only supplements from `working` when it needs more context. Pass `--tiers` to force a specific tier set.
- Use `supersede` when the old memory was valid historically but a newer memory is now current. Use `update` for same-fact corrections and `merge` for duplicates.
- `review` defaults to `status=active` and supports `default` and `stale` modes. The MVP reasons are `never_reviewed`, `old`, `low_confidence`, and `high_importance_low_usage`.
- Generic `store` and `update` do not set `status=superseded`; use `supersede` for that lifecycle change.
- Generic `store` and `update` only accept ordinary current-state statuses such as `active` and `completed`.
- `extract` previews neutral sentence-level candidates. `capture` requires an explicit memory type and importance before writing them.
- `export` and `import` support backup, restore, and topic migration.
- `migrate-schema` checks a topic against the latest required schema and applies any needed table repair or additive field migration.
- `reindex` rebuilds vectors and embedding provenance under the active model/version without changing lifecycle fields; when a memory topic dimension mismatch is detected, the topic table is rebuilt.
- `prune` and `consolidate` are dry runs unless `--apply` is supplied.
- Search supports `fts`, `vector`, and `hybrid`; `retrieve-context` performs anchor and follow-up retrieval.
- `list` and `search` may return `vectorCompatibility` and `reindexHint` when a topic contains legacy or incompatible vectors, or when a table's stored vector dimension differs from the active model output.
- `list` and `search` accept `--created-after`, `--created-before`, `--updated-after`, and `--updated-before` with ISO 8601 timestamps for time-window filtering. The same parameters are available in `call list-memories` and `call search-memories`.
- `doc` commands index local files (txt/md/html/csv/docx), directories, and HTTP(S) URLs into topic-scoped LanceDB collections stored separately from memories. `doc search` preserves the top matched chunks and also assembles them by `source`, ordered by `chunkIndex`, with `--siblings` context on each side by default. Use `--full` when an agent needs the complete indexed contents of every matched source. URL indexing uses direct fetch plus static HTML extraction only; it does not launch a browser fallback. For JavaScript-rendered pages, SPAs, Cloudflare challenges, or authenticated content, use `doc index-content` (`index-doc-content`) to store raw text/HTML extracted via MCP Chrome. Unchanged extracted content is skipped via content hash unless `--replace` is passed. Legacy `.doc`/`.xlsx` files are skipped with conversion hints. When a doc collection vector dimension differs from the active model output, search continues through FTS candidates and full-collection indexing rebuilds the table under the active dimension. Machine-call equivalents: `index-docs`, `index-doc-content`, `search-docs`, `list-docs`, `delete-docs`.
- `tools` and `call` provide discovery and JSON invocation for agent automation.
- `store`, `update`, `extract`, `capture`, `call`, and `import` support pipe-based workflows through `--stdin` where applicable.
- When a compatible `serve` process is available, tool-backed CLI commands reuse that long-lived process instead of creating a fresh local embedding runtime. `serve --daemon` is the background form, and `CLI_MEMORY_DAEMON_URL` can point the CLI at an explicit daemon API base URL.

See [memory-server.md](memory-server.md) for the REST API.

## Design notes

- [Multilingual retrieval design](multilingual-retrieval-design.md)
- [Embedding dimension behavior](embedding-dimension-behavior.md)
