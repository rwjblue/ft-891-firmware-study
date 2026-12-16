# Node tools

From the repository root, with Git and [mise](https://mise.jdx.dev/) installed:

```sh
mise trust
mise install node zig
MISE_AUTO_INSTALL=false mise run setup
MISE_AUTO_INSTALL=false mise run test-node
```

The [root package](../package.json) owns the tools and the `site` workspace. `setup` (also available as `setup-node`) runs `npm ci` with lifecycle scripts disabled. It needs network access on a cold cache. Repeat it after a [lockfile](../package-lock.json) change. There is no separate site install.

`test-node` first runs `test-site` to type-check the site, test staging and emit `site/.check` with WASM. It then type-checks and runs `tests/**/*.test.ts` directly on Node 24. Study command tests check public inputs and synthetic fixtures, and record argv for routes that still use Python. The [site input checks](../tests/site-input-reference.ts) use separate parsers from the build. The complete `test-node` task needs no Python interpreter. The full [offline check](../CONTRIBUTING.md#setup) still runs the separate Python suite. None of these tests installs packages.

[`study-dsp-image.ts`](study-dsp-image.ts) stages the Node helpers for the offline
DSP boot-table summary and private L2 decode. The action checks the raw `.dat`
against the checked-in stock profile, reports metadata only, and writes the flat
256 KiB image only when given a new path outside Git/jj worktrees.
[`study-dsp-cinit.ts`](study-dsp-cinit.ts) stages the `.cinit` audit: it also
checks the decoded L2 fingerprint, matches exact initialized RAM extents and
reports counts and hashes without writing or returning the runtime image.
Both suites use fictional images. `mise run study dsp` still uses Python for
every action, and the TypeScript helpers do not run the model checks.

For the [website build](../tests/site.md) and [its tests](../CONTRIBUTING.md#node-tooling-comparison) alone, install `node zig` with mise and run the same `mise run setup`. Node generates the changelog, module graphs and guide articles, verifies the pinned writer and checks the emitted site. The build, `mise run test-site` and the `mise run sim-web` loopback preview do not need Python.

With the pinned tools on `PATH` (or via `mise exec --`), run these from the root:

- `npm run typecheck` checks both TypeScript projects without emitting JavaScript.
- `npm test` runs the same suites and offline build as `mise run test-node`.
- `npm run build` builds the verified [Pages artifact](../tests/site.md) and can fetch pinned public inputs.
