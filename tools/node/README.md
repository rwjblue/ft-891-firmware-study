# Node tools

From the repository root, with Git and [mise](https://mise.jdx.dev/) installed:

```sh
mise trust
mise install node python bun zig
MISE_AUTO_INSTALL=false mise run setup-node
```

Setup uses the pinned Node.js and npm to install [the lockfile](package-lock.json) with `npm ci` and lifecycle scripts disabled. It needs network access on a cold cache. Repeat it after a lockfile change. This package is separate from the website's npm install.

Run the same offline checks as the Linux and macOS CI jobs:

```sh
MISE_AUTO_INSTALL=false mise run test-node
```

The task runs the local TypeScript compiler with `--noEmit`, then Node's test runner directly on `.ts` files. It never installs packages. Python and Bun supply comparison results, and Zig builds the test WebAssembly module. The default `mise run check` doesn't require this setup.
