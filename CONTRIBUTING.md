# Contributing

This guide covers developer setup, the complete `mise` task matrix, public vs. private artifact rules, the `c/` module layout, and PR expectations. For hands-on workflows, see:

- [Radio architecture & ecosystem](docs/architecture.md)
- [Firmware address map & contributing symbols](docs/firmware-map.md)
- [Ghidra setup & private decompilation](docs/ghidra-decomp.md)
- [H8SX toolchain & CPU simulation](docs/h8-toolchain.md)
- [Patch development workflow](docs/patch-workflow.md)
- [Building patches from `patch.toml`](docs/patch-specs.md)

## Setup

Install [mise](https://mise.jdx.dev/), Git, `make`, and a host C/C++ compiler (Xcode Command Line Tools on macOS; required for both host C tests and Ghidra's native decompiler build on macOS/Linux ARM64). Python tools use the standard library only.

```sh
mise trust
mise install
mise run check
```

`mise run check` runs the same verification as CI on macOS and Linux (Python unit tests, portable host C tests, Ruff lint/format, map validation, and `tools/check_public_files.py`) with zero vendor files, radio access, or credentials.

## Mise tasks and environments

All 13 tasks live under [`mise/tasks/`](mise/tasks/). See [H8SX toolchain](docs/h8-toolchain.md#mise-environments-at-a-glance) for the four mise environments (including the distinction between this repo's `-E h8` objdump environment and `891flash` PR #1's `-E h8` binutils environment).

| Task | Mise env | Firmware needed? | What it does |
| --- | --- | --- | --- |
| `mise run check` | default | No | Full CI gate: `test`, `test-c`, `test-panel-splash`, Ruff lint/format, `check_public_files.py`. |
| `mise run test` | default | No | Python `unittest` suite (`tests/test_*.py`). |
| `mise run test-c` | default | No | Portable host C tests (`cw_width_test.c`, `voltmeter_display_test.c`). |
| `mise run test-ghidra` | default | No | Synthetic headless Ghidra smoke tests (TI C674x, H8SX, export, non-returning, inline tables, interactive `apply`). |
| `mise run study` | default (or `-E h8` for `--assembly`) | Varies | CLI: `map`, `progress` (offline); `inventory` (ZIP); `menus`, `functions`, `cw-width` (decoded MAIN). |
| `mise run ghidra-project` | default | Decoded MAIN/PANEL | Creates an interactive private `.gpr`/`.rep` (mapped + inline jump tables by default; `--no-map` for bare). |
| `mise run decomp-export` | default | Decoded MAIN/PANEL | Exports deterministic C + 8 TSV/TOML indexes to a private directory/repo (`$OUT/decomp/<BOARD>-<VER>/`). |
| `mise run build-patch` | default (+ `891flash -E h8`) | Optional `--image` | Compiles `patch.toml` into `891flash` JSON (public without `--image`; private with `--image`). |
| `mise run test-patch` | default (+ `891flash -E h8`) | No | Verifies H8 C/asm patch linking and upstream IF-shift reproduction without firmware. |
| `mise run test-panel-splash` | default | No | Portable host C test (`panel_splash_test.c`, 768 synthetic frames; run by `check`). |
| `mise run reproduce-voltmeter` | default (+ `891flash -E h8`) | Optional ZIP | `--source-only` checks C link without firmware; with ZIP reproduces local MAIN/PANEL `.SFL` pair. |
| `mise -E sim run test-h8` | `-E sim` (+ `891flash -E h8`) | Optional `--main` | Runs H8SX simulator gate + CW/voltmeter differential tests. |
| `mise -E sim run panel-splash` | `-E sim` (+ `891flash -E h8`) | Optional `--stock-zip` | Runs PANEL startup display H8SX simulator checks and optional private `.SFL` delivery. |

## Public vs. private artifacts

Keep all local research inputs and vendor-derived outputs **outside** this checkout. `tools/check_public_files.py` runs in `mise run check` and scans **both tracked and untracked** files (`git ls-files --cached --others --exclude-standard`). It fails on:

- Top-level directories `private/`, `work/`, or `build/`
- Any directory named `decomp/` anywhere in the repository path
- Any `*.rep` directory component (Ghidra repositories)
- Extensions `.zip`, `.sfl`, `.dat`, `.bin`, `.exe`, `.pdf`, `.lst`, `.elf`, `.o`, `.gpr`, `.gzf`, `.srec`

| Public (safe to commit here) | Private (keep strictly outside this repo) |
| --- | --- |
| Original notes, diagrams, and Python/Java/C/asm code | Yaesu ZIP, `.SFL`, `.dat`, decoded `.bin`, manual PDFs or verbatim manual text |
| Checked-in address maps (`data/map/`), SHA-256 digests, and aggregate milestone snapshots (`data/progress/`) | Ghidra projects (`.gpr`/`.rep`), private `decomp-export` `.c` files, `strings.tsv`, disassembly listings |
| `patch.toml` specs and `build-patch` JSON **without** `--image` | `build-patch --image` JSON (contains stock `expect` bytes — not auto-caught by extension check!), built `.SFL` candidates |
| Synthetic in-memory test fixtures | Private traces, framebuffers, radio settings, or personal captures |

Note the difference between private destinations: `ghidra-project`, `build-patch --image`, `reproduce-voltmeter`, and `panel-splash --out` refuse *any* Git or jj checkout, whereas `decomp-export` allows a separate private Git repo (such as `ft-891-firmware-decomp`) so you can diff decompiled C across map changes.

## Layout of `c/` and test invariants

| Files in `c/` | Purpose |
| --- | --- |
| `cw_width.c`, `cw_width.h` | Behavioral C model for MAIN CW WIDTH selector & request decision (H8 simulated, not flashed). |
| `voltmeter_display.c` | Freestanding H8 C renderer reproducing the 206 display-code bytes of the community PANEL voltmeter mod. |
| `panel_splash.c`, `panel_splash.h`, `panel_letters.h` | Portable PANEL startup display model and original 5×7 glyph data. |
| `panel_boot_h8.c`, `panel_boot_h8.x`, `panel_title_h8.c`, `panel_legend_h8.c`, `panel_legend_h8.x`, `panel_tiles_h8.c`, `panel_indicator_h8.c`, `panel_callsign_h8.x` | Freestanding H8 C + linker scripts for the [PANEL startup display study](docs/studies/panel-splash.md), accounted for in [`data/reconstruction.toml`](data/reconstruction.toml). |

Two test invariants to know before editing `c/` or `ft891study/`:

- `tests/test_firmware_map_agreement.py` checks every `c/*.x` linker script against `PANEL`'s address map (`data/map/PANEL-01-01.tsv`). Keep standalone MAIN patch specs and linker scripts outside `c/` (or update the agreement test if adding a MAIN linker script under `c/`).
- `ft891study/splashpair.py` audits Git history of fingerprinted splash inputs (including `c/*` and `ft891study/*.py`) during private `panel-splash` verification; see [Provenance and audit checks](docs/studies/panel-splash.md#provenance-and-audit-checks).

## Progress snapshot policy (`data/progress/`)

Update [`data/progress/*.toml`](data/progress/) (via `mise run study progress --update-from "$OUT"`) only at **significant reverse-engineering milestones** (such as completing a subsystem or a batch of high-fan-in renames), **not** on every small map PR. Keeping snapshot updates milestone-scoped avoids merge conflicts across concurrent PRs while `mise run study progress` still shows live map counts plus snapshot freshness.

## Adding a finding or PR

- For an address, function, register, or RAM symbol, follow [Contributing analyzed symbols](docs/firmware-map.md#contributing-analyzed-symbols).
- State the exact board, version, operator gesture (if applicable), and canonical [evidence level](docs/sources.md#evidence-levels) (`upstream`, `manual`, `stock-binary`, `cpu`, or `bench`).
- If a model, simulated input, or upstream result is involved, state explicitly which parts did **not** run.
- Add a small synthetic counterexample test when introducing a new parser, schema rule, or inference.
- Run `mise run check` before opening a PR (and `mise run test-ghidra` if touching `tools/ghidra/` or `ghidraproject.py`/`decompexport.py`). The study ships directly from `main`; there is no separate package release process.
- Update [`CHANGELOG.md`](CHANGELOG.md) directly under today's `## YYYY-MM-DD` heading (`### Added` / `### Changed` / `### Fixed`) rather than an `[Unreleased]` section.
