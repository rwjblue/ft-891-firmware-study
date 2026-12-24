# FT-891 button assignments over CAT, version 1

Suppose **F+B** opens Menu 16-01. You'd rather have it open 16-03.
Here's the exchange in the simulator with Menu Favorites 1.7 and global keys:

| | Client sends | Radio replies |
| --- | --- | --- |
| Find the three favorites | `FK01C,00;` | `FK01C,00,FAV,007,01;` |
| Find plain A/B/C | `FK01C,01;` | `FK01C,01,KEYS,007,02;` |
| Finish discovery | `FK01C,02;` | `FK01C,02,END;` |
| Can I bind 16-03 to F+B? | `FK01Q,FAV,B,MENU:1603;` | `FK01Q,FAV,B,MENU:1603,Y;` |
| Read | `FK01R,FAV,B;` | `FK01V,FAV,B,MENU:1601;` |
| Assign after confirmation | `FK01W,FAV,B,MENU:1603;` | `FK01V,FAV,B,MENU:1603;` |
| Verify | `FK01R,FAV,B;` | `FK01V,FAV,B,MENU:1603;` |

Only the shortcut changes. Both power settings keep their values.
[The preset](configuration-presets.md) names one button and one action.

**Simulator tested only (`cpu`).** Stock MAIN 01-10 answers `FK` with `?;`.
Build from stock with [Menu Favorites 1.7](https://github.com/rwjblue/ft-891-patches/blob/9f0788111abeadba1584112f818408e8675f2347/patches/menu-favorites/README.md#changing-a-favorite-over-cat),
Key Bus and Display Bus. Without Menu Favorites, the other mods below
still work from the panel but don't provide `FK`. A build code identifies
a selection, not its version. Discover the resources on each connection.
The [reference validators](../tools/configuration.ts) run offline.

| Selection with Menu Favorites | Resource and mask | What you can change |
| --- | --- | --- |
| Any layout | `FAV,007` | Shift+A/B/C: numbered Menus or 39 non-momentary functions |
| Neither layout mod | `KEYS,007` | Plain A/B/C: all 43 F-LIST functions |
| Hybrid Soft Keys 2.0 (`softkey-pages` 2.0) | `MODEKEYS,FFF` + `PAGES,038` | Per-mode Page 1 (`SSBA`..`FMC`) and universal Page 2 (`P2A`..`P2C`): F-LIST functions, numbered Menus, and eligible MODS shortcuts |
| Legacy Two-Page Soft Keys 1.3 | `PAGES,03F` | Either page (`P1A`..`P2C`): functions, numbered Menus and eligible MODS shortcuts |
| Per-Mode Soft Keys (community `modekeys` 1.0) | `MODEKEYS,FFF` | Functions for SSB, CW, DATA/RTTY or FM/AM, without switching modes |
| Shift MULTI 0.4 on any layout | `MULTI,002` | SHIFT (`[F]` + turn MULTI): 17 adjustable functions or editable Menu items through 16-23 |
| Legacy Idle MULTI 0.3 on any layout | `MULTI,003` | NORMAL and SHIFT: 17 adjustable functions or editable Menu items through 16-23 |

Expect `FAV` first, then the plain layout (`KEYS`, `PAGES`, `MODEKEYS`, or hybrid `MODEKEYS` + `PAGES,038` for Soft-key pages 2.0), then optional `MULTI` before
`END`. Do not install community `modekeys` alongside `softkey-pages` (they conflict). An older build may offer just
`FAV`; an unrecognized layout may omit the plain keys. Never fall back to
writing global keys if a layout is missing.

## Start a session

Use an exclusive CAT connection with one outstanding request. Start in
normal idle receive with TX Watch off. Check Auto Information with `AI;`.
Require `AI0;` as the reply before proceeding: if enabled, ask the operator
to turn it off rather than silently changing it. Stop on unsolicited traffic
or ambiguity. Don't mistake a queued stock report for a configuration reply.
Use a finite deadline per request; unexpected bytes don't extend it.

**Check the four-byte header first.** Each custom request and reply, including
errors, starts with ASCII `FK` and a two-digit decimal version. Only `01`
is defined here. Check it before interpreting any operation or field.

- A v1 handler receiving `FK02W,INVALID;` returns `FK01E,VERSION;`. It never
  parses the write. Reject missing or malformed digits the same way if the
  request reaches the handler. An unterminated request may just time out.
- A client seeing `FK02` stops immediately. Never reinterpret the payload,
  downgrade, retry or dispatch a queued write. The rest of a rejected frame
  is not a new command.
- `?;` is a stock rejection, **not** a version error. On the initial probe
  it means no usable interface right now, not necessarily missing firmware.
  Later it aborts the session. Empty input, a non-FK report and a timeout
  are transport failures, not evidence of a different version.

The [JSON envelope](configuration-presets.md#validate-a-file) uses the same
version number. A future version can replace everything after the CAT
version digits, including the operations and field encoding. Keep the version
probe within the stock receiver limit. Never repurpose an existing ID in v1.

## Frames

Send uppercase ASCII with no spaces, CR, LF or NUL. End each frame with
one semicolon. A serial read can contain part of a frame or several frames;
the validator takes exactly one. Reject missing or extra fields. Never
truncate a value to fit.

Substitute the lowercase fields. All other characters are literal.

| Request | Success reply | Meaning |
| --- | --- | --- |
| `FK01C,cc;` | `FK01C,cc,res,mask,nn;` or `FK01C,cc,END;` | List resources and available slots |
| `FK01Q,res,slot,value;` | `FK01Q,res,slot,value,flag;` | Test one proposed binding |
| `FK01A,res,slot,aaa;` | `FK01A,res,slot,aaa,dynamic,flag,bbb;` or `FK01A,res,slot,aaa,END;` | Browse dynamic pages and tools only |
| `FK01R,res,slot;` | `FK01V,res,slot,value;` | Read the effective binding |
| `FK01W,res,slot,value;` | `FK01V,res,slot,value;` | Save one binding and return the effective result |

- `cc` and `nn` are two decimal digits. `aaa` and `bbb` are three. Include leading zeros.
- `res` (1–8 bytes) and `slot` (1–6) start with A–Z, followed by A–Z or 0–9.
- `mask` is three uppercase hex digits. Bit 0 (least significant) selects the
  first slot in the [destination table](configuration-presets.md#destinations).
  Set only available slots. Omit resources with no slots. Ignore unfamiliar
  resource IDs or bits when walking; never infer a slot from a build code.
- `dynamic` is `PAGE:` or `TOOL:` followed by a 1–18 byte identifier using
  the alphabet and first-letter rule of `res`. An `A` reply cannot list a
  stock menu or function.
- `value` is `MENU:` and four decimal digits, `FUNC:` and two decimal digits,
  or `dynamic`. See [action IDs](configuration-presets.md#actions).
- `flag` is `Y` or `N`. Match the operation, echoed destination, cursor and
  proposed value where present. A `Q` reply for a different value is never
  permission to write.

**Size including the semicolon:** at most 46 bytes per v1 request and 56
per reply. The longest `W` or `Q` uses 6 bytes for the prefix through the
first comma, 8 + 6 for the destination, 23 for a tool, two more commas and
the terminator. An `A` reply adds two three-digit cursors, a flag and three
commas. These are grammar limits, not serial buffer sizes.

## Discover a destination

Use `C` once per session, then one `Q` per requested binding. For example,
setting three favorites on a build with just `FAV` takes **five** discovery
round trips: two for `C` and three for `Q`. Listing 159 menus and 39 functions
for each would take 597 just for the action lists. At 4800 baud and 8N2,
even the menu rows alone would take over 50 seconds before turnaround time.

`Q` uses the same eligibility check as `W` without making a change. Return
`N` for an unknown or forbidden value of a recognized kind, including a
missing tool. A `Y` permits a binding, not invocation. Always recheck on
write; a probe doesn't reserve the slot.

An editor building a picker can optionally walk `A` for that destination.
If the provider supports dynamic assignment over CAT for that destination,
list all installed `PAGE` and `TOOL` entries, including visible but
unassignable tools marked `N`. Get stock choices from the
[registry](../data/configuration/v1/actions.toml). Applying a file never
requires this walk.

A provider without dynamic assignment over CAT may end the list at `000`
(e.g. `FK01A,PAGES,P1B,000,END;`) even when the panel can assign tools.
This means no dynamic CAT choices, not an empty panel grid. `R` can still
report an existing `PAGE` or `TOOL` binding. For those values `Q` returns
`N` and `W` returns `FK01E,VALUE;`.

In the [web bundle](../data/patches-web.toml), Hybrid Soft-Key Pages 2.0
offers dynamic choices across all 12 per-mode Page 1 slots (`MODEKEYS`) and 3
universal Page 2 slots (`PAGES,038`); legacy 1.x Soft-Key Pages offers them on
`PAGES,03F`. Add at least one grid tool to get Function Pages 0.6. With Profiles
alone on the grid, for example, you can bind the grid but not Profiles:

~~~text
client                     radio
FK01A,PAGES,P1B,000;       FK01A,PAGES,P1B,000,PAGE:MODS,Y,001;
FK01A,PAGES,P1B,001;       FK01A,PAGES,P1B,001,TOOL:PROFL,N,002;
FK01A,PAGES,P1B,002;       FK01A,PAGES,P1B,002,END;
~~~

Quick Tune and SWR Sweep add `TOOL:QTUNE` and `TOOL:SWEEP` when installed.
**A fresh press of an assigned tool can transmit.** Binding doesn't run it
or switch pages. A saved ID can still be read after removing its provider;
`N/A` stays inert. Check `Q` even for a previously saved shortcut. Replace
tool shortcuts before downgrading: older versions may expose the underlying
function without erasing the shortcut.

Start each list at zero. Each item advances its cursor by exactly one.
Request the next cursor until `END`. Empty lists end at zero. Reserve 99 and
999 for termination at the latest. Require unique resources and unique typed
actions per slot. A repeat, gap, duplicate, missing end or unexpected reply
invalidates the walk. No wrap or silent truncation. Keep lists stable for a
walk; abort with `BUSY` if that's not possible. Discard cached discovery on
reconnect. If a live listing and a probe disagree, stop and rediscover.

## What a handler promises

Use the same idle-RX gate for **all** five operations. If transmitting,
waiting for TX, editing in a modal UI or handling a competing gesture,
return `BUSY` rather than defer. A well-formed read or query must not repair
records, persist defaults, change the display or select a tool.

Read the live assignment or its effective default. A panel rebind must be
visible on the next read. Validate the whole write and recheck idle RX
immediately before saving. Use the panel's eligibility and save path. Update
the owner's live RAM and persistent record together so the new label appears
on the next display refresh or preview without restarting. Leave every other
binding untouched. An unchanged value succeeds without another write.
Never synthesize a keypress, change a menu value or request transmission.

Return what a new read would see, not a copy of the input. Success requires
an exact match. If uncertain, return `SAVE`. A matching reply and fresh
read verify current state, not persistence across a power loss.

### Errors and uncertain writes

Send one `FK01E,code;` instead of the success reply. Use the first applicable
row. All but `SAVE` reject without mutation.

| Code | Reason |
| --- | --- |
| `VERSION` | Unsupported or malformed version at the handler |
| `FORMAT` | Invalid v1 syntax or length at the handler |
| `BUSY` | Provider cannot service this request now |
| `RESOURCE` | No such provider on this radio |
| `SLOT` | Unknown or unavailable destination in that provider |
| `CURSOR` | Index past the list end |
| `VALUE` | Write denied (the equivalent `Q` returns `N`) |
| `SAVE` | Persistence or effective result uncertain |

Stop on any error. After sending a write, `SAVE`, `?;`, timeout, disconnect,
unexpected version, malformed or mismatched reply, or failed verification
leaves that slot **unconfirmed**. Don't resend or assume rollback. End the
session and use fresh discovery and reads before proposing further changes.
There are no request IDs or multi-slot transactions.

## MAIN 01-10 feasibility

[Stock CAT map](cat.md) (`stock-binary`, [image fingerprint](../data/stock-2022-12.toml)):
`FK` is rejected stub 36 at `0x1a774`. Its four-byte handler pointer starts
at `0x193b4 + 36 × 4 = 0x19444`. Replacing it leaves stock processing in front
of the handler:

- RX (`0x1dac8`) accepts at most **51 ordinary parameter bytes**, hence
  **54 total**. A 47–54 byte v1 request can reach the handler for `FORMAT`.
  A 55-byte request can get `?;` before version inspection. Even a future
  probe must fit within 54 bytes to elicit a version error reliably.
- The stock [case conversion](../data/map/MAIN-01-10/cat-ai-atas-dsp.tsv)
  at `0x1deb6` normalizes lowercase before FK dispatch. The handler validates
  normalized input; the sender-side validator checks canonical spelling.
- Polling (`0x1926c`) can reject external commands other than `TS` during
  TX Watch with `?;` before the handler can report `BUSY`. The 60-byte
  staging slot is not an RX length guarantee.

[Bundled](../data/patches-web.toml) Menu Favorites 1.9 (1.7+ for FK v1) replaces the FK
pointer, not the opcode or stub. [VS](build-version-spec.md) uses `0x19570`;
[ZS](https://github.com/rwjblue/891flash/tree/977e5398ef8e97736430d80d1122eb4036328c5a/patch-src/scope)
intercepts parsing at `0x192da`. [RadioSim coverage](https://github.com/rwjblue/ft-891-patches/pull/152)
includes `ID`, `EX`, `VS` and the MAIN `ZS` parser, not scope DSP. Serial
timing and persistence across real power cycles remain [open bench checks](https://github.com/rwjblue/ft-891-patches/blob/9f0788111abeadba1584112f818408e8675f2347/patches/menu-favorites/bench-card.md).
