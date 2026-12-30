# Memory server and console

`cli-memory serve` runs the Express API and built React console from one origin.

```bash
npm run build
cli-memory serve                         # http://127.0.0.1:3456
cli-memory serve --daemon                # background server + metadata for CLI reuse
cli-memory status
cli-memory stop
cli-memory serve --host 0.0.0.0 -p 8080 # remote access; use MEMORY_API_KEY
cli-memory serve --dev --ui-port 5173   # API plus Vite and /api proxy
cli-memory serve --api-only             # REST API only
```

Production startup fails with a build instruction when `web/dist/index.html`
is missing. Development and API processes shut down together on SIGINT or
SIGTERM. `--dev` conflicts with `--api-only`; `--ui-port` is development-only.

## Authentication

Set `MEMORY_API_KEY` to require `Authorization: Bearer <key>` on every `/api`
request. The console keeps a supplied key in `sessionStorage` only. Startup
prints auth state but never prints the key. A warning is emitted when an
unauthenticated server binds to a non-loopback host.

All responses use one envelope:

```json
{"success":true,"data":{}}
{"success":false,"error":{"code":"NOT_FOUND","message":"Memory not found"}}
```

Validation failures return 400, lifecycle conflicts such as invalid supersede
requests return 409, authentication failures return 401, and missing
resources/routes return 404. Unknown API paths always return JSON; only non-API
paths receive the SPA fallback.

The server uses the built-in local Transformers embedding runtime by default,
with `onnx-community/embeddinggemma-300m-ONNX` as the default model. Legacy
`OLLAMA_*` configuration or `EMBEDDING_BACKEND=ollama` switches the server to
the local Ollama compatibility backend.

When a compatible `cli-memory serve` instance is available, tool-backed CLI
commands prefer that server's `/api/tools/:toolName` route so they can reuse a
long-lived process instead of paying a cold start on every command.
`serve --daemon` is simply the background form of the same server. Meanwhile,
`CLI_MEMORY_DAEMON_URL` can point the CLI at an explicit daemon API base URL.

### Backend differences under daemon mode

- `transformers`: the daemon owns the local model runtime. Reusing the daemon
  avoids rebuilding the embedding model on every CLI invocation. The inactivity
  timeout may unload the model after idle time and reload it on demand.
- `ollama`: the daemon still centralizes CLI routing, status, and Web UI/API
  access, but the main embedding model lifetime remains owned by the external
  Ollama service. The daemon therefore reduces per-command Node startup work,
  but does not provide the same model warmness benefit as the local
  `transformers` backend.

## Management API

| Method | Route | Purpose |
|---|---|---|
| GET | `/health` | Unauthenticated liveness probe for daemon detection |
| GET | `/api/status` | Daemon process metadata and config fingerprint |
| GET | `/api/embedding` | Active embedding backend, model, version, and dimension |
| GET | `/api/embedding/status` | Embedding runtime loading/ready/error state |
| POST | `/api/tools/:toolName` | Invoke a tool-backed CLI operation by name |
| GET | `/api/topics` | Topics with counts and update timestamps |
| DELETE | `/api/topics/:topic?confirm=:topic` | Delete topic; confirmation must exactly match |
| GET | `/api/topics/:topic/memories?limit=50&offset=0&tiers=working,long-term` | Paginated memories (see time filters below) |
| POST | `/api/topics/:topic/memories` | Create memory |
| POST | `/api/topics/:topic/search` | Scoped search (`query`, optional `limit`, optional `tiers`, see time filters below) |
| GET | `/api/topics/:topic/memories/:id` | Complete memory detail |
| PATCH | `/api/topics/:topic/memories/:id` | Partial metadata/content update |
| DELETE | `/api/topics/:topic/memories/:id` | Delete memory |

Create and update fields are `content`, `summary`, `memoryType`, `importance`,
`tags`, `people`, `status`, `confidence`, `source`, and `sourceConversation`.
Create defaults are Fact, importance 8, confidence 0.8, and active status.
Responses also include a derived `tier`: importance `0-6` is `working`, while
`7-10` is `long-term`. `allowLowImportance` remains accepted for older callers,
but lower-importance writes are now stored instead of rejected.
The `superseded` lifecycle state is reserved for `supersede-memory`; generic
create/update requests should not use it.
Generic create/update requests are intended for ordinary current-state statuses
such as `active` and `completed`.

Detail/list records include `id`, `topic`, `topicKey`, `content`, `summary`,
`memoryType`, `importance`, `tier`, `tags`, `people`, `status`, `supersedes`,
`supersededBy`, `confidence`, `source`, `sourceConversation`, `validFrom`,
`validTo`, `createdAt`, `updatedAt`, `lastReviewedAt`, `lastAccess`,
`accessCount`, `version`, `decay`, `embeddingModel`, and `embeddingVersion`.
Legacy `text` and `metadata` fields are also present.

The tool router also exposes review-oriented machine calls:

- `review-memories`
- `mark-memory-reviewed`

`review-memories` is read-only candidate selection for agent-driven memory
curation. It does not increment `accessCount` or update `lastAccess`.

List and search responses may also include `vectorCompatibility` and
`reindexHint` when the topic still has legacy rows, rows embedded with a
different model/version, or a stored vector dimension that differs from the
active model output. If the topic table itself is on an older schema, requests
fail with a prompt to run `cli-memory migrate-schema --topic <topic>`.

Semantic search defaults to `status=active`, so superseded memories remain
historical unless callers explicitly pass `status` such as `['active', 'superseded']`.

When a memory topic dimension mismatch is detected, hybrid search continues with
FTS candidates only and `reindex` rebuilds the topic table under the active
dimension.

### Time-based filtering

List and search endpoints accept optional ISO 8601 date/time query parameters
to narrow results by creation or update time:

| Parameter | Type | Description |
|---|---|---|
| `createdAfter` | string | Return memories created at or after this ISO timestamp |
| `createdBefore` | string | Return memories created at or before this ISO timestamp |
| `updatedAfter` | string | Return memories updated at or after this ISO timestamp |
| `updatedBefore` | string | Return memories updated at or before this ISO timestamp |

GET endpoints use query string parameters; POST endpoints use the same names in
the JSON body. Combine multiple parameters to define a time window.

Both endpoints also accept optional tier filters:

| Endpoint | Parameter | Format |
|---|---|---|
| `GET /api/topics/:topic/memories` | `tiers` | Comma-separated string such as `working,long-term` |
| `POST /api/topics/:topic/search` | `tiers` | JSON string array such as `['working']` |

Status filters are also supported:

| Endpoint | Parameter | Format |
|---|---|---|
| `GET /api/topics/:topic/memories` | `status` | Comma-separated string such as `active,superseded` |
| `POST /api/topics/:topic/search` | `status` | JSON string array such as `['active','superseded']` |

```bash
GET /api/topics/health/memories?createdAfter=2026-01-01T00:00:00Z&createdBefore=2026-06-30T23:59:59Z

POST /api/topics/health/search
{"query":"diet","createdAfter":"2026-06-01T00:00:00Z","updatedBefore":"2026-07-01T00:00:00Z"}

GET /api/topics/health/memories?tiers=working

GET /api/topics/health/memories?status=active,superseded

POST /api/topics/health/search
{"query":"diet","tiers":["long-term"]}

POST /api/topics/health/search
{"query":"diet","status":["active","superseded"]}
```

## Docs API

Document collections are managed separately from memories under `/api/docs`. Each
collection is scoped by `topicKey` and stored in `~/.config/cli-memory/docs-lancedb`.

Both `/api/topics/:topic/search` and `/api/docs/:topic/search` accept
`"rerank": true` to enable local multilingual reranking for that request.
These endpoints and `/api/tools/rerank` use the same pinned
`hindsight-ai/hs-rerank-1` model through Transformers.js, independent of the
embedding backend. Search responses include `rerankApplied` (`false` if there
were fewer than two candidates or the model was unavailable).
To rank caller-provided candidates,
post `{"query":"…","candidates":["…","…"]}` to `/api/tools/rerank`.
The returned `indices` are zero-based and `applied` indicates whether the model
scored the candidates.

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/docs/collections` | All collections with chunk counts |
| GET | `/api/docs/:topic/sources` | Sources in a collection with chunk counts |
| GET | `/api/docs/:topic/browse` | Source-group browse view with assembled chunk text |
| POST | `/api/docs/:topic/search` | Hybrid chunk search (`query`, optional `limit` 1–100, optional `source`) |
| POST | `/api/docs/:topic/index` | Index files/directories (`paths` array, optional `replace`) **static HTML only** |
| POST | `/api/docs/:topic/index-content` | Index raw text/HTML content (`content`, optional `source`, `title`, `format`, `replace`) |
| DELETE | `/api/docs/:topic/source` | Delete one source (`source` body field) |
| DELETE | `/api/docs/:topic?confirm=:topic` | Delete the whole collection |

```bash
curl -X POST http://127.0.0.1:3456/api/docs/api/index \
  -H 'content-type: application/json' \
  -d '{"paths":["./docs"],"replace":true}'

curl -X POST http://127.0.0.1:3456/api/docs/api/index-content \
  -H 'content-type: application/json' \
  -d '{"content":"<article>Extracted article text</article>","source":"https://example.com/article","title":"Article Title","format":"html"}'

curl -X POST http://127.0.0.1:3456/api/docs/api/search \
  -H 'content-type: application/json' \
  -d '{"query":"cache invalidation","limit":5}'
```

Docs collection list responses may include `vectorCompatibility` when the stored
vector dimension differs from the active model output. In that state,
`/api/docs/:topic/search` continues with FTS candidates only and
`/api/docs/:topic/index` rebuilds the collection when the provided inputs cover
the full collection.

## Compatible routes

Existing integrations may continue to use:

- `GET /api/memory/tables`
- `GET /api/memory/table/:table`
- `GET /api/memory/table/:table/rows`
- `GET|PATCH|DELETE /api/memory/:table/:id`
- `POST /api/memory/search`
- `POST /api/memory/upsert`
- `POST /api/memory/batch`
- `DELETE /api/memory/:table?confirm=true`

`upsert` preserves its existing update behavior. New upsert/batch records obey
the same importance policy unless the top-level request explicitly includes
`allowLowImportance: true`.

## Development

Server TypeScript remains CommonJS (`tsconfig.json`). The Vite application is
isolated under `web/` with its own ESM TypeScript config. Page routes are
file-based via `vite-plugin-pages`:

```text
web/src/
├── api.ts                    # REST client + types
├── App.tsx                   # router outlet (useRoutes)
├── main.tsx                  # BrowserRouter entry
├── components/               # shared UI: KeyScreen, MemoryForm
├── pages/                    # file-based routes
│   ├── index.tsx             # /      — Memory Console
│   └── docs.tsx              # /docs  — Docs Console
└── styles/
    └── styles.css
```

Useful commands:

```bash
npm run build
npm run dev
npm test
npm pack --dry-run
```
