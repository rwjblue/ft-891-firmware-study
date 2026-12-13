# Node tools

From the repository root, with Git and [mise](https://mise.jdx.dev/) installed:

```sh
mise trust
mise install node python bun zig
mise exec -- npm --prefix site ci --ignore-scripts --no-audit --no-fund
MISE_AUTO_INSTALL=false mise run setup-node
```

Setup uses the pinned Node.js and npm to install [the lockfile](package-lock.json) with `npm ci` and lifecycle scripts disabled. It needs network access on a cold cache. Repeat it after a lockfile change. This package is separate from the website's npm install.

Run the same offline checks as the Linux and macOS CI jobs:

```sh
MISE_AUTO_INSTALL=false mise run test-node
```

`test-node` first runs `test-site` to build the offline `site/.check` pages that the HTML tests read. When running `npm --prefix tools/node test` directly, run `mise run test-site` first. The task runs the local TypeScript compiler with `--noEmit`, then Node's test runner directly on `.ts` files. It never installs packages. Python and Bun supply comparison results, and Zig builds the test WebAssembly module. The default `mise run check` requires the site install, but not `setup-node`.
