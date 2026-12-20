# FT-891 button presets, version 1

A preset can be as small as one shortcut. This v1 example asks for **F+B**
to open Menu **16-03**. It leaves F+A, F+C, the plain keys and the power level
alone. For the file format that can also describe menu values, see
[portable presets, version 2](configuration-presets-v2.md).

~~~json
{
  "$schema": "https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json",
  "protocolVersion": 1,
  "radio": "FT-891",
  "name": "Quick access to CW power",
  "configuration": {
    "favorites": {"B": {"type": "menu", "id": "16-03"}}
  }
}
~~~

Read it from the outside in: **where** to put the shortcut (`favorites.B`),
then **what** it should do (`menu`, `16-03`). On the wire that's
`FK01W,FAV,B,MENU:1603;`. See [the exchange](configuration-protocol.md)
for the read, write and verification replies. Menu Favorites 1.7+ (1.12 bundled)
supports this exchange in simulation. No radio connection is needed to try the files.

## Edit a layout in the browser

Open [Button presets](https://ft891.n1rwj.com/presets.html) with or without a
radio. The offline grid starts empty with **Hybrid · Recommended**
(15 slots: separate SSB, CW, DATA/RTTY and FM/AM Page 1 banks plus a universal
Page 2). Choose **Two pages · 1.x** for the older 6-slot layout,
**By operating mode · 891flash** for community `modekeys`, or
**Standard · One set** for one set of A/B/C keys. Choose **Recommended defaults**
to start from all 19 standard Open Firmware defaults (per-mode Page 1, universal
Page 2, Hold F, and F + turn MULTI), or **CW example** for a
single-button sample. Hold F shortcuts are shared across pages and modes.
For the dial, the editor offers **F + turn MULTI** only. Plain MULTI depends
on having no other function selected, a state that’s hard to reach. If an
older preset includes `multi.NORMAL`, it stays in the JSON but the editor
won’t read or change that shortcut on the radio.

On the illustrated panel, press **CLAR** to switch between **Page 1** (your
selected mode bank in hybrid layout, shown alongside `Page 1` on the LCD) and
**Page 2**. The LCD highlights the page and mode bank you’re editing, not the
radio’s live state. Press **F** for shared Favorites and **F** again to return
to the last main row. Hover or focus **F + turn MULTI** to preview its binding
on the LCD. On the physical radio, the page switch is **F + CLAR**.

Hover over a cell to see its button on the illustrated panel, or hover over
a panel button to highlight its cell on the current page or mode. Select
either to edit the preset, not the live radio. Search by menu number (padded or
unpadded, such as `16-03`, `16-3` or `1603`), Yaesu panel label (`pc keying`,
`cat tot`), abbreviation (`cw pwr`, `bfo`) or meaning (`bandwidth`, `ft8`), or
browse by category. Use the arrow keys and Enter to choose, or Escape to
cancel. **Leave alone** omits a shortcut from an offline file; it never resets
a key. Give the preset a name and **Save locally**, **Export JSON**, or
**Copy JSON**. Save under another name to keep both layouts. Downloads use the
local date and preset name, for example `2026-12-16-quick-access-to-cw-power.json`.
The name inside the file stays as entered. Export before clearing browser
storage.

### Include Menu settings in an offline preset

Under [Menu settings](https://ft891.n1rwj.com/presets.html#menu-settings), find
an eligible row and choose a **Desired value** from the list or enter a number
in the displayed unit and range. Then check **Include in preset**. Choosing a
value alone doesn't include the row, and a live read doesn't choose a value
or check the box for you. Only checked rows go into a saved or exported file.
Including a setting creates a [portable v2 preset](configuration-presets-v2.md)
that can hold Menu settings, button assignments or both. If you're editing
live button assignments, disconnect first.

### Read Menu settings

Open [Menu settings](https://ft891.n1rwj.com/presets.html#menu-settings) on the
Presets page. Search by menu number, panel label or meaning (try `16-03`,
`keyer` or `CW power`). Looking up a row works offline and never sends a
command. A menu shortcut opens a setting on the front panel; it doesn't
capture or change the value shown here.

Stock and modified FT-891s can connect in browsers with Web Serial and Web
Locks (Chrome, Edge, or Firefox 151+ on desktop). Use the Enhanced USB CAT port
in idle receive with TX Watch off and other CAT apps closed (if another app
left Auto Information `AI1` on, power-cycle the radio to return to `AI0`). Match
Menu `05-06` (stock default `4800` bps; `38400` is common for digital modes).
The editor does not change these settings for you. Choose **Read setting** to
read just that row, or use **Included only** to review the Menu rows checked
for your preset. Only eligible Menu settings are available over CAT; CAT setup,
calibration, reset and firmware information are reference only. An unexpected
reply means the value is unavailable; nothing is guessed or written.
**Last read** shows the radio's value separately from **Desired value**.
Disconnect clears all live values. The page doesn't save, upload or export
them.

### Edit the assignments on your radio

Button reads and writes require compatible modified firmware with FK v1,
and only v1 presets can be compared or applied for button changes.
With a v2 draft open, USB is available to
[read, review and apply Menu settings](configuration-presets-v2.md#review-and-apply-menu-settings)
without touching button assignments. If the radio doesn't report a compatible
button layout, you can still edit your preset offline and work with Menu
settings separately.
1. Choose **Connect over USB**, follow the receive-only precautions and
   choose **Connect**. Only reported assignments appear on a compatible
   build. With an existing preset, choose to compare it, start from the
   radio, or cancel. Comparing fills omitted cells from the radio. An
   unsupported target blocks comparison rather than silently dropping
   assignments.
2. **Export JSON** before editing if you want a copy of the shortcuts. This
   is not a full FRAM backup. An unfamiliar value is locked and prevents
   a complete export; you can still edit other keys.
3. Edit the grid. A changed cell shows its previous value. Open it again
   to undo, or use **Revert all**. Saving and exporting include all assigned
   cells, not just changes. Neither writes to the radio.
4. Review the differences. The editor rereads the radio, refreshes untouched
   cells and checks only intended changes. If a target changed unexpectedly,
   stop and **Read again** before editing from the new baseline. A fresh read
   replaces your edits; export first to keep them.
5. Confirm the listed changes only if they match your intent. Each write is
   checked separately. There’s no automatic rollback or retry. On interruption,
   reconnect and read the actual assignments before doing anything else.

Screenshots with simulated USB: [Recommended layout](presets/grid.webp),
[search](presets/picker.webp) and [mobile review](presets/mobile.webp).

### What each control accepts

The stock picker follows these panel choices, not a particular installed build:

- [Favorites and global or community per-mode keys](https://github.com/rwjblue/ft-891-patches/blob/main/patches/menu-favorites/README.md):
  Favorites take any Menu row, one of 39 functions, or `TOOL:PWR` (`0xA5`). Global and community
  `modekeys` 1.0/1.1 A/B/C take all 43 F-LIST functions, not Menu items.
- [Hybrid Soft-key pages 2.2 (and legacy 1.x)](https://github.com/rwjblue/ft-891-patches/blob/main/patches/softkey-pages/README.md):
  each key (all 12 per-mode Page 1 slots and 3 universal Page 2 slots in 2.x,
  or 6 global page slots in 1.x) can take any Menu row, F-LIST function, or
  eligible MODS shortcut (`MODS`, `PWR`, `QTUNE`, `SWEEP`). Soft-key pages conflicts with community
  `modekeys`; do not install both together.
- [Shift MULTI](https://github.com/rwjblue/ft-891-patches/blob/main/patches/shift-multi/README.md):
  F + turn takes `TOOL:PWR` (the 0.5 default), one of 17 adjustable functions,
  or an editable Menu row (01-01 through 16-23). Binding doesn't turn the
  dial. A later turn can change and save a setting immediately.

### Start from a saved backup

In [Import shortcuts from a backup](https://ft891.n1rwj.com/presets.html#preset-backup),
choose **one raw 32 KiB FRAM file** from your own FT-891. Not a ZIP, firmware
image or JSON file. Keep the original private: it includes settings and
factory alignment. The editor reads it locally, without saving or uploading
it, requesting USB access or restoring anything. The same single-file checks
as [fram-verify](bench-playbook.md) check size, signatures and nonblank
alignment. They can’t verify a pair of captures or detect all damage.

Check only the assignments you recognize. Candidates are grouped by owner, each
with a **Select all** / **Clear group** toggle. Choose at most **one** A/B/C
source, even if both page 2 and per-mode keys look usable (selecting another
A/B/C group switches cleanly). Add Favorites and F + turn MULTI independently.
**Replace draft with selection** opens an unsaved preset. Cancel to keep the
current draft. Review the grid, then name it and save or export as usual. Only
those shortcuts and the ordinary preset fields go into an offline file, not the
backup name or radio settings. When connected, the selected shortcuts overlay
the last read.

**Saved does not mean live.** A previous build can leave valid-looking
records. For MAIN 01-10, the editor interprets these sources:

- [Shared stock keys](studies/key-softkey.md) are A/B/C function IDs only.
  C’s neighboring byte isn’t a key. These may reflect a page or mode, not a
  separate global layout. They’re never spliced into another set.
- [Hybrid soft keys (`0x5BA0`–`0x5BEF`)](https://github.com/rwjblue/ft-891-patches/blob/main/patches/softkey-pages/README.md)
  store all 15 Soft-key pages 2.0 slots (12 per-mode Page 1 slots plus 3
  universal Page 2 slots) and their Menu/MODS overrides in one owner, so
  checking per-mode and Page 2 rows together from a 2.0 backup is valid.
- [Legacy 1.x page snapshots and overrides (`0x5807` / `0x5B80`)](https://github.com/rwjblue/ft-891-patches/blob/ea7e5314df7758d93a2ef568225a059e664f3b69/patches/softkey-pages/README.md)
  stay distinct from community per-mode snapshots. A page switch saves F-LIST
  keys, so subsequent edits may be missing. An invalid selector or function
  invalidates the snapshot bank. Separate Menu and MODS overrides can survive
  without it. A suspect override omits that slot rather than exposing a hidden
  function. A known tool ID doesn’t prove the tool is present or assignable.
  Quick Tune and SWR Sweep can transmit when used later.
- [Community per-mode snapshots (`0x5600`)](https://github.com/rwjblue/891flash/blob/e0cc5c8e1636eb0aa4453fdbc99e3900e5b0dc6e/patch-src/modekeys/README.md)
  in 1.0 can lag panel changes until you leave the mode group (1.1 saves in-mode edits immediately). A bad triple omits
  that group. No current mode or installed mod is inferred.
- [Favorites](https://github.com/rwjblue/ft-891-patches/blob/main/patches/menu-favorites/README.md)
  and [Shift MULTI](https://github.com/rwjblue/ft-891-patches/blob/main/patches/shift-multi/README.md)
  each need a complete, valid set (Shift MULTI 0.5 writes magic `'S'` `0x53`; legacy `'M'` `0x4D` with `16-01` decodes as `TOOL:PWR`). Missing or damaged records don’t supply
  defaults. A damaged value that still names a legal shortcut can’t be detected.

### Choose a MODS shortcut

After connecting to a compatible modified radio, select an available key and choose **Check radio for MODS…**
(or **Browse MODS…** from **All categories**). Once loaded, the shortcuts appear under **MODS**.
This [read-only check](configuration-protocol.md#discover-a-destination)
asks about just that key. Choose **MODS** to open the grid or a
**tool** for a direct shortcut. Only recognized, assignable entries appear. No USB choices doesn’t mean the panel grid
is empty. In the [web bundle](../data/patches-web.toml), choose Menu Favorites
1.10, Hybrid Soft-Key Pages 2.1 and at least one grid tool for dynamic choices
across all 12 per-mode Page 1 slots and 3 universal Page 2 slots. Profiles appears on the grid but can't be
assigned directly. [Other layouts and the MULTI dials](configuration-protocol.md)
use their own choices. Check each connection, not the build code.

Choosing a shortcut edits only the draft. Binding it doesn’t run it.
**Quick Tune and SWR Sweep can transmit when used later.** You don’t have
to browse to compare a file. Review checks permission for each change. If
the list and the answer disagree, reconnect to start over.

A file can preserve a known shortcut outside the picker. Don’t assume that
it can be restored on every build. USB writes have been tested with simulated
peers only.

## Validate a file

The [JSON Schema](../site/web/schemas/ft-891-preset-v1.json) uses Draft 2020-12.
Its permanent URL on the site is
[https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json](https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json).
Include this URL as the top-level `$schema` when creating v1 files, as shown
above. In v1 the hint is recommended, not required: imports accept its absence
but reject any other value. The browser includes the canonical `$schema`
in all downloads, even when an imported v1 file omitted it.
Validate against a bundled copy, never a URL supplied by the file. See the
[versioned file contract](configuration-presets-v2.md#file-validation).

1. **Parse JSON.** Limit the file to 16,384 bytes before decoding. Accept
   one UTF-8 JSON object without a BOM. Reject invalid Unicode, including
   unpaired surrogate escapes in any key or string value, even in nested
   objects and arrays. Reject comments, trailing data and duplicate decoded
   keys, including `"id"` and `"\u0069d"` in the same object. The
   [browser reader](../site/web/preset_json.js) checks for duplicates that
   `JSON.parse` would otherwise discard.
2. **Check the version before interpreting any settings.** Member order
   doesn't matter. The parsed `protocolVersion` must be a number equal to
   1 (including `1.0` and `1e0`, excluding strings and booleans). Use the
   same numeric comparison as JavaScript's `=== 1`. Stop here on missing,
   unsupported or invalid versions. Don't consult `$schema`, validate v1
   fields or load a catalog to guess what a future version means. Malformed
   JSON is a parse error even if it starts with a newer version number.
3. **Validate the object against the schema.** `protocolVersion`, `radio`,
   `name` and `configuration` are required. `name` has 1–80 Unicode scalar
   values. Each included bank has at least one slot. Omitted means leave
   alone. No `null`, implicit resets, empty configurations, unknown
   properties or alternate radio models.
4. **Resolve the requested IDs** in the selected catalog. The schema checks
   the shape of `16-03`, not whether that menu exists. Reject the four
   [prohibited Favorites functions](#actions) at import, even offline.
   Check each destination on the radio before proposing a write.

The version-independent envelope is a bounded JSON object with a numeric
`protocolVersion`. Versions can change the rest. The v1 URL remains v1;
[v2 has its own schema URL](configuration-presets-v2.md#file-validation).

## Destinations

Each `configuration` member is an object keyed by slot. Use the exact case
shown. `favorites` and `multi` are independent of the plain key layout.
The `C` mask in [discovery](configuration-protocol.md#discover-a-destination)
uses the following slot order, starting at bit zero. Bit positions are part
of v1; don't sort the names.

| JSON bank | CAT resource | Slots in bit order | Full mask |
| --- | --- | --- | --- |
| `favorites` | `FAV` | `A B C` with F held | `007` |
| `plain` | `KEYS` | `A B C`, one global set | `007` |
| `pages` | `PAGES` | `P1A P1B P1C P2A P2B P2C` | `03F` |
| `modes` | `MODEKEYS` | `SSBA SSBB SSBC CWA CWB CWC DATAA DATAB DATAC FMA FMB FMC` | `FFF` |
| `multi` | `MULTI` | `NORMAL SHIFT` (turn, F + turn) | `003` |

DATA includes RTTY; FM includes AM. `plain` excludes both `pages` and
`modes`. A two-page radio can expose `PAGES,03F`. A [hybrid layout](https://github.com/rwjblue/ft-891-patches/issues/133)
can instead expose `MODEKEYS,FFF` and `PAGES,038`: per-mode keys replace
page 1 and page 2 stays universal. Accordingly, when `modes` is present,
`pages` may contain **only** P2 slots. A P2-only preset works on either
layout. Never translate between banks by guessing the current mode or page.
These examples don't imply installed support; stock has no `FK` interface.

## Actions

| JSON `type` | Example `id` | CAT value | When the operator uses the binding |
| --- | --- | --- | --- |
| `menu` | `16-03` | `MENU:1603` | Open the numbered setting |
| `function` | `WIDTH` | `FUNC:10` | Select the stock WIDTH function |
| `function` | `TONEDCS` | `FUNC:36` | Select FM tone/DCS mode (T/D) |
| `page` | `MODS` | `PAGE:MODS` | Open the grid without selecting the highlighted tool |
| `tool` | `QTUNE` | `TOOL:QTUNE` | Request Quick Tune |
| `tool` | `SWEEP` | `TOOL:SWEEP` | Request one sweep |

For menus, remove the hyphen but keep both pairs of digits; reverse by
splitting four digits in half. [actions.toml](../data/configuration/v1/actions.toml)
fixes all 159 menu positions (section counts starting at 01) and **all 43
stock function IDs** for v1. Map the JSON name to the two-digit decimal
`FUNC` code and back using `stock.functions`. The numbers match the MAIN
01-10 [F-LIST indices](studies/key-softkey.md), not the order encountered
when cycling pages. This keeps names readable in files without requiring
firmware to carry another stock string table. Neither `WDH` nor `FUNC:WIDTH`
is an alias. CLAR (43) isn't assignable through F-LIST.

`FAV` cannot bind functions 18, 19, 41 or 42 (MOX, TX Watch and the two
manual ATAS directions). They need a matching release. See the
[function index and meanings](https://github.com/rwjblue/ft-891-patches/blob/8bde31ba560f4b08faf067cd75bbde1061ae6bb1/patches/menu-favorites/shift-labels.toml#L87-L308).
This restriction doesn't remove them from the registry for other providers.

Page and tool IDs pass through unchanged. Never use a callback address,
grid position, translated label or FRAM byte as the identity.

For example, on a build that supports [MODS assignments](https://github.com/rwjblue/ft-891-patches/issues/145),
this preset would put the grid and two of its tools on page 2:

~~~json
{
  "$schema": "https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json",
  "protocolVersion": 1,
  "radio": "FT-891",
  "name": "Page 2 MODS shortcuts",
  "configuration": {
    "pages": {
      "P2A": {"type": "page", "id": "MODS"},
      "P2B": {"type": "tool", "id": "QTUNE"},
      "P2C": {"type": "tool", "id": "SWEEP"}
    }
  }
}
~~~

**Setting a shortcut never runs it.** Quick Tune and Sweep can transmit.
A shortcut requires a separate deliberate gesture and the tool's normal
operating checks. The editor should manage the same bindings the operator
can set and replace on the panel.

### Where the registry comes from

Each MODS provider owns its entries in `patch.toml`. For example:

~~~toml
[[actions]]
type = "tool"
id = "PROFL"
label = "PROFL"
assignable = false
~~~

Collect declarations from the selected manifests, keyed by (type, ID).
Reject duplicates. The first label may supply the spelling of the ID;
changing that label or moving a tool later doesn't rename the ID. Require
an explicit boolean for new declarations. A legacy tool without one stays
grid-only. Generate both firmware lookup and editor metadata from these
entries, not independent lists of assignable tools.

In this example Profiles is visible on MODS but not assignable. The manifest
is the offline policy for **that build**. For known dynamic actions, a
connected radio's matching `Q` answer takes precedence over an older local
flag in either direction. A newer build can opt Profiles in without making
old presets unreadable. A `Y` doesn't override the four fixed FAV exclusions,
permit an unknown requested ID or imply the tool can run right now.

The editor recognizes IDs from a [public manifest snapshot](../data/configuration/mods-actions.json),
not the synthetic examples in `actions.toml`. This snapshot is independent of
the shipping bundle. Its labels describe the source revision; neither the
presence of an ID nor its source `assignable` flag enables an offline choice.
See [publishing a mod](publishing-mods.md#refresh-the-preset-action-registry)
to update it.

## Apply a preset

1. Validate locally. Discover the resource masks and probe each requested
   (resource, slot, value) with `Q`. No stock action walk is needed. Require
   every slot bit and every matching `Y` before writing anything. Missing
   providers, unknown requested IDs and denials block the entire apply.
2. Read every affected slot. Keep the original values, show the differences
   and ask for confirmation. Show an unfamiliar but well-formed **current**
   value verbatim, e.g. `TOOL:NEW`. Allow replacement after confirmation,
   warning that this client can't recreate that binding. Never offer an
   automatic undo for it. Missing or malformed reads stop the apply. If
   nothing changed, send no writes. Refresh the diff and ask again after
   any observed panel edit. There is no lock against concurrent edits.
3. Write one changed slot at a time, in ascending ASCII (resource, slot)
   order. Match the effective reply and read back that slot before continuing.
   Never enqueue the whole preset on the serial port.
4. Stop on the first failure. Report verified, rejected, unconfirmed and
   untouched slots separately. For example, if P2A verified and the cable
   came out after sending P2B, don't assume P2B failed or try P2C. Reconnect
   and read before offering another diff. There is no automatic rollback.

A v1 file contains bindings only. Stock menu values, channels and CW messages
keep their [existing CAT commands](cat.md). No backup or firmware data belongs
in a preset.

## Shared test cases

From the study root, run the offline [Python reference validator](../tools/configuration.py),
which supports only v1 preset files. The pinned legacy
[conformance fixture](../data/configuration/v1/cw-power.json)
deliberately omits the schema hint to exercise old-file compatibility:

~~~sh
python -m tools.configuration preset data/configuration/v1/cw-power.json
python -m tools.configuration request 'FK01W,FAV,B,MENU:1603;'
python -m tools.configuration reply 'FK01V,FAV,B,MENU:1603;'
python -m unittest discover -s tests -p test_configuration.py
~~~

A CAT line check validates syntax and direction, not support on a particular
radio. The preset validator uses the stock registry and synthetic MODS
entries in [actions.toml](../data/configuration/v1/actions.toml). Pass an
explicit catalog to `preset` and `plan` for a different set of manifests.

Pin one full study commit and take [the v1 directory](../data/configuration/v1/),
[JSON reader](../site/web/preset_json.js) and [schema](../site/web/schemas/ft-891-preset-v1.json)
from that commit. Don't fetch `main` during tests. In [vectors.json](../data/configuration/v1/vectors.json):

- `exchange` names the file, ordered resource replies and request/reply
  pairs. A second apply should propose zero writes.
- `bindings` rows are `[bank, slot, type, id, write, effectiveReply]`. Each
  assumes a compatible destination and tests one mapping independently.
- `presets` gives `[outcome, raw JSON text]`, including sorted keys and
  duplicates. Run the original strings through the envelope reader before
  schema validation. `VERSION` means the v1 decoder must not run.
- `reject` gives `[direction, frame, failure]` for canonical frame parsers.
  `STOCK` means `?;`, not `VERSION`. `limits` holds the longest legal frames.
  `badLists` pairs a list selector with replies that must fail as a group.
- `transport` gives raw serial input and expected responses for
  RadioSim with the example's initial F+B. These include stock case
  folding and the 54/55-byte boundary, **not** canonical sender examples.
- `blocked` includes both P1 slots, their dynamic lists, probes and reads in
  A/B order. Neither write is allowed as part of that apply. The direct
  request/error pair tests a handler that receives the denied write anyway.
