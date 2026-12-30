# Code navigation and local reranking

## Locate code by behavior

From the target checkout root (or a subdirectory with an explicit `--path`):

```sh
cli-memory code locate "在哪裡合併預設和自訂設定？" --keywords "merge default user settings" --path src
```

- Start with `code outline <dir>` when you already know the area; otherwise run
  at most one or two targeted `code locate` queries. Avoid repeated queries for
  each symbol name.
- Keep the question in its original language. Pass 2–4 distinctive identifiers
  through `--keywords`, and use `--path` to scope a known file or directory.
  Avoid stacking generic words such as `database store export import`; they
  create many weak text matches. `--limit` defaults to 6 and accepts up to 12.
- The locator combines `cx` symbols and `rg` text hits and reranks them locally.
  It prints grouped text with global ranks and match anchors. Copy or narrow
  the `path:start-end` headers and verify the relevant source. If it prints
  `reranked: no`, keep the initial order. Do not rerank those locations again.
  `reranked: yes` only means ordering was applied, not that results are relevant;
  do not raise `--limit` to compensate for noisy results. Narrow `--path`, add
  `--literal`, or split the question by responsibility instead.
- Prefer symbol hits (`[cx]` / `[cx+rg]` with a named symbol and multi-line
  range) over bare `[text match]` lines. Single-line text hits, declaration
  files, tests, and constant/export tables are low-confidence leads unless you
  are specifically looking for them.
- By default the locator skips tests (including `tests/`, `__tests__/`,
  `__mocks__/`, and common test file naming such as `.test.`, `.spec.`,
  `_test.*`, `*Test.java`), docs, generated and build output, dependency
  directories, declaration files (`*.d.ts`), minified bundles, lockfiles, and
  files larger than 256 KiB. Pass `--include-tests` when tests are the target,
  `--include-declarations` for declarations, or pass an excluded file
  explicitly to `--path`.
- When a locator header reports a huge span (for example `49-901`), do not read
  the whole file blindly. Read the named symbol and a narrow window with
  `code read`, then expand only if needed.
- Use repeatable `--literal` for exact text and `--no-rg` when only `cx` is
  available. Missing tools produce platform-specific hints; do not install
  anything automatically. On Ubuntu/WSL, install both dependencies in the
  same Linux environment as `cli-memory`. If a tool is missing, tell the user
  what is missing, where it was checked, and the activation/install command.
- If you know the symbol, use `cx` directly. If the next caller is unclear,
  use `cx references --name <symbol> --context` once, pick the relevant call
  sites, and verify them in source. Do not follow every reference.

## Outline a file or directory

When you know the area but not the symbol names, list its symbols and ranges in
one call instead of running several `code locate` queries:

```sh
cli-memory code outline src/containers/Diagnosis
```

`code outline` uses `cx overview --full`, expands subdirectories recursively up
to `--depth` (default 4, range 0–10), and prints each `file` followed by
`range kind name` and the first signature line. Tests, docs/Markdown,
generated/build noise, declarations, and oversized files are excluded by
default; use `--include-tests` or `--include-declarations` to include them, and
`--limit` (default 200) to cap output. If output reports that outline stopped
at the depth limit, narrow the path or raise `--depth`.

## Read known source ranges

From the target checkout, skip `code locate` if you already have the paths and
lines. Paste the relevant locator headers or narrow them:

```sh
cli-memory code read 'src/settings.ts:10-30,42
src/cache.ts:70-95'
# or pass several expressions as separate arguments:
cli-memory code read src/settings.ts:10-30,42 src/cache.ts:70-95
```

- Each line or argument names one file; commas separate inclusive ranges in
  that file, a single number selects one line, and a bare path reads the whole
  file. A batch accepts up to eight ranges total. **Batch all related files or
  ranges into one `code read` call** instead of issuing one call per range.
- The default shared output budget is 24 KiB; `--max-bytes` allows up to 48 KiB.
  Keep the default budget unless a larger batch is genuinely needed; do not
  read whole large files just because they are few. `code read` returns
  numbered source. Check omission notices and read any missing evidence with a
  smaller batch before citing it.
- Run `code read` directly; do not check `command -v bun` or prepend PATH
  preemptively. Only if the command reports Bun missing, check
  `$HOME/.bun/bin/bun` and prepend `$HOME/.bun/bin` to PATH for that command.
  If Bun is genuinely unavailable, stop and report the blocker rather than
  retrying the same read unchanged.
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
