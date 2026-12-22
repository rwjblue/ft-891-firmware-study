# PANEL 01-01 firmware

This page documents stock **PANEL 01-01** (`AH065_P_V0101.SFL`, decoded SHA-256 `c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef`, 393,216 bytes, of which 50,743 bytes precede the erased tail at `0xc637`). Every address, table size, register value, and protocol rule below comes from inspecting the verified decoded image and its private decompilation export (`stock-binary`), combined with the CPU-verified display results in [PANEL 01-01 startup display](studies/panel-splash.md).

PANEL runs on a [Renesas H8SX/1653R MCU](hardware.md#which-chip-runs-each-program). Most I/O registers match the [H8SX/1653 Group Hardware Manual](firmware-map.md#chip-registers-and-vectors); the firmware also accesses board I/O addresses at `0xfffb00`–`0xfffb26` and `0xfffba2`/`0xfffba3`/`0xfffba6` that lie outside the H8SX/1653 Rev. 1.00 manual's table and therefore remain unnamed in the register table.

## Startup sequence, task loop and interrupts

### Vector table and interrupts

The 256-slot vector table at `0x0` points every unused vector to `vector_default` (`0x1000`), which immediately jumps to `vector_reset` (`0x10f6`). Reset plus six dedicated interrupt handlers are installed:

| Vector | Slot | Entry | Role |
| --- | ---: | --- | --- |
| Reset | 0 | `0x10f6` (`vector_reset`) | Cold boot, peripheral/RAM/link/LCD initialization, startup splash, ready packet, then jumps to the main loop (`0x7c72`). |
| IRQ0 | 64 | `0x1004` (`vector_irq0`) | Power-loss / power-off monitor on Port 1 bit 0 (`io_port1`). Reads bit 0 three times; if any read is high it clears `io_isr` bit 0 and returns. If all three reads are low it enters low-power halt at `0x1028`: disables WDT, zeroes all three PWM timers and DAC0 (`io_dadr0`), clears LEDs on `0xfffba6` bits 5–7, sends LCD display-off (`0xae`), pulses LCD reset (`io_p2dr` bit 7), sets all module-stop registers (`io_mstpcra`/`b`/`c`) to `0xffff`, and loops in `sleep`. |
| WOVI | 81 | `0x10ec` (`vector_wovi`) | Watchdog overflow recovery. Stops the watchdog (`0xa500` to `io_wdt_tcnt_tcsr_write`) and falls directly into `vector_reset` (`0x10f6`). |
| TGI3A | 101 | `0x82b0` (`vector_tgi3a`) | Base system tick from TPU channel 3 (`io_tgra_3 = 0x56b7`, `io_tpu_tcr_3 = 0x20`, clear on TGRA match). Increments `tick_isr_counter` (`0xff2d1c`) every interrupt and decrements `input_scan_divider` (`0xff2000`, reloaded to `10`). Every 10th interrupt, once `panel_boot_flags` (`0xff2d57`) bit 0 is set, it calls `scan_key_ports` (`0x7a7c`) and `encoders_poll` (`0x7c18`), then clears `io_tsr_3` bit 0. |
| ERI4 | 160 | `0x8d30` (`vector_eri4`) | SCI4 receive error handler. Clears overrun/framing/parity error flags (`io_ssr_4` bits 5–3) and discards any pending `io_rdr_4` byte if RDRF (bit 6) is set. |
| RXI4 | 161 | `0x89da` (`vector_rxi4`) | SCI4 receive-data-full handler. Runs the 4-state serial frame parser (`rx_frame_state` at `0xff24ee`), handles single-byte control frames (`0x06`, `0x15`, `0x5a 0x5a`, `0x55`) and immediate LED command `0x31`, validates the 8-bit sum checksum, and enqueues complete messages into the 400-byte RX ring buffer (`0xff200a`–`0xff2199`). |
| TXI4 | 162 | `0x8d68` (`vector_txi4`) | SCI4 transmit-data-empty handler. Streams bytes from `tx_frame_buffer` (`0xff219a`) up to `tx_frame_length` (`0xff21ae`). After the final byte it disables TIE (`io_scr_4` bit 7), clears TX-busy (`link_status_flags` bit 3), arms ACK wait and pacing timers depending on packet type (`0xf0`, `0xe0`, or `0xe1`), and returns. |

### Startup sequence (`vector_reset`, `0x10f6`)

1. Sets the stack pointer to `0xffc000`, masks interrupts (`CCR = 0x80`, `EXR = 0x7f`), sets `VBR = 0` and `SBR = 0xffffff00`, and writes system control registers (`io_syscr = 0xd103`, `io_intcr = 0x20`, `io_sckcr = 0x10`, `io_sbycr = 0xc8`).
2. Calls `panel_hardware_init` (`0x1212`), which applies the 317 three-byte `(addr_hi, addr_lo, value)` entries at `0x12b0`–`0x1666` across `0xff0000`–`0xffffff`, configures TPU3 (`io_tgra_3 = 0x56b7`, `io_tier_3 = 1`, `io_tpu_tcr_3 = 0x20`), starts TPU channels (`io_tstr = 0x0e`, `0xfffb00 = 2`), clears `io_isr`, and arms the watchdog (`io_wdt_tcnt_tcsr_write = 0xa526`, `io_wdt_rstcsr_write = 0x5a40`).
3. Calls `panel_ram_clear` (`0x1668`) to zero 40,926 bytes of RAM (`0xff2002`–`0xffbfdf`), then `link_sci4_init` (`0x8960`) to initialize the RX ring pointers and SCI4 UART (`io_smr_4 = 0x08`, `io_brr_4 = 5`, `io_scr_4 = 0x70`, `io_scmr_4 = 0xf2`).
4. Checks `io_isr` bit 0 and `io_port1` bit 0; if power-off is already asserted it jumps directly into the `vector_irq0` sleep sequence at `0x1028`. Otherwise it clears `io_isr` bit 0 and enables IRQ0 (`io_ier` bit 0).
5. Seeds `input_scan_divider` (`0xff2000`) to `1`, snapshots initial rotary encoder counters (`encoders_init` at `0x7bb4`), lowers `EXR` to `0x78` to enable interrupts, takes the initial ADC sample (`adc_init_sample` at `0x8222`), arms the 5-tick LCD startup delay (`lcd_init_arm_delay` at `0x59ea`), sets default contrast and PWM nibbles (`0x88` in `op_contrast_and_pwm3` at `0xff295f` and `op_pwm_tmr0_tmr1` at `0xff2960`), and clears the three LED outputs (`0xfffba6` bits 5–7).
6. Polls `ready_tick` (`0x7e46`) until `lcd_hardware_init` (`0x59f4`) runs after 5 base ticks and sets `panel_boot_flags` bit 5.
7. Calls `startup_logo_draw` (`0x219c`) and `lcd_flush` (`0x5a72`), then holds the logo for 35 slow ticks (`startup_splash_ticks` at `0xff2d69` initialized to `0x23`, decremented on `scheduler_tick_flags` bit 7).
8. Sets `panel_boot_flags` bit 0 to activate key/encoder scanning inside `vector_tgi3a`, polls `ready_tick` until `scan_key_ports` sets bit 6 (initial key state settled or 10 scans elapsed), sets bit 7 (boot complete), transmits the `0xf0` ready/version frame via `display_service_entry` (`0x95e8`), and jumps to the main loop (`main_loop_fixture_prefix` at `0x7c72`).

### Main loop and scheduler ticks

The main loop at `0x7c72` repeats three tasks indefinitely:

1. **`ready_tick` (`0x7e46`):** Services the watchdog (`splash_watchdog_service` at `0x83c6`), updates timebase flags via `scheduler_update_ticks` (`0x8310`), polls ADC channel `AN0` every 2 base ticks (`adc_poll_tick` at `0x8236`), and advances the LCD init delay (`tick_lcd_init_delay` at `0x8200`). Once boot is complete (`panel_boot_flags` bit 7), it also runs `tick_meter_decay` (`0x7f28`) every base tick, and on every 10-base-tick slow pulse (`scheduler_tick_flags` bit 7) runs six animation/timeout tasks:
   - `tick_startup_hold` (`0x7e8c`): counts down `startup_hold_countdown` (`0xff2d1e`); on expiry switches to `draw_scope_screen` (`0x4224`) if `op_screen_mode_flags` bit 7 is set, otherwise `draw_operating_screen` (`0x2496`).
   - `tick_meter_peak_hold` (`0x8078`): decrements peak-hold countdown (`0xff2d47`/`0xff2d48`, 50 slow ticks per outer unit) and erases the peak bar on expiry.
   - `tick_dsp_write_blink` (`0x7ec8`): toggles `DSP WRITE MODE` visible (70 slow ticks) / blank (30 slow ticks) when `indicator_flags` bit 0 is set.
   - `tick_startup_indicator_blink` (`0x7ef8`): toggles the startup indicator visible (70 slow ticks) / blank (30 slow ticks) when `indicator_flags` bit 4 is set.
   - `tick_softkey_blink` (`0x8132`): toggles blinking operating, scope, or fourth softkey boxes (45 slow ticks on / 25 slow ticks off) controlled by `softkey_blink_flags` (`0xff2d5b` bits 0, 4, 6).
   - `tick_edit_cursor_blink` (`0x81c8`): toggles the text-edit underline cursor (45 slow ticks on / 25 slow ticks off) controlled by `softkey_blink_flags` bits 2–3.
2. **`display_transport_entry` (`0x8e22`):** Services the watchdog, pops and renders at most one queued MAIN frame via `link_rx_dispatch` (`0x8e30`), and advances the RX inter-byte timeout via `link_rx_timeout_tick` (`0x9300`).
3. **`key_input_entry` (`0x932e`):** Services the watchdog; when TX is not busy (`link_status_flags` bit 3 clear), runs `link_tx_service` (`0x936a`) and `link_tx_ack_timeout_tick` (`0x96d4`).

`scheduler_update_ticks` (`0x8310`) computes the delta `tick_elapsed_delta` (`0xff2d1d`) from `tick_isr_counter` (`0xff2d1c`) and sets `scheduler_tick_flags` (`0xff2d56`) bit 4 on every 1 base tick, bit 5 every 2 ticks, bit 6 every 5 ticks, and bit 7 every 10 ticks. In `message_text_draw` (`0x21c4`), hold seconds multiply by `100` slow ticks (`1000` base ticks), `indicator_show`/`indicator_hide` sum to `70 + 30 = 100` slow ticks, and meter peak-hold multiplies `{1, 2, 4}` by `50` slow ticks (`0.5 s`, `1.0 s`, `2.0 s`), consistent with a nominal 1 ms `TGI3A` base tick and 10 ms slow tick.

## Inputs, LEDs, PWM dimming and ADC measurement

- **Keys (`scan_key_ports`, `0x7a7c`):** Called every 10 base ticks from `vector_tgi3a`. Samples two active-low parallel ports: 8 bits from `0xfffba3` and 5 bits from `io_portf | 0xe0`. Requires three consecutive identical samples (`0xff2d3c`/`0xff2d3d` and `0xff2d3e`/`0xff2d3f`) before updating `keys_port0_debounced` (`0xff2d40`) and `keys_port1_debounced` (`0xff2d41`). During boot (before `panel_boot_flags` bit 6 is set), if keys have not settled after 10 scans (`keys_startup_scan_count` at `0xff2d46`), it defaults port 0 to `0xff` and sets bit 6 anyway. A separate 1-bit digital input at `0xfffba2` bit 4 is sampled directly in `display_service_entry` (`0x95e8`) and `link_tx_service` (`0x936a`) into bit 0 of `tx_pending_fffba2_bit4` (`0xff24ea`).
- **Rotary encoders (`encoders_init` `0x7bb4`, `encoders_read_counters` `0x7bf2`, `encoders_poll` `0x7c18`):** Reads three hardware phase-counting timer registers every 10 base ticks: `io_tpu_tcnt_1`, `io_tpu_tcnt_2`, and `0xfffb26`. Whenever a 16-bit counter changes from its previous snapshot (`0xff2d2c`/`0xff2d30`/`0xff2d34`), its low 8 bits are copied to `enc1_reported_byte` (`0xff2d38`), `enc2_reported_byte` (`0xff2d39`), or `enc3_reported_byte` (`0xff2d3a`).
- **ADC measurement (`adc_init_sample` `0x8222`, `adc_poll_tick` `0x8236`, `adc_sample_an0` `0x8240`, `adc_convert_channel` `0x825e`, `adc_average_high_byte` `0x8298`):** PANEL converts only ADC channel `AN0` (`r0l = 0` written to `io_adcsr`, result read from `io_addra`). Every 2 base ticks, the upper 8 bits of `io_addra` are averaged 50/50 with `adc_an0_filtered` (`0xff2d28`, rounded and saturated at `0xffff`). At boot, `adc_init_sample` shifts the first half-weighted sample left by 1 to seed `adc_an0_filtered` without zero bias. `link_tx_service` (`0x936a`) applies a ±4-count hysteresis deadband with endpoint guards (when `tx_pending_adc_an0 >= 0xfb`, readings `>= 0xfe` snap to `0xff`; when `tx_pending_adc_an0 <= 3`, an actual `0x00` reading bypasses the deadband while `1..3` do not clamp to `0x00`) before updating `tx_pending_adc_an0` (`0xff24e8`) and sending an `0xe0` control packet. PANEL does **not** measure supply voltage itself: the startup voltage rendered by `message_text_draw` (`0x21c4`) is sent by MAIN as two packed-BCD bytes in command `0x70` (`startup_voltage_bcd` at `0xff28f5`), and the operating-screen voltage bytes (`voltage_digits` at `0xff2a0f`) also arrive from MAIN inside the 182-byte operating payload.
- **LEDs and discrete outputs:** Three status LEDs live on `0xfffba6` bits 7, 6, and 5. They are updated immediately inside `vector_rxi4` on command `0x31` (unless test-mode bit 3 of `panel_boot_flags` is set), inside `link_rx_dispatch` on command `0x76` (`WRITE MODE`), and all off/on on command `0x74` (LCD/LED test). In addition, `lcd_flush` (`0x5a72`) copies `op_screen_mode_flags` (`0xff2969`) bit 0 to `io_p1dr` bit 3.
- **Backlight / key illumination PWM and LCD contrast:** Every `lcd_flush` calls four cached updaters:
  - `lcd_update_contrast` (`0x5bba`): high nibble of `op_contrast_and_pwm3` (`0xff295f`) indexes the 16-byte table at `0x5bf2` (`120, 130, …, 250, 255, 0`, 1-based via `nibble - 1`) and sends LCD electronic-volume command `0x81 <level>`.
  - `pwm_update_ch3` (`0x84c2`): low nibble of `op_contrast_and_pwm3` (`0xff295f`) indexes `0x852e` (`1, 10, 20, 40, 60, …, 240, 250, 0`) to program the PWM timer at `0xfffb00`–`0xfffb1a` (period `0xff`, also writing `0xff` to `io_dadr0`).
  - `pwm_update_tmr1` (`0x844e`): low nibble of `op_pwm_tmr0_tmr1` (`0xff2960`) indexes `0x84b2` (same 15 levels) to program TMR1 (`io_tcora_1 = 0xff`, `io_tcorb_1 = duty`, `io_dadr0 = 0xff`).
  - `pwm_update_tmr0` (`0x83d6`): high nibble of `op_pwm_tmr0_tmr1` (`0xff2960`) indexes `0x843e` (same 15 levels) to program TMR0 (`io_tcora_0 = 0xff`, `io_tcorb_0 = duty`, `io_dadr0 = 0xff`).

## Serial link protocol (MAIN ↔ PANEL)

For the standalone cross-board wire specification, MAIN-side timing/retry rules, and custom control head feasibility evaluation, see [MAIN ↔ PANEL serial protocol and custom control head evaluation](main-panel-protocol.md).

### Physical framing, checksums and acknowledgement

`link_sci4_init` (`0x8960`) configures SCI4 for asynchronous 8-bit data, no parity, **2 stop bits** (`io_smr_4 = 0x08`, `CKS = 0`), `io_brr_4 = 5`, `io_scmr_4 = 0xf2`, and enables TX, RX, and RXI/ERI interrupts (`io_scr_4 = 0x70`).

Every multi-byte packet in both directions uses the same wire frame:

```text
[ cmd (1 byte) ] [ payload (N bytes, fixed per cmd) ] [ checksum (1 byte) ]
```

where `checksum = (cmd + sum(payload[0..N-1])) & 0xff`.

Single-byte control codes (no payload or checksum):
- `0x06` (`ACK`): confirms a received frame's checksum matched.
- `0x15` (`NAK`): reports a checksum mismatch.
- `0x5a 0x5a` (MAIN → PANEL only, when `indicator_flags` bit 7 is clear): enters `DSP WRITE MODE` (sets `link_status_flags` bit 1; `link_rx_dispatch` draws `draw_dsp_write_mode_screen` at `0x240a`).
- `0x55` (MAIN → PANEL only, when `indicator_flags` bit 7 is clear): starts blinking `DSP WRITE MODE` (sets `link_status_flags` bit 0; if `indicator_flags` bit 3 is set, `link_rx_dispatch` calls `dsp_write_blink_start` at `0x2446`).

**RX state machine (`vector_rxi4`, `0x89da`):**
- State `0` (idle): accepts `0x06` (clears TX awaiting-ACK bit 7), `0x15` (sets TX retry bit 6 if awaiting ACK), `0x5a` / `0x55`, or looks up `cmd` in the 11-entry table at `0x8b7a` with corresponding 16-bit big-endian payload length at `0x8b86`. On a match it arms `rx_frame_timeout` (`0xff24ef`) to `10` base ticks (`5` for `0x31`), stores `cmd` in `rx_staging_buffer[0]` (`0xff21b0`), initializes `rx_running_checksum` (`0xff2344`) to `cmd`, and enters state `1`. Unknown bytes after any valid frame has been seen (`link_rx_seen_valid` at `0xff2d55` bit 0) enter state `3` (discard until `rx_frame_timeout` expires).
- State `1` (payload): appends bytes to `rx_staging_buffer[1..N]`, adds each byte to `rx_running_checksum`, reloads `rx_frame_timeout`, and moves to state `2` once `rx_received_count == rx_expected_length`.
- State `2` (checksum): returns to state `0` and clears `rx_frame_timeout`. If the received byte equals `rx_running_checksum`, sets `link_status_flags` bit 5 (send `ACK`) and `indicator_flags` bit 7 (locks out `0x5a`/`0x55`). Command `0x31` updates the LEDs on `0xfffba6` directly inside the ISR; all other commands push `[len_hi, len_lo, cmd, payload...]` (where `len = N + 1`) into the 400-byte RX ring buffer (`0xff200a`–`0xff2199`). On checksum mismatch, sets `link_status_flags` bit 4 (send `NAK`).
- `link_rx_timeout_tick` (`0x9300`) decrements `rx_frame_timeout` by `tick_elapsed_delta` each loop iteration and resets `rx_frame_state` to `0` if an incomplete frame stalls.

**TX pacing, ACK waiting and retry (`link_tx_service` `0x936a`, `link_tx_frame` `0x968e`, `vector_txi4` `0x8d68`, `link_tx_ack_timeout_tick` `0x96d4`):**
- Pending `ACK` (`link_status_flags` bit 5) and `NAK` (bit 4) take top priority and are transmitted immediately as raw bytes via `link_tx_raw_byte` (`0x967e`) both right after popping an RX frame (`link_send_ack_nak_if_idle` at `0x9346`) and at the start of `link_tx_service`.
- When `link_tx_frame` sends a framed packet, it sets `tx_retry_remaining = 3` (`0xff24f4`), marks TX busy (`link_status_flags` bit 3), and enables `TXI4`.
- On TX completion (`vector_txi4`):
  - **`0xf0` (startup ready/version):** sets awaiting-ACK (`link_status_flags` bit 7), `tx_ack_timeout = 10` ticks (`0xff24f1`), `tx_pacing_timer = 30` ticks (`0xff24f0`). If `NAK` arrives or `tx_ack_timeout` expires (while RX is idle/resyncing), `link_tx_service` retransmits `0xf0` indefinitely via `link_tx_retransmit` (`0x96ba`).
  - **`0xe0` (keys, ADC, encoder 3, `0xfffba2` bit 4):** sets awaiting-ACK (bit 7), `tx_ack_timeout = 5` ticks, `tx_pacing_timer = 10` ticks, and `tx_retry_subcounter = 3` (`0xff24f2`). After an `ACK` (retry bit 6 clear), `tx_retry_subcounter` paces subsequent `0xe0` checks across 10-tick intervals during which `0xe1` encoder updates may still interleave. On `NAK` or ACK timeout (retry bit 6 set), it waits through `tx_retry_subcounter` × 10 ticks without sending `0xe1`, then decrements `tx_retry_remaining` and retransmits via `link_tx_retransmit` (up to 2 retries, 3 attempts total).
  - **`0xe1` (encoders 1 & 2):** does **not** set awaiting-ACK (fire-and-forget), sets `tx_pacing_timer = 10` ticks and `tx_ack_timeout = 5` ticks, and does not retry.

### PANEL → MAIN message formats

| Cmd | Payload | Wire len | Trigger | Payload bytes (offset `0..N-1`) |
| --- | ---: | ---: | --- | --- |
| `0xf0` | 14 B | 16 B | Once at end of boot (`0x95e8`); retried until ACK | `0`: `0x01`, `1`: `0x01` (PANEL version `01-01` from `0x9726`); `2..5`: `0x00` (4 zero bytes); `6`: `keys_port0_debounced` (`0xfffba3`); `7`: `keys_port1_debounced` (`io_portf \| 0xe0`); `8`: initial `adc_an0_filtered` high byte; `9`: `enc3_reported_byte` (`0xfffb26` low byte); `10`: bit 0 = `0xfffba2` bit 4 (other bits 0); `11`: `0x00`; `12..13`: `0x00, 0x00` (initial zeroed encoder 1/2 slots; `0xff24ec`/`0xff24ed` are seeded separately). |
| `0xe0` | 6 B | 8 B | Any change in bytes `0..5` (`0x936a`); ACK + up to 2 retries (3 attempts total) | `0`: `keys_port0_debounced` (`0xfffba3`, active-low 8 keys); `1`: `keys_port1_debounced` (`io_portf \| 0xe0`, active-low 5 keys); `2`: hysteresis-filtered `AN0` high byte (`0xff24e8`); `3`: `enc3_reported_byte` (`0xfffb26` low byte); `4`: bit 0 = `0xfffba2` bit 4; `5`: `0x00` (unused padding). |
| `0xe1` | 2 B | 4 B | Any change in encoder 1 or 2 (`0x936a`); no ACK | `0`: `enc1_reported_byte` (`io_tpu_tcnt_1` low byte); `1`: `enc2_reported_byte` (`io_tpu_tcnt_2` low byte). |

### MAIN → PANEL message formats

The 11 framed commands in `rx_cmd_ids` (`0x8b7a`) and `rx_cmd_lengths` (`0x8b86`):

| Cmd | ASCII | Payload | Wire len | Destination RAM & Handler | Purpose |
| --- | --- | ---: | ---: | --- | --- |
| `0x20` | `' '` | 182 B | 184 B | `0xff295b` (182 B) → `draw_operating_screen` (`0x2496`, deferred if `startup_hold_countdown != 0`) | Standard operating screen (VFO/mem, mode, main/sub frequency or alpha tag, S/TX meter, 10 side badges, lock icon, 4 softkeys, overlays). |
| `0x21` | `'!'` | 366 B | 368 B | `0xff295b` (182 B) + `0xff2b8f` (184 B) → `draw_scope_screen` (`0x4224`, deferred if `startup_hold_countdown != 0`) | Spectrum scope screen (compact mode/frequency, span, 151 spectrum bars, RX/TX markers, 3 scope softkeys, overlays). |
| `0x31` | `'1'` | 1 B | 3 B | Handled directly in `vector_rxi4` (`0x89da`) | Immediate LED update: payload bits 5, 6, 7 map to `0xfffba6` bits 7, 6, 5 (cached in `led_state_cached` `0xff2d53`; ignored while test-mode flag `panel_boot_flags` bit 3 is set). |
| `0x40` | `'@'` | 384 B | 386 B | `0xff295b` (182 B) + `0xff2a8a` (202 B) → `draw_menu_list_screen` (`0x3d86`) | Numbered menu list (`MENU` header bar, current number/group, 4 rows of 15-char title + 10-char value, selected-row highlight, overlays). |
| `0x42` | `'B'` | 378 B | 380 B | `0xff295b` (182 B) + `0xff2c54` (196 B) → `draw_text_edit_screen` (`0x3fa2`) | Dual-mode screen: 3-row 26-char list (`edit_screen_flags` bit 3 = 0) or 2-line 25-char alpha-tag editor with blinking cursor (`edit_screen_flags` bit 3 = 1), plus 3 softkeys and overlays. |
| `0x43` | `'C'` | 291 B | 293 B | `0xff295b` (182 B) + `0xff2a19` (109 B) → `draw_function_grid_screen` (`0x28d6`) | Function-menu / icon-grid screen: 16-char header + 11 layout variants (`fgrid_layout_id` `0..10`) for button/icon grids, plus optional bottom softkeys and overlays (omitted on layout 10). |
| `0x70` | `'p'` | 379 B | 381 B | `0xff295b` (182 B) + `0xff28ea` (11 B) + `0xff28f5` (2 B) + `0xff2b8f` (184 B) → if `startup_message_flags & 0x0f != 0`: `startup_logo_draw` (`0x219c`) + `message_text_draw` (`0x21c4`); else `draw_scope_screen` or `draw_operating_screen` | Power-on message screen (logo + centered 10-char name + BCD voltage + optional flashing indicator + hold countdown) bundled with initial operating and scope state. |
| `0x71` | `'q'` | 100 B | 102 B | `0xff28f7` (100 B) → `draw_four_line_message` (`0x2324`) | Four-line text screen: offset `0..16` (17-char large header), `20..39` (line 1, 20 chars), `40..59` (line 2, 20 chars), `60..79` (line 3, 20 chars); bytes `17..19` and `80..99` are not read. |
| `0x72` | `'r'` | 240 B | 242 B | `0xff295b` (182 B) + `0xff2b54` (58 B) → `draw_quick_list_screen` (`0x46f0`) | Two-row quick-adjustment screen: upper status badges, `ADJ` tag, mode, main frequency, S/TX meter, overlays, and two bottom rows (5-char + 17-char + 3-char columns). |
| `0x74` | `'t'` | 1 B | 3 B | Handled in `link_rx_dispatch` (`0x8e30`) | Hardware LCD/LED test mode (sets `panel_boot_flags` bit 3): `0x00` clears screen to black and turns all 3 LEDs off; `0x01` fills screen all-white (`white_fill_entry`) and turns all 3 LEDs on. |
| `0x76` | `'v'` | 1 B | 3 B | Handled in `link_rx_dispatch` (`0x8e30`) | Firmware update screen: draws `WRITE MODE` once (`draw_write_mode_screen` at `0x23ce`), sets `panel_mode_flags` bit 0 (suppressing normal display commands), and updates LEDs from payload bits 5–7. |

#### Shared 182-byte base operating payload (`0xff295b`–`0xff2a10`, offsets `0..181`)

Commands `0x20`, `0x21`, `0x40`, `0x42`, `0x43`, `0x70`, and `0x72` all begin with the same 182-byte block copied to `0xff295b`:

| Offset | RAM | Size | Field & encoding |
| --- | --- | ---: | --- |
| `0` | `0xff295b` | 1 | `op_vfo_mem_kind`: `0` = blank, `1` = VFO icon (`0x9e2e`/`0x9e54`/`0x9e7a`), `>= 2` = memory channel box. |
| `1` | `0xff295c` | 1 | `op_vfoa_mode`: VFO-A mode index `0..10` into `mode_label_table` (`0x5cce`: `LSB`, `USB`, `CWU`, `CWL`, `AM `, `FM `, `R-L`, `R-U`, `D-L`, `D-U`, blank). |
| `2` | `0xff295d` | 1 | `op_vfob_mode`: VFO-B mode index `0..10`. |
| `3` | `0xff295e` | 1 | `op_vfo_flags`: bit 7 selects VFO-B as main (swapping main/sub mode lookups); bit 6 permits alpha tag in sub area; bits 0–1 select memory-number width (`0`→1 char, `1`→2 chars, `2`→3 chars). |
| `4` | `0xff295f` | 1 | `op_contrast_and_pwm3`: bits 7–4 = LCD contrast level (`1..15`), bits 3–0 = PWM channel 3 level (`1..15`, timer at `0xfffb1a`). |
| `5` | `0xff2960` | 1 | `op_pwm_tmr0_tmr1`: bits 7–4 = TMR0 PWM level (`1..15`), bits 3–0 = TMR1 PWM level (`1..15`). |
| `6` | `0xff2961` | 1 | `op_display_attr`: bit 7 + bits 0–2 = softkey bar page marker; bit 6 = invert memory box; bit 5 = alternate sub-VFO icon. |
| `7` | `0xff2962` | 1 | `op_overlay_flags`: bit 6 = QMB overlay (`0x36b6`), bit 5 = DSP popup (`0x3708`), bit 3 = place 2-line center toast on lower rows, bit 4 = 5-char vs 6-char top-right toast, bit 2 = top-right toast, bit 1 = top-center toast, bit 0 = 2-line center toast. |
| `8` | `0xff2963` | 1 | `op_dsp_popup_kind`: `0` = SHIFT, `1` = WIDTH, `2` = NOTCH, `3` = DNR, `4` = CONT (type A), `5` = CONT (type B), `6` = APF, `7` = SQL. |
| `9..10` | `0xff2964` | 2 | `op_dsp_popup_val_hi` / `op_dsp_popup_val_lo`: signed/unsigned value for the active DSP/SQL popup. |
| `11` | `0xff2966` | 1 | `op_qmb_index`: `0..5` selecting `QMB` through `QMB-5` overlay bitmap. |
| `12` | `0xff2967` | 1 | `op_meter_mode`: bits 7–6 = peak hold (`0`=off, `1`=0.5 s, `2`=1.0 s, `3`=2.0 s), bit 4 = TX meter (1) vs RX S-meter (0), bits 2–0 = TX scale (`0`=PO, `1`=ALC, `2`=SWR, `3`=COMP, `4`=ID). |
| `13` | `0xff2968` | 1 | `op_meter_value`: raw meter reading `0..255` scaled to `0..98` pixel columns. |
| `14` | `0xff2969` | 1 | `op_screen_mode_flags`: bit 7 = return to scope screen when `0x70` hold expires; bit 0 = output level written to `io_p1dr` bit 3 in `lcd_flush`. |
| `15` | `0xff296a` | 1 | Unread in PANEL. |
| `16..18` | `0xff296b` | 3 | `op_mem_channel_text`: 3-character memory channel number. |
| `19` | `0xff296e` | 1 | `op_main_freq_flags`: bit 7 = MHz dot, bit 6 = kHz dot, bit 5 = suppress up to 4 leading zeros, bit 4 = show 10 Hz digit, bit 0 = render 12-char alpha tag (`0xff2973`) instead of frequency. |
| `20..23` | `0xff296f` | 4 | `op_main_freq_bcd`: 8 packed BCD digits (most-significant nibble first; nibbles `> 9` render as blank). |
| `24..35` | `0xff2973` | 12 | `op_alpha_tag_text`: 12-character alpha tag (12 chars in main area, or 10 chars in sub area). |
| `36` | `0xff297f` | 1 | `op_sub_freq_flags`: bits 7–4 = sub frequency formatting (same bits as `op_main_freq_flags`), bit 1 = show alpha tag in sub row (when `op_vfo_flags` bit 6 is set), bit 0 = show 15-char text (`0xff2984`) in sub row. |
| `37..40` | `0xff2980` | 4 | `op_sub_freq_bcd`: 8 packed BCD digits for sub VFO. |
| `41..55` | `0xff2984` | 15 | `op_sub_text_line`: 15-character sub-row text. |
| `56..75` | `0xff2993` | 20 | Left side status badges (5 slots × 4 bytes at pages 0–4: `[flags, c0, c1, c2]`, bit 7 = visible, bit 6 = filled/inverted box, bit 5 = 2-char centered). |
| `76` | `0xff29a7` | 1 | `op_lock_icon_flag`: bit 7 = draw bottom-left `LOCK` 27×8 icon. |
| `77..79` | `0xff29a8` | 3 | Unread in PANEL. |
| `80..99` | `0xff29ab` | 20 | Right side status badges (5 slots × 4 bytes at pages 0–4, same format as left badges). |
| `100..117` | `0xff29bf` | 18 | Three bottom softkeys (3 slots × 6 bytes: `[attr, c0..c4]`, bit 7 = inverted box, bit 6 = blink, bits 2–0 = char count `0..3`; 1-char `0x86`/`0x87` draw left/right arrow sprites). |
| `118..123` | `0xff29d1` | 6 | Fourth (rightmost) bottom softkey (`op_softkey_3`, same 6-byte format). |
| `124..137` | `0xff29d7` | 14 | `op_toast_center_line1`: 14-char top line of center toast box. |
| `138..151` | `0xff29e5` | 14 | `op_toast_center_line2`: 14-char bottom line of center toast box. |
| `152..161` | `0xff29f3` | 10 | `op_toast_top_center`: 10-char top-center toast box. |
| `162..167` | `0xff29fd` | 6 | `op_toast_top_right`: 5- or 6-char top-right toast box. |
| `168..179` | `0xff2a03` | 12 | Unread by stock PANEL (bytes `180..181` at `0xff2a0f` carry `voltage_digits`, read by the voltmeter patch). |
| `180..181` | `0xff2a0f` | 2 | `voltage_digits`: two packed-BCD voltage bytes carried in the operating payload (unread by stock PANEL, used by the voltmeter build). |

#### Screen-specific extension payloads

- **`0x21` / `0x70` scope block (184 bytes → `0xff2b8f`–`0xff2c46`):** `0` = `scope_level_offset` (`0`/`1`/`2` shifts trace down by 0/8/16 px); `1..2` = big-endian `scope_span_code` (`0x0177`→5k, `0x02ee`→10k, `0x05dc`→20k, `0x0ea6`→50k, other→100k); `3..6` = `scope_rx_freq` (32-bit); `7..10` = `scope_tx_freq` (32-bit); `11..14` = `scope_center_freq` (32-bit); `15..165` = `scope_trace_bins` (151 unsigned bytes scaled to 0..25 vertical pixels); `166..183` = 3 scope softkeys (3×6 bytes at `0xff2c35`/`0xff2c3b`/`0xff2c41`).
- **`0x40` menu list block (202 bytes → `0xff2a8a`–`0xff2b53`):** `0` = `menu_list_flags` (bits 1–0 = selected row `0..3`, bit 3 = invert selected row); `1` = pad; `2..201` = four 50-byte row records starting at `0xff2a8c` (each record: 5-char menu number `+0`, 10-char group `+5`, 15-char item title `+15` [drawn for all 4 rows], 5-byte gap, 10-char value `+35` [drawn for all 4 rows], 5-byte tail).
- **`0x42` 3-row / text-edit block (196 bytes → `0xff2c54`–`0xff2d17`):** `0` = `edit_cursor_pos` (bits 5–0 = cursor index `0..49` across two 25-char lines); `1` = `edit_screen_flags` (bits 1–0 = selected row `0..2`, bit 3 = 1 for text-edit mode / 0 for 3-row list, bit 4 = blink cursor); `2..27` = 26-char header (`0xff2c56`); `28..177` = three 50-byte text rows (`0xff2c70`, `0xff2ca2`, `0xff2cd4`, or 25-char prompt + 25-char editable buffer in edit mode); `178..195` = 3 bottom softkeys (3×6 bytes at `0xff2d06`).
- **`0x43` function-grid block (109 bytes → `0xff2a19`–`0xff2a85`):** `0` = `fgrid_selected_index`; `1` = `fgrid_layout_id` (`0..10`, clamped to 10); `2` = pad; `3..18` = 16-char header (`0xff2a1c`); `19..108` = up to fifteen 6-byte grid button slots (`0xff2a2c`, `[attr, c0..c4]`, bit 7 = inverted, bits 2–0 = label length `0..5`).
- **`0x70` power-on message fields (13 bytes between base and scope blocks → `0xff28ea`–`0xff28f6`):** `0` = `startup_message_flags` (bits 3–0 = hold duration in seconds; bit 7 = enable flashing indicator and 5-second hold); `1..10` = `registered_name` (10 characters, trailing NULs/spaces trimmed and centered); `11..12` = `startup_voltage_bcd` (tens/ones/tenths BCD voltage).
- **`0x72` quick-list block (58 bytes → `0xff2b54`–`0xff2b8d`):** `0` = `quick_list_flags` (bit 0 = selected row `0..1`, bit 3 = invert selected row); `1` = pad; `2..29` = row 0 (5-char col 0 at `0xff2b56`, 17-char col 1 at `0xff2b5b`, 3-byte gap, 3-char col 2 at `0xff2b6f`); `30..57` = row 1 (`0xff2b72`, `0xff2b77`, `0xff2b8b`).

## How display messages become LCD pixels

See the [annotated stock operating LCD](studies/panel-operating-lcd.md) for the
full `0x20` layout, badge conditions, and overlapping display regions.

1. **Enqueue & dispatch:** `vector_rxi4` validates the checksum and writes `[len_hi, len_lo, cmd, payload...]` into `rx_ring_buffer` (`0xff200a`). On the next main-loop pass, `link_rx_dispatch` (`0x8e30`) pops one frame into `operating_message_tag` (`0xff2345`) + `rx_dispatch_base_payload` (`0xff2346`), immediately transmits `ACK`/`NAK` if TX is idle (`0x9346`), copies payload sections to the screen's persistent RAM buffers, and invokes the screen renderer.
2. **Framebuffer composition (`lcd_framebuffer`, `0xff24f6`–`0xff28b5`, 960 bytes):** The 160×48 monochrome LCD is organized as **6 horizontal pages** (8 vertical pixels per page, LSB at the top) × **160 column bytes** (`0xff24f6`, `0xff2596`, `0xff2636`, `0xff26d6`, `0xff2776`, `0xff2816`).
   - Each screen renderer starts with `clear_display` (`0x5b88`, zeroing all 960 bytes and clearing reverse-video bit 0 of `display_state`).
   - Descriptors in ROM (`load_text_descriptor` `0x5062`, 11 bytes: `x, bit_offset, fb_page_ptr, src_ptr, count`; `load_sprite_descriptor` `0x5084`, 12 bytes: `x, bit_offset, fb_page_ptr, src_ptr, width, height`) load shared coordinates (`text_horizontal_origin`, `render_bit_offset`, `render_char_count`/`render_sprite_width`).
   - Text wrappers (`0x580a`–`0x5850`) select an indirect glyph renderer (`0x50ae`–`0x557a`) and character pitch (`4`, `6`, `8`, or `9` px) and branch to `render_text_loop` (`0x585a`), which loops over characters and clears `display_state` bit 0 on return. Frequency displays use `render_frequency_digits` (`0x4b04`) with narrower stride after decimal points.
   - Sprite wrappers (`0x58b2`–`0x58ea`) select an 8-entry bitmask table (`0x5c02`–`0x5fd0`) for heights 1–8 px and branch to `blit_sprite_masked` (`0x58f2`), which shifts each column byte by `render_bit_offset` across the current and next page (guarding against writing past page 5 at `0xff2816`). Tall 9-px sprites use 16-bit column words in `blit_sprite_9px` (`0x5976`, mask table `0xadf2`).
   - `draw_screen_overlays` (`0x34c6`) composites QMB, DSP/SQL popups, and toast banners over the completed screen before flushing.
3. **Hardware LCD transfer (`lcd_flush`, `0x5a72`):**
   - `lcd_hardware_init` (`0x59f4`) resets the controller by pulsing `io_p2dr` bit 7 low, waiting `delay_40_iters` (`0x16bc`), releasing bit 7, waiting 5 base ticks (`wait_five_ticks` `0x1686`), sending the command sequence `0xe2, 0x2e, 0xa1, 0xea, 0xc4, 0x81, 0x49, 0x89, 0x24, 0x40, 0x40*, 0x3f, 0x3f*` (the two starred calls at `0x5a48` and `0x5a54` load `0xf1` and `0x85` into `r0h` instead of `r0l`, so `lcd_write_command` resends the previous `r0l` byte), clearing/flushing the framebuffer, and sending Display ON (`0xaf`).
   - `lcd_flush` (`0x5a72`) services the watchdog, iterates pages `0..5`, sends page-select command `0xb2 + page` (`0xb2`–`0xb7`) and column-address commands `0x00`, `0x10`, and streams 160 data bytes per page via `lcd_write_data` (`0x5ada`).
   - `lcd_write_command` (`0x5ad6`, Carry=0 → `A0=0`) and `lcd_write_data` (`0x5ada`, Carry=1 → `A0=1`) share `lcd_bus_write` (`0x5ade`), which writes Carry to `io_p2dr` bit 3 (`A0`), toggles `io_p2dr` bus-control bits 0, 1, 4, and 5 around the transfer, and places the byte on Port H (`io_phdr`, `0xfffba4`).
   - After streaming all 960 bytes, `lcd_flush` calls `lcd_update_contrast`, `pwm_update_ch3`, `pwm_update_tmr1`, `pwm_update_tmr0`, and updates `io_p1dr` bit 3.

## ROM descriptors, bitmap fonts, and LCD artwork

All referenced PANEL display lookup tables, descriptors, bitmap fonts, and LCD artwork are mapped in `data/map/PANEL-01-01/rom-tables.tsv` alongside the base splash resources in `data/map/PANEL-01-01.tsv` and `data/map/PANEL-01-01/display.tsv`:

- **Display descriptors and layout tables (`0x016e0`–`0x020e5`):** Operating-screen badge/text descriptors (`0x016e0`–`0x019fb`), function-grid cursor/metric/pointer/column-x/pad tables (`0x01a14`–`0x01cf7`), meter badge descriptors (`0x01d10`–`0x01d5f`), menu list and text-edit descriptors plus row-inversion mask tables (`0x01d60`–`0x01e97`), softkey layout and quick-list descriptors (`0x01e98`–`0x01efb`), spectrum-scope span/Hz-per-pixel/edge-glyph/marker tables (`0x01efc`–`0x01fc9`), and DSP popup frame/element descriptors (`0x01fe2`–`0x020e5`).
- **Bitmap fonts and shift masks (`0x05c12`–`0x07a7b`):** Shared 139-byte ASCII-to-glyph lookup table (`0x05c42`, mapping `0x00..0x8a` to 107 glyphs `0..106`), vertical sprite shift mask `sprite_mask_2px` (`0x05c12`) and large-font shift masks (`0x071c4`/`0x071cc`), and all ten bitmap font banks (`4px` at `0x05fa2`, `small_6px` at `0x05d00`, `standard_6px` at `0x05fe0`, 7-column `wide_glyph_bank` at `0x06262` [749 B], `tall_8px` at `0x06550`, unused 8-column `wide_8px` at `0x06e18`, `sub_freq` digits at `0x07170`, `main_freq_10hz` digits at `0x071dc`, `large_9px` at `0x072ac`, and `main_freq` digits at `0x0795c`).
- **LCD bitmaps and overlay sprites (`0x09728`–`0x0c636`):** Full-screen bitmap (`0x09728`), edit cursor and operating badge bitmaps (`0x09d70`–`0x0a013`), softkey and toast overlay frames (`0x0a014`–`0x0a343`), all six S/TX meter scales and five meter badges (`0x0a344`–`0x0a92b`), spectrum-scope grid/bar-mask/marker/UI arrow sprites (`0x0a92c`–`0x0adf1`), wide and narrow function-grid icons and button outlines (`0x0ae02`–`0x0b585`, `0x0c068`–`0x0c636`), DSP popup frame/header-icon/tick/curve sprites (`0x0b5a2`–`0x0ba23`), and all six QMB overlay frames (`0x0bb28`–`0x0c067`).

## Open / unnamed functions

The [historical snapshot](status.md#board-by-board-summary) named 169 entries including the nine indirect glyph renderers below. New analysis treats `0x001a00` as a fixture boundary, not a function seed. Use `mise run study progress` for snapshot provenance and the current map counts.

For completeness, two categories of code outside the baseline 160 `functions.tsv` entries were also observed in the binary:
- **Indirect glyph renderers (`0x50ae`–`0x5809`):** Invoked via `jsr @er3` from `render_text_loop` (`0x585a`) and `render_frequency_digits` (`0x4b04`). The nine called entry points (`0x50ae`, `0x50e0`, `0x523a`, `0x52ea`, `0x539a`, `0x54d0`, `0x557a`, `0x5670`, `0x5764`) are named in `data/map/PANEL-01-01/display.tsv` so Ghidra decompiles them directly.
- **Unreferenced stock code fragments:** `0x167e` (10-tick wait entry sharing `0x1696`), `0x168e` (3-tick wait entry sharing `0x1696`), `0x5420`/`0x583c` (unused 9-px font entry), `0x58ba` (unused 2-px sprite wrapper), `0x5b2c` (unused LCD status-read helper mirroring `lcd_bus_write`), `0x7e0a` (space-fill entry sharing `memzero_bytes`), and `0x7e1a`/`0x7e26`–`0x7e36` (unused fixed-length copy thunks into `memcpy_bytes`). These have no callers in stock PANEL and are left out of the function map unless needed later.
