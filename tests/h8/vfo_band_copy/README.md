# MAIN `01-10` VFO record loaders, A/B copy & band selection simulation (`vfo_band_copy/`)

Differentially tests [`c/vfo_band_copy.c`](../../../c/vfo_band_copy.c) against **964 bytes** of real stock **MAIN `01-10`** machine code executed in GNU H8 simulator (`h8300-elf-run --h8300sx`).

## What is executed (real stock H8SX bytes)

Three contiguous stock slices linked at their original MAIN flash addresses by [`stock.x`](stock.x) and [`stock.s`](stock.s):

- `0x003a52`–`0x003adf` (**142 B**): `vfo_load_rx`, `vfo_load_opposite`, `vfo_load_a`, `vfo_load_b`, `vfo_copy_record_a_to_b`, `vfo_copy_record_b_to_a`
- `0x007100`–`0x007257` (**344 B**): `vfo_copy_a_to_b`, `vfo_copy_a_to_b_commit`, `vfo_refresh_after_copy_a_to_b`, `vfo_copy_b_to_a`, `vfo_copy_b_to_a_commit`, `vfo_refresh_after_copy_b_to_a`
- `0x00b004`–`0x00b1e1` (**478 B**): `vfo_select_band` and its 2-bit band-stack cycler (`0x00b194`)

## What permutations are tested (176 differential vectors)

1. **VFO loaders & raw 90-byte copiers (12 vectors):** `vfo_load_rx` / `vfo_load_opposite` across split `0`/`1`, `vfo_load_a`, `vfo_load_b`, `vfo_copy_record_a_to_b`, and `vfo_copy_record_b_to_a`, verifying every byte of the 90-byte copy (`0xff2070`, `0xff20ca`, `0xff2124`) and `vfo_synth_flags` bit 3.
2. **`vfo_copy_a_to_b` & `vfo_copy_b_to_a` (18 vectors):** all 5 early-exit guards (`quick_dial_rounding`, `vfo_temp_and_tx`, `band_step_ready`, ATAS/TX, scan-stop) plus all 4 `(split, vfo_is_plain_vfo_mode)` refresh branches.
3. **`vfo_select_band` memory-mode exits (16 vectors):** all 8 `vfo_memory_mode_flags` combinations × `get_active_memory_channel` carry (`0`/`1`).
4. **`vfo_select_band` cross-band switches (26 vectors):** all 13 bands (`0..12`) for both VFO-A and VFO-B.
5. **`vfo_select_band` same-band stack cycling (104 vectors):** all 13 bands × VFO-A/B × all four 2-bit slot values (`0, 1, 2, 3`), verifying `0→1→2→0` (`3→0`) wrap across `0xff8cdc`–`0xff8ce3` and the matching FRAM save helper (`0x0026be`/`0x0026ca`/`0x0026d6`/`0x0026e2`).

## What is proven vs. stubbed

- **Proven (`cpu`):** all 14 routines (`964 B`): exact 90-byte record loading/copying, A→B vs. B→A guard & `key_event_flags` bit-0 asymmetry, split-aware refresh, memory-mode exit precedence, band-nibble updates, and 2-bit band-stack cycling.
- **Stubbed (`stock-binary`):** 26 external callees (FRAM setting writers, `vfo_flush_to_fram` verified in [`../vfo_swap/`](../vfo_swap/README.md), synthesis/filter refresh, beeps, scan stop). `vfo_load_scan_target` (`0x003a6a`) inside `0x003a52`–`0x003adf` is not exercised and stays `stock-binary`.
- **Not proven (`bench = 0`):** physical RF band relay/VCO settling or live stacked-patch behavior on hardware.

## How to run

```bash
# Full H8SX differential comparison against decoded stock MAIN 01-10:
mise -E h8 -E sim run test-vfo-band-copy -- --main /path/to/AH065_M_V0110.bin

# Offline host C + Python harness checks (no firmware required):
mise run test-c
mise run test-python
```
