# Bundled range reader

These four `.mjs` files are bundled so `cli-memory code read` works without a
separate repository or OpenCode plugin. The standalone company `code-locate`
package also bundles the same reader. Keep both copies in sync when changing
range parsing or checkout confinement. Validate with
`bun test test/read-ranges.test.mjs` from the `cli-memory` root.
