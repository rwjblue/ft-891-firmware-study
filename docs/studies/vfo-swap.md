# MAIN `01-10` VFO A/B swap & FRAM persistence (`vfo_swap`)

This study documents and differentially verifies **974 bytes** of stock **MAIN `01-10`** across the eight routines that swap VFO A/B and route dirty VFO/memory state to SPI FRAM:

- `vfo_flush_mode_and_freq_a` (`0x002992`, 18 B)
- `vfo_flush_mode_and_freq_b` (`0x0029a4`, 16 B)
- `vfo_save_mode_and_freq_to_fram` (`0x0029b4`, 142 B)
- `vfo_save_active_to_fram` (`0x002b72`, 186 B)
- `vfo_flush_to_fram` (`0x002c2c`, 240 B)
- `vfo_calc_band_fram_addr` (`0x002e40`, 160 B)
- `vfo_swap_records_raw` (`0x003ae0`, 32 B)
- `vfo_swap_a_b` (`0x007046`, 180 B)

## Verified patch-design invariants (`cpu`)

- **90-byte (`0x5a`) per-VFO boundary:** `vfo_swap_records_raw` (`0x003ae0`) swaps **exactly 90 bytes** in place between `vfo_a_record` (`0xff20ca`) and `vfo_b_record` (`0xff2124`). Everything that swaps natively with `[A/B]` or CAT `SV` lives in those 90 bytes; menu settings such as `16-01` RF power (`0xff8e00`) and `04-01` keyer type live outside them, so per-band or per-VFO power/keyer patches must hook VFO swap / band switch explicitly and store their own state in unused FRAM rather than relying on the 90-byte record.
- **`vfo_calc_band_fram_addr` (`0x002e40`) bank-0 invariant:** although `0x002e40` extracts the 2-bit per-band stack slot from `0xff8cdc`–`0xff8cdf` (VFO-A) or `0xff8ce0`–`0xff8ce3` (VFO-B) into `r0h`, the subsequent `mulxu.b #0x5a, r0` overwrites `r0h` with the high byte of `band * 0x5a`. As a result, stock firmware **always** resolves band records to bank 0: `0x089e + band * 0x5a` (VFO-A) or `0x1654 + band * 0x5a` (VFO-B), regardless of the band-stack slot bytes in RAM.
- **Dirty-bit clearing subtlety in `vfo_flush_to_fram` (`0x002c2c`):**
  - Full-record flush clears **both** bit 7 and bit 5 of `dial_motion_flags` (`0xff200d`, `& ~0xa0`), leaving bits 6 and 4 intact.
  - Mode+frequency-only flush branches to `vfo_flush_mode_and_freq_b` (`0x0029a4`, clears bits 7 & 6) when VFO-A is selected (`vfo_synth_flags` bit 3 = 0) and `vfo_flush_mode_and_freq_a` (`0x002992`, clears bits 5 & 4) when VFO-B is selected (bit 3 = 1).
  - Because `vfo_swap_a_b` calls `vfo_load_opposite` (selecting `!split`) → `vfo_flush_to_fram` and then `vfo_load_rx` (selecting `split`) → `vfo_flush_to_fram`, having `dial_motion_flags = 0xf0` triggers a band-record full flush on the opposite side first (clearing bits 7 & 5) followed by a mode+frequency flush on the RX side (clearing bits 7..6 for VFO-A or 5..4 for VFO-B).
- **`vfo_swap_a_b` (`0x007046`) guard order and tail sequence:** returns immediately if `band_step_ready` (`0x02eeb4`) clears Z or any of the five guard flags is set (`atas_active_and_tx_flags` bit 5, `cw_edit_and_list_flags` bit 7, `panel_list_screen_flags` bit 7, `quick_dial_rounding_flags` bit 6, `vfo_temp_and_tx_flags` bit 0); stops scan (`0x029ee6`) and returns if `scan_status_flags` bit 7 is set; otherwise flushes both sides, loads & stores both VFO-A and VFO-B band/QMB records, swaps the 90-byte buffers via `0x003ae0`, updates both band FRAM slots, and calls `vfo_apply` → `vfo_reset_filters` → `vfo_mark_refresh` → `tuner_sync` → `vfo_mark_dirty`.
- **Single-byte FRAM field routing (`vfo_save_active_to_fram` `0x002b72`):** routes VFO-B (`vfo_synth_flags` bit 3) and `vfo_home_and_mt_flags` bit 5 directly to band FRAM; otherwise dispatches by `vfo_memory_mode_flags` priority `QMB-MT (0x2687)` → `QMB (0x24c5)` → `MT (0x26e1, promoting to full MT save unless bits 7..6 of vfo_home_and_mt_flags are both set)` → `HOME (0x002f1c)` → `PMS-MT` → `MEM (0x002f54)` → band FRAM, then invokes `fram_write_byte` (`0x0037e2`, verified separately in [`fram-io.md`](fram-io.md)).

## Verification

- **Host C model:** [`c/vfo_swap.h`](../../c/vfo_swap.h), [`c/vfo_swap.c`](../../c/vfo_swap.c), [`tests/vfo_swap_test.c`](../../tests/vfo_swap_test.c) (`mise run test-c`).
- **H8SX differential suite:** [`tests/h8/vfo_swap/README.md`](../../tests/h8/vfo_swap/README.md), [`ft891study/vfoswapsim.py`](../../ft891study/vfoswapsim.py) — **363** vectors matched bit-for-bit against stock `AH065_M_V0110.bin` in `h8300-elf-run`.
- **Offline CI coverage:** [`tests/test_vfo_swap_sim.py`](../../tests/test_vfo_swap_sim.py) (`mise run check`).
- **Hardware status:** `bench = 0` (simulated only).
