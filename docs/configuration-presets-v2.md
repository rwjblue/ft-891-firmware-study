# FT-891 portable presets, version 2

A v2 file can describe button assignments, stored menu values, or both.
A menu shortcut opens a numbered row; it doesn't set the value of that row.
A `menuSettings` entry specifies a desired value, not a shortcut.

The [browser editor](https://ft891.n1rwj.com/presets.html) can import, edit,
save locally and export v2 presets without a radio. For eligible Menu rows,
choose a **Desired value** (a listed option or a number in the displayed unit)
and check **Include in preset**. Live Menu readings are separate: reading a
row never sets its desired value or includes it in the preset.

With a v2 draft open, the browser can read, review and apply Menu values over
USB on an FT-891 with stock or compatible modified firmware. A v2 session
never reads or writes button assignments, even in a mixed or button-only
file. To change buttons, use a separate v1 preset and compatible firmware.
The [Python reference CLI](configuration-presets.md#shared-test-cases) still
accepts only v1 preset files, and button writes still use the
[FK v1 CAT protocol](configuration-protocol.md). File versions don't change
CAT commands on the wire.

### Review and apply Menu settings

1. Open or create the portable preset and include only the Menu values you
   want. Connect on the **Enhanced USB CAT** port at the radio's baud rate,
   with PGM in the normal operating position, Auto Information and TX Watch
   off, and the radio in idle receive with no BUSY indication. Close other CAT
   apps. Don't use the radio panel or transmit during review and apply.
2. Choose **Review included settings**. The browser validates the whole
   preset and reads the selected rows fresh. Check the **Radio** and **Preset**
   values in the diff. Matching and omitted settings won't be sent. In a
   mixed file, button assignments are explicitly outside the scope. An edit
   or disconnect clears the review.
3. Choose **Write … Menu settings** and confirm the exact listed changes.
   The browser checks the reviewed baseline and receive conditions again,
   then sends only the changed values, one at a time. Silence after a Set
   isn't success: the browser requires fresh, matching reads of the setting.
4. If anything disagrees, the browser stops. **Verified** means the setting
   was read back; **Uncertain** means a Set was attempted but the setting
   could not be confirmed; **Untouched** means no Set was sent for that row.
   There is no automatic retry or rollback. If a Set was attempted, read the
   actual values before deciding what to do. Read-back doesn't prove
   persistence after restart or account for every operating side effect.

The CAT model response identifies an FT-891, not its firmware or the origin
of every reply. An exact delayed Set echo can resemble a Read reply. The
writer rejects bytes during a quiet window and separates two matching Reads
with distinct queries; this isn't a physical USB timing bound or a substitute
for exclusive access to the port and keeping the radio idle.

## File validation

Both schemas use JSON Schema Draft 2020-12 and have permanent URLs:

| File version | Public schema URL (also its `$id`) | Source |
| --- | --- | --- |
| `1` | [ft-891-preset-v1.json](https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json) | [v1 schema](../site/web/schemas/ft-891-preset-v1.json) |
| `2` | [ft-891-preset-v2.json](https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json) | [v2 schema](../site/web/schemas/ft-891-preset-v2.json) |

1. **Parse** with the same [file limits and JSON rules](configuration-presets.md#validate-a-file)
   as v1: one UTF-8 JSON object, at most 16,384 bytes, no BOM, invalid Unicode,
   duplicate decoded keys, comments or trailing data. Those are reader
   requirements; the schema validates the parsed object, not the bytes.
2. **Select by `protocolVersion`.** V2 keeps this name so readers can dispatch
   both formats using the same single field. It versions the file, not FK
   or any other CAT protocol. Require a supported number (`1` or `2` for a
   reader that supports both; `2.0` and `2e0` equal `2`, but `"2"` and `true`
   do not). Reject a missing, invalid or unsupported version before schema
   validation, consulting `$schema` or interpreting settings or assignments.
   Do not fall back to v1 or infer a version from the URL or contents.
3. **Validate the whole object** against the locally bundled schema for the
   selected version. V2 requires `$schema`; v1 accepts its absence. When
   present it must exactly match the canonical URL for that version. The
   URL is an authoring hint, never an instruction to fetch a validator.
4. **Validate semantics separately.** For buttons, apply the same catalog
   and policy checks as [v1](configuration-presets.md#validate-a-file),
   including the four prohibited Favorites functions. For menu values,
   apply the [menu registry checks](#menu-registry-validation) below.
   Reject the entire file if either the structural or semantic check fails;
   don't keep just the valid banks or rows. Schema validity alone does not
   authorize use, identify a compatible radio or authorize a write.

Include the canonical, version-matched `$schema` in every newly generated
file and complete preset example, even if the source lacked it. Existing
v1 files remain valid without it. The browser includes the canonical `$schema`
in both v1 and v2 downloads.

V2 requires `protocolVersion: 2`, `radio: "FT-891"`, a `name` of 1–80
Unicode scalar values and a nonempty `configuration` object. Its only
members are `buttons` and `menuSettings`; include at least one. No extra
fields are allowed.

## Button assignments

Nest the five [v1 button banks](configuration-presets.md#destinations)
under `configuration.buttons`. If present, `buttons` must have at least one
bank, and each included bank must have at least one assignment. The v1 slot
IDs carry over except `multi.NORMAL`, which is not allowed in v2; only
`multi.SHIFT` (F + turn) remains. The
[action objects, IDs and restrictions](configuration-presets.md#actions)
are unchanged.

Within `buttons`, `plain` cannot coexist with `pages` or `modes`. If `modes`
and `pages` are both present, `pages` may contain only `P2A`, `P2B` and
`P2C`. `favorites` and `multi` are independent. These rules are the same
whether or not `menuSettings` is also present.

## Menu values

`configuration.menuSettings` is a sparse object: if present, it must have
at least one entry. Keys are exactly `NN-NN`, with ASCII digits and no
whitespace or extra characters. Values are JSON integers or nonempty
strings without line breaks (LF, CR, VT, FF, NEL, LS or PS). The schema at
the canonical v2 URL fixes this shape, not a list of rows or their value
constraints. Vetting another row does not change the schema.

A present row specifies a desired stored value. An omitted row means
**leave unchanged**, not reset, fill from defaults, or copy another row's
value. If a capture is unavailable, omit that row; there is no `null`,
reset or unknown-value sentinel. If the desired value already matches
what is stored, no change is needed.

### Menu registry validation

Future readers must validate every requested row against the shared
[`menuRegistry`](../site/web/preset_menu_registry.js) or data derived from
that same source, not a second catalog. Use a locally supplied registry;
if it is unavailable, reject files with menu values. Look up the exact ID
and require a `read-candidate` entry with a recognized value definition.
Reject missing IDs, non-candidate rows and missing or unsupported value
definitions. For `enum`, require an exact case-sensitive string from
`value.options`. For `integer`, require a JSON integer in the stated unit,
within the inclusive `min` and `max`. If `allowed` is present, require an
exact match from that list; otherwise require the difference from `min` to be
a multiple of `step`. Do not coerce values, decode raw CAT digits, take a number
with a unit suffix, clamp, or drop any entry to make the file pass.

CAT setup (`05-06`–`05-08`), frequency calibration (`05-17`), reset
(`17-01`) and firmware information (`18-01`–`18-03`) are permanently
excluded from menu presets. These exclusions are enforced in the registry
and must not be relaxed when new rows are vetted. A well-formed file with
an excluded, unknown or unvetted row fails semantic validation. This
policy does not narrow the separate button shortcut catalog. No preset
contains a FRAM backup, firmware, memories or CW messages.

See [the vetted menu rows and their value definitions](studies/preset-menu-reads.md#stock-main-01-10-evidence)
for stock MAIN `01-10` with PANEL `01-01`
([December 2022 decoded fingerprints](../data/stock-2022-12.toml)). The
browser uses the vetted encoder, not arbitrary CAT payloads. A valid file
value may still exceed a particular radio's limit. For a changed transmit
power setting above the common range, the browser checks the stock `JP0891;`
variant Read in review and again at confirmation; it does not infer a variant
from present watts, send a JP Set, or clamp the desired value. A missing or
unrecognized variant reply blocks that change. These limits concern stored
settings, not active, tuner-limited or measured RF power.

## Examples

### Button-only example

This is the v2 equivalent of the v1 CW power shortcut. It does not change
any menu value.

~~~json
{
  "$schema": "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json",
  "protocolVersion": 2,
  "radio": "FT-891",
  "name": "Quick access to CW power",
  "configuration": {
    "buttons": {"favorites": {"B": {"type": "menu", "id": "16-03"}}}
  }
}
~~~

### Menu-only example

This synthetic example describes four stored values without changing any
button assignments.

~~~json
{
  "$schema": "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json",
  "protocolVersion": 2,
  "radio": "FT-891",
  "name": "CW settings example",
  "configuration": {
    "menuSettings": {"04-01": "ELEKEY-B", "07-07": "AUTO", "11-07": "USB", "16-03": 10}
  }
}
~~~

### Mixed example

The two entries are independent: one describes the F+B shortcut; the other
specifies a desired power setting. Neither implies the other.

~~~json
{
  "$schema": "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json",
  "protocolVersion": 2,
  "radio": "FT-891",
  "name": "CW power shortcut and setting",
  "configuration": {
    "buttons": {"favorites": {"B": {"type": "menu", "id": "16-03"}}},
    "menuSettings": {"16-03": 10}
  }
}
~~~

### Structural rejection: malformed row key

The schema rejects this file because the decoded key has a trailing
newline. The whole file fails before consulting the registry.

~~~json
{
  "$schema": "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json",
  "protocolVersion": 2,
  "radio": "FT-891",
  "name": "Malformed row key example",
  "configuration": {
    "menuSettings": {"16-03\n": 10}
  }
}
~~~

### Semantic rejection: wrong value for a known row

This file passes the schema, but `"010"` is CAT text, not an integer in
watts. Registry validation rejects the whole file, including the valid
shortcut. A well-formed key without a vetted row, an out-of-range integer,
and a wrong-case enum token also pass the schema but fail registry checks.

~~~json
{
  "$schema": "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json",
  "protocolVersion": 2,
  "radio": "FT-891",
  "name": "Invalid CW power example",
  "configuration": {
    "buttons": {"favorites": {"B": {"type": "menu", "id": "16-03"}}},
    "menuSettings": {"16-03": "010"}
  }
}
~~~

## Compatibility and migration

Existing v1 files remain v1 and can keep using the same tools and schema.
To convert one to v2, validate it as v1, set `protocolVersion` to `2`, include
the v2 `$schema`, and move the banks from `configuration` to
`configuration.buttons`. Keep the name, radio and assignments. Leave
`menuSettings` absent: migration does not infer values from shortcuts or
fill in defaults. Validate the result as v2.

A v1 preset with `multi.NORMAL` cannot migrate losslessly. Only discard that
assignment with explicit consent. If removing it empties `multi`, omit that
bank. If no assignments remain, there is no v2 conversion: don't emit an
empty file or invent a setting to fill it.

A v1 reader must reject a v2 file, even when it contains only buttons. For
explicit conversion, validate the source as v2, move the banks from
`configuration.buttons` to `configuration`, set `protocolVersion` to `1`,
include the v1 `$schema`, and validate the result as v1. Conversion of a
mixed file must explicitly discard `menuSettings`; never silently drop
settings on import. A menu-only file has no v1 representation.
