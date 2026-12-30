# cli-memory

Local-first, private long-term memory for AI agents. Everything runs on your machine, including embeddings.

```bash
npm install -g cli-memory
```

Requires `Node.js >= 20`.

## Quick start

```bash
# First use downloads the default local embedding model if needed.
cli-memory store "The user prefers warm water" --topic health --memory-type Preference --importance 8
cli-memory search "warm water" --topic health

# Web console + REST API at http://127.0.0.1:3456
cli-memory serve

# Optional: keep a background process alive for faster repeated CLI calls
cli-memory serve --daemon
cli-memory status
```

## What it is

`cli-memory` gives agents a durable, searchable memory layer outside the chat window.

- Data stays on local disk in LanceDB.
- Memories are partitioned by explicit `topicKey`.
- Search combines vector similarity and full-text search.
- `importance >= 7` is treated as long-term memory, while lower scores remain searchable as working memory.
- The same system can index local docs and URLs into searchable collections.

## Why use it

- **Private by default**: no cloud dependency for storage or the default embedding path
- **Agent-friendly**: use it from CLI, `cli-memory call`, REST, or the built-in web console
- **Fast local workflows**: `serve --daemon` lets repeated CLI calls reuse a long-lived process
- **Useful retrieval**: results are reranked with importance, recency, and access history

## Core workflows

### 1. Store and recall memories

```bash
cli-memory store "The user prefers warm water" --topic health --memory-type Preference --importance 8
cli-memory search "warm water" --topic health
cli-memory list --topic health --limit 10
cli-memory list --topic health --tiers long-term
cli-memory retrieve-context "health preferences" --topic health
cli-memory supersede mem_001 "The user now prefers cold water" --topic health --memory-type Preference --importance 8
```

### 2. Call it from agents and tools

```bash
cli-memory tools
cli-memory call store-memory '{"topicKey":"health","content":"Prefers warm water","memoryType":"Preference","importance":8}'
cli-memory call search-memories '{"topicKey":"health","query":"warm water","limit":5}'
cli-memory call supersede-memory '{"topicKey":"health","oldId":"mem_001","content":"The user now prefers cold water","memoryType":"Preference","importance":8}'
```

### 3. Review memories with the user

```bash
cli-memory review --topic health --limit 3
cli-memory reviewed mem_001 --topic health
```

`review` returns a small ranked batch of memories worth checking. It does not mutate memory content or usage stats. Use `reviewed` when the user confirms a memory is still correct.

### 4. Index documents

```bash
cli-memory doc index ./docs ./notes.md --topic api
cli-memory doc index https://example.com/guide --topic api
cli-memory doc search "cache invalidation" --topic api
cli-memory doc search "cache invalidation" --topic api --full
```

Supported local formats: `txt`, `md`, `html`, `csv`, `docx`.

### 5. Use the web console or REST API

```bash
cli-memory serve
curl http://127.0.0.1:3456/api/topics
curl http://127.0.0.1:3456/api/docs/collections
```

The built-in UI serves both consoles from one origin:

- `/` for memories
- `/docs` for document collections

## Defaults you usually do not need to change

- Default embedding backend: local `transformers`
- Default model: `onnx-community/embeddinggemma-300m-ONNX`
- Default memory DB: `~/.config/cli-memory/memory-lancedb`
- Default docs DB: `~/.config/cli-memory/docs-lancedb`

On first run, the default model is downloaded locally and reused from cache.
`embeddingVersion` is derived automatically from the active model/runtime, so it does not need manual configuration.

Legacy Ollama compatibility still works: set `EMBEDDING_BACKEND=ollama` or use legacy `OLLAMA_*` variables.

## Optional local reranking

```bash
cli-memory search "Local cache eviction rules" --topic cache-demo --rerank
cli-memory retrieve-context "Local cache eviction rules" --topic cache-demo --rerank --no-touch
cli-memory doc search "Local cache eviction rules" --topic cache-demo --rerank
cli-memory rerank '{"query":"cache expiry","candidates":["group settings by section","remove expired cache entries"]}'
```

All reranking uses a [fixed revision of Hindsight hs-rerank-1](https://huggingface.co/hindsight-ai/hs-rerank-1/tree/6bc7caf42bfcd5873ed76309cd0785cb1f550f51)
(MIT, multilingual) to rescore up to 12 candidates. Transformers.js scores
them locally, even when Ollama is configured for embeddings. The first
reranking request with at least two candidates downloads the model to
`EMBEDDING_CACHE_DIR`; a complete cache works offline. If the model is
unavailable, the original order is kept. Reranking is off by default and
requires no reindex.

For callers with their own candidates,
`cli-memory rerank --stdin` accepts the same JSON payload and returns zero-based
`indices` in ranked order and an `applied` flag. This command runs in the CLI
process. Machine-call searches accept `rerank: true`; `search-memories`,
`retrieve-context`, and `search-docs` report `rerankApplied` when requested.
If an older daemon is
running, restart it after upgrading to use reranking through the daemon.

## Code navigation

`code locate` and `code read` split code exploration into two steps to reduce
the context an agent needs to load:

- `code locate` narrows the search with structured `cx` symbol hits and `rg`
  text matches, filters common noise (tests, docs, generated files,
  declarations, minified files, lockfiles, and oversized files), reranks the
  shortlist locally, and prints compact `path:start-end` hints **without source
  bodies**. The default limit is 6 locations so one query can surface several
  relevant files; `code outline` lists symbols directly when you already know
  the area.
- `code read` then fetches only the selected ranges as numbered source under a
  shared output budget, so the agent verifies exact lines instead of reading
  whole files.

This keeps the agent's context focused, avoids repeated broad file reads, and
makes citations line-verifiable. Both steps run locally on the target checkout;
`code read` is checkout-confined and does not require `cx`, `rg`, or an
editor/agent plugin. If local reranking is unavailable, `code locate` keeps its
deterministic candidate order instead of failing.

### `code locate`: find source ranges

For code navigation, run this from the target checkout:

```bash
cli-memory code locate "Where are default and user settings merged?" --keywords "merge default user settings" --path src
```

This command combines `cx` symbols with `rg` text matches and reranks the
shortlist locally. Its grouped text shows ranked locations and match anchors,
without source bodies. Copy or narrow file headers such as
`src/settings.ts:42-68,120` for [`code read`](#code-read-read-known-source-ranges).
Use repeatable
`--literal` for case-insensitive exact text and `--no-rg` for a `cx`-only run.
By default, the locator skips tests, docs, generated and build output,
dependency directories, declaration files (`*.d.ts`), minified bundles,
lockfiles, and files larger than 256 KiB. Use `--include-declarations` to
include declaration files, `--include-tests` to include test files and
test directories, or pass an excluded file explicitly to `--path`.
`--format text` is accepted; code location no longer outputs JSON. If the model
cannot rerank, the command keeps the initial candidate order.

If a required tool is missing, `code locate` shows platform-specific guidance
instead of installing anything. Install `rg` via `brew install ripgrep`,
`sudo apt install ripgrep` on Ubuntu/WSL, or `winget install BurntSushi.ripgrep.MSVC`
on Windows. The [upstream `cx` installers](https://github.com/ind-igo/cx#install) are:

| Environment | Install `cx` |
|---|---|
| macOS | `brew tap ind-igo/cx && brew install cx` |
| Windows (PowerShell) | `irm https://raw.githubusercontent.com/ind-igo/cx/master/install.ps1 \| iex` |
| Ubuntu/Linux, including Ubuntu on WSL | `curl -fsSL https://raw.githubusercontent.com/ind-igo/cx/master/install.sh \| sh` |

If you already have Rust, you can also use `cargo install cx-cli`. On WSL,
install `cx` inside the Linux distribution where you run `cli-memory`; a native
Windows installation is separate. Open a new PowerShell window after the
Windows installer updates `PATH`. Check with `cx --version`, then install any
project grammars you need (for example, `cx lang add typescript`).

### `code outline`: list symbols in a file or directory

When you know the area but not the symbol names, `code outline` lists symbols
and line ranges in one call with `cx overview --full`:

```bash
cli-memory code outline src/containers/Diagnosis
```

Subdirectories are expanded recursively up to `--depth` (default 4, range
0–10). Tests, docs/Markdown, generated/build noise, declaration files, and
oversized files are excluded by default; use `--include-tests`,
`--include-declarations`, `--limit` (default 200), or `--depth` to adjust the
output.

### `code read`: read known source ranges

If you already know the paths and line numbers, skip `code locate`. Use commas
for ranges in one file and newlines between files:

```sh
cli-memory code read 'src/settings.ts:42-68,120
src/cache.ts:70-95'
# or pass several expressions as separate arguments:
cli-memory code read src/settings.ts:42-68,120 src/cache.ts:70-95
# a bare path reads the whole file:
cli-memory code read src/small.ts
```

`code read` uses the bundled checkout-confined reader. It requires Bun on a
supported macOS or Linux kernel and does not require `cx`, `rg`, or an OpenCode
plugin. It reads up to eight requested ranges per call, with a shared
24 KiB default budget and 48 KiB maximum. Use `--max-bytes` to set a different
budget for a call. Output preserves original line numbers and reports omitted
ranges. Batch related files and ranges into one call to avoid extra agent
round-trips. If Bun is unavailable, use your usual file-reading tool for the
same line ranges.

## Daemon mode

Any running `cli-memory serve` process can be reused by later tool-backed CLI commands. `serve --daemon` is just the background form, so it is more convenient when an agent or script calls `cli-memory` repeatedly.

- `transformers`: the daemon keeps the local embedding runtime warm until idle unload
- `ollama`: the daemon still avoids repeated CLI startup overhead, but the model lifetime is owned by the external Ollama service

The CLI auto-detects a compatible running server from local metadata. `CLI_MEMORY_DAEMON_URL` is only needed when you want to force traffic to a specific daemon.

## Agent skill

Install the bundled skill for a supported agent:

```bash
cli-memory skill install opencode
```

Also supported: `claude`, `codex`, `copilot`.

## Common maintenance

```bash
cli-memory topic list
cli-memory reindex --topic health --mode stale
cli-memory migrate-schema --topic health
cli-memory reflect --topic health --save
```

If a topic or docs collection contains legacy or incompatible vectors, responses include compatibility details and a `reindexHint`.

## Memory tiers

`cli-memory` now keeps one memory store with two logical tiers based on importance:

- `0-6`: `working`
- `7-10`: `long-term`

This keeps more short- and mid-term context available without mixing everything into durable memory. Use `--tiers working` or `--tiers long-term` on `list` and `search` when you want to narrow results.

`retrieve-context` prefers `long-term` by default and only pulls from `working` when it needs extra context.

## History-preserving changes

When a fact or preference changed over time, use `supersede` instead of `update`.

- `update`: same memory, corrected wording
- `merge`: duplicate memories
- `supersede`: old memory was valid, but a newer memory is now current

Normal semantic search returns `active` memories by default, so superseded memories stay historical unless you explicitly ask for them with `--status active,superseded`.
Generic `store` and `update` do not mark memories as `superseded`; that lifecycle transition is reserved for `supersede`.
For ordinary current-state records, generic writes accept `status` values like `active` and `completed`.

## Advanced docs

- [Full CLI reference](docs/README.md)
- [Server and REST API](docs/memory-server.md)
- [Embedding dimension behavior](docs/embedding-dimension-behavior.md)
- [Multilingual retrieval design](docs/multilingual-retrieval-design.md)

## Configuration

Most users do not need to touch configuration.

When you do, use environment variables or `.env` files. Full details and precedence rules are in [docs/README.md](docs/README.md#configuration).

Common variables:

| Variable | Default | Description |
|---|---|---|
| `MEMORY_LANCEDB_URI` | `~/.config/cli-memory/memory-lancedb` | Memory database directory |
| `MEMORY_DOCS_LANCEDB_URI` | `~/.config/cli-memory/docs-lancedb` | Docs database directory |
| `EMBEDDING_MODEL` | `onnx-community/embeddinggemma-300m-ONNX` | Local embedding model |
| `EMBEDDING_CACHE_DIR` | `~/.cache/cli-memory/models` | Download cache for local model files |
| `EMBEDDING_INACTIVITY_TIMEOUT_MS` | `300000` | Idle unload timeout for the local daemon/runtime |
| `CLI_MEMORY_DAEMON_URL` | (auto-detected) | Explicit daemon API base URL override |
| `MEMORY_API_KEY` | (none) | REST API auth key |
