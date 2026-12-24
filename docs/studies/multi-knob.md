# MAIN 01-10 MULTI knob router & idle-fallback classifier

This study reconstructs and CPU-verifies MAIN `01-10`'s end-to-end `MULTI` rotary-encoder routing engine:

- `multi_knob_handler` (`0x00b902`–`0x00b9ef`, 238 bytes)
- `softkey_get_temp_func_id` (`0x00bae4`–`0x00baeb`, 8 bytes)
- `multi_knob_adjust_dispatch` routing preamble, `multi_knob_clear_temp_toast` (`0x00be0a`), `knob_step_u8_wrap` (`0x00bf8c`), lookup tables (`0x00bec6`, `0x00bede`), 45-way parameter dispatch switch (`0x00c094`), and the idle no-op return (`0x00c14e`) (`0x00bd20`–`0x00c14f`, 1,072 bytes)
- `inline_switch_dispatch` (`0x02a6aa`–`0x02a6c7`, 30 bytes)

Together with [MAIN 01-10 front-panel key dispatcher](key-dispatch.md), this establishes the CPU-verified behavioral contract behind [`ft-891-patches#3`](https://github.com/rwjblue/ft-891-patches/issues/3) (idle `MULTI` fallback and `[F]` + `MULTI` shifted dial) and `menu-favorites`'s temporary adjustable F-LIST focus.

## What is verified (`cpu` evidence)

The original C99 behavioral model in [`c/multi_knob.c`](../../c/multi_knob.c) (header [`c/multi_knob.h`](../../c/multi_knob.h)) was differentially executed against the real stock H8SX bytes (1,348 bytes total) from `AH065_M_V0110.bin` in the built-in H8SX simulator via [`tools/h8-sim/multi-knob.ts`](../../tools/h8-sim/multi-knob.ts):

- **1,063 differential vectors** covering encoder wraparound (including `-128` / `0x80`), all 8 screen-mode priority branches, all popup/tuner/Quick-Dial/VFO-B/CLAR/F-LIST routing paths, every F-LIST page cursor wrap (`0..5`), and all 45 function IDs (`0..44` plus out-of-range `45..50`, `0xff`) matched **bit-for-bit** across all 33 RAM bytes, observed `cat_multi_knob_steps`, and the exact ordered callee/switch-arm trace.
- Every external callee stub intentionally clobbers caller-saved registers `ER0`–`ER3` on return, and the harness verifies balanced `ER7` across every vector (including the tail-branch reuse of `0x00b990` from `0x00bd4c`/`0x00bd58`).

Run the offline host C tests (no firmware required):

```sh
mise run test-c
```

Run the full differential H8SX stock-binary verification against a local decoded `AH065_M_V0110.bin`:

```sh
mise run test-multi-knob --main /path/to/AH065_M_V0110.bin
```

## Encoder delta & screen-mode priority (`multi_knob_handler`, `0x00b902`)

1. Compares `panel_enc2_raw` (`0xff2422`) against `multi_knob_prev_raw` (`0xff2421`). If equal, zeroes `cat_multi_knob_steps` (`0xff2420`) and returns immediately with zero callees.
2. Computes signed 8-bit `delta = panel_enc2_raw - multi_knob_prev_raw`, stores `multi_knob_prev_raw = panel_enc2_raw`, sets `band_step_flags` (`0xff2016`) bit 2 = `1` for positive/CW deltas or `0` for negative/CCW deltas (negating `delta` into magnitude; `0x80` stays `0x80`), and stores the magnitude in `cat_multi_knob_steps` (`0xff2420`).
3. Calls `apo_timer_reset` (`0x02afd8`) and `multi_knob_clear_temp_toast` (`0x00be0a`, which calls `panel_popup_aux_close` `0x004024` only when `panel_toast_feature_id` `0xff2c2d == 7`).
4. Walks the 8-level screen-mode priority tree (first match wins):
   1. `radio_mode_flags` (`0xff2023`) bit 0 → `multi_knob_step_0_to_2` + `factory_reset_popup_timer_arm`
   2. `radio_mode_flags` bit 3 → `menu_edit_step` (`0x00fe20`) if bit 2 = 1, else `menu_scroll_item` (`0x00fdcc`)
   3. `radio_mode_flags` bit 7 → `alignment_value_adjust_thunk` (`0x00d5ea`) if bit 6 = 1, else `alignment_item_scroll` (`0x00d584`)
   4. `cw_edit_and_list_flags` (`0xff2024`) bit 7 → `cw_text_edit_step_direction_dispatch` (`0x0083ba`)
   5. `panel_list_screen_flags` (`0xff2032`) bit 7 → `memory_write_banner_clear_if_active` + `mem_list_or_group_step_dispatch`
   6. `vfo_temp_and_tx_flags` (`0xff201a`) bit 6 → `memory_temp_channel_rearm_10s` + `mem_list_or_group_step_dispatch`
   7. `panel_list_screen_flags` bit 4 → `qmb_list_step_cursor` (`0x008702`)
   8. Otherwise → `multi_knob_adjust_dispatch` (`0x00bd20`)
5. Zeroes `cat_multi_knob_steps` (`0xff2420`) at `0x00b990` and returns.

**`radio_mode_flags` (`0xff2023`) normal-RX guard caveat:** Stock `multi_knob_handler` checks only bits `0`, `3`, and `7` at the top level and inspects bit `2` (Menu edit) only while bit `3` (Menu active) is set. Bit `1` (`0x02`, Menu dirty) is set on any numbered Menu edit and is never cleared by stock MAIN `01-10` until reboot; exiting Menu edit directly via `F` or `BAND` clears bit `3` while leaving bit `2` (`0x04`) set on the operating screen (`0x04` / `0x06`) until Menu is re-opened or the radio is rebooted. Normal-RX safety guards must therefore mask `0x89` (bit 7 Service Alignment Mode, bit 3 Menu active — covering both browse `0x08` and edit `0x0c` — and bit 0 factory reset) rather than `0x8f`, `0x8d`, or `!= 0`.

## Operating-screen routing & exact idle no-op set (`0x00bd20`–`0x00c14f`)

Inside `multi_knob_adjust_dispatch`, stock firmware resolves an operating-screen `MULTI` rotation in this exact priority order:

1. **Meter/AGC popup (`panel_popup_screen_flags` bit 4):** Looks up `panel_meter_agc_popup_type` (`0xff2c2c`) in the 2-byte table at `0x00bec6` (`{12, 14}`) and enters the 45-way switch at `0x00c084`.
2. **Toast feature bar (`panel_popup_screen_flags` bit 3):** Looks up `panel_toast_feature_id` (`0xff2c2d`) in the 8-byte table at `0x00bede` (`{9, 10, 11, 15, 17, 17, 32, 0}`) and enters `0x00c084`.
3. **F-LIST grid (`panel_popup_screen_flags` bit 7):** If `softkey_focus_timer` (`0xff247a`) is non-zero, dispatches `softkey_focused_func_id` (`0xff2428`) at `0x00c084`. Otherwise clears the toast overlay and steps `func_grid_page_cursors[page]` (`0xff8cf2`–`0xff8cf7`) with wraparound via `knob_step_u8_wrap` (`0x00bf8c`, where `band_step_flags` bit 2 = `0` increments `0 → max` and bit 2 = `1` decrements `max → 0`) and persists the page cursor to FRAM.
4. **Band/Mode select popups (`panel_popup_screen_flags` bits 6 or 5):** Suppressed (jumps to `0x00b990`).
5. **Tuner active (`tuner_active_flags` bit 1):** Only Quick Dial/VFO stepping (`softkey_and_scope_flags` bit 7 = 1) is allowed; inside `0x00c084`, only function `0x2c` (44, scope SPAN) passes while every other ID jumps to `0x00c14e: rts`.
6. **Temporary adjustable focus (`cw_edit_and_list_flags` bit 1):** Dispatches `softkey_temp_func_id` (`0xff2426`, via `softkey_get_temp_func_id` `0x00bae4`) at `0x00c084`.
7. **Quick Dial / VFO-B / Memory / CLAR (`softkey_focus_timer == 0` and `softkey_and_scope_flags` bit 7 = 1):** Routes to Quick Dial, memory channel step, VFO-B opposite-VFO step, or `clarifier_step_by_knob` depending on `softkey_and_scope_flags` bit 6, mode predicates, `clarifier_flags` bit 7, and `proc_eq_and_split_flags` bit 4.
8. **Focused `[A]` / `[B]` / `[C]` / `CLAR` (`softkey_and_scope_flags & 3`):**
   - `0` → `soft_key_a` (`0xff8cee`)
   - `1` → `soft_key_b` (`0xff8cef`)
   - `2` → `soft_key_c` (`0xff8cf0`)
   - `3` → `clarifier_step_by_knob` (`0x0273fe`)

### Verified 18 adjustable vs. 27 idle no-op function IDs (`0x00c094`)

At the 45-way inline switch (`0x00c094`, `max_case = 44`), exactly **18** function IDs jump to active parameter handlers (`MULTI_KNOB_ADJUSTABLE_MASK = 0x000010f3_4002df0cULL`):

- **Adjustable (18 IDs):** `2`, `3`, `8`, `9`, `10`, `11`, `12`, `14`, `15`, `17`, `30`, `32`, `33`, `36`, `37`, `38`, `39`, `44` (`0x2c`).
- **Idle no-op (27 IDs in `0..44`, plus any `>= 45`):** `0`, `1`, `4`, `5`, `6`, `7`, `13`, `16`, `18`–`29`, `31`, `34`, `35`, `40`–`43` — all jump straight to `0x00c14e: rts` with zero side effects.

This confirms the exact stock fallback condition needed by `ft-891-patches#3`: a plain operating-screen `MULTI` turn reaches `0x00c14e` (true idle no-op) whenever none of the 7 modal screens are active, no popup/tuner guard intercepts it, `cw_edit_and_list_flags` bit 1 is clear, Quick Dial / VFO-B / CLAR is not active, and the focused `[A]`/`[B]`/`[C]` function ID is outside `MULTI_KNOB_ADJUSTABLE_MASK`.

## What this does not prove

The [paired radio test](../bench-2026-12-12.md) used MULTI to adjust HF
power through Menu Favorites. Idle MULTI was not in that recipe. Its
programmable CW SPEED binding is a separate receive-side feature.

This harness isolates the routing and dispatch decision tree by stubbing the 35 external helpers and the 18 downstream parameter-adjustment handler bodies (`0x00c150`–`0x00c7de`), and does not test on physical hardware (`bench = 0`).
