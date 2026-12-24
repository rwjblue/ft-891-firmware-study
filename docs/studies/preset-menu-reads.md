# Numbered menu inventory and CAT EX values

The [browser registry](../../site/web/preset_menu_registry.js) inventories all
159 numbered rows under stable `NN-NN` keys. It reuses the
[button-preset labels](../../site/web/preset_model.js) and
[search categories, descriptions and aliases](../../site/web/preset_search.js).
A menu shortcut opens a row; it does not store or change the row's value.

## Registry contract

Each `menuRegistry[id]` entry has display metadata, a `status`, an optional
`note`, and sources in `evidence`. The browser-free
[`preset_menu_values.js`](../../site/web/preset_menu_values.js) defines the
151 configuration rows once; the browser registry reuses their `read` and
`value` definitions. The remaining eight IDs do not exist in `menuValues`.

| Status | Meaning | Rows |
| --- | --- | --- |
| `read-candidate` | Has a vetted `read` query and semantic `value` definition. | 151 configuration rows |
| `protected` | CAT link setup and frequency reference calibration are excluded. | `05-06`–`05-08`, `05-17` |
| `destructive` | Reset is an action, not a setting. See [recovery](../recovery.md). | `17-01` |
| `unsupported` | Version information is not a setting. | `18-01`–`18-03` |

`read.command` is the complete read frame. `read.digits` is the exact payload
width, including the sign for `ascii-signed-decimal` fields. An enum uses an
exact, case-sensitive string from `value.options`. An integer uses the stated
`unit`, inclusive `min`/`max` and `step`; when `allowed` is present it lists the
exact valid integers, including any special values and holes in the range.
For the beacon interval, TX timeout, filter cutoffs and EQ frequencies, the
integer zero means off, not an omitted setting.

`decodeMenuReply(id, frame)` accepts a single matching reply and returns a
semantic string or number, or `null`. `encodeMenuSet(id, value)` returns the
complete ASCII Set frame, or `null` for an invalid value, unknown ID or policy
exclusion. Neither accepts an arbitrary CAT payload, trims, coerces, clamps,
or substitutes a default. The codecs do not connect to a radio or authorize a
write. Their return values establish neither a radio's capabilities nor the
success of an operation. A connected writer must check the session, skip
unchanged values and verify the result using a fresh Read.

## Stock MAIN 01-10 evidence

The stock scope is MAIN `01-10`, decoded SHA-256
`ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`, with
PANEL `01-01` as pinned in the [December 2022 profile](../../data/stock-2022-12.toml).
The [Yaesu CAT reference](../sources.md#external-references) 1909-C, pp. 7–9,
provides the `manual` baseline. The MAIN
[EX dispatchers and panel formatter](../main-controls.md) and
[EX parameter-length table](../../data/map/MAIN-01-10/rom-core-ui.tsv) provide
`stock-binary` evidence for the encodings, widths and limits. Notable cases:

| Keys | Semantic values and stock encoding |
| --- | --- |
| `04-03` | Decimals are exact string tokens (`"2.5"` to `"4.5"`); the field is the weight in tenths, with no decimal point. |
| `04-04` | The Set and Read field is a three-digit index, not a count of seconds at the top of the range. `000` is off; `001`–`240` represent 1–240 s, then `241`–`255` represent 270–690 s in 30 s steps. The menu formatter confirms this conversion despite the manual's simple `000`–`690` description. |
| `05-13`, `08-03`, `08-04`, `12-02`, EQ gains | Require an explicit sign and fixed-width magnitude. Both signed-zero spellings decode to integer zero; the encoder emits positive zero. |
| AM/CW/DATA/RTTY/SSB cutoffs and EQ frequencies | Zero means off. Nonzero CAT indexes are mapped to the displayed frequency in Hz, not stored as raw indexes. |
| `07-10` | Stock CAT supports only codes `1` and `2` (2 and 4 ms), even though the stock option table contains other rise-time labels. |
| `09-05`, `13-02`, `15-18` | The stock Read and Set widths are 4, 2 and 2 respectively, correcting the CAT reference's Digits column. |
| `16-01`–`16-06` | Six independent integer-watt slots at 1 W increments, each with a shared 5 W minimum but its own variant maxima. These are stored values, not active or measured power. |

Power ceilings come from MAIN's variant/mode table, also covered by the
[H8SX menu-item study](menu-items.md#verified-patch-design-invariants-cpu):

| Band | SSB | AM | CW/FM/RTTY/data |
| --- | --- | --- | --- |
| HF | `16-01`: 10/50/100 W | `16-02`: 10/40/40 W | `16-03`: 10/50/100 W |
| 50 MHz | `16-04`: 20/50/100 W | `16-05`: 20/40/40 W | `16-06`: 20/50/100 W |

Each list is ordered low-, mid-, high-power variant. Portable validation
accepts the union of stock ranges; anything above the lowest ceiling requires
independent variant knowledge before applying it. A stored wattage, even when
read back unchanged, does not identify a variant, measure RF output, or
account for tuner caps, operating mode or alignment overrides.

### Stored settings vs. operating effects

- CW and SSB sideband settings can store `AUTO`, not the currently active
  sideband. CW AUTO selects CW-U at 10 MHz and above, otherwise CW-L. SSB AUTO
  uses USB at 10 MHz and above and in `[5, 5.5)` MHz when BFO selection applies,
  otherwise LSB. DATA and RTTY have only USB and LSB.
- The DATA PSK tone applies to the PSK selection; the display and carrier
  offsets apply to OTHERS. The EX handlers store those fields separately and
  do not require a mode change to write them. Likewise a filter slope can be
  stored while its cutoff is off. Stored values are not operating-state
  reads and should not trigger mode changes as part of reading or applying
  settings.
- Setting keyer type invokes the iambic-state clear routine; a Read does not
  report keyer enable. Setting `13-01` resets scope auto-resweep timing.
  `16-15` calls the tuner cleanup helper before storing the new accessory
  setting. `16-23` controls access to the emergency channel; it does not
  select that channel. These are effects of settings, not extra commands a
  preset should send.

### Execution coverage

The [existing stock fixture](../../sim/script/examples/stock_preset_menu_reads.sim.toml)
boots both MCUs with virtual defaults and checks exact Read frames for
`04-01`, `07-07`, `11-07` and `16-03` (`cpu`). The
[mode-selection suite](../../sim/tests/verify-mode-selection.ts) additionally
exercises the sideband selectors and their DSP effects. These checks do not
establish all-value EX Set/Read or on-radio coverage. The expanded codecs'
[offline tests](../../tests/preset-menu-values.test.ts) exercise the data and
framing; their round trips are JavaScript results, not stock execution.
No `bench` result is claimed here.

To reproduce the existing read fixture, point `MAIN` and `PANEL` at your own
matching [decoded images outside the checkout](../sources.md#decoding-local-main-panel-and-dsp-images):

```sh
mise run sim-script --main "$MAIN" --panel "$PANEL" \
  --script sim/script/examples/stock_preset_menu_reads.sim.toml
```
