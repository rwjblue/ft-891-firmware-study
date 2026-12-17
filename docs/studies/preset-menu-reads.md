# Numbered menu inventory and vetted CAT reads

The [browser registry](../../site/web/preset_menu_registry.js) inventories all
159 numbered rows under stable `NN-NN` keys. It reuses the
[button-preset labels](../../site/web/preset_model.js) and
[search categories, descriptions and aliases](../../site/web/preset_search.js).
A menu shortcut opens a row; its ID is not a menu value and does not imply that
reading or changing that value is supported.

## Registry contract

Each `menuRegistry[id]` entry has display metadata (`id`, `label`, `category`,
`description`, `tags`), a `status`, a `note` and source references in `evidence`.
Only an entry with a non-null `read` supplies a CAT command. There is no
fallback that constructs a command from an arbitrary menu ID.

| Status | Meaning | Rows |
| --- | --- | --- |
| `read-candidate` | Vetted read; `read` and `value` describe the exact command, reply encoding and accepted decoded values. | `04-01`, `07-07`, `11-07`, `16-03` |
| `protected` | Excluded by preset policy: CAT link setup and frequency reference calibration. | `05-06`–`05-08`, `05-17` |
| `destructive` | Reset action, not a value to capture. See [recovery](../recovery.md). | `17-01` |
| `unsupported` | Version information, not a preset setting. | `18-01`–`18-03` |
| `unknown` | Inventory and search only. No read or value contract is vetted here; this is not a claim that CAT rejects the row. | All other numbered rows |

`read.command` is the complete read frame. `read.digits` is the exact width
of the unsigned ASCII decimal field between the echoed menu ID and the final
semicolon. For an enum, `value.options` is indexed by that field. For an
integer, `min`, `max` and `step` describe the accepted envelope. Use
`decodeMenuReply(id, reply)` with one complete CAT frame. It returns the
semantic value or `null` for any mismatch, unknown row, error reply or
out-of-envelope value. It never trims, clamps or substitutes defaults.
This module does not connect to a radio, identify a build, send commands or
provide a write path.

## Stock MAIN 01-10 evidence

The stock scope is MAIN `01-10`, decoded SHA-256
`ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`, with
PANEL `01-01` as pinned in the [December 2022 profile](../../data/stock-2022-12.toml).
[MAIN's CAT dispatcher](../cat.md#command-table-all-121-entries) distinguishes
`EX` reads by the four-digit menu selector with no trailing value. The
evidence below is `stock-binary` and `cpu`, not `bench`.

| Key | Vetted read and payload | Semantic value and limits |
| --- | --- | --- |
| `04-01` | `EX0401;`, 1 digit (`0`–`5`) | `OFF`, `BUG`, `ELEKEY-A`, `ELEKEY-B`, `ELEKEY-Y`, `ACS` in [stock option-table](../../data/map/MAIN-01-10/rom-core-ui.tsv) order. [H8SX differential coverage](menu-items.md#verified-patch-design-invariants-cpu) confirms the allowed bit-field values and default `ELEKEY-B`. The read does not tell you whether the keyer is enabled. |
| `07-07` | `EX0707;`, 1 digit (`0`–`2`) | Stored CW sideband selector: `USB`, `LSB`, `AUTO`. AUTO uses CW-U at 10 MHz or higher, otherwise CW-L. This is **not** the CAT baud setting (`05-06`). |
| `11-07` | `EX1107;`, 1 digit (`0`–`2`) | Stored SSB BFO selector: `USB`, `LSB`, `AUTO`. When BFO selection applies, AUTO uses USB at 10 MHz or higher and in `[5, 5.5)` MHz, otherwise LSB. An effective sideband readout is not a substitute for the stored selector. |
| `16-03` | `EX1603;`, 3 zero-padded digits (`005`–`100` across variants) | Integer watts for the stored HF CW/FM/RTTY/data slot. Stock region variants have 10, 50 or 100 W maxima, with a 5 W minimum and 1 W steps. The query does not identify the variant, measure RF output or return active power after mode selection, alignment overrides or tuner caps. See [stock power limits](menu-items.md#verified-patch-design-invariants-cpu). |

The [stock simulator fixture](../../sim/script/examples/stock_preset_menu_reads.sim.toml)
boots both MCUs with virtual factory defaults and checks the four exact CAT
frames without using CAT Set or a radio capture. The existing
[mode-selection suite](../../sim/tests/verify_mode_selection.py) additionally
exercises all three selector values for each BFO, their AUTO boundaries and
the resulting DSP controls. Stock `menu_item_format_value` data and the H8SX
menu-item study support the keyer option vocabulary and power limits; the new
fixture does not exercise every power variant or keyer option on the wire.

To reproduce the read fixture, point `MAIN` and `PANEL` at your own matching
[decoded images outside the checkout](../sources.md#decoding-local-main-panel-and-dsp-images):

```sh
mise run sim-script --main "$MAIN" --panel "$PANEL" \
  --script sim/script/examples/stock_preset_menu_reads.sim.toml
```

## Value semantics for V2 consumers

Use the exact `NN-NN` ID and case-sensitive enum token, or an integer number
of watts for `16-03`. Do not preserve raw CAT digits as values, interpret
`AUTO` as the currently active sideband, infer a per-radio power ceiling, or
replace an absent read with a factory default. A failed read yields no value;
`null` is the decoder's failure sentinel, not a captured setting. Button
assignments remain references to the row, even when no menu value is available.

The registry does not define an export format, establish portability to other
firmware or patched handlers, or validate whether a value can be applied to a
particular radio. Other units, steps, encodings, dependencies and exceptional
read behavior are not inferred from names or from adjacent menu numbers. For
example, DATA and RTTY sideband selectors do not inherit the CW/SSB `AUTO`
option, and other power slots do not inherit `16-03`'s regional limits. Those
rows remain inventory-only until separately vetted.
