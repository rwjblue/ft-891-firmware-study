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

**Format status:** The flasher emits [v2](build-code-v2.md), which
identifies a published distribution and exact selection. Readers still accept
v1, which identifies a build date and catalog selection. The unused
four-toggle experiment is rejected. Neither code identifies uploaded file
contents, installed bytes or PANEL capabilities. Rebuilding a link uses
today's files and date; a v2 recipe from an older distribution can be read
but cannot transfer automatically. Old `embed` parameters have no effect.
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

## 1. Menu `18-01 MAIN` 10-character code

Menu `18-01 MAIN` (`menu_item_format_value` at `0x0129fe`) writes a 15-byte value
field of which PANEL renders the first **10 ASCII characters** (`docs/main-controls.md`).
Stock firmware displays `V01-10`. After separating any commit suffix, dispatch
by shape without inserting or removing separators:

| Input | Interpretation |
| --- | --- |
| `DDD-MMMMMM` or `DDDMMMMMM` | v1 date and mask. Emit the hyphen; accept shorthand on input only. |
| Ten Base32 digits, no hyphen | [v2 distribution and ranked selection](build-code-v2.md). Never retry a failed check as v1. |
| Anything else | Reject as a build code. Do not interpret a stock label as a recipe. |

### v1 date prefix `DDD` (3 chars = 15 bits)

Packs the exact `YYYY-MM-DD` build date directly (matching `CHANGELOG.md` headings):

| Bits | Width | Field | Range |
| --- | --- | --- | --- |
| `14..9` | 6 | `year - 2026` | `0..63` (`2026..2089`) |
| `8..5` | 4 | `month` | `1..12` |
| `4..0` | 5 | `day` | `1..31` (validated against the calendar month) |

### v1 payload `MMMMMM` (6 chars = 30 bits)

- **Bit 29 must be zero.** Reject the entire upper half of the payload
  range, including the abandoned four-toggle format. It is not v2.
- **Bit 28** records the presence of an uploaded non-catalog patch.
- **Bits 0–27** select catalog mods by permanent `bitIndex`, including
  historical internal and retired IDs. Never renumber a v1 bit.

### v2 distribution code

The [v2 specification](build-code-v2.md) defines the wire layout, distribution
registry, selection ranking, canonical encoding and required error checks.
A recipe is relative to its immutable distribution, never to today's presets.
A code alone has no build date. For v2 reports, only notes with a first
inclusion revision greater than the code's revision count as later firmware
changes. Date-only notes are not comparable, even if CAT or a local manifest
provides the actual build date. V1 reports continue to compare note dates.

Keep v1 decoding indefinitely. If a new recipe cannot be represented in v2,
stop before preparing images; do not change the selection or fall back to v1.

## 2. Extended `0x71` Version Info code

On the 4-line power-on Version Info screen (`0x71`, 17-char header + three 20-char lines;
`docs/panel.md`), an optional `+SSSS` suffix (4 uppercase hex chars of the build commit)
may follow either ten-character code. It is neither a distribution number
nor part of the v2 check.

## 3. CAT `VS;` reply wire format

To support **Fetch from Radio via CAT** in the [Version Decoder](https://ft891.n1rwj.com/decoder.html) with a bounded reply, the
on-radio build-version patch hooks the unused stock `VS` rejected stub in
`cat_handler_table` (`0x193b4`) — deliberately avoiding `scope`'s `@0x192da` parser hook
and leaving the stock handlers for `ID;`, `ID0891;` and `VERAH065H;` in place:

```text
Request:  VS;
Reply:    VS<YYYY-MM-DD>,<commit>,<code>,<mod1,mod2,...>;
Stock:    ?;
```

Use the ten-character menu code without a suffix. The date is always the
actual build date, not the publication date of a v2 distribution.
The formatter accepts up to seven commit characters and uses `0000000`
when none is supplied. The [web builder](../site/web/flash_ui.js) emits v2
without a commit; don't require a `+SSSS` suffix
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
| `0x43000` | `10 B` | `0x20` | Menu `18-01 MAIN` (v1 or v2) |
| `0x4300C` | `5 B` | — | Fixed `"MAIN:"` prefix for `0x71` Line 1 |
| `0x43011` | `15 B` | `0x20` | `0x71` Version Info code with optional `+SSSS` |
| `0x43020` | `128 B` | `0x00` | NUL-terminated CAT `VS;` reply (max 127 ASCII bytes + NUL) |

For stacks whose full comma-separated mod list would exceed the 127-byte `VS;` slot,
`formatVsReply(..., { maxLen: 127 })` truncates the trailing mod names with `,...`
(preserving `,custom` when present) while keeping the menu code intact. Decode that code to recover the full
selection, using the matching distribution for v2. A full v2 list must match
that recipe, including required internal catalog IDs; a truncated list must
be a valid subset and mark custom uploads if present. The custom flag conveys
presence, not names or contents.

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
| `5` | `ifshift_preserve` (retired) | `2026-11-27` |
| `6` | `scope` | `2026-12-08` |
| `7` | `key-bus` | `2026-12-10` |
| `8` | `menu-favorites` | `2026-12-10` |
| `9` | `shift-multi` | `2026-12-10` |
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
| `22` | `cat-atas-tune` | `2026-12-17` |
| `23` | `voice-memory-repeat` | `2026-12-18` |
| `24` | `dynamic-power` | `2026-12-18` |
| `25` | `us-60m-vfo` | `2026-12-18` |
| `26` | `smart-quick-dial` | `2026-12-18` |
| `27` | `vfo-dial-steps` | `2026-12-18` |
| `28` | `clar-xit` | `2026-12-18` |
| `29` | `scope-auto-level` | `2026-12-19` |
| `30` | `swr-tone` | `2026-12-19` |
| `31` | `band-badge` | `2026-12-20` |
| `32` | `idle-sleep` | `2026-12-20` |
| `33` | `eco-dim` | `2026-12-20` |
| `34` | `band-key` | `2026-12-21` |
| `35` | `dsp-idle` | `2026-12-21` |
| `36` | `cat-dvs-upload` | `2026-12-21` |
| `37` | `cw-decode` | `2026-12-23` |
| `38` | `cessb` | `2026-12-23` |
| `39` | `true-ipo` | `2026-12-23` |
| `40` | `scope-band-switch` | `2026-12-24` |
| `41` | `ctcss-lpf-sync` | `2026-12-24` |
| `42` | `eq` | `2026-12-25` |
| `43` | `cat-queue-sync` | `2026-12-26` |
| `44` | `smart-cw-bkin` | `2026-12-26` |
| `45` | `meter-avg` | `2026-12-26` |
| `46` | `vfo-accel` | `2026-12-26` |
| `47` | `wspr-beacon` | `2026-12-31` |
| `48` | `sotamat` | `2026-12-31` |
| `49` | `spectral-dnr` | `2027-01-01` |
| `50` | `rx-eq` | `2027-01-02` |
| `51` | `fm-smeter` | `2027-01-02` |
| `52` | `cw-wpm-badge` | `2027-01-02` |

A rename keeps the same v1 bit. The catalog carries former IDs from the patch
manifest as `aliases`. Named links, v1 receipts and historical changelog tags
resolve to the current choice. V2 decodes, CAT replies and receipts still use
the exact IDs from the published snapshot. Only comparisons with today's
catalog and changelog use the alias mapping for those recipes.

The retired registry keeps old codes legible in the decoder. A recipe containing
any retired mod cannot be rebuilt from its code.

Keep this legacy registry append-only. Bits 28 and 29 of every v1 word stay
reserved; new selections outside the v1 mask are represented by v2 only.
When adding a new catalog mod:
1. Assign `bitIndex` one greater than the highest reserved or active index and set today's `addedDate` in `site/web/catalog.js`.
2. Add the row to the registry table above and to the golden immutability map in `site/web/test_wasm.mjs`.
3. Add a [dated note](../CONTRIBUTING.md#changelog) with the exact ID in `mods`.

### Changelog inputs

`mise run build-changelog-index` reads only dated TOML notes from the study and patches. The Markdown changelogs are outputs, never inputs. A note must declare `audience = "operator"` and a nonempty `mods` list to appear in the ignored schema-v1 `site/web/changelog_index.json`. A note matches any installed catalog ID once; `["*"]` matches everyone. Developer notes and operator notes with `mods = []` do not affect the index or its latest date. Unknown IDs fail the build; retired IDs remain valid for historical notes. Same-day updates remain separate from newer updates; new mod discovery still uses catalog `addedDate`.

Operator notes with affected mods may also declare optional `severity = "critical"` and `affectsDistributions = [17, 18]` (a non-empty list of distinct positive integers, allowed when `severity = "critical"` or `section = "Fixed"`, referencing published distributions earlier than `distributionRevision`). Both fields propagate into `changelog_index.json`. When a later `severity = "critical"` note applies to an installed mod (respecting aliases and shared providers), the Version Decoder renders a top-of-page critical upgrade advisory banner if `affectsDistributions` is omitted or lists the decoded v2 build's `revision` (v1 builds without a revision only match when `affectsDistributions` is omitted). Curated milestones in `data/public-changelog/*.toml` support the same fields on `[[items]]`, inherit `severity = "critical"` from covered fragments, and tag matching cards and Atom feed entries with `Critical fix`.

A note can also tag a shared patch by its `GRID_PROVIDERS` ID. The index keeps
that tag; the Version Decoder and Operator Manual match it through manifest
dependencies, including transitive ones. A note appears once under the affected
installed mods, even if several use the provider. Providers are not selectable
mods and do not get guide entries or build-code bits. A v2 code uses the
manifests in its own frozen distribution and still only compares notes with a
later `distributionRevision`. A v1 code does not identify the exact manifests,
so the date-based comparison uses the latest published dependencies and the
last bundled dependency metadata for retired mods.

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

Refresh both pins **with a requested bundle batch**, not for each note. Use
[`mise run update-web-patches`](publishing-mods.md#3-update-this-study) to sync and
check every configured patch (including automatic components), set both
`bundle_revision` and `revision` and the matching `PATCHES_REPO_BASE`, then
validate the decoder index with `build-changelog-index --published-patches`.
The bundle digest is the SHA-256 of the sorted `shasum` listing from the public
site root (paths relative to `site/web`, not the source checkout). A matching
notes checkout alone does not establish a matching bundle. Run `mise run check`,
review the expected note IDs and text, and verify the [served index](https://ft891.n1rwj.com/changelog_index.json)
and decoder after Pages deploys.

## 5. Golden test vectors

See [v2 conformance vectors](build-code-v2.md#conformance-vectors) for the
replacement format. The following v1 examples are verified by
`site/web/test_wasm.mjs` and `tests/wasm-web.test.ts`:

| Case | Input | Expected output |
| --- | --- | --- |
| Date min | `2026-01-01` | `011` |
| Date sample | `2026-12-11` | `0CB` |
| Date max | `2089-12-31` | `ZWZ` |
| v1 two mods | `2026-12-11`, `["voltmeter", "bandupdown"]` | `0CB-000003` |
| v1 + custom + commit | `2026-12-11`, `["voltmeter", "bandupdown", "key-bus", "menu-favorites"]`, `custom=true`, `commit="f3ca8bde"` | `0CB-8000C3` / `0CB-8000C3+F3CA` |
| CAT `VS;` | `2026-12-11`, `f3ca8bde`, `0CB-000003`, `["voltmeter", "bandupdown"]` | `VS2026-12-11,f3ca8bd,0CB-000003,voltmeter,bandupdown;` |
