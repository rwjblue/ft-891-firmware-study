# MAIN `01-10` menu-item side effects (`04-01`, `11-07`, `16-01`–`16-06`) & TX power clamping (`menu_items`)

This study documents and differentially verifies **11,718 bytes** of stock **MAIN `01-10`** covering menu scrolling (`menu_scroll_item` `0x00fdcc`), the exact edit/default/reset side effects for `04-01 KEYER TYPE` (`0x0c`), `11-07 SSB BFO` (`0x62`), and `16-01`–`16-06` TX power (`0x84`–`0x89`) inside the four 159-way menu dispatchers (`0x00fe36`–`0x0129fd`), `cw_keyer_clear_iambic_memory` (`0x02107a`), and the full region/mode/tuner TX power selection and clamping chain (`0x003e1a`–`0x003e61`, `0x00c926`–`0x00c9bf`, `0x02bba8`–`0x02bc03`, `0x02bd4c`–`0x02bd71`).

## Verified patch-design invariants (`cpu`)

- **Shared menu-edit prologue (`0x00fe36`, `0x010a20`, `0x011fca`):** every stock menu increment, decrement, and default reset performs four actions before dispatching on `menu_selected_index` (`0xff8cd6`):
  1. Calls `cat_ai_flag_set` (`0x0191d8`) so CAT Auto-Information sees the change.
  2. Sets `radio_mode_flags` (`0xff2023`) bit 1 (`0x02`, Menu dirty — causes `menu_save_if_dirty` `0x004e38` to flush menu settings to FRAM).
  3. Sets `vfo_synth_flags` (`0xff2012`) bit 7 (requests synthesis/DSP refresh).
  4. Sets `cw_force_request_flags` (`0xff202d`) bit 4 — **except** `16-01`–`16-06` TX power cases, which immediately clear bit 4 (`bclr #4, @0xff202d`) and instead call `vfo_mark_dirty` (`0x003b7e`) whenever the stored watt value changes (or on reset).
- **`radio_mode_flags` (`0xff2023`) sticky bits and normal-RX guard mask (`0x89`):**
  - Bit 1 (`0x02`, Menu dirty) is set on any numbered Menu edit and is never cleared by stock MAIN `01-10` until reboot.
  - Bit 2 (`0x04`, Menu edit) is only meaningful while bit 3 (`0x08`, Menu active) is set: exiting Menu edit directly via `F` or `BAND` clears bit 3 while leaving bit 2 set on the operating screen (`0x04` or `0x06`) until Menu is re-opened or the radio is rebooted.
  - Normal-RX safety guards must therefore mask `0x89` (bit 7 Service Alignment Mode, bit 3 Menu active — covering both Menu browse `0x08` and Menu edit `0x0c` — and bit 0 factory reset) rather than `0x8f`, `0x8d`, or `!= 0`.
- **`04-01 KEYER TYPE` (`0x0c`, `menu_cw_keyer_type` `0xff8d6d` bits 6..4):**
  - Increment and decrement call `cw_keyer_clear_iambic_memory` (`0x02107a`: clears bits 2..1 of `0xff2020`) before clamping the 3-bit value to `0..5` (`0x00`..`0x50`) while preserving bits `0x8f`.
  - Default value is `0x30` (`3` = `ELEKEY-B`); reset restores `0x30` without calling `0x02107a`.
- **`11-07 SSB BFO` (`0x62`, `menu_bfo_polarity_flags` `0xff8d6c` bits 1..0):**
  - Clamps bits 1..0 to `0..2` (`USB`/`LSB`/`AUTO`), preserving bits `0xfc`; default is `0x02` (`AUTO`).
- **`16-01`–`16-06` TX power (`0x84`–`0x89`, `0xff8dcc`–`0xff8dd1`) & region/mode clamping:**
  - `tx_power_limit_clamp` (`0x00c934`) and `tx_power_default_for_region` (`0x00c98c`) map `jumper_config_lo` (`0xff200b`) bits `4..3` to three variant columns: `0x18` → `+0` (100 W), `0x00` → `+1` (50 W), `0x08`/`0x10` → `+2` (10 W HF / 20 W 50 MHz), indexing `tx_power_region_limits` (`0x00c968`, 36 B) and `tx_power_region_defaults` (`0x00c9ae`, 18 B).
  - Stock decrement does `dec.b r0l; cmp.b min_w, r0l; bcs skip` — so normal values stop at `5 W`, while an uninitialized `0x00` wraps to `0xff` and passes `>= 5`. Patches that write power directly should clamp to `[min_w, max_w]` via `0x00c934`.
  - `tx_power_setting_ptr_for_mode` (`0x02bba8`) selects HF (`0xff8dcc`, `synth_tx_pwr_band_group < 4`) vs. 50 MHz (`0xff8dcf`), then offsets `+0` for SSB (`effective_tx_mode` `0`/`1`), `+1` for AM (`effective_tx_mode == 4`), or `+2` for CW/RTTY/DATA/FM.
  - `tx_power_get_effective` (`0x02bbda`) returns the active slot value normally, or `40 W` (AM) / `100 W` (non-AM) in Service Alignment Mode (`radio_mode_flags` bit 7).
  - `tx_power_cap_10w_for_tuner` (`0x02bd4c`) caps any value `>= 11 W` to `10 W` while ATAS (`0xff2054` bit 5) or external tuner (`0xff2027` bit 7) is active.

## Verification

- **Host C model:** [`c/menu_items.h`](../../c/menu_items.h), [`c/menu_items.c`](../../c/menu_items.c), [`tests/menu_items_test.c`](../../tests/menu_items_test.c) (`mise run test-c`).
- **H8SX differential suite:** [`tests/h8/menu_items/README.md`](../../tests/h8/menu_items/README.md), [`tools/h8-sim/menu-items.ts`](../../tools/h8-sim/menu-items.ts) — **1,224** vectors matched bit-for-bit against stock `AH065_M_V0110.bin` in `h8sx_elf_run`.
- **Offline CI coverage:** [`tests/menu-items-sim.test.ts`](../../tests/menu-items-sim.test.ts) (`mise run check`).
- **[Patched radio](../bench-2026-12-12.md):** The operator adjusted HF power and SSB BFO with favorites. That checks the controls, not RF output or every power setting. The model above was tested in simulation.
