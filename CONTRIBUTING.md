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

Install [mise](https://mise.jdx.dev/), Git, `make`, and a host C/C++ compiler (Xcode Command Line Tools on macOS; required for host C tests, `libft891sim`, and Ghidra's native decompiler build on macOS/Linux ARM64). `mise install` installs pinned Node.js (website build and browser tests), Python, Ruff, Zig (`0.17.1`, used to compile `sim/web/ft891sim.wasm`), JDK 25, and Ghidra 12.2. Python tools use the standard library only. The [Node tools](tools/README.md) and [site build](tests/site.md) share one [npm lockfile](package-lock.json). If upgrading from separate installs, move the old `tools/node/node_modules` aside first.

```sh
mise trust
mise install
mise run setup
mise run check
```

`mise run setup` runs `npm ci` at the repository root with lifecycle scripts disabled. It needs network access on a cold cache. Repeat setup after a lockfile change. Tests never run setup.

`mise run check` runs the offline CI job on macOS and Linux. It builds WASM and the offline Astro site once before the Python and Node.js tests read them. It also checks types, portable host C and `sim/core/` tests, Ruff lint/format, map validation and the [public file inventory](#public-vs-private-artifacts). No vendor files, radio access or credentials are needed.

`mise run sim-web` builds the same verified `site/dist` as Pages, then serves it on loopback with Node.js. The first preview needs network access for the pinned writer and a sparse checkout of public patch notes (Git with `clone --revision`). Further previews reuse verified inputs until their pins change.

### Adding a DSP numeric regression

For another gain square root case, append a synthetic `[input, result]` pair to [the shared vectors](tests/dsp/gain-math.json). Use positive normal binary32 words as eight lowercase hex digits after `0x`. Derive the expected result independently of the model. For example, try `["0x3f800003", "0x3f800001"]`: the square root lies just below the midpoint between `0x3f800001` and `0x3f800002`.

```sh
node --test tests/dsp/gain-math.test.ts
python -m unittest discover -s tests -p test_dsp_gain_math.py -v
```

The first command needs only Node 24.24.0. The [gain tests](tests/dsp/gain-math.test.ts) check exact rounding intervals and corrections, then compare the [TypeScript model](tools/dsp/gain-math.ts) with the same vectors. The second command checks the Python model. Adding a vector needs no Python edits.

For a new synthetic numeric regression, start in TypeScript:

1. Put the model in `tools/dsp/` and its `node:test` suite in `tests/dsp/*.test.ts`. Derive expected values independently, not by calling the model. The [ISTP tests](tests/dsp/istp-vectors.test.ts), for example, compare the [ISTP model](tools/dsp/istp-vectors.ts) against known destinations and verify that its checker rejects changed bytes, reordered trials, truncation and extra data.
2. Add each new suite’s path relative to `tests/` once to `rootOnly` in [the website selector](tests/website-tests.ts), not as a website import.
3. For a bounded, complete report, export a checker that throws on any mismatch and add one entry under a unique lowercase name in [the registry](tools/dsp/registry.ts). Add its synthetic report and independently expected name, byte size and counts to [the shared fixtures](tests/dsp/checker-reports.ts). The dispatch tests automatically exercise the new checker and a corrupt report; no Python code or dispatch combinations need updating.

The [Python offline transport](tools/dsp_transport.py) takes the trusted expectations for the selected reports and a matching mapping of report bytes. It sends only those named reports to [the restricted Node checker](tools/dsp/main.ts) and splits requests automatically at 1 MiB of report payload or 2048 bytes of expected response. Registry order does not matter.

For a new stock report, write a sibling of the matching probe group's existing output and add a `route = "check"` row to [the report catalog](data/dsp-reports.toml), with the exact stock byte length and counts. See `rts-cosine-folds` for a table-backed example. Registration alone does **not** connect a checker to the [Python stock runner](tools/check_dsp_execution.py). Keep existing checks until a replacement covers the same cases and failures and the runner actually uses it.

After `mise run setup`, run `node --test "tests/dsp/*.test.ts"` without Python. `mise run test-node` type-checks and runs the full root glob after the site build; other suites still need Python.

### Node tooling comparison

To run the website comparison separately, install only `node zig` with mise, run `mise run setup` once, then:

```sh
export MISE_AUTO_INSTALL=false
mise run test-site
mise exec -- node node_modules/typescript/bin/tsc --noEmit
mise exec -- node tests/website-tests.ts
mise exec -- node tests/compare-site-inputs.ts
```

`test-site` type-checks the site, tests staging and builds `site/.check` before the root type check and [website tests](tests/website-tests.ts). The last command checks all five module graphs and three guide articles against the inputs to Astro and the emitted output. Run it before another build replaces the staging files. The comparison uses independent JavaScript and Markdown parsers. The full `test-node` suite still needs Python to compare study command results.

## Mise tasks and environments

Use `mise tasks` for the current list. The [task files](mise/tasks/) define the commands. See [H8SX toolchain](docs/h8-toolchain.md#mise-environments-at-a-glance) for the mise environments (including the distinction between this repo's `-E h8` objdump environment and `891flash` / `ft-891-patches`'s `-E h8` H8 binutils environment).

### Core CI, study & Ghidra tasks

| Task | Mise env | Firmware needed? | What it does |
| --- | --- | --- | --- |
| `mise run setup` | default | No | Install the locked Node tools and Astro workspace. |
| `mise run check` | default + setup | No | Full CI gate: `test-site`, `test`, `test-node`, `test-c`, `test-panel-splash`, Ruff lint/format, `check-public-files.ts`. |
| `mise run test-node` | default + setup | No | Run `test-site`, then type-check and test the Node tools. |
| `mise run test` | default + setup | No | Builds the offline site including WASM and runs the Python `unittest` suite (`tests/test_*.py`, incl. Node WASM tests). |
| `mise run test-c` | default | No | Compiles and runs all 12 portable host C behavioral model tests plus `sim/core/` unit tests, `libft891sim`, and `h8sx_elf_run`. |
| `mise run test-panel-splash` | default | No | Portable host C test (`panel_splash_test.c`, 768 synthetic frames; run by `check`). |
| `mise run test-ghidra` | default | No | Synthetic headless Ghidra smoke tests (TI C674x, H8SX, export, non-returning, inline tables, interactive `apply`). |
| `mise run study` | default (or `-E h8` for `--assembly`) | Varies | CLI: `map`, `progress` (offline); `inventory` (ZIP); `menus`, `functions`, `cw-width`, `cat` (decoded MAIN); `dsp` (DSP .dat); `fram-verify` (private FRAM dumps). |
| `mise run ghidra-project` | default | Decoded MAIN/PANEL/DSP | Creates an interactive private `.gpr`/`.rep` (mapped + inline jump tables by default; `--no-map` for bare). |
| `mise run decomp-export` | default | Decoded MAIN/PANEL/DSP | Exports deterministic C + 8 TSV/TOML indexes to a private directory/repo (`$OUT/decomp/<BOARD>-<VER>/`). |

### Virtual FT-891 simulator & WebAssembly showcase tasks

| Task | Mise env | Firmware needed? | What it does |
| --- | --- | --- | --- |
| `mise run build-wasm` | default | No | Compiles `sim/web/ft891sim.wasm` (gitignored) from `sim/core/*.c` + `sim/web/wasm_api.c` via pinned `zig` (`--force` rebuilds unconditionally). |
| `mise run sim-tui` | default | Decoded MAIN + PANEL | Launches the interactive terminal FT-891 simulator (`sim/tui/ft891_tui.py`) with optional `--patch` stack and persistent `--fram`. |
| `mise run sim-script` | default | Decoded MAIN + PANEL | Runs declarative `.sim.toml` multi-tick test scripts (`ft891study/scriptsim.py`) against stock or patched images. |
| `mise run sim-web` | default + setup | Browser-local `.ZIP`/`.bin` | Build and serve `site/dist` on loopback (`http://127.0.0.1:8892/`). `--port` changes the port; `--build` forces WASM and writer refresh. |
| `mise run test-site` | default + setup | No | Build and validate all eight offline pages in `site/.check`. `--root` only checks a prepared tree. |
| `mise run build-site` | default + setup | No | Build and verify `site/dist` with pinned public notes and writer files. Does not deploy. |
| `mise run fetch-web-flasher` | default + setup | No | Fetch and verify the [pinned WebSerial files](data/891flash-web.toml) (network on cache miss). |
| `mise run build-changelog-index` | default + setup | No | Index the study changelog and, when present, the sibling patch changelog for the decoder. |
| `mise run sync-web-patches` | default | No (needs `../ft-891-patches`) | Rebuilds clean-room public (zero-`expect`) `.patch.json` files from `ft-891-patches` into `sim/web/patches/` (`--check` verifies no drift). |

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
- `ft891study/splashpair.py` audits Git history of fingerprinted splash inputs (including `c/*` and `ft891study/*.py`) during private `panel-splash` verification; see [Provenance and audit checks](docs/studies/panel-splash.md#provenance-and-audit-checks).

## Progress snapshot policy (`data/progress/`)

Update [`data/progress/*.toml`](data/progress/) (via `mise run study progress --update-from "$OUT"`) only at **significant reverse-engineering milestones** (such as completing a subsystem or a batch of high-fan-in renames), **not** on every small map PR. Keeping snapshot updates milestone-scoped avoids merge conflicts across concurrent PRs while `mise run study progress` still shows live map counts plus snapshot freshness.

## Keeping the docs in sync

- `mise run check` validates [documented mise commands](tests/docs-commands.test.ts) and [relative Markdown links and heading anchors](tests/docs-links.test.ts) with Node.js. The [study progress test](tests/study-progress.test.ts) compares the [evidence table](docs/status.md#evidence-breakdown-across-checked-in-map-rows) with the live maps. Use `mise run study progress` to get the counts. A snapshot is not a live count.
- When changing the web catalog, follow the [build code registry](docs/build-version-spec.md#4-append-only-bitindex-registry). The Node tests compare its rows to `catalog.js`. To check bundled patch bytes, run `mise run sync-web-patches --check` with the [patch checkout](https://github.com/rwjblue/ft-891-patches) alongside this one and its H8 tools installed. Rebuild without `--check` only for an intentional refresh. [Refresh the patch notes pin with that bundle](docs/build-version-spec.md#publishing-patch-notes-with-a-bundle), not for ordinary notes.
- The separate [simulator acceptance job](.github/workflows/check.yml) uses a private ZIP when its read-only token is available. It skips without that secret, including on external fork PRs. This is not part of `mise run check`.

### Refreshing the web catalog

After reviewing the public patch bytes, SHA-256 pins, evidence and notes, run `mise run check`. The site build generates script URLs and import maps and checks them against the emitted files. Commit changes to modules and [Astro pages](site/src/pages/), not generated HTML. Edit guide text in `docs/`. The offline build never changes an integrity pin or needs the vendor directory or a radio.

Each page maps its direct and indirect imports to `?v=` plus the first 16 hex digits of that module’s SHA-256. The entry script needs its own keyed `src` because import maps don’t rewrite script tags. Keep the same contract for generated pages: serve the map before the entry, preserve the writer’s separate `ref` and check the URLs against the actual files. A bundled patch request uses its **full reviewed digest** as a cache key; verification still hashes the response. Canonical source paths and immutable upstream URLs stay unchanged.

## Adding a finding or PR

- For an address, function, register, or RAM symbol, follow [Contributing analyzed symbols](docs/firmware-map.md#contributing-analyzed-symbols).
- State the exact board, version, operator gesture (if applicable), and canonical [evidence level](docs/sources.md#evidence-levels) (`upstream`, `manual`, `stock-binary`, `cpu`, or `bench`).
- If a model, simulated input, or upstream result is involved, state explicitly which parts did **not** run.
- Add a small synthetic counterexample test when introducing a new parser, schema rule, or inference.
- Run `mise run check` before opening a PR (and `mise run test-ghidra` if touching `tools/ghidra/` or `ghidraproject.py`/`decompexport.py`). The study ships directly from `main`; there is no separate package release process.

## Changelog

This project ships directly from `main`. No releases or `[Unreleased]` section. For each meaningful change add **one file only** under [changelog/](changelog/), for example `changelog/2026-12-12/softkey-page-indicator.toml`:

```toml
section = "Changed"
summary = "The screen now shows which soft-key page is active."
mods = ["softkey-pages"]
```

- Use today’s calendar date and a descriptive lowercase slug with hyphens. No counter or PR number. Choose `Added`, `Changed` or `Fixed`. Describe the outcome on one line. Optional PR links go in a separate `links = ["https://…"]` array. If a same-day follow-up replaces the same note, edit just that file and keep both links.
- Always specify `mods`: one or more exact [catalog IDs](https://github.com/rwjblue/ft-891-firmware-study/blob/main/sim/web/catalog.js), `["*"]` alone for all operators, or `[]` for the human log only (including tooling, non-catalog work and automatic `build-version` / `panel-relay` components). The decoder never guesses from new summaries.
- Give each operator outcome one home across both repos: patches owns patch behavior; the study owns distinct website, eligibility and safety changes. A matching bundle announcement, test report or incidental mention uses `mods = []`. Split independent outcomes; list multiple IDs only for a real interaction. Keep separate improvements even on the same day.
- After `mise run setup`, run `mise run changelog` offline to validate and print the full log as Markdown: newest day first, then Added / Changed / Fixed, historical entries followed by notes in filename order. Don’t commit the output. `mise run check` also validates notes.
- **Cutover:** [CHANGELOG.md](CHANGELOG.md) stays as history. Already-open PRs can keep their Markdown bullets, even on a day with fragments. Don’t copy a bullet into a fragment too. New work uses only fragments.

Use `mise run build-changelog-index --study-only` to preview just this checkout. Without that flag it also checks an optional `../ft-891-patches` against the shipping catalog. Specify `--patches-changelog PATH/CHANGELOG.md` to require a particular source. See the [decoder contract](docs/build-version-spec.md#changelog-inputs).
