# FT-891 firmware study

commit-message-default: auto

## Verification and CI

- Run `mise run check` before committing or opening a PR. CI and default tests must pass offline without Yaesu firmware, Ghidra projects, or a radio.
- Also run `mise run test-ghidra` when changing `tools/ghidra/`, `ft891study/ghidraproject.py`, or `ft891study/decompexport.py`. Optional H8/sim checks live in `test-patch`, `test-patch-sim`, `test-h8`, and `panel-splash` (all using the built-in MIT `h8sx_elf_run` simulator automatically).
- Per-patch behavioral acceptance tests live in declarative `.sim.toml` scripts (`sim/script/examples/bundled_stack_smoke.sim.toml`, run in CI `sim-acceptance`) and in `ft-891-patches`'s dual-MCU acceptance suites; `ft891study/patchsim.py` asserts generic stack composition, ABI, and hook invariants only.

## Public-file and non-redistribution rules

- Publish original notes, code, maps, and aggregate fingerprints/counts only. Never commit Yaesu firmware (`.zip`, `.sfl`, `.dat`, `.bin`), manual PDFs or verbatim manual text, disassembly listings, Ghidra projects (`.gpr`/`.rep`), decompiled C, `strings.tsv`, image-backed `build-patch --image` JSON (contains stock `expect` bytes), private traces, or radio settings.
- `tools/check_public_files.py` scans both tracked and untracked files and rejects top-level `private/`, `work/`, `build/`, **any subdirectory named `decomp/` anywhere in the repo**, `*.rep`, and vendor/binary extensions. Never create a `decomp/` folder inside this checkout.
- Candidate preparation is strictly local-only and never contacts or updates a radio. Keep C models, H8 simulator observations, verified candidate files, and on-radio hardware results clearly distinct.

## Maps, evidence, and private decomp loop

- Tie every finding to a board, version, and decoded SHA-256 (`data/stock-2022-12.toml`). Use the five canonical evidence tags (`upstream`, `manual`, `stock-binary`, `cpu`, `bench`) defined in [Sources & evidence](docs/sources.md#evidence-levels); never auto-promote without new evidence.
- Add new symbol findings in modular topic tables under `data/map/<BOARD>-<VERSION>/<topic>.tsv` (keep registers in `registers.tsv` and vectors in `vectors.tsv`; leave existing base rows in place). Follow [Firmware address map](docs/firmware-map.md).
- Treat the companion private decomp export (`ft-891-firmware-decomp`) as generated, read-only output: edit symbol names in `data/map/` here, commit, then regenerate with `mise run decomp-export` into the private repo. Never copy exported C, disassembly, or `strings.tsv` back into this public repo or commit/PR text.
- Refresh [`data/progress/*.toml`](data/progress/) (`mise run study progress --update-from "$OUT"`) only at **significant reverse-engineering milestones** (e.g., completing a subsystem or large naming batch), not on every small map PR, to avoid merge conflicts across concurrent PRs.
- Use `891flash` PR #1's mise H8 binutils (`http:h8300-elf@2.47`) for H8 compilation/linking (note this repo's `mise -E h8` installs only `h8300-elf-objdump`). Follow [Contributing](CONTRIBUTING.md) and [H8SX toolchain](docs/h8-toolchain.md).

## Website & simulator UI PRs

- Whenever changing the website or browser simulator UI under `sim/web/`, capture screenshots of the affected pages and states—ideally **before and after**—and include them in the PR body (include both desktop and mobile viewports when layout or responsive styling changes).
- Render and inspect the live local site (for example, via `agent-browser` against a local HTTP server serving `sim/web/`) rather than relying on static HTML/CSS inspection alone, and verify zero browser console errors.
- Keep temporary review screenshots outside the repository checkout—never commit throwaway screenshots into `sim/web/` or the Git tree. If the PR creation environment cannot upload image attachments directly to GitHub, call that out in your handoff and provide the captured before/after files so the reviewer can paste them into the PR body.

## Changelog

- This repository does not cut versioned releases and does **not** use an `[Unreleased]` section in [`CHANGELOG.md`](CHANGELOG.md).
- Add entries directly under today's `## YYYY-MM-DD` heading (`### Added`, `### Changed`, `### Fixed`), creating the date heading at the top of `CHANGELOG.md` if it does not exist yet. Keep entries concise and scoped to meaningful findings, map additions, tooling changes, or docs updates.
