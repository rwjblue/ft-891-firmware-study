# `toast_menu` H8SX CPU simulation

Differentially verifies the original C99 behavioral model ([`c/toast_menu.c`](../../../c/toast_menu.c)) against **3,180 bytes of real stock MAIN `01-10` toast-overlay and menu edit/save code** executed in GNU H8 simulator (`h8300-elf-run`).

## Stock slices executed

| Symbol(s) | Address | Size | Role |
| --- | --- | --- | --- |
| `menu_save_if_dirty` | `0x004e38`–`0x004e53` | 28 B | Dirty-flag (`radio_mode_flags` bit 1) gated FRAM menu save + refresh |
| `softkey_get_focused_func_id`, `softkey_get_temp_func_id` | `0x00ba8c`–`0x00baeb` | 96 B | Temp-focus > popup-focus > A/B/C/CLAR priority resolver |
| `menu_edit_step` | `0x00fe20`–`0x00fe35` | 22 B | `band_step_flags` bit 2 dispatch to increment/decrement |
| `panel_build_operating_payload` tail | `0x022f66`–`0x022fae` | 74 B | Includes the `0x022f6c` toast hook call site and `+58 B` payload cursor advance |
| `panel_build_toast_overlay` + 14 formatters + `panel_toast_write_off` + `panel_toast_format_uint8_3d` + `copy_toast_text_entry` | `0x0234c8`–`0x024039` | 2,930 B | Full 28-byte operating-screen toast builder and formatters |
| `inline_switch_dispatch` | `0x02a6aa`–`0x02a6c7` | 30 B | Inline jump-table dispatcher |

## What this simulation tests (**529** permutations)

- **`menu_save_if_dirty` (8 vectors):** dirty bit clear/set with unrelated flag preservation and exact 4-callee sequence (`0x00269a` → `0x002576` → `0x02c7a6` → `0x003b90`).
- **`menu_edit_step` (8 vectors):** direction bit clear/set dispatching to `menu_item_increment` (`0x00fe36`) vs. `menu_item_decrement` (`0x010a20`).
- **`softkey_get_focused_func_id` (16 vectors):** full 2×2×4 priority matrix across temporary focus, popup focus, and normal soft-key slots A/B/C/CLAR (`0x2b`).
- **`panel_build_toast_overlay` via the real `0x022f66` payload tail (497 vectors):**
  - Inactive timer (`softkey_focus_timer == 0`), all 45 function IDs (`0..44`) plus out-of-range (`45`, `255`), and all operating/effective-RX modes (`0..12`).
  - Exact 28-byte toast payload bytes (`+0x13` W/N prefix, ON/OFF/IPO/AMP, signed/unsigned Hz, 2- and 3-digit numbers, `wpm`), `status_overlay_flags` (`0xff249b`) bit 0, `er2 += 58` cursor advance, and exact ROM table `(src_addr, dst_off, len)` tuples passed to `memcpy_bytes`.

## Stubbed boundary (NOT proven here)

- **GNU H8 simulator `DAA` caveat (`bin16_to_bcd` `0x02a6c8`, `bin8_to_bcd` `0x02a6cc`):** GNU GDB `h8300-elf-run` `17.2-cw1` drops the `+0x06` half-carry adjustment in `DAA` when `H=1, low<=3, high>=0xA` (producing `0x0220` instead of `0x0226` for `226`). Both BCD helpers are therefore replaced by exact `DAA`-free division stubs in `runner.s` (which also clobber `er3` to prove caller save/restore) and remain at `stock-binary`.
- **`memcpy_bytes` (`0x02a7d6`):** stubbed to record `(src_addr, dst_off, len)` and write deterministic placeholder bytes so no Yaesu ROM strings are embedded in public C code.
- **Downstream callees (`stock-binary` only):** `fram_save_setting_156`, `fram_save_menu_settings`, `scheduler_reset_ticks`, `vfo_mark_full_refresh`, `menu_item_increment`, `menu_item_decrement`, `vfo_load_tx`, `vfo_load_active`, `monitor_level_get_for_mode`, `agc_get_mode_state`, `width_display_lookup`, `get_operating_mode_id`, `get_effective_rx_mode_id`, `status_overlay_builder`, and `0x024328`.
- **Hardware (`bench = 0`):** live PANEL LCD rendering, toast blink timing, and coexistence with custom menu-toast hooks are not proven here.

## How to run

```bash
# Offline host C behavioral tests (no Yaesu firmware required)
mise run test-c

# Differential H8SX simulation against stock MAIN 01-10
mise -E h8 -E sim run test-toast-menu -- --main /path/to/AH065_M_V0110.bin
```
