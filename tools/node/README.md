# Node tools

From the repository root, with Git and [mise](https://mise.jdx.dev/) installed:

```sh
mise trust
mise install node python zig
MISE_AUTO_INSTALL=false mise run setup
MISE_AUTO_INSTALL=false mise run test-node
```

The [root package](../../package.json) owns the tools and the `site` workspace. Move any old `tools/node/node_modules` aside so it cannot shadow the root install. `setup` (also available as `setup-node`) runs `npm ci` with lifecycle scripts disabled. It needs network access on a cold cache. Repeat it after a [lockfile](../../package-lock.json) change. There is no separate site install.

`test-node` first runs `test-site` to type-check the site, test staging and emit `site/.check` with WASM. It then type-checks and runs `tools/node/**/*.test.ts` directly on Node 24. Python supplies comparison results for study commands and the public file guard. The [site input checks](site-input-reference.ts) use separate parsers from the build. The full [offline check](../../CONTRIBUTING.md#setup) includes both suites. None of these tests installs packages.

For the [website build](../../tests/site.md) and [its tests](../../CONTRIBUTING.md#node-tooling-comparison) alone, install `node zig` with mise and run the same `mise run setup`. Node generates the changelog, module graphs and guide articles, verifies the pinned writer and checks the emitted site. The build, `mise run test-site` and the `mise run sim-web` loopback preview do not need Python.

With the pinned tools on `PATH` (or via `mise exec --`), run these from the root:

- `npm run typecheck` checks both TypeScript projects without emitting JavaScript.
- `npm test` runs the same suites and offline build as `mise run test-node`.
- `npm run build` builds the verified [Pages artifact](../../tests/site.md) and can fetch pinned public inputs.
