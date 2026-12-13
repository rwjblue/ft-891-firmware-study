# Cross-board MAIN `01-10` → PANEL `01-01` command `0x20` operating-frame contract (`panel_frame20`)

This study documents and differentially verifies the cross-board wire contract for command `0x20` (the main operating screen) across **212 bytes** of stock **MAIN `01-10`** (`panel_tx_send_operating` `0x02226c`, `panel_tx_checksum_sum` `0x0222ee`, `memcmp_and_copy_short` `0x02a806`) and **1,246 bytes** of stock **PANEL `01-01`** (`draw_operating_screen` `0x002496`, `memcpy_bytes` `0x007e3a`, `link_rx_dispatch` `0x008e30`–`0x0092b3`).

## Verified cross-board wire invariants (`cpu`)

- **Exact 184-byte (`0xb8`) wire format:** `[opcode=0x20 (1 B)][payload (182 B)][sum8 (1 B)]`, where `sum8` is the 8-bit modular sum of the first 183 bytes (`0xff2a24`–`0xff2ada` on MAIN), stored at `0xff2adb` before arming SCI5 `SCR` bit 7 (`TIE`) with length `184` (`0xff2486`) and `3` TX retries (`0xff248a`).
- **End-to-end RAM address mapping:**

  | Payload offset | MAIN staging (`0xff2494 + off`) | MAIN TX shadow (`0xff2a25 + off`) | PANEL RX copy (`0xff2346 + off`) | PANEL op buffer (`0xff295b + off`) | Stock / patch use |
  | --- | --- | --- | --- | --- | --- |
  | `0`–`167` | `0xff2494`–`0xff253b` | `0xff2a25`–`0xff2acc` | `0xff2346`–`0xff23ed` | `0xff295b`–`0xff2a02` | Stock operating screen fields (incl. `off=19` → `0xff296e` bit 0) |
  | `168`–`169` | `0xff253c`–`0xff253d` | `0xff2acd`–`0xff2ace` | `0xff23ee`–`0xff23ef` | `0xff2a03`–`0xff2a04` | Unused stock zero-padding (safe for `dual-tx-meter`) |
  | `170`–`179` | `0xff253e`–`0xff2547` | `0xff2acf`–`0xff2ad8` | `0xff23f0`–`0xff23f9` | `0xff2a05`–`0xff2a0e` | Unused stock zero-padding |
  | `180`–`181` | `0xff2548`–`0xff2549` | `0xff2ad9`–`0xff2ada` | `0xff23fa`–`0xff23fb` | `0xff2a0f`–`0xff2a10` | Unused stock zero-padding (used by `voltmeter`) |

- **Automatic change-suppression bypass:** because `memcmp_and_copy_short` (`0x02a806`) compares all **183 bytes (`0xb7`)** of `0xff2493`–`0xff2549` against `0xff2a24`–`0xff2ada`, writing a changed byte into any padding slot (`168..169` or `180..181`) during `panel_build_operating_payload` automatically breaks change suppression, copies into the TX shadow, recomputes `sum8`, and transmits a fresh frame without requiring `panel_tx_trigger_flags` (`0xff2030`) bit 0.
- **PANEL 400-byte circular ring wrap (`0xff200a`–`0xff2199`):** `link_rx_dispatch` pops `[len_hi, len_lo]` (`183 = 0x00b7`) followed by the 183-byte frame with exact wrap at `0xff219a → 0xff200a`, calls `link_send_ack_nak_if_idle`, copies 182 payload bytes via `memcpy_bytes` (`0x007e3a`) into `0xff295b..0xff2a10`, and invokes `draw_operating_screen` (`0x002496`) whenever `splash_hold` (`0xff2d5c` bit 0) and `startup_timer` (`0xff2d1e`) are both zero.
- **`draw_operating_screen` (`0x002496`) hook ordering:** executes `draw_meter_area` (`0x004ee2`) → `draw_sub_display_area` (`0x004e18`, `dual-tx-meter` hook `0x0024c6`) → `0x0024e4` → `0x0027b0` → `draw_screen_overlays` (`0x0034c6`) → `lcd_flush` (`0x005a72`, `voltmeter` hook `0x0024d6`), guaranteeing `HI-SWR`/`WAIT`/toast overlays always render on top of Page 4 sub-display patches and `voltmeter` always flushes last.

## Verification

- **Host C model:** [`c/panel_frame20.h`](../../c/panel_frame20.h), [`c/panel_frame20.c`](../../c/panel_frame20.c), [`tests/panel_frame20_test.c`](../../tests/panel_frame20_test.c) (`mise run test-c`).
- **H8SX differential suite:** [`tests/h8/panel_frame20/README.md`](../../tests/h8/panel_frame20/README.md), [`ft891study/panelframe20sim.py`](../../ft891study/panelframe20sim.py) — **96 MAIN + 48 PANEL = 144** vectors matched bit-for-bit against stock `AH065_M_V0110.bin` and `AH065_P_V0101.bin` in `h8sx_elf_run`.
- **Offline CI coverage:** [`tests/test_panel_frame20_sim.py`](../../tests/test_panel_frame20_sim.py) (`mise run check`).
- **[Patched radio](../bench-2026-12-12.md):** The voltage and dual TX meter displays worked. No wire capture identifies individual payload fields. The model above was tested in simulation.
