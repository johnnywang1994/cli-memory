# Memory server and console

`cli-memory serve` runs the Express API and built React console from one origin.

```bash
npm run build
cli-memory serve                         # http://127.0.0.1:3456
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

Validation and long-term importance policy failures return 400, authentication
failures return 401, and missing resources/routes return 404. Unknown API paths
always return JSON; only non-API paths receive the SPA fallback.

The server uses the built-in local Transformers embedding runtime by default,
with `onnx-community/embeddinggemma-300m-ONNX` as the default model. Legacy
`OLLAMA_*` configuration or `EMBEDDING_BACKEND=ollama` switches the server to
the local Ollama compatibility backend.

## Management API

| Method | Route | Purpose |
|---|---|---|
| GET | `/api/topics` | Topics with counts and update timestamps |
| DELETE | `/api/topics/:topic?confirm=:topic` | Delete topic; confirmation must exactly match |
| GET | `/api/topics/:topic/memories?limit=50&offset=0` | Paginated memories (see time filters below) |
| POST | `/api/topics/:topic/memories` | Create memory |
| POST | `/api/topics/:topic/search` | Scoped search (`query`, optional `limit`, see time filters below) |
| GET | `/api/topics/:topic/memories/:id` | Complete memory detail |
| PATCH | `/api/topics/:topic/memories/:id` | Partial metadata/content update |
| DELETE | `/api/topics/:topic/memories/:id` | Delete memory |

Create and update fields are `content`, `summary`, `memoryType`, `importance`,
`tags`, `people`, `status`, `confidence`, `source`, and `sourceConversation`.
Create defaults are Fact, importance 8, confidence 0.8, and active status.
Long-term creates require importance 7 or greater. API automation may explicitly
send `allowLowImportance: true`; omission or `false` never bypasses the policy.

Detail/list records include `id`, `topic`, `topicKey`, `content`, `summary`,
`memoryType`, `importance`, `tags`, `people`, `status`, `confidence`, `source`,
`sourceConversation`, `createdAt`, `updatedAt`, `lastAccess`, `accessCount`,
`version`, `decay`, `embeddingModel`, and `embeddingVersion`. Legacy `text`
and `metadata` fields are also present.

List and search responses may also include `vectorCompatibility` and
`reindexHint` when the topic still has legacy rows, rows embedded with a
different model/version, or a stored vector dimension that differs from the
active model output. If the topic table itself is on an older schema, requests
fail with a prompt to run `cli-memory migrate-schema --topic <topic>`.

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
the JSON body. Combine multiple parameters to define a time window:

```bash
GET /api/topics/health/memories?createdAfter=2026-01-01T00:00:00Z&createdBefore=2026-06-30T23:59:59Z

POST /api/topics/health/search
{"query":"diet","createdAfter":"2026-06-01T00:00:00Z","updatedBefore":"2026-07-01T00:00:00Z"}
```

## Docs API

Document collections are managed separately from memories under `/api/docs`. Each
collection is scoped by `topicKey` and stored in `~/.config/cli-memory/docs-lancedb`.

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
