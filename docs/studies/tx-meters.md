# Cross-board TX/RX meter pipeline model (`tx_meters`)

This study documents and differentially verifies both ends of the FT-891's operating-screen meter pipeline: **MAIN `01-10`** meter task & TX meter selection (`0x02b37e`–`0x02b4e9`, 394 B with `inline_switch_dispatch`) and **PANEL `01-01`** 160×48 LCD scale/bar/peak rendering & decay timers (`0x004ee2`–`0x005061` and `0x007f28`–`0x008131`, 906 B).

## Verified cross-board contracts (`cpu`)

### MAIN `01-10` selection & transport boundary
- **Tick & hardware TX gating (`meter_update_task` `0x02b37e`):** runs only when `dial_motion_flags` (`0xff200d`) bit 0 is set; unconditionally refreshes VDD and ID, refreshes ALC when `io_phdr` (`0xfffba4`) bit 2 is high, clears `swr_display_flags` (`0xff2013`) bits `4..3`, and writes a single display bar byte into `panel_meter_value` (`0xff2444`).
- **TX meter selection & SWR override (`meter_select_tx_display` `0x02b458`):** returns `(bar = r0l, cat = r1l)` for `tx_meter_select & 0x0f` (`0=PO`, `1=ALC`, `2=SWR`, `3=COMP`, `4=ID`, `5=VDD`), forced to **SWR** whenever `atas_active_and_tx_flags` (`0xff2054`) bit 5 or `wait_tuner_flags` (`0xff2027`) bit 7 is set.
- **Implication for dual TX meters:** stock MAIN already maintains PO (`0xff2402`), ALC (`0xff2447`), SWR (`0xff2448`), VDD (`0xff2449`), and ID (`0xff244a`) simultaneously in RAM on every TX tick, but compresses them to a single `panel_meter_value` byte (`0xff2444`) in the operating-screen frame sent to PANEL.

### PANEL `01-01` LCD geometry & animation
- **Exact framebuffer geometry:** `draw_meter_and_scale` (`0x004ee2`) blits 118 scale words left-shifted 4 bits across page 2 (`0xff264b`–`0xff26c0`, ORed) and page 3 (`0xff26eb`–`0xff2760`, overwritten), then renders the 98-column active bar (`0xff26ff`–`0xff2760`, 20 columns inside the scale start) using mask `0x7c` (5 pixels tall).
- **Exact scaling & SWR floor:** raw `0..255` (`op_meter_value` `0xff2968`) maps to `0..98` columns via `round(val * 98 / 256)` (`(val * 0x62 + 0x80) >> 8`, derived in stock by `divxu.w #0xff, #0x6200` → `98`). When `(op_meter_mode & 7) == 2` (SWR) and `cols == 0`, PANEL forces a 1-column minimum bar.
- **Damping & peak hold:** upward jumps are immediate (`meter_decay_timer = 0`); downward steps decrement `meter_current_cols` by 1 every 2 base ticks (`tick_meter_decay` `0x007f28`). Peak hold decodes `op_meter_mode` bits `7..6` (`0→0`, `1→1`, `2→2`, `3→4` × 50 slow ticks), draws a 2-column `0x7c` marker at `pk-1` and `pk-2`, and resets whenever TX/RX mode or scale changes.

## Verification

- **Host C model:** [`c/tx_meters.h`](../../c/tx_meters.h), [`c/tx_meters.c`](../../c/tx_meters.c), [`tests/tx_meters_test.c`](../../tests/tx_meters_test.c) (`mise run test-c`).
- **H8SX differential suite:** [`tests/h8/tx_meters/README.md`](../../tests/h8/tx_meters/README.md), [`ft891study/txmeterssim.py`](../../ft891study/txmeterssim.py) — **110** MAIN + **310** PANEL (**420** total) differential vectors matched bit-for-bit against stock `AH065_M_V0110.bin` and `AH065_P_V0101.bin` in `h8sx_elf_run`.
- **Offline CI coverage:** [`tests/test_tx_meters_sim.py`](../../tests/test_tx_meters_sim.py) (`mise run check`).
- **[Patched radio](../bench-2026-12-12.md):** The operator configured and saw both TX meters working. That checks the display, not sensor calibration, RF output or every meter pairing. The model above was tested in simulation.
