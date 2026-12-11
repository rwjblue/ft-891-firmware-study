# MAIN `01-10` VFO A/B swap & FRAM persistence simulation (`vfo_swap/`)

Differentially tests [`c/vfo_swap.c`](../../../c/vfo_swap.c) against **974 bytes** of real stock **MAIN `01-10`** machine code executed in GNU H8 simulator (`h8300-elf-run --h8300sx`).

## What is executed (real stock H8SX bytes)

Five contiguous stock slices linked at their original MAIN flash addresses by [`stock.x`](stock.x) and [`stock.s`](stock.s):

- `0x002992`–`0x002a41` (**176 B**): `vfo_flush_mode_and_freq_a` (`0x002992`), `vfo_flush_mode_and_freq_b` (`0x0029a4`), and `vfo_save_mode_and_freq_to_fram` (`0x0029b4`)
- `0x002b72`–`0x002d1b` (**426 B**): `vfo_save_active_to_fram` (`0x002b72`) and `vfo_flush_to_fram` (`0x002c2c`) including their shared MT-save tail (`0x002cf2`)
- `0x002e40`–`0x002edf` (**160 B**): `vfo_calc_band_fram_addr`
- `0x003ae0`–`0x003aff` (**32 B**): `vfo_swap_records_raw`
- `0x007046`–`0x0070f9` (**180 B**): `vfo_swap_a_b`

## What permutations are tested (363 differential vectors)

Built by [`ft891study/vfoswapsim.py`](../../../ft891study/vfoswapsim.py) and driven by [`runner.s`](runner.s):

1. **`vfo_calc_band_fram_addr` (32 vectors):** all 16 band nibble values `0..15` for both VFO-A and VFO-B with non-zero band-stack bytes (`0x5a` / `0xa5`) preloaded into `0xff8cdc`–`0xff8ce3`, proving bank-0 invariance (`0x089e + band * 0x5a` for VFO-A, `0x1654 + band * 0x5a` for VFO-B).
2. **`vfo_swap_records_raw` (4 vectors):** four distinct seed pairs verifying every byte of the 90-byte (`0x5a`) in-place swap between `vfo_a_record` (`0xff20ca`) and `vfo_b_record` (`0xff2124`).
3. **`vfo_save_active_to_fram` (80 vectors):** VFO-A/B × `vfo_home_and_mt_flags` (`0x00`/`0x20`/`0x80`/`0xc0`) × all `vfo_memory_mode_flags` bits × `vfo_resolve_band_index` carry (`0`/`1`), verifying exact `fram_write_byte` address + byte output and MT full-save fallback.
4. **`vfo_flush_to_fram` + `vfo_flush_mode_and_freq_{a,b}` + `vfo_save_mode_and_freq_to_fram` (216 vectors):** VFO-A/B × split flag × `dial_motion_flags` dirty bit masks (`0x00`, `0x10`, `0x20`, `0x40`, `0x80`, `0xf0`) × `vfo_home_and_mt_flags` bit 5 × all `vfo_memory_mode_flags` bits.
5. **`vfo_swap_a_b` (31 vectors):** every early-exit guard (`band_step_ready`, ATAS/TX, CW edit, list screen, quick-dial rounding, temp/TX, scan-stop) plus full two-sided A/B swaps across split (`0`/`1`), dirty-flag (`0x00`/`0x10`/`0x20`/`0x40`/`0x80`/`0xf0`), and MT-mode combinations (with `vfo_load_{rx,opposite,a,b}` modeling `vfo_synth_flags` bit-3 selection changes; up to 21 ordered callee invocations, zero truncation).

Each vector checks return value `r4`, `fram_write_byte` address & data byte, mutated RAM flags (`dial_motion_flags`, `vfo_synth_flags`, `vfo_home_and_mt_flags`), full 90-byte VFO A/B swap verification, callee-saved register/stack balance (`ER5`–`ER7`), and the full ordered callee trace (up to 24 entries).

## What is proven vs. stubbed

- **Proven (`cpu`):** exact control flow, guard order, dirty-bit clearing masks, FRAM base-address arithmetic, 90-byte in-place swap, and ordered callee sequence across all 8 routines (`974 B`).
- **Stubbed (`stock-binary`):** 27 external callees (band/QMB/memory loaders, synthesis refresh, tuner sync, scan stop, and `fram_write_byte` — the SPI FRAM driver itself is proven separately in [`../fram_io/`](../fram_io/README.md)).
- **Not proven (`bench = 0`):** physical FRAM timing, synthesis/RF settle behavior, or live stacked-patch coexistence.

## How to run

```bash
# Full H8SX differential comparison against decoded stock MAIN 01-10:
mise -E h8 -E sim run test-vfo-swap -- --main /path/to/AH065_M_V0110.bin

# Offline host C + Python harness checks (no firmware required):
mise run test-c
mise run test-python
```
