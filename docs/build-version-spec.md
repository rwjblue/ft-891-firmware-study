# FT-891 Open Firmware Build Version Specification

The [Web Flasher](https://ft891.n1rwj.com/flash.html) adds a build code to
every new patched MAIN image, including custom builds. Look in Menu
`18-01 MAIN`, power-on Version Info or the read-only CAT `VS;` reply.
Stock restores stay byte-for-byte stock. A PANEL or DSP patch alone never
adds a MAIN write, even when the whole stock ZIP is loaded.

On the [paired radio](bench-2026-12-12.md), Menu `18-01 MAIN` showed
`0CC-000QC7` without a suffix. Neither power-on Version Info nor CAT `VS;`
was checked in that trial. The code identifies a recipe, not installed files.

Open the [Version Decoder](https://ft891.n1rwj.com/decoder.html?code=0CC-000QC7)
to look up a code and see what’s changed. After decoding or a read-only CAT
check, copy the address bar. Only the normalized code (including an optional
`%2BSSSS` suffix) and known `main`, `panel` and `dsp` labels travel with the
link. [Base labels alone](https://ft891.n1rwj.com/decoder.html?main=01-10&panel=01-01&dsp=02-05)
don’t establish stock firmware. Opening a report never connects to a radio.
Load a manifest locally to compare exact patch evidence; the link doesn’t
include it. Review the recipe in Web Flasher to choose files separately.

The code identifies a date and catalog selection, not patch revisions,
custom file contents, installed bytes or PANEL capabilities. Rebuilding a
link uses today's files and date. Old `embed` parameters have no effect.
Keep the private manifest and compare board SHA-256 hashes before
[continuing an installation](panel-relay.md#continuing-a-matched-pair).
Older installations need no update just to display a code.

[Image preparation](../site/web/patcher.js) verifies the bundled
[build-version template](../site/web/patches/build-version.patch.json) by
SHA-256, stacks it once with the same conflict and overlap checks as the
selected patches, then fills all three slots before hashing MAIN. Missing
or invalid identity inputs stop preparation. The manifest records the
template and filled strings under `boards.main.embeddedBuildVersion`,
not as a selectable mod or another catalog bit.

The [automatic PANEL relay](panel-relay-build.md) in new modified MAIN
images also has no selection bit. Its version, patch SHA-256 and source
appear under `boards.main.panelRelay`. Older files can have the **same**
code and no relay. Neither the code nor a manifest identifies the relay
currently forwarding a PANEL exchange.

All codes use **Crockford Base32** (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`, 5 bits per
character) so they render crisply in PANEL `01-01`'s 6 px monochrome LCD font without
ambiguous `I`, `L`, `O`, or `U` characters. Decoders normalize lowercase to uppercase
and map `I`/`L` → `1` and `O` → `0`.

## 1. Menu `18-01 MAIN` 10-character code (`DDD-MMMMMM`)

Menu `18-01 MAIN` (`menu_item_format_value` at `0x0129fe`) writes a 15-byte value
field of which PANEL renders the first **10 ASCII characters** (`docs/main-controls.md`).
Stock firmware displays `V01-10`; builds with identity embedded display `DDD-MMMMMM`:

### Date prefix `DDD` (3 chars = 15 bits)

Packs the exact `YYYY-MM-DD` build date directly (matching `CHANGELOG.md` headings):

| Bits | Width | Field | Range |
| --- | --- | --- | --- |
| `14..9` | 6 | `year - 2026` | `0..63` (`2026..2089`) |
| `8..5` | 4 | `month` | `1..12` |
| `4..0` | 5 | `day` | `1..31` (validated against the calendar month) |

### Self-versioning mod payload `MMMMMM` (6 chars = 30 bits)

The top two bits (`29..28`) version the payload so the format can evolve without
breaking previously flashed codes:

| First char of `MMMMMM` | Bit 29 | Bit 28 | Format |
| --- | --- | --- | --- |
| `0..F` (values `0..15`) | `0` | `custom` | **v1 — Flat 28-mod bitmask** |
| `G..Q` (values `16..23`) | `1` | `0` | **v2 — Preset + Delta (up to 63 mods)** |
| `R..Z` (values `24..31`) | `1` | `1` | **v3+ — Reserved** (older decoders reject with an upgrade notice) |

#### Format v1 (`bit 29 = 0`)
- **Bit `28` (`custom`):** `1` if any uploaded `.patch.json` outside `PATCH_CATALOG` was included.
- **Bits `0..27`:** 1 bit per catalog mod using its permanent `bitIndex` (`0..27`, up to 28 mods).

#### Format v2 (`bit 29 = 1, bit 28 = 0`)
Used automatically when any selected mod has `bitIndex` in `28..62` (up to **63 catalog mods**):
- **Bits `27..24` (4 bits):** Base preset code (`0` = Stock, `1` = `recommended`, `2` = `recommended-modekeys`, `3` = original `franco-proven` with `bandupdown`, `4` = `rwjblue-suite`, `5` = `franco-proven` without `bandupdown`, `6`/`7` = Recommended pair before Mode & Sideband Select, `8`/`9` = Recommended pair with it, `10..15` = reserved). Historical preset definitions are frozen in `FROZEN_V2_PRESETS` (`site/web/build_id.js`) — **never mutate an existing `presetCode`'s `patchIds`**; allocate the next free `presetCode` (`10..15`) when a UI preset changes so older v2 codes always decode identically.
- v2 cannot encode custom uploads or a selection more than four toggles from every frozen preset. The website cannot prepare patched MAIN for a combination without a short code.
- **Bits `23..0` (4 × 6-bit slots):** Up to 4 toggled mod codes (`bitIndex + 1`, range `1..63`; `0` = unused), sorted ascending and XOR'd against the base preset.

## 2. Extended `0x71` Version Info code (`DDD-MMMMMM+SSSS`)

On the 4-line power-on Version Info screen (`0x71`, 17-char header + three 20-char lines;
`docs/panel.md`), an optional `+SSSS` suffix (4 uppercase hex chars of the build commit)
disambiguates multiple builds produced on the same `YYYY-MM-DD` date.

## 3. CAT `VS;` reply wire format

To support **Fetch from Radio via CAT** in the [Version Decoder](https://ft891.n1rwj.com/decoder.html) with a bounded reply, the
on-radio build-version patch hooks the unused stock `VS` rejected stub in
`cat_handler_table` (`0x193b4`) — deliberately avoiding `scope`'s `@0x192da` parser hook
and leaving the stock handlers for `ID;`, `ID0891;` and `VERAH065H;` in place:

```text
Request:  VS;
Reply:    VS<YYYY-MM-DD>,<commit>,<DDD-MMMMMM>,<mod1,mod2,...>;
Stock:    ?;
```

The formatter accepts up to seven commit characters and uses `0000000`
when none is supplied. The [web builder](../site/web/flash_ui.js) encodes
the date and selection without a commit; don't require a `+SSSS` suffix
or mistake zeros for a revision. See [the formatter and slot writer](../site/web/build_id.js).

If non-catalog patches were included, `,custom` is appended to the mod list.
The [reader](../site/web/fram_backup.js) asks for `ID;`, `VERAH065H;` and
`VS;` in that order. The decoder can show the board versions from `VER`
even without a usable `VS;` reply. Stock and older patched builds can both
lack `VS;`. A stock-looking response is not proof the firmware is unmodified.

On-radio slot layout in `rwjblue/ft-891-patches` (`patches/build-version`, bundled in
`site/web/patches/build-version.patch.json`, 0 B RAM, 0 B FRAM):

| Address | Size | Pad | Contents |
| --- | --- | --- | --- |
| `0x43000` | `10 B` | `0x20` | Menu `18-01 MAIN` (`DDD-MMMMMM`) |
| `0x4300C` | `5 B` | — | Fixed `"MAIN:"` prefix for `0x71` Line 1 |
| `0x43011` | `15 B` | `0x20` | `0x71` Version Info code (`DDD-MMMMMM+SSSS`) |
| `0x43020` | `128 B` | `0x00` | NUL-terminated CAT `VS;` reply (max 127 ASCII bytes + NUL) |

For stacks whose full comma-separated mod list would exceed the 127-byte `VS;` slot,
`formatVsReply(..., { maxLen: 127 })` truncates the trailing mod names with `,...`
(preserving `,custom` when present) while keeping `DDD-MMMMMM` intact; `parseVsReply()`
uses `DDD-MMMMMM` to recover the catalog IDs. The custom flag conveys presence, not names or contents.

## 4. Append-only `bitIndex` registry

Every entry in [`site/web/catalog.js`](../site/web/catalog.js) has a permanent `bitIndex`
and `addedDate`. **Never renumber or reuse an assigned `bitIndex`** — radios in the wild
carry codes derived from these bit positions. Retired mods keep their slot reserved.

| `bitIndex` | Mod ID | `addedDate` |
| --- | --- | --- |
| `0` | `voltmeter` | `2026-09-12` |
| `1` | `bandupdown` | `2026-11-24` |
| `2` | `quickdial_fine` | `2026-11-16` |
| `3` | `waitdefer` | `2026-11-17` |
| `4` | `modekeys` | `2026-11-29` |
| `5` | `ifshift_preserve` | `2026-11-27` |
| `6` | `scope` | `2026-12-08` |
| `7` | `key-bus` | `2026-12-10` |
| `8` | `menu-favorites` | `2026-12-10` |
| `9` | `idle-multi` | `2026-12-10` |
| `10` | `dual-tx-meter` | `2026-12-10` |
| `11` | `band-filters` | `2026-12-11` |
| `12` | `softkey-pages` | `2026-12-10` |
| `13` | `profiles` | `2026-12-11` |
| `14` | `data-wide-default` | `2026-12-11` |
| `15` | `quick-tune` | `2026-12-11` |
| `16` | `atas-tune` | `2026-12-11` |
| `17` | `swr-plot` (retired) | `2026-12-15` |
| `18` | `swr-sweep` | `2026-12-15` |
| `19` | `mode-select` | `2026-12-15` |
| `20` | `swr-hold` | `2026-12-16` |
| `21` | `s-meter-hold` | `2026-12-16` |

The retired registry keeps old codes legible in the decoder. A recipe containing
any retired mod cannot be rebuilt from its code.

When adding a new mod:
1. Assign `bitIndex` one greater than the highest reserved or active index and set today's `addedDate` in `site/web/catalog.js`.
2. Add the row to the registry table above and to the golden immutability map in `site/web/test_wasm.mjs`.
3. Add a [dated note](../CONTRIBUTING.md#changelog) with the exact ID in `mods`.

### Changelog inputs

`mise run build-changelog-index` reads only dated TOML notes from the study and patches. The Markdown changelogs are outputs, never inputs. A note must declare `audience = "operator"` and a nonempty `mods` list to appear in the ignored schema-v1 `site/web/changelog_index.json`. A list matches any installed ID once; `["*"]` matches everyone. Developer notes and operator notes with `mods = []` do not affect the index or its latest date. Unknown IDs fail the build; retired IDs remain valid for historical notes. Same-day updates remain separate from newer updates; new mod discovery still uses catalog `addedDate`.

`repoVersions` identifies the changelog checkouts. A local sibling revision alone says nothing about which patch bytes shipped. `bundledPatches` records versions and SHA-256s from the actual web files. The download manifest uses the prepared files’ own hashes and source metadata, not the patch notes checkout as a build commit.

### Publishing patch notes with a bundle

Pages checks out only the reviewed patch notes, outside the published
directory. Keep their revision identical to the source revision for the
bundled JSONs. The simulator and firmware builder load Lifecycle Bus and
Function Pages for grid tools. Menu Favorites and Quick Tune share one MAIN
Display Bus. SWR Hold and S-Meter Hold use it through Badge Bus. Each
hold has its own selection bit and works without the other. SWR Hold
also shares the SWR meter with SWR Sweep. SWR Sweep has
one bit for both boards. Its PANEL renderer, meter and TX Bus are shared
providers. Providers don't get selection bits. See [publishing a mod](publishing-mods.md).

Refresh both pins **with a bundle update**, not for each note:

1. Use a clean sibling checkout at the reviewed, merged patch revision. Confirm its full SHA and the expected operator note. Rebuild the public bundle with `mise run sync-web-patches` only for intended patch updates.
2. Run `mise run sync-web-patches --check`. It rebuilds and compares every bundled file, including the automatic components. Stop on any difference. The notes checkout alone does not establish this match.
3. Record that full SHA as both `bundle_revision` and `revision`, and update `PATCHES_REPO_BASE` in `site/web/catalog.js` to match the bundle. From the study root, run `(cd site/web && export LC_ALL=C && shasum -a 256 patches/*.patch.json | shasum -a 256)` and record the digest as `bundle_sha256`. The listing uses published paths relative to the site root so moving source directories does not change the digest.
4. Run `mise run build-changelog-index --published-patches ../ft-891-patches` and `mise run check`. Check the expected mod ID and text in the generated index, then verify the [served index](https://ft891.n1rwj.com/changelog_index.json) and decoder after Pages deploys.

## 5. Golden test vectors

Verified by `site/web/test_wasm.mjs` and `tests/test_wasm_web.py`:

| Case | Input | Expected output |
| --- | --- | --- |
| Date min | `2026-01-01` | `011` |
| Date sample | `2026-12-11` | `0CB` |
| Date max | `2089-12-31` | `ZWZ` |
| v1 two mods | `2026-12-11`, `["voltmeter", "bandupdown"]` | `0CB-000003` |
| v1 + custom + commit | `2026-12-11`, `["voltmeter", "bandupdown", "key-bus", "menu-favorites"]`, `custom=true`, `commit="f3ca8bde"` | `0CB-8000C3` / `0CB-8000C3+F3CA` |
| v2 Preset + 1 delta | `2026-12-11`, Original Recommended Pack + `waitdefer` (`forceVersion=2`) | `0CB-GH0000` (`preset=recommended`, toggle bit 3 → slot 4) |
| v3+ rejected | `0CB-R00000` | Throws `Newer build-code format (v3+)` |
| CAT `VS;` | `2026-12-11`, `f3ca8bde`, `0CB-000003`, `["voltmeter", "bandupdown"]` | `VS2026-12-11,f3ca8bd,0CB-000003,voltmeter,bandupdown;` |
