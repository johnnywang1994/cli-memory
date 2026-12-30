# Document collections

Docs are separate from durable memory. Use an explicit collection `topicKey`
for each operation:

```sh
cli-memory call index-docs '{"topicKey":"project-name","paths":["./docs","https://example.com/guide"],"replace":false}'
cli-memory call search-docs '{"topicKey":"project-name","query":"cache invalidation","limit":5}'
cli-memory call list-docs '{"topicKey":"project-name"}'
cli-memory call delete-docs '{"topicKey":"project-name"}'
```

Use `replace: true` only to re-scan the original directory scope so deleted
files can be removed from the index. To refresh one changed file, pass that
file without `replace`; it updates in place. Require explicit intent for
deletion. Do not copy document text into durable memory unless it yields a
genuine durable fact, decision, or preference.

## Dynamic content

`index-docs` reads static HTML. For JavaScript-rendered, authenticated, or
otherwise inaccessible pages, use MCP Chrome to navigate and extract the main
content, then pass it to `index-doc-content` with the original URL as source:

```sh
cli-memory call index-doc-content '{"topicKey":"project-name","content":"...extracted article text...","source":"https://example.com/article","title":"Article Title"}'
```

For longer extracted text, use stdin:

```sh
cli-memory doc index-content -t project-name --source "https://example.com/article" --title "Article Title" --format text --stdin < extracted.txt
```

Use `--format html` to preserve HTML structure, or `--format text` (default)
for plain text.
