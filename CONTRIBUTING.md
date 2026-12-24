# Contributing

This guide covers developer setup, the `mise` task matrix, public vs. private artifact rules, the `c/` module layout, and PR expectations. For hands-on workflows, see:

- [Radio architecture & ecosystem](docs/architecture.md)
- [Virtual radio simulator, TUI, `.sim.toml` & WebAssembly showcase](sim/README.md)
- [Firmware address map & contributing symbols](docs/firmware-map.md)
- [Ghidra setup & private decompilation](docs/ghidra-decomp.md)
- [H8SX toolchain & CPU simulation](docs/h8-toolchain.md)
- [Patch development workflow](docs/patch-workflow.md)
- [Building patches from `patch.toml`](docs/patch-specs.md)

## Setup

Install [mise](https://mise.jdx.dev/), Git, `make`, and a host C/C++ compiler (Xcode Command Line Tools on macOS; required for host C tests, `libft891sim`, and Ghidra's native decompiler build on macOS/Linux ARM64). `mise install` installs pinned Node.js (website build and browser tests), Python, Ruff, Zig (`0.17.1`, used to compile `site/web/ft891sim.wasm`), JDK 25, and Ghidra 12.2. Python tools use the standard library only. The [Node tools](tools/README.md) and [site build](tests/site.md) share one [npm lockfile](package-lock.json). If upgrading from separate installs, move the old `tools/node/node_modules` aside first.

```sh
mise trust
mise install
mise run setup
mise run check
```

`mise run setup` runs `npm ci` at the repository root with lifecycle scripts disabled. It needs network access on a cold cache. Repeat setup after a lockfile change. Tests never run setup.

`mise run check` runs the offline CI job on macOS and Linux. It builds WASM and the offline Astro site once before the Python and Node.js tests read them. It also checks types, portable host C behavioral model tests, Ruff lint/format, map validation and the [public file inventory](#public-vs-private-artifacts). No vendor files, radio access or credentials are needed.

For only the [Node suite](tools/README.md), install `node` with mise, then run `MISE_AUTO_INSTALL=false mise run setup` and `MISE_AUTO_INSTALL=false mise run test-node`. This includes the offline site build and does not need Python. The full `check` still includes the Python suite.

Edit page markup in [site/src](site/src/), browser JavaScript, CSS and assets in [site/web](site/web/), and the WebAssembly build script in [sim/wasm](sim/wasm/) (which compiles the pinned [`rwjblue/ft891-sim`](https://github.com/rwjblue/ft891-sim) workspace). The [site build](site/build.ts) compiles `site/web/ft891sim.wasm` and stages the approved files alongside the Astro pages.

`mise run sim-web` builds the same verified `site/dist` as Pages, then serves it on loopback with Node.js. The first preview needs network access for the pinned writer and a sparse checkout of public patch notes (Git with `clone --revision`). Further previews reuse verified inputs until their pins change.

### Adding a DSP numeric regression

Write **new DSP checkers in TypeScript**, without a Python twin or a per-report Python import, path, dispatch call, or inventory entry. Follow [`rts-cosine-folds` (#471)](https://github.com/rwjblue/ft-891-firmware-study/pull/471), which added a stock report without changing the runner or replacing the legacy cosine check.

1. Put the model and checker in `tools/dsp/` (see [RTS cosine](tools/dsp/rts-cosine.ts)). Check the complete report and throw on mismatch. In `tests/dsp/<name>.test.ts`, pin expected values independently of the model and test corrupted fields, reordered records, truncation, and trailing data as applicable (see [the fold tests](tests/dsp/rts-cosine-folds.test.ts)). Add `dsp/<name>.test.ts` once to `rootOnly` in [the website selector](tests/website-tests.ts), not as a website import.
2. Register `["<name>", checkName]` in [the flat registry](tools/dsp/registry.ts) under a unique lowercase name, and add `{ source, bytes, counts, data }` to [the synthetic fixtures](tests/dsp/checker-reports.ts). Pin the expected size and counts independently of the checker. [Dispatch tests](tests/dsp/checker-batch.test.ts) exercise each registration alone and with corruption, plus a few representative multi-report cases; don't add every possible subset. There are no registry slots, groups, or fixed capacity. The [generic transport](tools/dsp_transport.py) batches selected reports automatically at 1 MiB of payload or 2048 bytes of expected response per request.
3. For stock coverage, add a row in [the report catalog](data/dsp-reports.toml) keyed by the same name. Set `group` to the actual probe shard (`core`, `rx`, `io`, or `tx`), `route = "check"`, and pin the **stock** frame length and expected counts in checker response order. The frame is normally the whole probe file. For `ramps`, `tx-processor`, `tx-eq` and `tx-input`, it also includes the exact `.cinit` table the runner prefixes in memory. For `commands`, the runner prefixes the validated write-enable mask from `result` instead. In [the Java producer](tests/ghidra/C674xProbe.java), write `existingOutput.resolveSibling("<name>")` in that shard, with no new positional argument. A probe shard selects what Ghidra runs, not how TypeScript batches its checks. A registry entry alone is only synthetic coverage; the [stock runner](tools/check_dsp_execution.py) discovers the new report from the catalog.
4. Keep synthetic fixtures public and independent of private inputs. For a table-backed report, validate the table against the intended fingerprint or other independent expectation before checking records. Where a synthetic table is also accepted, distinguish it in the returned summary so it cannot satisfy the stock catalog: `rts-cosine-folds` checks the complete call traces and reports `stockCalls` and `syntheticCalls` separately, with a test that the synthetic table cannot meet stock expectations.

After `mise run setup`, run:

```sh
mise exec -- node --test "tests/dsp/*.test.ts"
mise exec -- python -m unittest discover -s tests -p 'test_dsp_*.py' -v
mise run check
```

The Node command needs no Python. These are offline checks, not evidence of stock execution. For a stock report, cite the matching **Sim Acceptance DSP** shard result on the PR head when it runs; say when it was skipped. `rts-cosine-folds` ran in the `core` shard. Neither check is an on-radio result.

Maintain existing Python models and tests or the generic runner and transport as needed. For example, a new gain square root vector can go in [the shared vectors](tests/dsp/gain-math.json) without touching either model. Keep legacy coverage until the replacement checks the same cases and failures and is actually used by the stock runner. The [offline authoring guard](tests/test_dsp_authoring.py) detects new Python model files at the usual paths, model imports in the runner, and new names in its legacy output inventory or literal report paths. It does not freeze Python source. If a transition really needs Python, ask for maintainer review in that PR and add only the exact model path and/or report name to `TRANSITIONAL_MODELS` / `TRANSITIONAL_REPORTS` in the guard, with why TypeScript cannot cover it yet and when the exception can be removed. Remove the exception when the bridge goes away; don't expand the legacy lists or disable the check.

### Node tooling comparison

To run the website comparison separately, install only `node` with mise, run `mise run setup` once, then:

```sh
export MISE_AUTO_INSTALL=false
mise run test-site
mise exec -- node node_modules/typescript/bin/tsc --noEmit
mise exec -- node tests/website-tests.ts
mise exec -- node tests/compare-site-inputs.ts
```

`test-site` type-checks the site, tests staging and builds `site/.check` before the root type check and [website tests](tests/website-tests.ts). The last command checks all six module graphs and three guide articles against the inputs to Astro and the emitted output. Run it before another build replaces the staging files. The comparison uses independent JavaScript and Markdown parsers. The full `test-node` suite also checks the study CLI against public inputs and synthetic fixtures without launching Python.

## Mise tasks and environments

Use `mise tasks` for the current list. The [task files](mise/tasks/) define the commands. See [H8SX toolchain](docs/h8-toolchain.md#mise-environments-at-a-glance) for the mise environments (including the distinction between this repo's `-E h8` objdump environment and `891flash` / `ft-891-patches`'s `-E h8` H8 binutils environment).

### Core CI, study & Ghidra tasks

| Task | Mise env | Firmware needed? | What it does |
| --- | --- | --- | --- |
| `mise run setup` | default | No | Install the locked Node tools and Astro workspace. |
| `mise run check` | default + setup | No | Full CI gate: `test-site`, `test`, `test-node`, `test-c`, `test-panel-splash`, Ruff lint/format, `check-public-files.ts`. |
| `mise run test-node` | Node + setup | No | Run `test-site`, then type-check and test the Node tools without Python. |
| `mise run test` | default + setup | No | Builds the offline site including WASM and runs the Python `unittest` suite (`tests/test_*.py`, incl. Node WASM tests). |
| `mise run test-c` | default | No | Compiles and runs all 12 portable host C behavioral model tests (`c/*.c`). |
| `mise run test-panel-splash` | default | No | Portable host C test (`panel_splash_test.c`, 768 synthetic frames; run by `check`). |
| `mise run test-ghidra` | default | No | Synthetic headless Ghidra smoke tests (TI C674x, H8SX, export, non-returning, inline tables, interactive `apply`). |
| `mise run study` | Node (or `-E h8` for `--assembly`) | Varies | Offline CLI: `map`, `progress` (study tables); `fram-verify` (private FRAM dumps); `inventory` (ZIP); `menus`, `functions`, `cat`, `cw-width` (decoded MAIN); `dsp` (DSP .dat). Root help and `fram-verify` need no npm setup; other commands need `mise run setup`. |
| `mise run ghidra-project` | default | Decoded MAIN/PANEL/DSP | Creates an interactive private `.gpr`/`.rep` (mapped + inline jump tables by default; `--no-map` for bare). |
| `mise run decomp-export` | default | Decoded MAIN/PANEL/DSP | Exports deterministic C + 8 TSV/TOML indexes to a private directory/repo (`$OUT/decomp/<BOARD>-<VER>/`). |

### Virtual FT-891 simulator & WebAssembly showcase tasks

| Task | Mise env | Firmware needed? | What it does |
| --- | --- | --- | --- |
| `mise run build-wasm` | default | No | Compiles `site/web/ft891sim.wasm` (gitignored) from the pinned Rust [`rwjblue/ft891-sim`](https://github.com/rwjblue/ft891-sim) workspace via `cargo` (`--force` rebuilds unconditionally). |
| `mise run sim-tui` | default | Decoded MAIN + PANEL | Launches the interactive terminal FT-891 simulator (`sim/tui/ft891_tui.py`) with optional `--patch` stack and persistent `--fram`. |
| `mise run sim-script` | default | Decoded MAIN + PANEL | Runs declarative `.sim.toml` multi-tick test scripts (`tools/scriptsim.ts`) against stock or patched images. |
| `mise run sim-web` | default + setup | Browser-local `.ZIP`/`.bin` | Build and serve `site/dist` on loopback (`http://127.0.0.1:8892/`). `--port` changes the port; `--build` forces WASM and writer refresh. |
| `mise run test-site` | default + setup | No | Build and validate all nine offline pages in `site/.check`. `--root` only checks a prepared tree. |
| `mise run build-site` | default + setup | No | Build and verify `site/dist` with pinned public notes and writer files. Does not deploy. |
| `mise run fetch-web-flasher` | default + setup | No | Fetch and verify the [pinned WebSerial files](data/891flash-web.toml) (network on cache miss). |
| `mise run build-changelog-index` | default + setup | No | Index the study changelog and, when present, the sibling patch changelog for the decoder. |
| `mise run sync-web-patches` | default | No (defaults to `../ft-891-patches`) | Rebuilds clean-room public (zero-`expect`) `.patch.json` files from `ft-891-patches` into `site/web/patches/` (`--check` verifies no drift). |
| `mise run update-web-patches` | default + setup, patch H8 tools, GitHub access | No | Prepare or preview an explicit [publication batch](docs/publishing-mods.md#3-update-this-study) from merged patch sources. |

### Patch building & H8SX differential simulator tasks

| Task | Mise env | Firmware needed? | What it does |
| --- | --- | --- | --- |
| `mise run build-patch` | default (+ `891flash -E h8`) | Optional `--image` | Compiles `patch.toml` into `891flash` JSON (public without `--image`; private with `--image`). |
| `mise run test-patch` | default (+ `891flash -E h8`) | No | Verifies H8 C/asm patch linking and upstream IF-shift reproduction without firmware. |
| `mise run reproduce-voltmeter` | default (+ `891flash -E h8`) | Optional ZIP | `--source-only` checks C link without firmware; with ZIP reproduces local MAIN/PANEL `.SFL` pair. |
| `mise run test-h8` | default (+ `891flash -E h8`) | Optional `--main` | Runs H8SX simulator gate + CW/voltmeter differential tests via built-in MIT `h8sx_elf_run`. |
| `mise run panel-splash` | default (+ `891flash -E h8`) | Optional `--stock-zip` | Runs PANEL startup display H8SX simulator checks and optional private `.SFL` delivery via built-in MIT `h8sx_elf_run`. |
| `mise run test-patch-sim` | default (+ `891flash -E h8`) | Optional `--main`/`--panel` | Composes and executes stacked `patch.toml` + `.patch.json` overlays (`--synthetic` runs offline). |
| `mise run test-key-dispatch` and [other subsystem tasks](tests/h8/README.md) | default (+ `891flash -E h8`) | Decoded MAIN (and PANEL for cross-board) | Runs the 10 subsystem H8SX differential harnesses comparing `c/*.c` models bit-for-bit against stock firmware slices via built-in MIT `h8sx_elf_run` (see [`tests/h8/README.md`](tests/h8/README.md)). |

## Public vs. private artifacts

Keep all local research inputs and vendor-derived outputs **outside** this checkout. `mise run check` runs `node tools/check-public-files.ts` from the repository root. It checks **all tracked paths and nonignored untracked paths** (`git ls-files --cached --others --exclude-standard -z`). It fails on:

- Top-level directories `private/`, `work/`, or `build/`
- Any directory named `decomp/` anywhere in the repository path
- Any `*.rep` path component (including Ghidra repositories)
- Extensions `.zip`, `.sfl`, `.dat`, `.bin`, `.exe`, `.pdf`, `.lst`, `.elf`, `.o`, `.gpr`, `.gzf`, `.srec`

| Public (safe to commit here) | Private (keep strictly outside this repo) |
| --- | --- |
| Original notes, diagrams, and Python/Java/C/asm code | Yaesu ZIP, `.SFL`, `.dat`, decoded `.bin`, manual PDFs or verbatim manual text |
| Checked-in address maps (`data/map/`), SHA-256 digests, and aggregate milestone snapshots (`data/progress/`) | Ghidra projects (`.gpr`/`.rep`), private `decomp-export` `.c` files, `strings.tsv`, disassembly listings |
| Original `patch.toml` specs and default `build-patch` JSON | `build-patch --image` or `--stackable` JSON (contains stock `expect` bytes — not auto-caught by extension check!), built `.SFL` candidates |
| Synthetic in-memory test fixtures | Private traces, framebuffers, radio settings, or personal captures |

Note the difference between private destinations: `ghidra-project`, private `build-patch` modes, `reproduce-voltmeter`, and `panel-splash --out` refuse *any* Git or jj checkout, whereas `decomp-export` allows a separate private Git repo (such as `ft-891-firmware-decomp`) so you can diff decompiled C across map changes.

## Layout of `c/` and test invariants

| Files in `c/` | Purpose |
| --- | --- |
| `cw_width.{h,c}` | Behavioral C model for MAIN CW WIDTH selector & request decision (H8 simulated, not flashed). |
| `fram_io.{h,c}` | Behavioral C model for MAIN SPI Mode 3 FRAM driver (`fram_read_block` / `fram_write_block`). |
| `key_dispatch.{h,c}`, `key_softkey.{h,c}` | Behavioral C models for MAIN front-panel key dispatcher, soft-keys (`[A]`/`[B]`/`[C]`), `[CLAR]`, and F-LIST grid. |
| `multi_knob.{h,c}` | Behavioral C model for MAIN MULTI knob router and 45-way idle classifier. |
| `toast_menu.{h,c}`, `menu_items.{h,c}` | Behavioral C models for operating-screen toasts, menu edit/save, and `04-01`/`11-07`/`16-xx` TX power clamping. |
| `tx_meters.{h,c}`, `panel_frame20.{h,c}` | Cross-board MAIN + PANEL behavioral C models for TX/RX meter rendering and the `0x20` operating-screen wire contract. |
| `vfo_swap.{h,c}`, `vfo_band_copy.{h,c}` | Behavioral C models for MAIN VFO A/B swap, FRAM persistence, VFO loaders/copiers, and band-stack cycling. |
| `voltmeter_display.c` | Freestanding H8 C renderer reproducing the 206 display-code bytes of the community PANEL voltmeter mod. |
| `panel_splash.{h,c}`, `panel_letters.h` | Portable PANEL startup display model and original 5×7 glyph data. |
| `panel_{boot,title,legend,tiles,indicator}_h8.c`, `panel_{boot,legend,callsign}_h8.x` | Freestanding H8 C + linker scripts for the [PANEL startup display study](docs/studies/panel-splash.md), accounted for in [`data/reconstruction.toml`](data/reconstruction.toml). |

Two test invariants to know before editing `c/` or `ft891study/`:

- [`tests/study-linkers.test.ts`](tests/study-linkers.test.ts) checks every `c/*.x` linker script against `PANEL`'s address map (`data/map/PANEL-01-01.tsv`). Keep standalone MAIN patch specs and linker scripts outside `c/` (or update the agreement test if adding a MAIN linker script under `c/`).
- `tools/splash/splashpair.ts` audits Git history of fingerprinted splash inputs (including `c/*`, `tools/splash/*.ts`, and `ft891study/*.py`) during private `panel-splash` verification; see [Provenance and audit checks](docs/studies/panel-splash.md#provenance-and-audit-checks).

## Progress snapshot policy (`data/progress/`)

Update [`data/progress/*.toml`](data/progress/) (via `mise run study progress --update-from "$OUT"`) only at **significant reverse-engineering milestones** (such as completing a subsystem or a batch of high-fan-in renames), **not** on every small map PR. Keeping snapshot updates milestone-scoped avoids merge conflicts across concurrent PRs while `mise run study progress` still shows live map counts plus snapshot freshness.

## Keeping the docs in sync

- `mise run check` validates [documented mise commands](tests/docs-commands.test.ts) and [relative Markdown links and heading anchors](tests/docs-links.test.ts) with Node.js. The [study progress test](tests/study-progress.test.ts) compares the [evidence table](docs/status.md#evidence-breakdown-across-checked-in-map-rows) with the live maps. Use `mise run study progress` to get the counts. A snapshot is not a live count.
- When changing the web catalog, follow the [build code registry](docs/build-version-spec.md#4-append-only-bitindex-registry). The Node tests compare its rows to `catalog.js`. To check bundled patch bytes, run `mise run sync-web-patches --check` with the [patch checkout](https://github.com/rwjblue/ft-891-patches) at `bundle_revision` from `data/patches-web.toml` alongside this one and its H8 tools installed. Rebuild without `--check` only for an intentional refresh. [Refresh the patch notes pin with that bundle](docs/build-version-spec.md#publishing-patch-notes-with-a-bundle), not for ordinary notes.
- The separate [simulator acceptance job](.github/workflows/check.yml) uses a private ZIP when its read-only token is available. It skips without that secret, including on external fork PRs. This is not part of `mise run check`.

### Refreshing the web catalog

After reviewing the public patch bytes, SHA-256 pins, evidence and notes, run `mise run check`. The site build generates script URLs and import maps and checks them against the emitted files. Commit changes to modules and [Astro pages](site/src/pages/), not generated HTML. Edit guide text in `docs/`. The offline build never changes an integrity pin or needs the vendor directory or a radio.

Each page maps its direct and indirect imports to `?v=` plus the first 16 hex digits of that module’s SHA-256. The entry script needs its own keyed `src` because import maps don’t rewrite script tags. Keep the same contract for generated pages: serve the map before the entry, preserve the writer’s separate `ref` and check the URLs against the actual files. A bundled patch request uses its **full reviewed digest** as a cache key; verification still hashes the response. Canonical source paths and immutable upstream URLs stay unchanged.

### Recording the walkthrough video

Both the landing page hero ([`site/src/pages/index.astro`](site/src/pages/index.astro)) and the simulator onboarding preview ([`site/src/components/simulator/Onboarding.astro`](site/src/components/simulator/Onboarding.astro)) play `site/web/demo-walkthrough.mp4` and `site/web/demo-walkthrough.webm` (with poster `site/web/demo-walkthrough-poster.jpg` and chapter metadata in [`site/web/walkthrough.js`](site/web/walkthrough.js)).

Re-record the walkthrough whenever the browser simulator’s front-panel layout, controls, Compare vs. Stock view, theme styling, or featured walkthrough interactions change:

```sh
mise run build-site
node tools/record-walkthrough.mjs --zip /path/to/FT-891_Firmware_Update_2022_12.zip
```

- **Prerequisites:** built site (`site/dist`), `agent-browser`, `ffmpeg`, and `ffprobe` on `PATH`, plus a local official December 2022 Yaesu FT-891 firmware ZIP kept **outside** the checkout.
- **Chapter contract:** [`tools/record-walkthrough.mjs`](tools/record-walkthrough.mjs) freshly records all four chapters (`swr-sweep`, `shift-pg2`, `dual-tx`, and `compare-stock`) against the live WebAssembly simulator, exports `site/web/demo-walkthrough-poster.jpg` from the completed SWR Sweep frame, and encodes `960×510` 25 fps H.264 `.mp4` + VP9 `.webm` with forced keyframes at frames `[0, 239, 333, 423]` (626 frames total = `25.04s`). Those chapter boundaries are pinned in [`site/web/walkthrough.js`](site/web/walkthrough.js) and [`site/web/test_wasm.mjs`](site/web/test_wasm.mjs).
- **If chapter timings change:** update `WALKTHROUGH_CHAPTERS` in `site/web/walkthrough.js` and the matching assertions in `site/web/test_wasm.mjs`.
- **Verification:** visually inspect extracted frames from every chapter, then run `mise run check`, `mise run build-site`, and the browser pass in [`tests/site.md`](tests/site.md).

## Adding a finding or PR

- For an address, function, register, or RAM symbol, follow [Contributing analyzed symbols](docs/firmware-map.md#contributing-analyzed-symbols).
- State the exact board, version, operator gesture (if applicable), and canonical [evidence level](docs/sources.md#evidence-levels) (`upstream`, `manual`, `stock-binary`, `cpu`, or `bench`).
- If a model, simulated input, or upstream result is involved, state explicitly which parts did **not** run.
- Add a small synthetic counterexample test when introducing a new parser, schema rule, or inference.
- Run `mise run check` before opening a PR (and `mise run test-ghidra` if touching `tools/ghidra/` or `ghidra-project.ts`/`decomp-export.ts`). The study ships directly from `main`; there is no separate package release process.

## Changelog

See the [reconciliation report](docs/changelog-reconciliation.md) to trace an older entry to its dated note.

The [dated TOML notes](changelog/) are the source of truth. Don’t edit
[CHANGELOG.md](CHANGELOG.md) or [CHANGELOG.development.md](CHANGELOG.development.md)
by hand. Both are public. The project ships from `main` without versioned releases.

Keep **one note per feature, audience and day**. Check both repos first.
If you add a feature and fix it later that day, update the original `Added`
note with the final behavior and keep the relevant links. Use today’s date and
a stable lowercase slug, e.g. `changelog/2026-12-12/softkey-pages.toml`:

```toml
audience = "operator"
section = "Added"
summary = "Check P1 or P2 on receive to see the active soft-key page."
mods = ["softkey-pages"]
```

- **operator**: what to choose, install, change or check. Include upgrade steps
  and simulator-only limits where relevant. Set `mods` to exact [catalog IDs](https://github.com/rwjblue/ft-891-firmware-study/blob/main/site/web/catalog.js),
  `["*"]` for everyone, or `[]` for operator advice outside the Version Decoder.
  For a change to a shared patch, use its `GRID_PROVIDERS` ID (for example,
  `mods = ["function-pages"]`) instead of listing its consumers.
- **developer**: meaningful findings, tooling or testing milestones, not routine
  housekeeping. `mods` is optional. Even with mod IDs, these notes never enter
  the decoder. Use a separate slug (e.g. `softkey-pages-tests.toml`) if a change
  has a distinct outcome for each audience.
- Choose `Added`, `Changed` or `Fixed`. Write a one-line summary. Put optional
  HTTPS references in `links = ["https://…"]`. Patches owns radio behavior;
  the study owns the website, simulator and flasher. Don’t repeat a change
  just because the site bundled it.

After `mise run setup`, `mise run changelog` validates both audiences and prints operator notes.
Use `--developer` for development notes, `--all` for both, or `--write` to
regenerate both Markdown files locally. The [nightly workflow](.github/workflows/changelog.yml)
opens or updates a PR only when a generated file changes. It signs the PR
commits as the `ft-891-automation` GitHub App and waits for the normal `pull_request`
Check run on the exact head with the read-only Actions token. It then rechecks
that the PR targets canonical `main` from this repository's refresh branch and
changes only the generated Markdown files. A fresh App token squash-merges with
the checked head SHA; failed checks, a changed head or unmet branch protection
stop the merge.

Install `ft-891-automation` on `rwjblue/ft-891-firmware-study` with repository
Contents and Pull requests read/write access and **no branch-protection or
ruleset bypass**. Keep `FT891_APP_CLIENT_ID` (variable) and `FT891_APP_PRIVATE_KEY`
(secret) in the `ft891-automation` Actions environment and restrict that
environment to the `main` branch. Each job requests a short-lived installation
token for this repository only; the merge token requests only read access to
Pull requests. No personal access token is needed.

Use `mise run build-changelog-index --study-only` to preview just this checkout. Without that flag it also checks an optional `../ft-891-patches` against the shipping catalog. Specify `--patches-changelog PATH/changelog/` to require a particular source. See the [decoder contract](docs/build-version-spec.md#changelog-inputs).
