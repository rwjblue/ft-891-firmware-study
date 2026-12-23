---
name: ft891-public-changelog
description: Curate consumer-facing FT-891 Open Firmware public changelog milestones in data/public-changelog/*.toml from published ft-891-firmware-study and pinned ft-891-patches operator notes, powering /changelog.html, changelog.xml, and firmware.xml. Run when preparing a firmware distribution PR, after major site/manual/presets/simulator updates, or when mise run public-changelog reports uncovered notes.
---

# FT-891 Public Changelog Curation

Use this skill to curate `data/public-changelog/<id>.toml` in `ft-891-firmware-study` so `/changelog.html`, `changelog.xml`, and `firmware.xml` read like a clear, trustworthy release timeline for FT-891 radio operators — rather than a raw dump of per-PR fragments.

## Core Rules

1. **Source strictly from published inputs.**
   - Read `ft-891-firmware-study/changelog/` and the **pinned** `ft-891-patches` revision from `data/patches-web.toml` (never live `ft-891-patches/main`).
   - Unbundled patches that have not been pinned into `data/patches-web.toml` must never appear in `data/public-changelog/`.
2. **Keep the raw per-PR layer intact.**
   - Never rewrite or delete `changelog/YYYY-MM-DD/*.toml`, `data/distribution-notes.json`, or `site/web/changelog_index.json`. Those remain the audit trail and `My Firmware` per-mod diff engine.
3. **Respect the public/private clean-room boundary.**
   - Never include decompiled code, disassembly, stock bytes, or private trace excerpts. Keep all prose clean-room operator English.
4. **Never overclaim hardware verification or bury safety warnings.**
   - Keep simulator-only, bench-verified, and RF-transmitting caveats honest and explicit.
   - Do not claim a mod is radio-tested unless `site/web/patch_evidence.js` records `bench` or `reported` for its current version.
   - Surface dummy-load / RF-isolation / non-on-air caveats prominently in the bullet text (live badges from `catalog.js` supplement, never replace, honest wording).

## Step-by-Step Workflow

### 1. Inspect uncovered published operator notes

Fetch or reuse the pinned `ft-891-patches` checkout matching `data/patches-web.toml` and run the deterministic audit CLI:

```sh
rev=$(mise run build-changelog-index --published-revision)
mise run public-changelog --published-patches "site/.patch-notes/$rev" --json
```

If `site/.patch-notes/$rev` does not exist locally yet, run `mise run build-site` once or sparse-checkout `rwjblue/ft-891-patches` at `$rev` (`/changelog/` and `/data/891flash.toml`) into `site/.patch-notes/$rev`.

**Frozen vs. manual distribution PRs:**

- **Manual `update-web-patches` PRs:** pass the newly pinned candidate patches revision so the distribution PR bundles both the distribution snapshot and its curated `data/public-changelog/dist-<N>.toml` entry in one reviewable diff.
- **Frozen/routine `publication/patches-*` PRs:** do **not** push `data/public-changelog/` commits onto the frozen PR branch — `verifyFrozenPublicationMerge` requires the PR tree to match the prepared batch bit-for-bit and rejects head replacements (invalidating the 7-day age gate). Let auto-fallback display the notes on merge, then open an immediate follow-up curation PR on `main`.

### 2. Group uncovered notes into operator milestones

- **Firmware Distributions (`surface = "firmware"`):**
  - Create one milestone file per Distribution, **strictly named `data/public-changelog/dist-<N>.toml`** with `surface = "firmware"` and `distributionRevision = <N>` (the live rollout banner links directly to `./changelog.html#dist-<N>` and `firmware.xml` filters on `surface = "firmware"`).
  - Use the **site publication date** (from the study's distribution note, not the upstream patch merge date) as `date`.
  - **Deduplicate across repos:** put both the study's `firmware-distribution-N.toml` note and all `ft-891-patches` notes mapped to revision `N` in `covers = [...]`, then synthesize one cohesive TL;DR + clean bullets instead of repeating the same change twice.
  - Set `maintenance = true` when a distribution changes only catalog metadata, build-code plumbing, provider resolution, or mod retirements without new radio behavior.
- **Site, Manual, Presets, Simulator & Install updates (`surface = "site" | "manual" | "presets" | "simulator" | "install"`):**
  - Group related same-day or feature-level operator updates (including `mods = []` notes) into one clean milestone file (e.g., `data/public-changelog/2026-12-20-operating-manual.toml`).
  - Prefer meaningful milestones over one-card-per-minor-tweak: fold same-day polish/bug-fix notes for the same feature into the milestone's `[[items]]` and list all of them in `covers`.
- **Early historical records (`historical = true`):**
  - Keep pre-v2 rapid-iteration milestones (Dec 10–15) marked `historical = true` so `/changelog.html` collapses them cleanly beneath a pointer to `./manual.html` for current controls.

### 3. Write operator-first prose

Follow this exact schema for `data/public-changelog/<id>.toml`:

```toml
date = "2026-12-20"
title = "Distribution 12: Power & Battery Mods"
surface = "firmware"
distributionRevision = 12
summary = "Adds two optional power-saving mods (Idle Sleep and Eco Backlight Dimming) and hardens menu-exit receive guards."
covers = [
  "ft-891-firmware-study:2026-12-20/firmware-distribution-12.toml",
  "ft-891-patches:2026-12-20/eco-dim.toml",
  "ft-891-patches:2026-12-20/idle-sleep.toml",
]
links = ["./features.html", "./flash.html"]

[[items]]
section = "Added"
text = "Eco Backlight Dimming (optional, default OFF): dims the LCD and keys after inactivity and can shut off the backlight to 0% PWM from MODS → ECO or [F]+[FAST] to save battery in the field."
mods = ["eco-dim"]
technical = "eco-dim 0.1.0 (MAIN + PANEL, mixed-flash safe; Menus 02-02..02-04 and CAT DA/EX support)."
links = ["https://github.com/rwjblue/ft-891-patches/pull/232"]
```

Editorial guidelines:

- **Outcome first, jargon in `technical`:** Lead each `text` bullet with what changes for an FT-891 operator on the air or in the browser. Move patch version numbers, register names (`ER4–ER6`), internal bus names (`Badge Bus 0.2.0`, `TX Bus 0.4.3`), protocol codes (`CAT FK v1`, `TOOL:PWR`, `0xa5`), and bench-kit stage numbers into the optional collapsible `technical` field.
- **Short, scannable bullets:** Aim for 1–2 crisp sentences per `[[items]]` entry — never copy a 1,000-character semicolon-packed raw fragment verbatim.
- **Prefer site links over raw GitHub blobs:** Link operators to `./features.html?mod=<id>`, `./manual.html`, `./presets.html`, `./flash.html`, `./decoder.html`, `./faq.html`, or `./simulator.html`. Keep GitHub issue/PR links concise in `links`.
- **Accurate `mods` tags & Recommended status:** Tag `[[items]]` with canonical catalog mod IDs so `/changelog.html` automatically renders clickable `./features.html?mod=<id>` chips and live `Simulator tested` / `Transmits RF` / `Optional` badges. Omit internal-only plumbing IDs unless the bullet is specifically about that shared bus. Always verify `inRecommended` in `site/web/catalog.js` before calling a mod "optional" vs "included in Recommended" — a mod that is `"opt-in / default OFF"` on the radio (like `swr-tone`) can still be `inRecommended: true`.
- **Complete `covers` accounting:** Every `audience = "operator"` fragment from `study` and pinned `ft-891-patches` must appear in `covers` of exactly one curated file (no duplicates, no omissions).

### 4. Validate and verify

Run the strict coverage audit, site contract check, and full build:

```sh
rev=$(mise run build-changelog-index --published-revision)
mise run public-changelog --published-patches "site/.patch-notes/$rev" --check
mise run test-site
```

Confirm zero uncovered notes, zero schema/link errors, and clean rendered output in `changelog.html`, `changelog.xml`, and `firmware.xml`.
