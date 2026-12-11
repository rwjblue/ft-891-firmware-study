# Cross-board MAIN `01-10` → PANEL `01-01` command `0x20` operating-frame simulation (`panel_frame20/`)

Differentially tests [`c/panel_frame20.c`](../../../c/panel_frame20.c) against **212 bytes** of stock **MAIN `01-10`** and **1,246 bytes** of stock **PANEL `01-01`** machine code executed in GNU H8 simulator (`h8300-elf-run --h8300sx`).

## What is executed (real stock H8SX bytes)

- **MAIN `01-10` ([`main_stock.x`](main_stock.x) / [`main_runner.s`](main_runner.s), 212 B):**
  - `0x02226c`–`0x022301` (**150 B**): `panel_tx_send_operating` and `panel_tx_checksum_sum` (`0x0222ee`)
  - `0x02a806`–`0x02a843` (**62 B**): `memcmp_and_copy_short`
- **PANEL `01-01` ([`panel_stock.x`](panel_stock.x) / [`panel_runner.s`](panel_runner.s), 1,246 B):**
  - `0x002496`–`0x0024e3` (**78 B**): `draw_operating_screen`
  - `0x007e3a`–`0x007e45` (**12 B**): `memcpy_bytes`
  - `0x008e30`–`0x0092b3` (**1,156 B**): `link_rx_dispatch` (ring-buffer pop, wrap-around, ACK/NAK trigger, `0x20` payload copy, startup/splash guards)

In addition, [`panelframe20sim.py`](../../../ft891study/panelframe20sim.py) verifies all 11 entries of stock PANEL `rx_cmd_ids` (`0x008b7a`) and `rx_cmd_lengths` (`0x008b86`) directly against the decoded PANEL binary (`0x20 → 182 B`).

## What permutations are tested (96 MAIN + 48 PANEL = 144 differential vectors)

1. **MAIN `0x20` TX framing & diff suppression (96 vectors):**
   - Pace timer (`0xff2404`) × force-pace bit (`0xff2011` bit 7) × force-send trigger (`0xff2030` bit 0) × identical vs. modified payload (16 vectors).
   - Single-byte diffs across key offsets (`0, 1, 19, 40, 100, 167, 168, 169, 180, 181`) × 8 seed/aux sets (80 vectors), proving that mutating unused stock padding bytes at offsets `168..169` (`0xff253c..0xff253d`, `dual-tx-meter`) or `180..181` (`0xff2548..0xff2549`, `voltmeter`) automatically breaks `memcmp_and_copy_short` suppression, copies into the TX shadow (`0xff2a24`), updates the 8-bit modular checksum (`0xff2adb`), sets TX length `184` and retry count `3`, and arms SCI5 `TIE`.
2. **PANEL `0x20` RX ring-wrap & `draw_operating_screen` (48 vectors):**
   - Empty ring, `splash_hold` (`0xff2d5c` bit 0), and non-zero `startup_timer` (`0xff2d1e`) guards (6 vectors).
   - Full `0x20` pop & render across 7 ring start offsets (`0, 1, 100, 215, 217, 398, 399` — wrapping both length header and payload bytes across the 400-byte ring boundary `0xff219a → 0xff200a`) × `payload[19]` bit 0 × 3 seed/aux sets (42 vectors), verifying all 182 payload bytes arrive intact at `0xff295b..0xff2a10` (specifically `168..169` at `0xff2a03..0xff2a04` and `180..181` at `0xff2a0f..0xff2a10`) and checking the exact 14-call `link_rx_dispatch` + `draw_operating_screen` sequence.

## What is proven vs. stubbed

- **Proven (`cpu`):** exact 184-byte wire framing, modular sum checksum, change suppression, circular 400-byte RX ring wrap, byte-for-byte MAIN→PANEL RAM offset mapping, and `draw_operating_screen` hook ordering (`0x004e18` sub-display before `0x0034c6` overlays before `0x005a72` flush).
- **Stubbed (`stock-binary`):** MAIN `panel_stage_operating_frame` (`0x0225a2`); PANEL `link_send_ack_nak_if_idle` (`0x009346`) and the 13 display sub-renderers called from `draw_operating_screen` (of which `draw_meter_area` `0x004ee2` is proven separately in [`../tx_meters/`](../tx_meters/README.md)). Non-`0x20` commands in `link_rx_dispatch` remain `stock-binary`.
- **Not proven (`bench = 0`):** physical SCI5↔SCI4 UART framing/baud timing or live ACK/retry behavior on hardware.

## How to run

```bash
# Full cross-board H8SX differential comparison:
mise -E h8 -E sim run test-panel-frame20 \
  -- --main /path/to/AH065_M_V0110.bin --panel /path/to/AH065_P_V0101.bin

# Offline host C + Python harness checks (no firmware required):
mise run test-c
mise run test-python
```
