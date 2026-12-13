# MAIN `01-10` operating-screen toast & menu edit/save model (`toast_menu`)

This study documents and differentially verifies **3,180 bytes** of stock **MAIN `01-10`** covering the operating-screen toast overlay (`panel_build_toast_overlay` `0x0234c8`–`0x024039`), its `0x022f6c` hook site in `panel_build_operating_payload` (`0x022f66`–`0x022fae`), `softkey_get_focused_func_id` (`0x00ba8c`–`0x00baeb`), `menu_save_if_dirty` (`0x004e38`–`0x004e53`), and `menu_edit_step` (`0x00fe20`–`0x00fe35`).

## Verified contracts (`cpu`)

- **Payload tail hook (`0x022f6c`):** `panel_build_operating_payload` pushes `er2`, passes `er3 = er2` to `panel_build_toast_overlay` (`0x0234c8`), pops `er2`, advances `er2 += 0x1c` (28 B), invokes `status_overlay_builder` (`0x0242b0`, `+0x0a`) and `0x024328` (`+0x06 + 0x04 + 0x0a`), returning with `er2` advanced by **58 bytes (`0x3a`)**. Any custom toast hook replacing `0x022f6c` receives the 28-byte toast slot in `er3`, must set `status_overlay_flags` (`0xff249b`) bit 0 when displaying a toast, and must preserve `er5`–`er7`.
- **Soft-key focus precedence (`softkey_get_focused_func_id` `0x00ba8c`):** `cw_edit_and_list_flags` (`0xff2024`) bit 1 → `softkey_temp_func_id` (`0xff2426`) beats `panel_popup_screen_flags` (`0xff2031`) bit 7 → `softkey_focused_func_id` (`0xff2428`), which beats `softkey_and_scope_flags` (`0xff8ced`) bits `1..0` (`0..2` → A/B/C, `3` → `0x2b` CLAR).
- **Register-preservation contract inside `panel_build_toast_overlay`:** the toast buffer pointer lives in `er3` across `copy_toast_text_entry`, `memcpy_bytes`, `vfo_load_tx`, `vfo_load_active`, `get_operating_mode_id`, `get_effective_rx_mode_id`, `monitor_level_get_for_mode`, `agc_get_mode_state`, and `width_display_lookup`; `er3` is explicitly saved/restored only around `bin16_to_bcd` and `bin8_to_bcd`.
- **Menu edit/save helpers:** `menu_save_if_dirty` (`0x004e38`) checks `radio_mode_flags` (`0xff2023`) bit 1 and calls `fram_save_setting_156` → `fram_save_menu_settings` → `scheduler_reset_ticks` → `vfo_mark_full_refresh` in exact order. `menu_edit_step` (`0x00fe20`) checks `band_step_flags` (`0xff2016`) bit 2 (0 → `menu_item_increment`, 1 → `menu_item_decrement`).
- **ROM label table offsets verified via `memcpy_bytes`:** banner entries (`0x02403a + id * 14`, 14 B at `+0x00`), meter (`0x023974 + idx * 4`, 4 B at `+0x18`), AGC (`0x0239be + idx * 4`, 4 B at `+0x18`), TONE/DCS mode (`0x023c2a + idx * 14`, 14 B at `+0x0e`), CTCSS (`0x023c8c + idx * 7`, 7 B at `+0x15`), DCS (`0x023e14 + idx * 3`, 3 B at `+0x19`), repeater shift (`0x023f72 + idx * 4`, 4 B at `+0x18`), and scope span (`0x023fc4 + idx * 8`, 8 B at `+0x14`).

## GNU H8 simulator `DAA` finding

Testing stock `bin16_to_bcd` (`0x02a6c8`) in GNU GDB `h8300-elf-run` `17.2-cw1` exposed a simulator bug in the `DAA` instruction: when `H=1`, low nibble `<= 3`, and high nibble `>= 0xA` (e.g., `bin16_to_bcd(226)`), the simulator drops the `+0x06` half-carry adjustment and returns `0x0220` instead of `0x0226`. To avoid masking this simulator defect, `tests/h8/toast_menu/runner.s` replaces `bin16_to_bcd` and `bin8_to_bcd` with exact `DAA`-free division stubs, and those two routines (plus `bin8_to_bcd_weight_table`) remain at `stock-binary` evidence.

## Verification

- **Host C model:** [`c/toast_menu.h`](../../c/toast_menu.h), [`c/toast_menu.c`](../../c/toast_menu.c), [`tests/toast_menu_test.c`](../../tests/toast_menu_test.c) (`mise run test-c`).
- **H8SX differential suite:** [`tests/h8/toast_menu/README.md`](../../tests/h8/toast_menu/README.md), [`ft891study/toastmenusim.py`](../../ft891study/toastmenusim.py) — **529** vectors matched bit-for-bit against stock `AH065_M_V0110.bin` in `h8sx_elf_run`.
- **Offline CI coverage:** [`tests/test_toast_menu_sim.py`](../../tests/test_toast_menu_sim.py) (`mise run check`).
- **[Patched radio](../bench-2026-12-12.md):** The operator recalled all three customized Shift favorites and adjusted HF power and SSB BFO. The formatter and save paths were not measured. The model above was tested in simulation.
