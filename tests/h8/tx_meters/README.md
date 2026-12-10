# `tx_meters` cross-board H8SX CPU simulation (MAIN `01-10` + PANEL `01-01`)

Differentially verifies the original C99 cross-board meter model ([`c/tx_meters.c`](../../../c/tx_meters.c)) against **394 bytes of real stock MAIN `01-10`** and **906 bytes of real stock PANEL `01-01`** executed in GNU H8 simulator (`h8300-elf-run`).

## Stock slices executed

### MAIN `01-10` (`main_stock.x`, 394 B)

| Symbol(s) | Address | Size | Role |
| --- | --- | --- | --- |
| `meter_update_task`, `meter_select_alignment_display`, `meter_select_tx_display`, `meter_get_po_bar`, `meter_get_id_cat` | `0x02b37e`–`0x02b4e9` | 364 B | 10-tick meter updater, TX/RX/alignment gating, ATAS/tuner SWR override, 6-way TX meter selector |
| `inline_switch_dispatch` | `0x02a6aa`–`0x02a6c7` | 30 B | Inline jump-table dispatcher |

### PANEL `01-01` (`panel_stock.x`, 906 B)

| Symbol(s) | Address | Size | Role |
| --- | --- | --- | --- |
| `draw_meter_and_scale`, `draw_meter_bar_and_peak` | `0x004ee2`–`0x005061` | 384 B | 118-column 4-bit-shifted scale blit (pages 2–3), `(val * 98 + 0x80) >> 8` column scaling, damped bar (`0x7c`), SWR 1-column floor, 2-column peak marker |
| `tick_meter_decay`, `meter_peak_hold_update`, `tick_meter_peak_hold`, `meter_peak_timer_reload`, `meter_state_reset`, `meter_peak_reset` | `0x007f28`–`0x008131` | 522 B | Downward 2-tick damping, peak-hold duration decoding (`0/1/2/3→4`), 50-subtick countdown, peak clear + redraw + LCD flush |

## What this simulation tests (**420** permutations total)

- **MAIN `01-10` (110 vectors):** all 16 `tx_meter_select` nibble values × 4 ATAS/tuner SWR override combinations, all alignment selectors `0..7` in RX/TX, and `meter_update_task` across tick-gate, hardware TX key (`io_phdr` bit 2), `tx_rx_get_state()`, RX S-meter, alignment, and all TX meter modes.
- **PANEL `01-01` (310 vectors):**
  - **All 256 raw meter values (`0..255`)** verified pixel-for-pixel across both 118-byte LCD framebuffer pages (`0xff264b..0xff26c0` and `0xff26eb..0xff2760`).
  - Scale/TX-mode transitions, SWR 1-column floor, peak-hold duration changes (`0`, `1`, `2`, `4`), first-time init, damped downward decay ticks, peak-hold subtimer/timer expiry + overlay/flush calls, and state/peak resets.

## Stubbed boundary (NOT proven here)

- **MAIN external scalers (10 stubs):** `meter_update_vdd`, `meter_update_id`, `meter_update_alc`, `meter_update_rx_smeter`, `tx_rx_get_state`, `meter_update_swr`, `meter_calc_alc_scaled`, `meter_calc_comp`, `meter_calc_comp_display`, and `meter_calc_id_scaled`.
- **PANEL artwork & overlays (4 stubs + synthetic scale tables):** `load_sprite_descriptor`, `blit_sprite_7px`, `draw_screen_overlays`, `lcd_flush`, and deterministic synthetic 118-word scale patterns at `0x001cf8`/`0x001d10` (no Yaesu bitmap artwork is embedded in public code).
- **Hardware (`bench = 0`):** real ADC sampling curves, MAIN↔PANEL serial meter latency, LCD contrast/flicker, and dual-TX-meter custom layouts on an FT-891 are not proven here.

## How to run

```bash
# Offline host C behavioral tests (no Yaesu firmware required)
mise run test-c

# Differential H8SX simulation against stock MAIN 01-10 and PANEL 01-01
mise -E h8 -E sim run test-tx-meters -- \
  --main /path/to/AH065_M_V0110.bin \
  --panel /path/to/AH065_P_V0101.bin
```
