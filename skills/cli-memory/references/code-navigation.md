# Code navigation and local reranking

## Locate code by behavior

From the target checkout:

```sh
cli-memory code locate "在哪裡合併預設和自訂設定？" --keywords "merge default user settings" --path src --limit 3
```

- Keep the question in its original language. Pass likely identifiers through
  `--keywords`, and use `--path` to scope a known file or directory. `--limit`
  defaults to 3 and accepts up to 12.
- The locator combines `cx` symbols and `rg` text hits and reranks them locally.
  It prints grouped text with global ranks and match anchors. Copy or narrow
  the `path:start-end` headers and verify the relevant source. If it prints
  `reranked: no`, keep the initial order. Do not rerank those locations again.
- Use repeatable `--literal` for exact text and `--no-rg` when only `cx` is
  available. Missing tools produce platform-specific hints; do not install
  anything automatically. On Ubuntu/WSL, install both dependencies in the
  same Linux environment as `cli-memory`.
- If you know the symbol, use `cx` directly. If the next caller is unclear,
  use `cx references --name <symbol> --context` once, pick the relevant call
  sites, and verify them in source. Do not follow every reference.

## Read known source ranges

From the target checkout, skip `code locate` if you already have the paths and
lines. Paste the relevant locator headers or narrow them:

```sh
cli-memory code read 'src/settings.ts:10-30,42
src/cache.ts:70-95'
```

- Each line names one file; commas separate inclusive ranges in that file, and
  a single number selects one line. A batch accepts up to eight ranges total.
  The default shared output budget is 24 KiB; `--max-bytes` allows up to 48 KiB.
- `code read` returns numbered source. Check omission notices and read any
  missing evidence with a smaller batch before citing it.
- The reader requires Bun on supported macOS or Linux. It does not require an
  Agent plugin. If Bun or kernel support is unavailable, use the Agent's native
  read tool with the same file and line windows; do not install Bun automatically.

## Optional reranking

Keep the default order unless reranking is requested or initial results need a
relevance check. Pass `rerank: true` to `search-memories`, `retrieve-context`, or
`search-docs`, or use `--rerank` with the corresponding CLI commands:

```sh
cli-memory call search-memories '{"topicKey":"project-name","query":"本機快取清理規則","rerank":true,"touch":false}'
cli-memory call search-docs '{"topicKey":"project-name","query":"本機快取清理規則","rerank":true,"limit":5}'
```

To rank a shortlist already held by a local process, pass up to 12 non-empty
strings to `cli-memory rerank --stdin` and retain their original order for
mapping indices:

```sh
cli-memory rerank --stdin <<'JSON'
{"query":"哪裡清除已過期的快取？","candidates":["renderSettings: shows user preferences","pruneCache: removes expired cache entries"]}
JSON
```

Map the zero-based `indices` back to the candidates. If `applied` or
`rerankApplied` is false, keep the original order. If the right candidate is
missing, broaden retrieval rather than reranking again.

The code and standalone rerank commands do not access Memory or Docs. `code
read` does not use a model. `code locate` and `rerank --stdin` share the pinned
multilingual `hs-rerank-1` model. The first inference can download it; a
complete cache works offline without reindexing.
