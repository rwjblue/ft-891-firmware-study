# FT-891 Open Firmware Build Version Specification

This specification defines the compact, lossless build version codes displayed on a
patched FT-891 and decoded client-side on `ft891.n1rwj.com` ("Decode My Radio's
Version" / "What's new for me?").

All codes use **Crockford Base32** (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`, 5 bits per
character) so they render crisply in PANEL `01-01`'s 6 px monochrome LCD font without
ambiguous `I`, `L`, `O`, or `U` characters. Decoders normalize lowercase to uppercase
and map `I`/`L` → `1` and `O` → `0`.

## 1. Menu `18-01 MAIN` 10-character code (`DDD-MMMMMM`)

Menu `18-01 MAIN` (`menu_item_format_value` at `0x0129fe`) writes a 15-byte value
field of which PANEL renders the first **10 ASCII characters** (`docs/main-controls.md`).
Stock firmware displays `V01-10`; patched builds display `DDD-MMMMMM`:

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
- **Bits `27..24` (4 bits):** Base preset code (`0` = Stock, `1` = `recommended`, `2` = `recommended-modekeys`, `3` = `franco-proven`, `4` = `rwjblue-suite`, `5..15` = reserved). Historical preset definitions are frozen in `FROZEN_V2_PRESETS` (`sim/web/build_id.js`) — **never mutate an existing `presetCode`'s `patchIds`**; allocate the next free `presetCode` (`5..15`) when a UI preset changes so older v2 codes always decode identically.
- **Bits `23..0` (4 × 6-bit slots):** Up to 4 toggled mod codes (`bitIndex + 1`, range `1..63`; `0` = unused), sorted ascending and XOR'd against the base preset.

## 2. Extended `0x71` Version Info code (`DDD-MMMMMM+SSSS`)

On the 4-line power-on Version Info screen (`0x71`, 17-char header + three 20-char lines;
`docs/panel.md`), an optional `+SSSS` suffix (4 uppercase hex chars of the build commit)
disambiguates multiple builds produced on the same `YYYY-MM-DD` date.

## 3. CAT `VS;` reply wire format

To allow 1-click "Read from Radio" in `flash.html` with **no mod-count limit**, the
on-radio build-version patch hooks the unused stock `VS` rejected stub in
`cat_handler_table` (`0x193b4`) — deliberately avoiding `scope`'s `@0x192da` parser hook
and leaving `ID;`, `ID0891;`, and `VERAH065H;` 100% stock:

```text
Request:  VS;
Reply:    VS<YYYY-MM-DD>,<commit7>,<DDD-MMMMMM>,<mod1,mod2,...>;
Stock:    ?;
```

If non-catalog patches were included, `,custom` is appended to the mod list. When `VS;`
returns `?;`, clients fall back to `VERAH065H;` / `ID0891;` to identify stock `01-10`.

On-radio slot layout in `rwjblue/ft-891-patches` (`patches/build-version`, bundled in
`sim/web/patches/build-version.patch.json`, 0 B RAM, 0 B FRAM):

| Address | Size | Pad | Contents |
| --- | --- | --- | --- |
| `0x43000` | `10 B` | `0x20` | Menu `18-01 MAIN` (`DDD-MMMMMM`) |
| `0x4300C` | `5 B` | — | Fixed `"MAIN:"` prefix for `0x71` Line 1 |
| `0x43011` | `15 B` | `0x20` | `0x71` Version Info code (`DDD-MMMMMM+SSSS`) |
| `0x43020` | `128 B` | `0x00` | NUL-terminated CAT `VS;` reply (max 127 ASCII bytes + NUL) |

For stacks whose full comma-separated mod list would exceed the 127-byte `VS;` slot,
`formatVsReply(..., { maxLen: 127 })` truncates the trailing mod names with `,...`
(preserving `,custom` when present) while keeping `DDD-MMMMMM` intact; `parseVsReply()`
automatically decodes `DDD-MMMMMM` to recover the complete mod list losslessly.

## 4. Append-only `bitIndex` registry

Every entry in [`sim/web/catalog.js`](../sim/web/catalog.js) has a permanent `bitIndex`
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

When adding a new mod:
1. Assign the next unused integer `bitIndex` and today's `addedDate` in `sim/web/catalog.js`.
2. Add the row to the registry table above and to the golden immutability map in `sim/web/test_wasm.mjs`.
3. Cite the mod ID in backticks (e.g. `` `quick-tune` ``) in `## YYYY-MM-DD` `CHANGELOG.md` entries so `tools/build_changelog_index.py` associates updates automatically.

## 5. Golden test vectors

Verified by `sim/web/test_wasm.mjs` and `tests/test_wasm_web.py`:

| Case | Input | Expected output |
| --- | --- | --- |
| Date min | `2026-01-01` | `011` |
| Date sample | `2026-12-11` | `0CB` |
| Date max | `2089-12-31` | `ZWZ` |
| v1 two mods | `2026-12-11`, `["voltmeter", "bandupdown"]` | `0CB-000003` |
| v1 + custom + commit | `2026-12-11`, `["voltmeter", "bandupdown", "key-bus", "menu-favorites"]`, `custom=true`, `commit="f3ca8bde"` | `0CB-8000C3` / `0CB-8000C3+F3CA` |
| v2 Preset + 1 delta | `2026-12-11`, Recommended Pack + `waitdefer` (`forceVersion=2`) | `0CB-GH0000` (`preset=recommended`, toggle bit 3 → slot 4) |
| v3+ rejected | `0CB-R00000` | Throws `Newer build-code format (v3+)` |
| CAT `VS;` | `2026-12-11`, `f3ca8bde`, `0CB-000003`, `["voltmeter", "bandupdown"]` | `VS2026-12-11,f3ca8bd,0CB-000003,voltmeter,bandupdown;` |
