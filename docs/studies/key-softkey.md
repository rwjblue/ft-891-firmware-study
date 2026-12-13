# MAIN `01-10` downstream key, soft-key, and `[CLAR]` dispatch (`key_softkey`)

This study documents and differentially verifies **2,150 bytes** of stock **MAIN `01-10`** immediately downstream of [`key_dispatch_hook`](key-dispatch.md): the six 32-key jump tables (`0x00d23c`–`0x00d583`), the `[A]`/`[B]`/`[C]` (`keys 2, 3, 5`) press/release/hold/repeat/multi/final-release handlers, the `[CLAR]` (`key 4`) press handler, `function_grid_cursor_to_func_id` (`0x0042e0`), and `function_grid_page_bounds` (`0x00569e` + `0x0056ca`).

## Verified patch-design invariants (`cpu`)

- **`[CLAR]` (key 4) has zero stock non-press behavior:** in `key_short_release_dispatch`, `key_long_hold_dispatch`, `key_repeat_hold_dispatch`, `key_multi_press_dispatch`, and `key_final_release_dispatch`, key 4 jumps directly to the shared no-op `rts` at `0x00d012`. Only `key_press_dispatch` (`0x005c40`–`0x005db1`) implements stock `[CLAR]` behavior (clarifier toggle, menu-edit cancel via `0x011fca`, alignment confirm via `0x00d62e`, and popup dismissal). A custom `key-bus` plugin on slot 4 can therefore distinguish short-tap vs. long-hold cleanly without conflicting with any stock hold/release action.
- **`[A]`/`[B]`/`[C]` soft-key dispatch & F-LIST rebinding:**
  - Normal press latches slot index `0`/`1`/`2` into `softkey_saved_slot_idx` (`0xff2427`) and copies `soft_key_{a,b,c}` (`0xff8cee`–`0xff8cf0`) into `active_function_id` (`0xff241c`) before jumping to `function_press_dispatch` (`0x00570c`). Note that stock `[B]` and `[C]` suppress press when `radio_mode_flags` (`0xff2023`) bit 3 (menu mode) is set, whereas `[A]` does not check bit 3.
  - Long-hold while F-LIST is open (`panel_popup_screen_flags` `0xff2031` bit 7 = 1) reads the highlighted function ID from `function_grid_page_bounds` (`0x00569e`), writes `soft_key_{a,b,c}`, saves FRAM (`0x002736` for A/B, `0x002744` for C), tests `function_is_valid_for_mode` (`0x004b4c` carry), selects the slot (or cycles valid slots), closes F-LIST, sets `key_event_flags |= 1`, and plays `beep_long_hold_confirm`.
- **F-LIST grid page mapping (`0x0042e0` & `0x00569e`/`0x0056ca`):** pages `0..5` map cursors at `0xff8cf2`–`0xff8cf7` onto base offsets `[0, 12, 30, 36, 22, 41]` with inclusive upper bounds `[11, 21, 35, 40, 29, 42]`.

## Verification

- **Host C model:** [`c/key_softkey.h`](../../c/key_softkey.h), [`c/key_softkey.c`](../../c/key_softkey.c), [`tests/key_softkey_test.c`](../../tests/key_softkey_test.c) (`mise run test-c`).
- **H8SX differential suite:** [`tests/h8/key_softkey/README.md`](../../tests/h8/key_softkey/README.md), [`ft891study/keysoftkeysim.py`](../../ft891study/keysoftkeysim.py) — **244** vectors matched bit-for-bit against stock `AH065_M_V0110.bin` in `h8sx_elf_run`.
- **Offline CI coverage:** [`tests/test_key_softkey_sim.py`](../../tests/test_key_softkey_sim.py) (`mise run check`).
- **[Patched radio](../bench-2026-12-12.md):** The operator assigned a numbered menu item to a plain P1 key, used A and F + A separately on P2 and restarted on P2. That does not validate the stock dispatch table. The model above was tested in simulation.
