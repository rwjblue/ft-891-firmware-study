# MAIN 01-10 core runtime architecture

MAIN `01-10` (`AH065_M_V0110.SFL`, decoded SHA-256 `ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`) runs a non-preemptive 16-task round-robin main loop (`0x15b6`) driven by a TPU0 base tick interrupt (`vector_tgi0a`, `0x2c77c`) and four hardware UART links: **SCI2** to DSP `02-05`, **SCI4** to USB CAT, **SCI5** to PANEL `01-01`, and **SCI6** to an external antenna tuner. Every finding below is `stock-binary` verified against the pinned decoded image and private decompilation export (see [evidence levels](sources.md#evidence-levels)), connecting directly to [PANEL 01-01 firmware](panel.md), [MAIN CAT commands](cat.md), and the [CW WIDTH study](studies/cw-width.md). Where `MAIN-01-10.tsv` still carries earlier `upstream` task or RAM names that differ from what stock code actually does, this page records the `stock-binary` behavior without altering existing base rows.

## Boot sequence and standby wake-up

MAIN exposes two power-on paths (`vector_reset` at `0x07c8` and front-panel power wake `vector_irq3` at `0x05f8`), a CAT standby wake handler (`vector_irq9` at `0x0404`), a watchdog overflow reset (`vector_wovi` at `0x07be`), and a power-loss monitor (`vector_irq2` at `0x1102`):

1. **Cold reset (`vector_reset`, `0x07c8`) and watchdog overflow (`vector_wovi`, `0x07be`):** `vector_wovi` stops the watchdog (`0xa500` to `io_wdt_tcnt_tcsr_write`) and falls directly into `vector_reset`. `vector_reset` configures system control (`io_syscr = 0xd102`, `io_intcr = 0x20`, `io_sckcr = 0x10`, `io_sbycr = 0xc8`), clears RAM via `main_ram_clear` (`0x09e4`, zeroing `0xff2008`–`0xffbfdf` = 40,920 bytes while preserving `0xff2000`–`0xff2007`), and initializes I/O ports, TPU0 (`io_tgra_0 = 0x56b7`, `io_tier_0 = 1`, `io_tpu_tcr_0 = 0x20`), TPU3 sidetone PWM (`io_tgra_3 = 0x3f`), and the watchdog via `main_hardware_init` (`0x0b86`, applying the 288 three-byte tuples in `main_register_init_table` at `0x0c62`–`0x0fc1`).
2. **Power check & standby:** If Port 1 bit 2 is low, MAIN saves state, disables peripherals, enables IRQ3 (power button) and IRQ9 (standby CAT) wakeup via `io_ssier` and `io_ier`, and executes `sleep`.
3. **Standby wake paths:**
   - **`vector_irq3` (`0x05f8`):** Debounces the front-panel power button on Port 1 bit 3 (`0x0a2c`), then runs the full power-on boot sequence.
   - **`vector_irq9` (`0x0404`):** Initializes SCI4 from FRAM (`cat_init_from_fram`, `0x1d9d2`) and polls SCI4 while in standby for `PS1;` (powers on) or `PS;` (replies `PS0;`), explaining why `PS1;` is rejected inside the running CAT dispatcher ([MAIN CAT commands](cat.md#divergences-from-the-manual)).
4. **Subsystem bring-up:** Once power is confirmed, boot restores persistent settings and VFO records from SPI FRAM, initializes `panel_sci5_init` (`0x26002`), `dsp_link_init` (`0x1f158`, queuing DSP version query `0xf0`), `cat_sci4_init` (`0x1d9ee`), resets the tick scheduler (`scheduler_reset_ticks`, `0x2c7a6`), runs initial synthesis (`vfo_frequency_synth_task`, `0x26484`), and enters `main_task_loop` (`0x15b6`).

## Main-loop task order (`main_task_loop`, `0x15b6`)

`main_task_loop` executes 16 top-level tasks sequentially in an infinite loop:

| # | Address | Map name | Role (`stock-binary`) |
| ---: | --- | --- | --- |
| 1 | `0x000fc2` | `power_button_task` | Monitors Port 1 bit 3 hold (100 slow ticks) to save FRAM state, shut down peripherals, and enter `sleep`. |
| 2 | `0x02a86c` | `scheduler_and_timers_task` | Updates `scheduler_update_ticks` (`0x2c7bc`) and runs periodic 1× and 10× tick workers (ADC, meters, timers, APO, RF/TX supervision). |
| 3 | `0x01ef38` | `dsp_link_task` | Services MAIN ↔ DSP SCI2 polls (`0xa1`, `0xa2`, `0xa5`), command dequeuing (`0x1ef5c`), and timeouts (`0x1f05c`). |
| 4 | `0x02e64e` | `tx_rx_sequencer_task` | 12-state TX/RX transmit sequencer (`tx_rx_seq_state` at `0xff23fc`) arbitrating PTT/MOX/CAT/CW/tuner carrier requests, CW break-in hang, and TX/RX teardown. |
| 5 | `0x026484` | `vfo_frequency_synth_task` | Recomputes `vfo_a_freq_bcd`/`vfo_b_freq_bcd`, updates band/PLL/DDS hardware, and calls `dsp_queue_filter_width` (`0x1f360`) when `vfo_synth_flags` (`0xff2012`) bits 7 or 5 are set. |
| 6 | `0x0295e0` | `af_rf_sql_control_task` | Updates AF gain, RF gain, squelch, and audio routing state. |
| 7 | `0x02a0b2` | `scope_sweep_task` | 5-state spectrum scope sweep state machine (`scope_sweep_state` at `0xff8a57`), populating 191 bins at `0xff8a59` (151-bin window sent to PANEL; see [MAIN RF & TX](main-rf-tx.md)). |
| 8 | `0x021f64` | `panel_link_tx_task` | Services MAIN ↔ PANEL SCI5 outbound frames (`0x2200c`), LED updates (`0x22150`), ACKs (`0x2212c`), retries, and timeouts (`0x220d4`). |
| 9 | `0x02d7dc` | `external_tuner_task` | 8-state external tuner (SCI6) state machine (`ext_tuner_state` at `0xff8944`). |
| 10 | `0x01df40` | `atas_tuner_task` | ATAS-120A active tuning antenna supervisor (`atas_overcurrent_check` / 16-state `atas_sequencer_step`; see [MAIN RF & TX](main-rf-tx.md)). |
| 11 | `0x029afc` | `pll_lock_debounce_task` | Debounces PLL unlock bit (`swr_display_flags` bit 6) into `scan_status_flags` bits 3–4. |
| 12 | `0x029b86` | `scan_task` | 8-state frequency/memory scan state machine (`scan_state_id` at `0xff2406`). |
| 13 | `0x00b51e` | `display_task` *(base `upstream` name)* | Actually runs rotary-encoder handlers (`0xb532` MAIN dial, `0xb902` MULTI knob) every 2 base ticks on `dial_motion_flags` bit 2. |
| 14 | `0x00ce82` | `key_dispatch_hook` *(base `upstream` name)* | Debounces and dispatches front-panel key edges (`key_debounce` `0xd014`, `key_edge_scan` `0xd0bc`). |
| 15 | `0x02935a` | `mode_change_task` *(base `upstream` name)* | Actually runs the DVS voice-recorder/playback timer and completion check (clears `dvs_channel_state`/`dvs_status_flags` and queues DSP command `0x47` on timeout). |
| 16 | `0x017bba` | `frequency_tx_task` *(base `upstream` name)* | Actually services CAT: flushes `E0`/`E8` clone writes, runs `cat_rx_timeout_tick` (`0x19240`), Auto Information (`0x17c06`), and `cat_command_poll` (`0x1926c`). |

## Interrupt architecture

| Vector | Entry | Peripheral | Role (`stock-binary`) |
| --- | --- | --- | --- |
| Reset / WOVI | `0x07c8` / `0x07be` | CPU / WDT | Cold boot and watchdog overflow recovery. |
| IRQ2 | `0x1102` | Port 1 bit 2 | Power-loss / power-off handler: persists state to FRAM (`0x2974`, `0x312e`), disables peripherals, enters `sleep`. |
| IRQ3 / IRQ9 | `0x05f8` / `0x0404` | Power key / CAT | Software-standby wake handlers (front-panel power button and standby `PS1;` / `PS;` polling). |
| TGI0A | `0x2c77c` | TPU0 (`TGRA=0x56b7`) | Base system tick. Increments `main_dial_counter` (`0xff23c4`, 1 ms tick, **not** the VFO encoder at `0xff241f`) and `tick_obfuscation_seed` (`0xff23cb`). `scheduler_update_ticks` (`0x2c7bc`) derives 1×, 2×, 5×, and 10× pulse bits in `dial_motion_flags` (`0xff200d` bits 3..0) and delta `tick_elapsed_delta` (`0xff23c6`). |
| TGI3A | `0x1e58c` | TPU3 (`TGRA=0x3f`) | Sidetone / keypad beep sine-wave PWM generator using the 256-byte `sidetone_sine_table` (`0x1e6d0`) with 45-step attack/decay envelope. |
| TGI4A | `0x2c97c` | TPU4 | FM CTCSS/DCS encoder & decoder ISR dispatching `ctcss_rx_decode_isr` (`0x2ca18`), `ctcss_tx_dac_isr` (`0x2c9dc`), `dcs_rx_decode_isr` (`0x2d112`), and `dcs_tx_dac_isr` (`0x2cfb6`; see [MAIN RF & TX](main-rf-tx.md)). |
| ERI2 / RXI2 / TXI2 | `0x202fc` / `0x2031e` / `0x202b2` | SCI2 | **DSP `02-05` link:** 3-byte TX commands and `0x06` ACK / 2-byte status replies. |
| ERI4 / RXI4 / TXI4 | `0x1daa2` / `0x1dac8` / `0x1deec` | SCI4 | **CAT USB link:** ASCII command queue (`cat_rx_queue`) and reply streaming (`cat_tx_buffer`). |
| ERI5 / RXI5 / TXI5 | `0x26038` / `0x2605a` / `0x2629c` | SCI5 | **PANEL `01-01` link:** framed display/LED TX and `0xf0`/`0xe0`/`0xe1` RX. |
| ERI6 / RXI6 / TXI6 | `0x2e42a` / `0x2e458` / `0x2e5f6` | SCI6 | **External tuner link:** frames starting with `0xa0`–`0xb4` dispatched via tables at `0x2e4d4`/`0x2e4ea`. |

## VFO working-buffer model and utility spine

MAIN stores VFO-A and VFO-B as two 90-byte (`0x5a`) records at `vfo_a_record` (`0xff20ca`–`0xff2123`) and `vfo_b_record` (`0xff2124`–`0xff217d`), and copies whichever VFO a routine needs into the 90-byte working buffer starting at `operating_mode` (`0xff2070`–`0xff20c9`):

- **Load helpers:** `vfo_load_a` (`0x3a74`), `vfo_load_b` (`0x3a84`), `vfo_load_rx` (`0x3a52`), `vfo_load_opposite` (`0x3a5e`), `vfo_load_tx` (`0x3a24`), and `vfo_load_active` (`0x3a1a`). Bit 3 of `vfo_synth_flags` (`0xff2012`) tracks whether the working buffer currently holds VFO-A (`0`) or VFO-B (`1`).
- **Commit & refresh helpers:** `vfo_store_working` (`0x3aa6`, 40 callers) copies the working buffer back to VFO-A or VFO-B; `vfo_mark_dirty` (`0x3b7e`, 46 callers) and `vfo_mark_full_refresh` (`0x3b90`, 22 callers) schedule hardware synthesis; `vfo_mark_fram_dirty` (`0x3988`) and `vfo_flush_to_fram` (`0x2c2c`, 25 callers) persist modified records to FRAM.
- **Core utilities (`data/map/MAIN-01-10/utils.tsv`):** `get_operating_mode_id` (`0x26952`, 58 callers, highest fan-in in MAIN), `memcpy_bytes` (`0x2a7d6`, 37 callers), `memcmp_and_copy` (`0x2a7fa`), `bin16_to_bcd`/`bin8_to_bcd` (`0x2a6c8`/`0x2a6cc`), `bcd2_to_bin`/`bcd4_to_bin`/`bcd_to_bin` (`0x27c5e`/`0x27c62`/`0x27c68`), `watchdog_service` (`0x2c888`), `beep_key_click`/`beep_error_tone` (`0x1e7f4`/`0x1e86c`, both suppressed when `cat_control_flags` bit 6 is set), `scan_stop` (`0x29ee6`), and `apo_timer_reset` (`0x2afd8`).

## MAIN ↔ PANEL serial link and screen builders (`panel-link.tsv`, `panel-screens.tsv`)

MAIN's SCI5 link (`0x21f64`–`0x26480`) is the exact mirror of PANEL's SCI4 protocol documented in [PANEL 01-01 firmware](panel.md#serial-link-protocol-main--panel), and all 59 functions in MAIN's PANEL-interaction layer are now mapped:

- **Power, hardware reset & UART setup (`panel_power_and_reset_init` `0x00992`, `panel_sci5_init` `0x26002`):** Sets the power control (`io_phdr |= 0x40`), configures SCI5 (`io_smr_5 = 0x08` 8N2, `io_brr_5 = 5`, `io_scr_5 = 0x70`, `io_scmr_5 = 0xf2`, identical to PANEL's `link_sci4_init` `0x8960`), and pulses `io_pidr` bit 7. The DSP update bridge (`0x0204ea`) keeps PANEL displaying update mode while pulsing bit 7 twice with bit 6 low. The older [map note](../data/map/MAIN-01-10/panel-link.tsv) calls bit 7 a PANEL reset. The [schematics and Renesas pin table](recovery.md#evidence-for-the-update-paths) instead put it on `DRST` to DSP. Neither the register writes nor the simulator measure PANEL reset timing.
- **Inbound (`vector_rxi5` `0x2605a`, `panel_rx_dispatch` `0x261be`):**
  - Handles `0x06` (`ACK`, clears awaiting-ACK bit 3 of `panel_link_flags` `0xff202f` and startup trigger bits 7..6 of `panel_tx_trigger_flags` `0xff2030`) and `0x15` (`NAK`, sets retry bit 4 of `panel_link_flags`).
  - Assembles `0xf0` (14 B), `0xe0` (6 B), and `0xe1` (2 B) in `panel_rx_frame_buf` (`0xff2c18`), verifies the 8-bit sum checksum (`panel_rx_checksum` `0xff2492`), and dispatches:
    - `0xf0`: validates BCD version bytes (`panel_rx_validate_bcd_ver` `0x26228`), stores `panel_version_major`/`panel_version_minor` (`0xff2006`–`0xff2007`), marks PANEL ready (`panel_link_flags |= 0xa0`), arms the `0x70` power-on message (`panel_tx_trigger_flags |= 0x80`), unpacks initial inputs (`panel_rx_unpack_e0_inputs` `0x2624e`, `panel_rx_unpack_e1_encoders` `0x2628a`), and syncs encoder baselines (`panel_encoders_sync_baseline` `0x0b4e4`).
    - `0xe0`: inverts the two active-low key bytes (`^ 0xff`) into `panel_keys_port0_raw` (`0xff2476`) and `band_fast_key_bits` (`0xff2477`), stores `panel_adc_an0_raw` (`0xff2474`), `panel_enc3_raw` (`0xff2425`), and `panel_input_bit4_raw` (`0xff2475`), and flags pending ACK (`panel_link_flags |= 0x20`).
    - `0xe1`: stores `panel_enc1_raw` (`0xff241f`) and `panel_enc2_raw` (`0xff2422`) without ACK.
- **Outbound & screen builders (`panel_link_tx_task` `0x21f64`, `panel_tx_build_frame` `0x2200c`, `panel_tx_led_poll` `0x22150`):**
  - Prioritizes single-byte `0x06` ACKs (`panel_tx_send_ack` `0x2212c`), then checks LED changes every 10 base ticks (`panel_tx_led_poll` → `panel_update_led_status` `0x22fb0`, emitting 3-byte `0x31` frames), then builds screen frames every 50 base ticks (`panel_tx_build_frame`) using `panel_build_operating_payload` (`0x225b0`), `memcmp_and_copy` (`0x2a7fa`), and `memcmp_and_copy_short` (`0x2a806`) to suppress unchanged redraws.
  - Emits all 11 PANEL command types with exact wire lengths matching `docs/panel.md`, appending the 8-bit sum checksum (`panel_tx_checksum_sum` `0x222ee`) with up to 3 attempts (`panel_tx_retry_remaining` `0xff248a`):
    - `0x20` (184 B): operating screen (`panel_tx_send_operating` `0x2226c` → `panel_stage_operating_frame` `0x225a2` → `panel_build_operating_payload` `0x225b0`, with DSP bar `0x22804`, softkeys `0x2308e`/`0x23098`, popup toast overlay `panel_build_toast_overlay` `0x234c8` + 15 per-feature toast formatters `0x23946`–`0x23fec`, and 6-char status/VDD badge `panel_format_status_badge` `0x24328`).
    - `0x21` (368 B): spectrum scope (`panel_tx_send_scope` `0x22354` → `panel_build_scope_frame` `0x25d96` / `panel_scope_buf_clear_367` `0x22582`).
    - `0x40` (386 B): numbered menu list (`panel_build_menu_screen` `0x252f8`).
    - `0x42` (380 B): list & text editor (`panel_build_cw_text_screen` `0x253c0`, `panel_build_memory_list_screen` `0x255b4` + row/channel formatters `0x25910`–`0x25b50`, and `panel_build_qmb_list_screen` `0x25b68`, selected by `panel_list_screen_flags` `0xff2032`).
    - `0x43` (293 B): popup icon grids (`panel_build_meter_agc_select_screen` `0x2447e`, `panel_build_function_grid_screen` `0x24690`, `panel_build_band_select_screen` `0x24f54`, `panel_build_mode_select_screen` `0x250d8`, `panel_build_factory_reset_screen` `0x25206`, selected by `panel_popup_screen_flags` `0xff2031`).
    - `0x70` (381 B): power-on message (`panel_build_startup_message` `0x25e90` / `panel_tx_frame_buf_clear_380` `0x2258e`).
    - `0x71` (102 B): Version Info 4-line screen (`panel_build_version_info_screen` `0x25ee4` + BCD formatters `0x25f7e`/`0x25f86`, gated by `panel_special_mode_flags` `0xff2045` bit 1).
    - `0x72` (242 B): service alignment `ADJ` quick-list (`panel_build_service_adj_screen` `0x25cfa`).
    - `0x74` / `0x76` (3 B): LCD/LED hardware test (`panel_test_mode_flags` `0xff2033`) and `WRITE MODE` (`panel_special_mode_flags` `0xff2045`).

### PANEL update bridge

With no ready frame, stock MAIN's boot check can time out into the bridge even without a running PANEL application. See the [stock CPU regression and limits of recovery](recovery.md). This does not verify programming on hardware.

- **PANEL firmware-update passthrough bridge (`panel_firmware_passthrough_bridge` `0x26310`):** Reconfigures SCI5 (`panel_sci5_passthrough_init` `0x26410`) and SCI4 (`cat_sci4_passthrough_init` `0x2644a`) to polled 8N2 (`BRR = 0x23`) and bidirectionally forwards raw bytes between the PC USB/CAT port and PANEL while servicing power/watchdog ticks. Either receive error path goes to `0x263e8`, not back to polling. See [why short replies can work while long ones fail](panel-relay.md).

## MAIN ↔ DSP command queue (SCI2)

- **UART setup (`dsp_sci2_init` `0x1f214`, `dsp_sci2_enable_rx` `0x1f1fe`):** `io_smr_2 = 0x00` (8N1), `io_brr_2 = 0x11` (17), `io_scr_2 = 0x70`, `io_scmr_2 = 0xf2`. [Link setup](main-dsp-protocol.md#when-main-queues-the-dvs-initialization-command) copies seven width defaults, queues the version query and checks bit 0 of `dsp_link_flags` before queuing any DVS initialization request.
- **100-slot outbound queue (`dsp_tx_queue_buf` `0xff2d54`, 300 bytes):** `dsp_queue_push` (`0x1f0ec`, 32 callers) enqueues 3-byte `[cmd, arg_lo, arg_hi]` entries indexed by `dsp_tx_queue_head` (`0xff2d53`) and `dsp_tx_queue_count` (`0xff2d52`, dropping the oldest entry if full at 100).
- **Dequeue & framing (`dsp_tx_dequeue_and_send` `0x1ef5c`, `vector_txi2` `0x202b2`):**
  - Pops one entry into `dsp_tx_frame_buf` (`0xff2e86`–`0xff2e88`), arms 3 attempts (`dsp_tx_retry_remaining` `0xff2e80`) and a 15-tick timeout (`dsp_tx_ack_timeout` `0xff2e81`).
  - Four 1-byte poll/query commands are sent directly via `io_tdr_2` and expect a 2-byte reply (`dsp_rx_expect_mode` `0xff2d43`): `0xa1` (mode 1, RX level every 30 ticks via `dsp_poll_rx_level_a1` `0x1f2c6`), `0xa2` (mode 3, RX status every 50 ticks via `dsp_poll_status_a2` `0x1f308`), `0xa5` (mode 5, TX processor level via `dsp_poll_tx_proc_a5` `0x1fb3e`), and `0xf0` (mode 6, version query queued by `dsp_link_init` `0x1f158`).
  - All other commands stream 3 bytes via `vector_txi2` and wait for a single `0x06` ACK in `vector_rxi2` (`0x2031e`). Timeout sets retry bit 6 of `dsp_link_flags` (`0xff202c`); receiving `0x15` NAK after DSP link-up triggers `vector_wovi` (`dsp_link_timeout_tick` `0x1f05c`).
- **Filter-width queue connection (`dsp_queue_filter_width` `0x1f360`):** Called by `vfo_frequency_synth_task` (`0x26484`), selects the active mode's bandwidth code via per-mode selectors (`0x1f4b2` LSB, `0x1f4f0` USB, `0x1f560` `cw_width_selector`, `0x1f5c0` RTTY, `0x1f5fe` DATA, `0x1f63c` AM, `0x1f654` FM), compares against the 7 per-mode cached codes at `0xff2d4a`–`0xff2d50` (which includes `cw_last_queued_width` at `0xff2d4c` and the `cw_request_decision` slice at `0x1f3f8` from the [CW WIDTH study](studies/cw-width.md)), and pushes DSP commands `0x32`–`0x38` (`0x34` for CW) through `dsp_queue_push`.
- **Inbound (`vector_rxi2` `0x2031e`, `dsp_rx_dispatch` `0x203de`):** Averages `0xa1` replies into `dsp_rx_smeter_avg` (`0xff2d44`), passes `0xa2` to `0x1f358`, stores `0xa5` in `dsp_rx_tx_meter_raw` (`0xff2d49`), and stores `0xf0` replies in `dsp_version_minor`/`dsp_version_major` (`0xff2005`/`0xff2004`) while setting DSP-ready bit 7 of `dsp_link_flags`. These four expected reply modes take priority over the [`0xc7` DVS notification handler](main-dsp-protocol.md#dvs-notifications-on-main).

## Persistent SPI FRAM storage (`data/map/MAIN-01-10/storage.tsv`)

MAIN stores persistent settings, VFO/band records, memories, and alignment data in an external 32 KiB SPI FRAM (addresses `< 0x8000`) accessed over bit-banged Port F (`io_pfdr` bit 0 = `/CS`, bit 1 = `MOSI`, bit 2 = `/WP`, bit 3 = `SCK`; `io_portf` bit 4 = `MISO`):

- **Bit-banged SPI:** `fram_spi_write_byte` (`0x391c`) and `fram_spi_read_byte` (`0x3954`).
- **Read primitives:** `fram_read_byte` (`0x3762`) and `fram_read_block` (`0x379c`) mask IRQ2 (`io_ier` bit 2), assert `/CS`, send SPI `READ` (`0x03`) + 16-bit big-endian address, read 1 or `r2` bytes, and restore `/CS` and IRQ2.
- **Write primitives:** `fram_write_byte` (`0x37e2`, 21 callers) and `fram_write_block` (`0x387c`, 15 callers) mask IRQ2, send `WREN` (`0x06`), release `/WP`, unprotect via `WRSR` (`0x01 0x02`), send `WRITE` (`0x02`) + 16-bit address + payload, re-protect (`WRSR 0x01 0x0e`), pull `/WP` low, send `WRDI` (`0x04`), and restore `/CS` and IRQ2.
- **Settings & VFO persistence:** `vfo_save_active_to_fram` (`0x2b72`), `vfo_flush_to_fram` (`0x2c2c`), `fram_save_memory_channel` (`0x312e`, FRAM `0x273b`), `fram_save_vfo_mode_flags` (`0x266e`, FRAM `0x150`), `fram_save_fast_lock_flags` (`0x2682`, FRAM `0x152`), and `fram_save_setting_16c` (`0x2728`, FRAM `0x16c`).

## Where to look next

All 16 main-loop tasks have names. See the [subsystem matrix](status.md#subsystem-comprehension-matrix) for remaining questions. A name in the map is not a test of hardware behavior.
