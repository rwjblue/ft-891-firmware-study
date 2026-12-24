# MAIN `01-10` VFO loaders, A/B copy & band selection (`vfo_band_copy`)

This study complements [`vfo-swap.md`](vfo-swap.md) by documenting and differentially verifying **964 bytes** of stock **MAIN `01-10`** across the remaining 14 VFO/band transition routines:

- `0x003a52`–`0x003adf` (**142 B**): `vfo_load_rx`, `vfo_load_opposite`, `vfo_load_a`, `vfo_load_b`, `vfo_copy_record_a_to_b`, `vfo_copy_record_b_to_a`
- `0x007100`–`0x007257` (**344 B**): `vfo_copy_a_to_b`, `vfo_copy_a_to_b_commit`, `vfo_refresh_after_copy_a_to_b`, `vfo_copy_b_to_a`, `vfo_copy_b_to_a_commit`, `vfo_refresh_after_copy_b_to_a`
- `0x00b004`–`0x00b1e1` (**478 B**): `vfo_select_band` (`0x00b004`) and its 2-bit band-stack cycler (`0x00b194`)

## Verified patch-design invariants (`cpu`)

- **90-byte loader & copier contracts (`0x003a52`–`0x003adf`):**
  - `vfo_load_rx` selects VFO-A (`vfo_synth_flags` bit 3 = 0) when `proc_eq_and_split_flags` bit 7 is 0 and VFO-B (bit 3 = 1) when split is 1; `vfo_load_opposite` selects the opposite half; both copy exactly 90 bytes (`0x5a`) into the working buffer (`0xff2070`).
  - `vfo_copy_record_a_to_b` (`0x003ac4`) and `vfo_copy_record_b_to_a` (`0x003ad2`) copy exactly 90 bytes directly between `0xff20ca` and `0xff2124`.
- **`vfo_copy_a_to_b` (`0x007100`) vs. `vfo_copy_b_to_a` (`0x0071b4`) asymmetries:**
  - Any guard exit (or scan-stop) in `vfo_copy_a_to_b` sets `key_event_flags` (`0xff200f`) bit 0 = 1 (suppressing subsequent release/hold actions); `vfo_copy_b_to_a` leaves `0xff200f` untouched.
  - `vfo_copy_a_to_b_commit` (`0x00714e`) calls `vfo_load_a` + `vfo_flush_to_fram` before loading VFO-A and updating VFO-B; `vfo_copy_b_to_a_commit` (`0x0071fa`) loads VFO-B and writes straight to VFO-A without a preliminary flush.
  - Both commit paths end with `vfo_refresh_after_copy_*` (mirror-imaged on `split` × `vfo_is_plain_vfo_mode`), `tuner_sync` (`0x008816`), `vfo_mark_dirty` (`0x003b7e`), and `beep_key_click` (`0x01e7f4`).
- **`vfo_select_band` (`0x00b004`) & band-stack cycling (`0x00b194`):**
  - Before changing bands, `vfo_select_band` exits active QMB-MT / QMB / MT / HOME / PMS-MT / MEM modes (`0xff8cd0` bits `1..6` in priority order; MT and MEM return early without changing bands if `get_active_memory_channel` `0x006e5a` returns carry = 0).
  - Selecting a **different** band updates the active nibble of `vfo_band_indices` (`0xff8cda`: low nibble for VFO-A, high nibble for VFO-B) and saves via `fram_save_setting_15a` (`0x0026b2`).
  - Selecting the **same** band invokes `0x00b194` to cycle that band's 2-bit stack slot (`0→1→2→0`, `3→0`) inside `0xff8cdc`–`0xff8cdf` (VFO-A) or `0xff8ce0`–`0xff8ce3` (VFO-B) and saves via `0x0026be`/`0x0026ca`/`0x0026d6`/`0x0026e2` — even though `vfo_calc_band_fram_addr` (`0x002e40`, [`vfo-swap.md`](vfo-swap.md)) always resolves FRAM bank 0.
  - All completed band-select paths finish with `vfo_apply_and_refresh` (`0x003b8c`) → `vfo_mark_fram_dirty` (`0x003988`), making `0x00b004` / `0x00b18a` the clean hook surface for per-band or per-VFO profile patches.

## Verification

- **Host C model:** [`c/vfo_band_copy.h`](../../c/vfo_band_copy.h), [`c/vfo_band_copy.c`](../../c/vfo_band_copy.c), [`tests/vfo_band_copy_test.c`](../../tests/vfo_band_copy_test.c) (`mise run test-c`).
- **H8SX differential suite:** [`tests/h8/vfo_band_copy/README.md`](../../tests/h8/vfo_band_copy/README.md), [`tools/h8-sim/vfo-band-copy.ts`](../../tools/h8-sim/vfo-band-copy.ts) — **176** vectors matched bit-for-bit against stock `AH065_M_V0110.bin` in `h8sx_elf_run`.
- **Offline CI coverage:** [`tests/vfo-band-copy-sim.test.ts`](../../tests/vfo-band-copy-sim.test.ts) (`mise run check`).
- **Hardware status:** `bench = 0` (simulated only).
