# FT-891 firmware study

commit-message-default: auto

## Mod changes

For new or changed mods, follow [Publishing a mod](docs/publishing-mods.md)
from the patch source through the live site. A patch merge does not update the
builder, simulator, manual, cheat sheet or decoder. Check each one that applies.

**Keep DSP patches out of Recommended presets for now:** Late-production FT-891
radios ship with factory DSP firmware newer than the December 2022 `V02-05`
public image (such as `V02-08`), and downgrading DSP to `V02-05` locks the radio
until Yaesu restores the factory DSP version. Do not add any patch targeting
`dsp` to `RECOMMENDED_PATCH_IDS` or any Recommended preset in `site/web/catalog.js`
(keep DSP mods opt-in only) so Recommended remains safe and untouched-DSP on all
radios until `V02-06+` DSP support or a safe non-downgrading path exists.

When explicitly asked to publish merged `ft-891-patches` changes, preview with
`mise run update-web-patches --dry-run`, then run `mise run update-web-patches`
to prepare one local batch rather than opening a website PR per patch. Follow
the guide above for any remaining manual steps.

Follow the [distribution publication contract](docs/build-code-v2.md#distribution-publication-contract)
when a batch changes normalized firmware inputs, selectable choices, presets or
preparation semantics. If preparation behavior changes, explicitly update the
frozen rules it affects in [`tools/firmware-distribution.ts`](tools/firmware-distribution.ts)
in the same batch; CI compares recorded inputs and rules, not arbitrary code semantics.

When publishing a distribution, check other open PRs touching
`data/firmware-distributions/` before assigning the next revision and again
before landing. Coordinate merge order with competing PRs; do not reserve or
skip revision numbers.

For a distribution change, update your branch to current `origin/main`.
When preparing the snapshot manually, run `mise run firmware-distribution --write`
to append and review one snapshot for the batch. Verify with
`mise run firmware-distribution --check-base origin/main`.
Keep published snapshots byte-for-byte and do not bump the revision for unchanged
inputs and rules. Set `distributionRevision` on applicable operator firmware notes
to the first revision that ships the change. If another publication lands first,
update from `origin/main`, discard and regenerate only your unpublished snapshot,
update the applicable notes, and rerun the publication check.

## Simulator UI and walkthrough media

When changing the browser simulator’s layout, controls, styling, Compare vs.
Stock view, or featured walkthrough interactions (`site/web/app.js`,
`site/web/style.css`, `site/web/controls_meta.js`,
`site/src/components/simulator/`, `site/src/pages/simulator.astro`, or featured
Recommended mods), re-record `site/web/demo-walkthrough.mp4` and
`site/web/demo-walkthrough.webm` so the landing-page hero and simulator
onboarding preview stay in sync with the live UI. Follow
[Recording the walkthrough video](CONTRIBUTING.md#recording-the-walkthrough-video)
(`node tools/record-walkthrough.mjs --zip ...`), which refreshes
`site/web/demo-walkthrough.{mp4,webm}` and `site/web/demo-walkthrough-poster.jpg`
from scratch, update `site/web/walkthrough.js` if chapter timings or copy
change, and keep Yaesu firmware strictly outside this checkout.

## Website and simulator UI PRs

- Whenever changing the website or browser simulator UI under `site/src/` or `site/web/`, capture screenshots of the affected pages and states — ideally **before and after** — and include them in the PR body (include both desktop and mobile viewports when layout or responsive styling changes).
- Render and inspect the live local site (for example, serving `site/dist` via `mise run sim-web` and inspecting with `agent-browser` following [Check a prepared site](tests/site.md)) rather than relying on static HTML/CSS inspection alone, and verify zero browser console errors.
- Keep temporary review screenshots outside the repository checkout — never commit throwaway screenshots into `site/web/` or the Git tree. If the PR creation environment cannot upload image attachments directly to GitHub, call that out in your handoff and provide the captured before/after files so the reviewer can paste them into the PR body.

## Verification and CI

- Run `mise run check` before committing or opening a PR. CI and default tests must pass offline without Yaesu firmware, Ghidra projects, or a radio.
- Also run `mise run test-ghidra` when changing `tools/ghidra/`, `ft891study/ghidraproject.py`, or `ft891study/decompexport.py`. Optional H8/sim checks live in `test-patch`, `test-patch-sim`, `test-h8`, and `panel-splash` (all using the built-in MIT `h8sx_elf_run` simulator automatically).
- Per-patch behavioral acceptance tests live in declarative `.sim.toml` scripts (`sim/script/examples/bundled_stack_smoke.sim.toml`, run in CI `sim-acceptance`) and in `ft-891-patches`'s dual-MCU acceptance suites; `ft891study/patchsim.py` asserts generic stack composition, ABI, and hook invariants only.

## Public-file and non-redistribution rules

- Publish original notes, code, maps, and aggregate fingerprints/counts only. Never commit Yaesu firmware (`.zip`, `.sfl`, `.dat`, `.bin`), manual PDFs or verbatim manual text, disassembly listings, Ghidra projects (`.gpr`/`.rep`), decompiled C, `strings.tsv`, image-backed `build-patch --image` JSON (contains stock `expect` bytes), private traces, or radio settings.
- `tools/check-public-files.ts` scans tracked and nonignored untracked paths and rejects top-level `private/`, `work/`, `build/`, **any subdirectory named `decomp/` anywhere in the repo**, `*.rep`, and vendor/binary extensions. Never create a `decomp/` folder inside this checkout.
- Candidate preparation and CLI/Python study tools are strictly local-only and never contact or update a radio. Keep C models, H8 simulator observations, verified candidate files, and on-radio hardware results clearly distinct.
- Build-version codes (`site/web/build_id.js`, specified in [docs/build-version-spec.md](docs/build-version-spec.md)): `bitIndex` values in `site/web/catalog.js` are **append-only — never renumber or reuse** an existing index. Keep `FLASH_891_ENGINE_REF` in `site/web/catalog.js` and `data/891flash-web.toml` in lockstep (decoupled from firmware patch pins); `FLASH_891_PATCHES_REF` and remote community patch `version`/`sha256` entries flow strictly one-way from `rwjblue/ft-891-patches/data/891flash.toml` during `sync-web-patches` / `update-web-patches` (tracked by `upstream_patches_sha256` in `data/patches-web.toml`). Keep `site/web/vendor/891flash/` and `site/web/changelog_index.json` gitignored (generated at build time via `mise run fetch-web-flasher` and `mise run build-changelog-index`).

## Maps, evidence, and private decomp loop

- Tie every finding to a board, version, and decoded SHA-256 (`data/stock-2022-12.toml`). Use the five canonical evidence tags (`upstream`, `manual`, `stock-binary`, `cpu`, `bench`) defined in [Sources & evidence](docs/sources.md#evidence-levels); never auto-promote without new evidence.
- Add new symbol findings in modular topic tables under `data/map/<BOARD>-<VERSION>/<topic>.tsv` (keep registers in `registers.tsv` and vectors in `vectors.tsv`; leave existing base rows in place). Follow [Firmware address map](docs/firmware-map.md).
- Treat the companion private decomp export (`ft-891-firmware-decomp`) as generated, read-only output: edit symbol names in `data/map/` here, commit, then regenerate with `mise run decomp-export` into the private repo. Never copy exported C, disassembly, or `strings.tsv` back into this public repo or commit/PR text.
- Refresh [`data/progress/*.toml`](data/progress/) (`mise run study progress --update-from "$OUT"`) only at **significant reverse-engineering milestones** (e.g., completing a subsystem or large naming batch), not on every small map PR, to avoid merge conflicts across concurrent PRs.
- Use `891flash` PR #1's mise H8 binutils (`http:h8300-elf@2.47`) for H8 compilation/linking (note this repo's `mise -E h8` installs only `h8300-elf-objdump`). Follow [Contributing](CONTRIBUTING.md) and [H8SX toolchain](docs/h8-toolchain.md).

## Changelog

- Follow [Contributing](CONTRIBUTING.md#changelog). Edit only `changelog/YYYY-MM-DD/descriptive-slug.toml`. Fold same-day fixes into one note per feature and audience, keeping relevant links. Both Markdown logs are generated.
- Use `audience = "operator"` for changes to choosing, installing or using firmware and specify `mods` (catalog IDs, `["*"]` for everyone, `[]` outside the decoder). Use `audience = "developer"` for meaningful research or tooling changes. Skip housekeeping. Both logs are public.
- Run `mise run changelog --all` to validate and review both audiences.
- Consumer-facing release history for `/changelog.html`, `changelog.xml`, and `firmware.xml` lives in `data/public-changelog/*.toml` (with automatic fallback for newly published operator notes until curated). Run `mise run public-changelog` to check uncovered notes and follow [.agents/skills/ft891-public-changelog/SKILL.md](.agents/skills/ft891-public-changelog/SKILL.md) when preparing a distribution PR or after major site updates.
