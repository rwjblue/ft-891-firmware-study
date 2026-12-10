# DSP 02-05 firmware architecture, peripherals and UART0 protocol

The FT-891's **DSP `02-05`** image (`AH065_V0205.dat`, decoded 256 KiB L2 RAM image `AH065_V0205.bin`, SHA-256 `158d8fa0f207fd201089e72b8bdfca383b5acc7690d8af38e1007b2b23ec68ba`) runs on a **Texas Instruments TMS320C674x** (TMS320C6745/C6747 peripheral map) DSP loaded into internal L2 SRAM at `0x11800000`–`0x1183ffff`. Every firmware finding below is `stock-binary` verified against the decoded L2 image and TI hardware documentation (`manual`); **none of the DSP routines below have been modified or bench-tested on a physical radio (`bench`)**.

## Boot, C runtime and main loop (`data/map/DSP-02-05/runtime.tsv`)

- **Entry & C runtime:** The TI boot-table entry point `dsp_entry_c_int00` (`0x11816f00`) initializes the stack pointer `B15` (`0x11835d20` after 8-byte alignment), the constant near-data pointer **`B14` (`dsp_near_data_base`, `0x11835d28`)**, and floating-point control registers `FADCR`/`FMCR = 0`. It then calls `dsp_auto_init` (`0x118164e0`) to unpack `.cinit` records from `dsp_boot_sec5` (`0x11817400`), invokes `dsp_args_main` (`0x11817100`) → **`dsp_main` (`0x11815000`)**, and falls back to `dsp_exit` (`0x118165c0`).
- **Compiler & DSP helpers:** All five high-fan-in (`>=10` callers) routines are mapped: TI CGT `-ms` out-of-line prolog/epilog helpers `c6xabi_push_rts` (`0x11817380`, 44 callers via `CALLP ..., A3`, returns via `B.S2 A3`) and `c6xabi_pop_rts` (`0x11817360`, 43 callers), the shared 2nd-order floating-point biquad kernel `dsp_biquad_iir_section` (`0x11811aa8`, 24 callers / 139 call sites), `dsp_memset` (`0x11816780`, 14 callers), and `c6xabi_divf` (`0x11816fe0`, 13 callers; entry helper `c6xabi_divf_entry` `0x11816f80`) alongside `c6xabi_fixfi` (`0x11816e00`).
- **Linear addressing & constant `DP`:** Zero instructions in `DSP-02-05` write `AMR` (keeping hardware reset `AMR = 0`, linear addressing across `A4..A7`/`B4..B7`), and `dsp_entry_c_int00` is the sole initialization of `B14 = 0x11835d28`.
- **Main loop (`dsp_main`, `0x11815000`):** Initializes PSC1, INTC/ISTP (`dsp_intc_global_enable` `0x11815d84`), PLLC0 (`dsp_pllc0_init` `0x11814258`, `PLLM = 0x27`), PINMUX/GPIO (`dsp_pinmux_gpio_init` `0x11816860`), EMIFA (`0x68000004`/`0x68000010`), McASP0/PSC (`dsp_mcasp0_psc_init` `0x1180f810`), Timer64P2 (`dsp_timer2_init` `0x11812d68`), ePWM1 (`dsp_epwm1_init` `0x11814e84`), SPI1 (`dsp_spi1_init` `0x1181306c`), UART0 (`dsp_uart0_setup` `0x11817200`), all DSP signal-processing modules, and `dsp_mcasp0_edma_start` (`0x1180f9c0`), then loops forever calling:
  1. `dsp_uart0_cmd_task` (`0x1180eb20`) — MAIN ↔ DSP UART0 command/poll parser and async notification sender.
  2. `dsp_main_process_task` (`0x11804a84`) — main-loop signal-processing and parameter-update pass.

## Interrupts and peripheral MMRs (`vectors.tsv`, `registers.tsv`)

All five active ISTP interrupt slots (`INT4`–`INT8`) are mapped to their C64x+ INTC events and hardware peripherals via `dsp_intc_map_event` (`0x11815cc8`), `dsp_intc_event_clear` (`0x11815d20`), and `dsp_intc_enable_int` (`0x11815d38`):

| ISTP slot | ISR address | INTC event | Peripheral | Role (`stock-binary`) |
| --- | --- | --- | --- | --- |
| `INT4` | `dsp_isr_int4` (`0x11812ae0`) | `0x19` (`T64P2_ALL`) | Timer64P2 (`0x01f0c000`) | Periodic tick: startup ready countdown (`dsp_boot_ready_countdown` `0x11835e54`), GPIO6/7 bit 24 heartbeat toggle, and EDMA3CC (`0x01c02268`/`0x01c02270`) watchdog recovery. |
| `INT5` | `dsp_isr_int5` (`0x11803b98`) | EDMA3CC | EDMA3CC (`0x01c00000`) | Audio DMA completion handler (updates PaRAM0 `DST` `0x01c0400c` and processes audio frames). |
| `INT6` | `dsp_isr_int6` (`0x1180f454`) | `0x26` (`UART0_INT`) | UART0 (`0x01c42000`) | MAIN ↔ DSP serial link ISR: pushes received `RBR` bytes into `dsp_uart0_rx_buf` (`0x11833248`) and drains `dsp_uart0_tx_buf` (`0x11833222`) via `dsp_uart0_tx_drain` (`0x1180f100`). |
| `INT7` | `dsp_isr_int7` (`0x11812e20`) | `0x2b` (`SPI1_INT`) | SPI1 (`0x01f0e000`) | SPI1 serial transfer ISR reading `SPIINTVEC1` (`0x01f0e064`) and servicing `SPIDAT0` (`0x01f0e038`). |
| `INT8` | `dsp_isr_int8` (`0x1180f6c0`) | `0x3d` (`MCASP0_INT`) | McASP0 (`0x01d00000`) | McASP0 RX/TX status & error ISR (`dsp_mcasp0_rx_status` `0x118098a0`, `dsp_mcasp0_tx_status` `0x11809540`). |

All 24 genuine TMS320C6745/C6747 peripheral register addresses referenced in DSP `02-05` (across INTC, EDMA3CC, PSC0/1, PLLC0, SYSCFG PINMUX/CFGCHIP, UART0, McASP0 + AFIFO, GPIO, ePWM1, Timer64P2, and SPI1) are cataloged with `manual` evidence in `data/map/DSP-02-05/registers.tsv`.

## MAIN ↔ DSP UART0 protocol & parameter register bank (`uart-link.tsv`)

`dsp_uart0_setup` (`0x11817200`) configures UART0 (`0x01c42000`) for 8N1 (`LCR = 3`, divisor `0x012c` = 300) with 32-byte circular TX (`0x11833222`) and RX (`0x11833248`) buffers.

`dsp_uart0_cmd_task` (`0x1180eb20`) drives a 3-state byte parser (`dsp_cmd_parser_state` `0x11832008`) backed by a **128-entry `uint16_t` register bank** at **`dsp_reg_table` (`0x1183200c`)** indexed directly by **`opcode & 0x7f`** (`address = 0x1183200c + 2 * (opcode & 0x7f)`), gated by a 128-entry write-enable mask **`dsp_reg_valid_mask` (`0x1183210c`)** initialized by `dsp_cmd_table_init` (`0x1180ef84`):

- **1-byte polls (`opcode >= 0x80`):**
  - `0xf0`: sets `dsp_link_ready` (`0x1183220c = 1`) and replies `[0x05, 0x02]` (DSP version `02-05`).
  - `0xa1`: calls `dsp_smeter_update` (`0x118080a8`) and replies with the 2 bytes of `dsp_reg_smeter` (`0x1183204e`, slot `0x21`).
  - `0xa5`: calls `dsp_tx_proc_meter_update` (`0x11809f80`) and replies with the 2 bytes of `dsp_reg_tx_comp_meter` (`0x11832056`, slot `0x25`).
  - `0xa2` (and any other poll): returns the 2 bytes of `dsp_reg_table[opcode & 0x7f]` (`dsp_reg_a2_status` `0x11832050` for `0xa2`).
- **3-byte commands (`opcode < 0x80`):** Latches `[opcode, arg_lo, arg_hi]`, writes `(arg_hi << 8) | arg_lo` into `dsp_reg_table[opcode]` **only when `dsp_reg_valid_mask[opcode] != 0`**, and always queues `0x06` ACK via `dsp_uart0_tx_push` (`0x1180f2e0`).
- **Async notifications:** `dsp_uart0_cmd_task` also sends 2-byte `[0xc7, status]` notifications back to MAIN for DVS voice-memory state transitions.
- **Resolution of open MAIN → DSP opcodes from [MAIN DSP protocol](main-dsp-protocol.md):**
  - **`0x3d` (`dsp_reg_agc_atten`, `0x11832086`):** Write-enabled and read directly inside `dsp_agc_update` (`0x11807a48`) alongside `0x3c` (`dsp_reg_agc_enable`) and `0x3e` (`dsp_reg_band_gain`), converting `(val - 0xff)` through the dB-to-linear helper (`0x118151ac`).
  - **`0x39`, `0x3a`, `0x3f`, `0x49`:** Cleared (`0`) in `dsp_reg_valid_mask` (`0x1183210c`) — DSP `02-05` sends `0x06` ACK and ignores their payloads.
  - **`0x52` (`dsp_reg_cmd_52`, `0x118320b0`):** Write-enabled (`1`) in `dsp_reg_valid_mask` (`0x1183210c`); consumer routine still to be traced.

## RX IF filter bank and `CW → SSB → CW` mode switching (`filters.tsv`)

Tracing DSP `02-05`'s RX IF filter pipeline (`0x118024d0`–`0x11803a0c`) directly answers the DSP-side static question from [CW WIDTH across mode switches](studies/cw-width.md):

1. `dsp_rx_if_filter_init` (`0x11803a0c`) zeroes the `0x7e0`-byte filter state block at `0x1182db8c` and fills the 10-entry per-mode cached width array `dsp_rx_filter_cached_widths` (`0x1182db8e`) with sentinel `999` (`0x3e7`).
2. `dsp_rx_if_filter_run` (`0x118037ec`) checks `dsp_reg_rx_mode` (`0x1183206e`, opcode `0x31`) against `dsp_rx_filter_active_mode` (`0x1182db8c`). Whenever the mode changes, it calls **`dsp_rx_if_filter_mode_change` (`0x11802f04`)**.
3. `dsp_rx_if_filter_mode_change` (`0x11802f04`) latches the new mode into `dsp_rx_filter_active_mode`, **writes `999` (`0x3e7`) into `dsp_rx_filter_cached_widths[new_mode]`** (via a parallel execute packet at `0x11802f60`–`0x11802f66`, which requires reading the parallel packet semantics rather than default sequential C lifting), and zeroes the filter delay lines.
4. Immediately afterward, `dsp_rx_if_filter_run` dispatches on the active mode (`0x1181ebe4` switch table):
   - LSB (`0x32` → `dsp_rx_if_filter_lsb_width` `0x11802718` → `dsp_rx_if_filter_ssb_build` `0x118024d0`)
   - USB (`0x33` → `dsp_rx_if_filter_usb_width` `0x11802698` → `dsp_rx_if_filter_ssb_build` `0x118024d0`)
   - CW (`0x34`), RTTY (`0x35`), DATA (`0x36`) → `dsp_rx_if_filter_cw_rtty_data_build` (`0x118028a0`)
   - AM (`0x37` → `dsp_rx_if_filter_am_width` `0x11802c68`), FM (`0x38` → `dsp_rx_if_filter_fm_width` `0x11802798`)
5. **Implication for `CW → SSB → CW` (`stock-binary`):** Because `dsp_reg_cw_width` (`0x11832074`) is never cleared on a `0x31` mode change and `dsp_rx_if_filter_mode_change` invalidates `dsp_rx_filter_cached_widths[CW] = 999` upon returning to CW, `dsp_rx_if_filter_run` sees `dsp_reg_cw_width != 999` and **rebuilds the CW filter from the preserved CW width code even when MAIN does not resend opcode `0x34`**. On-radio receive-only verification (`bench`) in [CW WIDTH across mode switches](studies/cw-width.md#receive-only-bench-card--still-open) remains the final check on physical hardware.

Additional opcode-anchored DSP subsystem entry points mapped in `data/map/DSP-02-05/filters.tsv` include `dsp_apf_update` (`0x11805c60`, `0x69`), `dsp_auto_notch_update` (`0x11806ccc`, `0x46`), `dsp_agc_update` (`0x11807a48`, `0x3c`–`0x3e`), `dsp_nb_update` (`0x11808308`, `0x71`–`0x72`), `dsp_tx_proc_update` (`0x11809e00`, `0x56`), `dsp_dvs_dispatch` (`0x1180adb8`, `0x47`), `dsp_manual_notch_update` (`0x1180afc0`, `0x3b`), `dsp_cw_tx_wave_shape_update` (`0x1180c240`, `0x5a`), `dsp_dnr_update` (`0x1180da0c`, `0x45`), `dsp_scope_gain_update` (`0x1180e0d0`, `0x70`), `dsp_rx_lcut_update` (`0x11810b00`, `0x67`–`0x68`), `dsp_rx_hcut_update` (`0x118112c4`, `0x65`–`0x66`), `dsp_contour_update` (`0x11811d60`, `0x4a`–`0x4c`), and `dsp_tx_passband_update` (`0x11813164`, `0x51`/`0x55`).
