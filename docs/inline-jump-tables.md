# Inline jump tables

The [stock profile](../data/stock-2022-12.toml) pins the decoded images. The MAIN and PANEL [map entries](firmware-map.md) for the dispatchers are stock-binary observations. This is offline control-flow analysis, not a radio test.

| Stock board | Dispatcher | Direct calls with checked inline tables | Selector above the last entry |
| --- | ---: | ---: | --- |
| MAIN 01-10 | `0x2a6aa` | 143 | Returns to the caller's caller |
| PANEL 01-01 | `0x8e00` | 3 | Takes the final table entry |

[fventuri's MAIN notes](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/MAIN_FIRMWARE_ANALYSIS.md#L720) and [PANEL notes](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/PANEL_FIRMWARE_ANALYSIS.md) gave the entry addresses. The pinned inputs confirm both formats use the same maximum index and address fields, but not the same out-of-range behavior. CPU-only runs at MAIN `0xd242` and PANEL `0x2916` confirmed the difference using in-range and out-of-range inputs.

The exporter marks table bytes as data before analysis and gives each checked case an explicit edge. A Ghidra call fixup replaces the dispatcher call with control flow in the caller; explicit target overrides cover switches the decompiler does not recover by itself. A one-destination table need not render as a C switch. The manifest distinguishes checked call sites, distinct handlers and switches Ghidra recovered.

An address just after a table is not automatically part of the caller. For example, MAIN's table for `0xd242` ends at `0xd2c8`, the separate target of `0xcfa2`. The export only follows checked case edges and normal instruction flow. It keeps separately called entries separate.
