# MAIN 01-10 RF frontend, TX/RX sequencer, tuner, scope and hardware timers

MAIN `01-10` drives the FT-891's RF synthesis, TX/RX relay/carrier sequencing, AF/RF/squelch hardware, FM CTCSS/DCS tone codec, ATAS-120A motorized antenna controller, FC-50 external tuner on SCI6, and 191-bin spectrum scope sweep across six dedicated main-loop tasks and TPU4 (`vector_tgi4a`). Every address, bit mask, hardware port, and state machine below is `stock-binary` verified against decoded `AH065_M_V0110.bin` (SHA-256 `ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`; see [evidence levels](sources.md#evidence-levels)).

## TX/RX sequencer and CTCSS/DCS (`data/map/MAIN-01-10/tx-rx.tsv`)

- **12-state TX/RX sequencer (`tx_rx_sequencer_task`, `0x02e64e`; `tx_rx_seq_state` `0xff23fc`; accessor `tx_rx_get_state` `0x02ee96`):**
  - Polls three active-low hardware TX inputs on `io_port2` every pass: bit 7 MIC PTT (`tx_poll_mic_ptt` `0x02f06c` → `mox_flags` bit 7), bit 4 DATA/RTTY PTT (`tx_poll_data_ptt` `0x02f0a6` → `cw_spot_flags` bit 1), and bit 6 TX-REQ (`tx_poll_tx_req` `0x02f0e0` → `mox_flags` bit 3).
  - Drives four hardware control pins on `io_phdr`: bit 0 RX-enable (`rx_enable_pin_set` `0x02f058` / `rx_enable_pin_clear` `0x02f062`), bit 1 TX relay (asserted in state 1 when in-band and not inhibited, cleared in state 6), bit 2 TX carrier/RF key gate (`tx_carrier_gate_update` `0x02edc6`), and bit 3 RTTY FSK shift (`tx_rtty_shift_update` `0x02ef0e` from `io_port2` bit 5 with Menu polarity `0xff8da2` bit 2).
  - **States `0..11`:** `0` RX idle (arbitrates ATAS TX `0xff2054` bit 4, external tuner TX `wait_tuner_flags` bits 7..6, DVS, TX-REQ, MIC/DATA PTT, MOX, CW key, 1750 Hz tone, CAT TX, and panel/VOX; validates TX band via `tx_band_check_update` `0x02eed2`; clears `io_phdr` bit 0 and sets `tx_rx_delay_timer = 4`), `1` 4-tick pre-TX delay (`tx_rx_delay_tick` `0x02eef4`, asserts `io_phdr` bit 1 TX relay, arms `cw_get_qsk_delay() + 5`), `2` post-relay + DSP TX-ACK wait (`dsp_link_flags` bit 2), `3` active TX (updates carrier gate, FSK shift, and TX monitor audio mute gate `0x008b10`, aborts on PLL unlock `swr_display_flags` bit 6 setting `rx_busy_flags` bit 4 or TOT `rx_busy_flags` bit 3), `4` FM DCS turn-off code delay (`0xab` = 171 ticks), `5` CW semi-break-in hang (`0xff23de = cw_get_bkin_delay()`), `6` 4-tick PA decay (drops TX relay, signals DSP RX via `dsp_queue_tx_rx_state`, triggers RX synth with `cw_force_request_flags |= 0x40`, sets `tx_rx_delay_timer = 5`), `7` 5-tick RX recovery delay, `8` RX restore (`io_phdr |= 1`, restores RX CTCSS/DCS via `ctcss_dcs_sync_mode`, resets APO, returns to `0` or lockout state `10`), `9` fast-rekey / RX-recovery branch, `10` TX lockout wait until all PTT/key/MOX inputs release, `11` boot-time TX-interlock check (mirroring `tx_boot_interlock_check` `0x02ec9e`).
- **CTCSS / DCS codec (`vector_tgi4a` `0x02c97c` & `ctcss_dcs_sync_mode` `0x02c8d6`):**
  - `ctcss_dcs_sync_mode` (`0x02c8d6`, 7 callers) configures RX or TX tone squelch from `vfo_rx_option_flags` bits 5..4 (`0` = TX ENC, `1` = TSQL CTCSS, `2` = DCS).
  - `vector_tgi4a` (`0x02c97c`) selects between CTCSS (`ctcss_isr_flags` `0xff2052` bit 7 == 0) and DCS (`bit 7 == 1`):
    - `ctcss_tx_dac_isr` (`0x02c9dc`): DDS sine generator (`ctcss_dds_phase += ctcss_dds_step`) writing `sidetone_sine_table` directly to `io_dadr1` (DAC channel 1).
    - `ctcss_rx_decode_isr` (`0x02ca18`): shifts `io_portb` bit 0 through a 22-byte window (`0xff8b25`–`0xff8b3a`) to assert/clear CTCSS squelch detect (`ctcss_isr_flags` bit 5).
    - `dcs_tx_dac_isr` (`0x02cfb6`): clocks a 23-bit DCS codeword (`0xff8b5a`–`0xff8b5c`, polarity `0xff8d8f` bit 7) through shaped edge tables (`0x02d100`/`0x02d109`) onto `io_dadr1`.
    - `dcs_rx_decode_isr` (`0x02d112`): oversamples `io_portb` bit 0 (polarity `0xff8d8f` bit 6) across 23 bytes, matches against 11 precomputed rotations via popcount table `0x02d548`, and updates DCS squelch detect (`dcs_isr_flags` bit 2).

## RF synthesis, Port A bus and AF/RF/squelch control (`data/map/MAIN-01-10/rf-synth.tsv`)

- **Port A (`io_padr`) shared serial control bus:** Uses bit 6 (`DATA`), bit 5 (`CLK`), bits 4..3 (2-bit bus mux), and bits 2..0 (3-bit chip select / latch):
  - `port_a_select_pll_bus` (`0x029204`, bits 4..3 = `00`), `port_a_select_dds_bus` (`0x029218`, bits 4..3 = `01`), and `port_a_select_rf_bus` (`0x02922e`, bits 4..3 = `10`).
  - `port_a_shift_byte_msb` (`0x02930c`, thunk `0x0292ee`, 9 callers) set up an eight-bit transfer through `port_a_shift_bits` (`0x029314`). The same loop clocks four bits for an [audio DAC address](#fm-deviation-on-port-a). Both use the short busy-wait delay `delay_bus_pulse` (`0x02a856`, alongside 10×14-iteration `delay_short_loop` `0x02a844`).
  - `rf_bus_write_16` (`0x02c544`, 10 callers — completing **47 / 47** high-fan-in functions in MAIN) acquires the RF bus (`0x02922e`), shifts 2 bytes via `0x029314`, and pulses `port_a_latch_strobe` (`0x029288`).
- **PLL + dual-AD9834 DDS synthesis (`vfo_frequency_synth_task` `0x026484`):**
  - Converts 32-bit Hz to 4-byte BCD via `freq_hz_to_bcd` (`0x027aa0`), computes LO/IF frequency targets in `synth_calc_lo_targets` (`0x028cbc`), computes PLL dividers in `pll_calc_dividers` (`0x0286c8`), and programs three RF synthesizer chips over Port A:
    - `pll_program_1st_lo` (`0x028366`): integer-N 1st-LO PLL registers (`0xff2382`..`0xff2386`).
    - `dds_calc_1st_lo_word` (`0x028ba8`) + `dds_program_1st_lo_ref` (`0x028454`): 28-bit AD9834-format control (`0x2200`) + FREQ0 writes (`0x40xx`) referenced to the `69,450,000 Hz` (`0x0423b910`) 1st IF.
    - `dds_calc_2nd_3rd_lo_words` (`0x028c3e`) + `dds_program_2nd_3rd_lo` (`0x028526`): second 28-bit AD9834-format DDS with FREQ0 (`0x40xx`, `0xff2348`) and FREQ1 (`0x80xx`, `0xff234c`).
- **AF gain, RF/SQL encoder and audio mute (`af_rf_sql_control_task` `0x0295e0`):**
  - `af_gain_dac_update` (`0x02c560`) filters `panel_adc_an0_raw` (deadband > 3), arbitrates `cat_af_gain_value` and TX monitor/mute gating, and writes `io_dadr0` (DAC channel 0, clamping values `< 8` to `0`).
  - `rf_sql_encoder_update` (`0x0298a0`) integrates `panel_enc3_raw` deltas (`rf_sql_enc_prev` `0xff2424`) into RF gain (`0..30`, `0xff8d1e`) or squelch (`0..100` in steps of 5, `0xff8d1c`/`0xff8d1d`), synced via `rf_gain_sync_override` (`0x0299aa`).
  - `rx_mute_gate_update` (`0x029616`), `rx_mute_arm_timer` (`0x02968a`), `rx_squelch_gate_update` (`0x0296e2`), and `rx_audio_mute_assert` (`0x029776`) drive the hardware RX audio mute pin (`io_phdr` bit 4) and update `rx_busy_flags` bit 0 via `rx_busy_flag_update` (`0x029aa2`).

### AM and FM selection on Port D

**MAIN distinguishes AM from FM on two outputs even when both use DSP
code 5.** The [DSP mode command](main-dsp-protocol.md#rx-and-tx-mode-commands-0x31-and-0x51)
and the [deviation setting](#fm-deviation-on-port-a) are not the only
controls. MAIN 01-10 also writes the following values to Port D
(`0xffff5c`), masked here to bits 5 and 4:

| Effective MAIN ID | PD5 (FM) | PD4 (AM) | Masked value |
| --- | ---: | ---: | ---: |
| 4 | 0 | 1 | `0x10` |
| 5 | 1 | 0 | `0x20` |
| 0–3, 6–9 | 0 | 0 | `0x00` |

**Stock CPU check.** [The isolated probe](../sim/tests/mode_gpio.rs)
executes `0x280dc` through return, including both mode lookups and the
inline switch. It supplies registers, RAM and port bytes. The first lookup
uses the low nibble of `0xff2070`, then the [effective TX mode helper](main-dsp-protocol.md#tx-passband-command-0x55)
at `0x2695c`, even when the TX flag is clear. The resulting ID indexes
`0x28342`. Bit 7 selects FM; only if clear does bit 6 select AM. Changing
just the table read for IDs 4 and 5 exercises all four bit pairs, including
both set. These eight controls are not additional radio settings.

The writes are separate. Starting with the AM bit set and requesting FM
produces `0x10 → 0x30 → 0x20` because PD5 is written first. Starting with
FM and requesting AM gives `0x20 → 0x00 → 0x10`. These are register states,
not measured pulses. The full Port D write order is 6, 7, 5, 4, 3, 2, 1, 0.
A mismatch between PD6/PD7 and their cache sets PM2 and reloads a timer;
the AM/FM pair is not part of that comparison.

The final switch at `0x28244` rereads the **original** mode for PD1/PD0.
For example, forcing an FM input to effective ID 2 clears PD5/PD4 but still
selects the FM menu pair in bits 3..2 of `0xff8d9e`. The same command as
[the deviation check](#fm-deviation-on-port-a) covers 327,680 stock calls:
10 mode IDs × 32 override combinations × four initial select/cache pairs ×
256 patterns varying menu and option bytes together.

**Paired simulator check.** Run
`mise exec -- python -m sim.tests.verify_mode_selection /path/to/decoded`
with MAIN 01-10 and PANEL 01-01. [The test](../sim/tests/verify_mode_selection.py)
checks both direction bits (`0xfffb8c`) and data bits after CAT selection,
during simulated MIC PTT and after release in 12 cycles. Both widths of AM
and FM retain their own select throughout those samples. In the separate
RX sequence the select changes even when no new `0x31` is queued. DSP is
mocked; the port observations come from MAIN, not the mock.

**Pin identities (`manual`).** Renesas H8SX/1653 Group Hardware Manual,
Rev. 1.00, Table 1.1 and §9.2.7, identifies PD5 and PD4 as pins 27 and 28
in the 120-pin package and describes their single-chip output setting.
Yaesu's FT-891 Technical Supplement EH065H90D labels those Q1022 nets FM
and AM respectively on every MAIN drawing (PDF pp. 28, 31, 34, 37).
This connects the software selections to the schematic. It does not show
pin voltages, prove the complete audio path or require a DSP code 6.

### ATT and IPO selection on Port D

**Stock MAIN `01-10` maps the four `(ATT, IPO)` UI/CAT combinations onto only
three `(PD6, PD7)` output states on Port D (`0xffff5c`).** Inside
`rf_frontend_gpio_update` (`0x0280dc`), MAIN reads the working VFO's `ATT` bit
(`0xff2074` bit 0: `0` = OFF / `RA00`, `1` = ON / `RA01`) and `AMP` / `!IPO`
bit (`0xff2076` bit 1: `1` = `IPO` OFF / `AMP` ON / `PA01`, `0` = `IPO` ON /
`AMP` OFF / `PA00`), then writes `PD6` followed by `PD7`:

| UI / CAT state (`ATT`, `IPO`) | `0xff2074` bit 0 | `0xff2076` bit 1 | `PD6` (`0x40`) | `PD7` (`0x80`) | `io_pddr & 0xc0` | Cache (`0xff2014` bits 1..0) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `ATT` OFF (`RA00`), `IPO` OFF / `AMP` ON (`PA01`) | 0 | 1 | 0 | 1 | `0x80` | `0b01` (`1`) |
| `ATT` OFF (`RA00`), `IPO` ON / `AMP` OFF (`PA00`) | 0 | 0 | 1 | 1 | `0xc0` | `0b11` (`3`) |
| `ATT` ON (`RA01`), `IPO` OFF / `AMP` ON (`PA01`) | 1 | 1 | 1 | 1 | `0xc0` | `0b11` (`3`) |
| `ATT` ON (`RA01`), `IPO` ON / `AMP` OFF (`PA00`) | 1 | 0 | 1 | 0 | `0x40` | `0b10` (`2`) |

Stock MAIN `01-10` **never emits `(PD6 = 0, PD7 = 0)` (`0x00`)** as a steady
state, and both single-button states (`IPO`-only and `ATT`-only) write the
exact same `(PD6 = 1, PD7 = 1)` (`0xc0`) pair. As noted above, the Port D
writes are separate (`PD6` first, then `PD7`, followed by bits `5..0`), so
transitioning from `ATT` + `IPO` (`0x40`) to normal RX / `AMP1` (`0x80`)
briefly writes `(PD6 = 0, PD7 = 0)` (`0x40 → 0x00 → 0x80`) before setting
`PD7`.

**`PM2` blanking pulse and cache behavior (`cpu`).** Immediately after writing
`PD6` and `PD7`, `0x0280dc` compares them against the 2-bit cache in
`synth_change_flags` (`0xff2014` bit 1 = cached `PD6`, bit 0 = cached `PD7`).
Whenever either bit differs from its cached value, MAIN stores the new pair into
`0xff2014` bits `1..0`, sets `io_pmdr` (`0xffee51`) bit 2 (`PM2`), and reloads
`band_change_pulse_timer` (`0xff23d3`) to `14`. Because `IPO`-only and
`ATT`-only both write `(1, 1)`, transitioning directly between `IPO`-only and
`ATT`-only produces no Port D bit change, no `0xff2014` cache write, and no
`PM2` blanking pulse.

**Stock CPU and paired simulator checks (`cpu`).**
[The isolated probe](../sim/tests/mode_gpio.rs) executes `0x0280dc` across
327,680 stock MAIN `01-10` calls covering all four `(0xff2074 bit 0, 0xff2076
bit 1)` pairs and all four initial 2-bit cache seeds (`0..3`), checking every
Port D write, `0xff2014` cache update, `PM2` assertion, and
`band_change_pulse_timer = 14` reload. Run
`mise exec -- python -m sim.tests.verify_dsp_queue /path/to/AH065_M_V0110.bin`
to execute it. [The paired simulator test](../sim/tests/verify_mode_selection.py)
(`mise exec -- python -m sim.tests.verify_mode_selection /path/to/decoded`)
also drives CAT `RA00`/`RA01` and `PA00`/`PA01` across all four combinations on
MAIN `01-10` + PANEL `01-01`, checking both `PD6`/`PD7` output direction bits
(`0xfffb8c & 0xc0`), the resulting `io_pddr & 0xc0` and `synth_change_flags & 3`
values, and the absent `PM2` pulse on direct `IPO`-only ↔ `ATT`-only switches.

**Pin identities and hardware context (`manual`).** Renesas `REJ09B0413-0200`
Table 1.3 (p. 14 / PDF p. 46) identifies `PD6` as pin 25 and `PD7` as pin 24
on the 120-pin `R5F61653RN50FPV` (pin 26 is `VSS`). Yaesu's *FT-891 Technical
Supplement* (`EH065H90D`) labels `Q1022` pin 25 **`ATT`** and pin 24 **`AMP1`**
identically across all four MAIN lot drawings (`MAIN-1` PDF p. 28, `MAIN-4`
p. 31, `MAIN-7` p. 34, and `MAIN-10` p. 37). On the MAIN RF front end, active-high
`ATT` drives `D1004` → `Q1002` → `Q1008` → mechanical relay `RL1001`
(`FTR-B3GA012Z-B10`, switching in the 12 dB `R1002`/`R1003` resistive attenuator),
and active-high `AMP1` biases `Q1029` (`2SC3356-T2B R24`, `RFAMP1`) and its
PIN-diode switches (`D1022`/`D1031` vs. bypass `D1021`/`D1030`). Under active-high
polarity, `(0, 1)` = normal RX and `(1, 0)` = `ATT` + `IPO` match `PD6 = ATT`
and `PD7 = AMP1`, confirming from `manual` + `cpu` evidence that stock `IPO`-only
`(1, 1)` engages `RL1001` while leaving `RFAMP1` powered rather than bypassing
`RFAMP1`. Optional physical `bench` voltage probing of `RL1001` and `RFAMP1`
remains separate from schematic verification.

### FM deviation on Port A

**MAIN sets a deviation level separately from the DSP mode command.**
The [mode producer](main-dsp-protocol.md#rx-and-tx-mode-commands-0x31-and-0x51)
sends DSP code 5 for both AM and FM. In contrast, the MAIN 01-10 routine at
`0x2be8c` uses TX VFO **options**, not its mode ID. Direct calls with IDs
0–9 all follow the same rule. A write here does not mean FM is selected.

The [H8SX check](../sim/tests/fm_deviation.rs) executes the stock code from
`0x2be8c` through return, including the VFO copy, serial transfer and delays:

1. `vfo_load_tx` (`0x3a24`) copies 90 bytes to `0xff2070`. It chooses B
   when active-B and split (bits 7 and 4 of `0xff8cd3`) differ, A otherwise.
   It also records that choice in bit 3 of `0xff2012`.
2. Read the wide calibration byte at `0xff8c72`. If bit 4 at `0xff2075`
   is set, replace it with the narrow byte at `0xff8c73`. If the tone flag
   (bit 6 at `0xff2073`) is set, multiply by 9 and divide by 10, dropping
   the remainder. For example, 173 becomes 155, not 156.
3. Compare **that result** with `0xff2450`. On equality only, check bit 2
   of `0xff2012`. If clear, return without touching Port A. Otherwise, or
   on a miss, store the result even if unchanged and enter `0x2c0e8`.
4. Set Port A bits 4..3 to `10` and bits 2..0 to select 5. The address
   helper at `0x292d6` shifts **four** bits of 3, low bit first
   (`1, 1, 0, 0`). The value helper at `0x292ee` shifts **eight** bits,
   high bit first. Bit 3 at `0xff2011` is set, then cleared for that change
   of order. Each bit takes three writes to `0xffff59`: set data on bit 6,
   raise clock bit 5, lower it after `0x2a856`. Clearing the select bits
   completes the 39 writes.

Run `mise exec -- python -m sim.tests.verify_dsp_queue /path/to/AH065_M_V0110.bin`
with [verified MAIN](sources.md#decoding-local-main-panel-and-dsp-images).
Of **43,008 trials**, 32,768 cross all byte values, both VFOs, split, width,
tone, cache hit, forced refresh and two seeds in FM. Another 10,240 vary the
whole split/active byte, option bits and mode ID at input 173. The saved
VFOs disagree on both options. The probe supplies RAM and port state and
checks the copy, cache, ordered writes and return stack. The scheduler and
other DAC channels do not run.

**Hardware context (`manual`).** Yaesu's FT-891 Technical Supplement
EH065H90D, PDF p. 7, draws FM modulation from Q1111 through the deviation
control at Q1109 to the FM MOD net at X1003, separate from the DSP codec.
It also shows an FM detector at Q1094. The part numbers disagree: the
block diagram calls Q1109 M62364FP, but the MAIN drawings for all four lot
groups (PDF pp. 28, 31, 34, 37) mark it BU2502FS, with DEV at pins 9–10
and select, clock and data at pins 6–8. The parts list (PDF p. 54) also
specifies BU2502FS. The simulated writes do not identify a fitted part,
measure deviation or establish which analog switches conduct on a radio.

## ATAS-120A and external SCI6 tuner (`data/map/MAIN-01-10/tuner.tsv`)

- **Main-loop task #10 (`atas_tuner_task` `0x01df40`):** Dedicated **ATAS-120A** active tuning antenna controller, active when `atas_get_tuner_select` (`0x01df98`, `0xff8e09 & 7`) selects ATAS. `atas_overcurrent_check` (`0x01dfa4`) monitors `io_porta` bit 7 and triggers `atas_abort_error` (`0x01e2d4`) on stall/overcurrent; `atas_sequencer_step` (`0x01e042`) runs a 16-state (`0..15`, `atas_seq_state` `0xff8b7f`) tuning sequencer comparing `atas_target_freq_hz` (`0xff8b82`, loaded/clamped to ≤ 60 MHz by `0x01e3a6`) against FRAM-saved `atas_last_tuned_freq_hz` (`0xff8cfe`, persisted to FRAM `0x017e` by `atas_save_tuned_freq` `0x01e3c6`), driving motor voltage via `atas_motor_start` (`0x01e372`) / `atas_motor_stop` (`0x01e396`) → `atas_motor_dac_write` (`0x02c53a`, `rf_bus_write_16` channel 10: `0xff` UP, `0x51` DOWN, `0x00` OFF) and requesting TX carrier via `0xff2054` bit 4. `atas_tx_finish_cleanup` (`0x01e00a`) cleans up on TX exit.
- **Main-loop task #9 (`external_tuner_task` `0x02d7dc`) & SCI6 (`tuner_sci6_init` `0x02e3f2`):** Configures SCI6 at 4800 baud 8N2 (`io_smr_6 = 8`, `io_brr_6 = 0x8e`, `io_scr_6 = 0x70`) for the external tuner (FC-50) using 8 top-level states (`ext_tuner_state` `0xff8944`) and sub-state `ext_tuner_substate` (`0xff8945`):
  - Outbound frames start with a `0xff` wake byte (`tuner_sci6_send_wakeup` `0x02e352`) followed by 3-byte command frames (`tuner_sci6_send_freq_cmd` `0x02e30e` sending `0xf0`/`0xf2`/`0xf3` + 16-bit frequency word `0xff8940`, `0x02e2fe` for `0xf1`, or `tuner_sci6_send_3byte` `0x02e326`), streamed by `vector_txi6` (`0x02e5f6`).
  - Inbound bytes in `vector_rxi6` (`0x02e458`) dispatch opcodes `0xa0`–`0xb4` through 21-entry length table `0x02e4d4` and handler table `0x02e4ea` (verified by direct H8SX disassembly of `AH065_M_V0110.bin` since Ghidra leaves indirect jump-table region `0x02e4d4`–`0x02e58a` undefined): `0xa0` (`0x02e53e`, sets `0xff2028` bit 3 & `0xff2027` bit 2 + `wait_timer_start`), `0xa1` (`0x02e554`, sets `0xff2028` bit 2 & clears `0xff2027` bit 2), `0xa2` (`0x02e566`, sets `0xff2028` bit 1 & `0xff2027` bit 1), `0xa3` (`0x02e578`, sets `0xff2028` bit 0 & clears `0xff2027` bit 1), and `0xa4`–`0xb4` (`0x02e588`, drained `rts` no-ops of 1–10 bytes).

## Spectrum scope sweep (`data/map/MAIN-01-10/scope.tsv`)

- **5-state 191-bin sweep (`scope_sweep_task` `0x02a0b2`, `scope_sweep_state` `0xff8a57`):**
  - `scope_calc_span_params` (`0x02a490`) computes `scope_start_freq_hz = center - 95 * scope_step_hz`, and `scope_init_sweep_freq` (`0x02a160`) begins sampling `191` (`0xbf`) bins (`scope_bins_remaining` `0xff8a55`, `scope_bin_index` `0xff8a56`) into `scope_bins_buf` (`0xff8a59`–`0xff8b17`).
  - **States `0..4`:** `0` idle/trigger (`scope_should_sweep` `0x02a2f0`), `1` pre-sweep settle (`5` ticks → `dsp_queue_scope_gain` + `synth_tune_scope_freq` `0x028648`), `2` 15-tick first-bin settle, `3` per-bin loop (waits for the MCU-driven band/RF-switch blanking gate on `io_pmdr` bit 2 to clear and `scope_delay_tick` `0x02a3e4`, stores `adc_scope_level_raw` across `30 kHz..56 MHz`, increments `scope_cur_freq_hz += scope_step_hz`, retunes via `0x028648`), `4` completion (marks `vfo_synth_flags |= 0x80` to restore operating VFO, returns to `0`).
  - **PANEL 151-bin window & periodic timers (`panel_build_scope_payload` `0x025daa`):** Copies a 151-byte (`0x97`) slice starting at `scope_bins_buf + 20 + scope_window_offset` (`0x14 + 0xff8a58`, zeroed on sweep start in `0x02a0d6`). Every pass of `scope_sweep_task`, `scope_timers_tick` (`0x02a520`) runs `scope_dial_excursion_tick` (`0x02a55c`, accumulating dial steps from `0xff8a50` into `0xff8a4e` over a 20-slow-tick countdown in `0xff8a54` and clearing `0xff8a4e` on expiry or span threshold `0x02a5e6`) and `scope_auto_resweep_tick` (`0x02a5f0`, auto-sweep interval countdown setting `0xff204d` bit 6).

## MAIN 01-10 hardware-output inventory and verified stock quirks

Structured tables under `data/hardware/` inventory all 81 MAIN `01-10` hardware outputs, every one now `manual`-verified against Yaesu's *FT-891 Technical Supplement* (`EH065H90D`, `MAIN-10` PDF p. 37, `MAIN-23`/`MAIN-24` pp. 53–54, `DSP-3` p. 83, plus all four MAIN lot drawings pp. 28, 31, 34, 37 for Port D) and Renesas `REJ09B0413-0200` Table 1.3 (pp. 13–17 / PDF pp. 45–49):

- [`main-q1022-outputs.tsv`](../data/hardware/main-q1022-outputs.tsv): all 40 `Q1022` (`R5F61653RN50FPV`) output pins across Ports 1, 2, 6, A, D, F, H, I, and M — including the four UART TXD lines (`P10`/`TDSP`, `P14`/`TPNL`, `P60`/`RXDE`, `PM0`/`TTU`), Port A bus decoder/mux (`PA0`–`PA2` → `Q1037`, `PA3`–`PA4` → `Q1040`/`Q1046`, `PA5`=`SCK`, `PA6`=`SDT`), Port F SPI FRAM (`Q1041` `MB85RS256APNF-G-JNERE1`), `PH5` (`/SPC` → `Q1131` → `RL1003` speaker mute/pop relay), `PH7` (`MINH` → `Q1088` TXAF mic shunt on `Q1097`), `PI4` (`CSFT` → `Q1028` switching `C1082`/`C1083` 10 pF across `X1001`, unused at runtime), `PI6` (`UPDATE` → `J1014`/`J6001` pin 13 → `Q6007` ball `A2`), and `PM4` (`FSP` → `Q1133` → `RL1004` front-panel vs. internal/external speaker relay).
- [`rf-shift-reg.tsv`](../data/hardware/rf-shift-reg.tsv): all 21 fields (24 bits) on `Q1082` (`BU2152FS`, `CK3` pin 2, `DT3` pin 4, `/LE6` pin 30; pins `29..22` = `LPF7..LPF1`, `6m`; pins `21..18, 16..13` = `HF3..HF1`, `MF`, `TP1019`, `VCO3..VCO1`; pins `12..5` = `VOX`, `DATA`, `PBT`, `PBA`, `B-D..B-A`).
- [`dacs.tsv`](../data/hardware/dacs.tsv): all 20 DAC channels — `Q1022` `DADR0`/`DADR1` (pins 107/108, `AFG`/`ENC`), 8 Audio DAC channels on `Q1109` (`BU2502FS-E2`, `/LE5` pin 6, `/SC2` pin 7, `SD2` pin 8: `DOG`, `AVOX`, `DEV`, `DAG`, `VOG`, `TPBG`, `RPBG`, `TOG`), and 10 RF DAC channels on `Q1076` (`BU2505FV-E2`, `LE4` pin 15, `CK2` pin 16, `DT2` pin 17: `A1`=`LLVL`, `A2`=`FREQ`, `A3`=`FFM`, `A4`=`IFG`, `A5`=`TXG`, `A6`=`IALC`, `A7`=`RALC`, `A8`=`FALC`, `A9`=`MICG`, `A10`=`ANCV`).

The following stock MAIN `01-10` hardware-control behaviors are `stock-binary` verified against decoded `AH065_M_V0110.bin` (with `PD0`–`PD7`, `PH7`, and `PM2` also `cpu`-verified in [`sim/tests/mode_gpio.rs`](../sim/tests/mode_gpio.rs), and hardware nets `manual`-verified in `EH065H90D`):

- **Spectrum scope omits `rf_shift_reg_update()` across RX BPF and 1st-LO VCO boundaries (`synth_tune_scope_freq`, `0x028648`):** On every bin of a 191-bin sweep, `0x028648` recomputes `synth_rx_band_index` and `pll_vco_band_sel` (`1`: `≤ 13.9 MHz`, `2`: `13.9–33.0 MHz`, `3`: `33.0–56.0 MHz`), flags VCO bank changes on `panel_refresh_req_flags` bit 0 so `scope_set_bin_settle_delay` (`0x02a2a0`) waits 20 ticks, calls `synth_detect_band_change_and_pulse` (`0x026b5c`, asserting `PM2` for 6 ticks), and reprograms the PLL and both DDS chips — **without ever calling `rf_shift_reg_update()` (`0x027e1c`)**. Any sweep crossing an RX BPF boundary (`1.7`, `9.9`, `20.9`, or `33.0 MHz`) or a 1st-LO VCO boundary (`13.9` or `33.0 MHz`) leaves the `Q1082` RX BPF (`MF`/`HF1..HF3`/`6m`) and VCO (`VCO1..VCO3`) bits stuck on the pre-sweep band until all 191 bins finish and state `4` restores the operating VFO.
- **`PD1`/`PD0` (`SWB`/`SWA`) USB/CAT `RTS`/`DTR` routing matches `Q1021` (`CD4052BPW`) (`rf_frontend_mode_bits_lookup`, `0x028244`):**
  - On `MAIN-10` (PDF p. 37, `manual`), `PD1` (`SWB`, pin 31) and `PD0` (`SWA`, pin 32) drive the `B`/`A` select inputs (pins 9/10) of dual 4:1 analog multiplexer `Q1021` (`CD4052BPW`), whose two halves intentionally swap `RTS` and `DTR`: Mux 1 (`1C=DPTT` → `Q1022` pin 50) wires `1Y0=DAKY`, `1Y1=DTR`, `1Y2=RTS`, whereas Mux 2 (`2C=RSFT` → `Q1022` pin 49) wires `2Y0=SHIFT`, `2Y1=RTS`, `2Y2=DTR`.
  - Accordingly, AM (`06-07`), DATA (`08-10`), FM (`09-03`), SSB (`11-08`), and CW (`07-12`) use Mux 1 (`DAKY`/`OFF → (0, 0)`, `DTR → (0, 1)`, `RTS → (1, 0)`), while **RTTY (`10-05`)** (`menu_opt_str_rtty_key_line` `0x0156ff`: `0=SHIFT`, `1=DTR`, `2=RTS`) emits **`DTR → (PD1=1, PD0=0)` and `RTS → (PD1=0, PD0=1)`** to match Mux 2's physical wiring — an intentional hardware/firmware pairing, not a bug.
  - **Non-atomic writes and raw-mode lookup:** `0x02830c`/`0x02831e`/`0x028330` always write `PD1` before `PD0`, producing transient `(1, 1)` on `(0, 1) → (1, 0)` and `(0, 0)` on `(1, 0) → (0, 1)`. Unlike `PD5`/`PD4`, `0x028244` rereads the **raw** mode ID (`get_operating_mode_id`, `0x026952`) rather than the effective TX mode ID (`0x02695c`).
- **`PD2` (`LSEL`) CTCSS/DCS RX LPF cutoff goes stale on cold boot and `MULTI`-knob scroll:** On `MAIN-10` (PDF p. 37, `manual`), `PD2` (pin 30, `LSEL`) drives `Q1108` (`2SC4081_R`) switching `C1500` on the `Q1162` (`NJM2902V`) CTCSS/DCS RX active LPF, annotated `LPF_SEL H:LOW L:HIGH`. `ctcss_rx_load_filter_coeffs` (`0x02cd12`) sets `ctcss_isr_flags` bit 4 (`PD2 = 1`, low cutoff) for `ctcss_tone_index < 0x14` (`0..19`, `67.0–127.3 Hz`) and clears it (`PD2 = 0`, high cutoff) for `ctcss_tone_index >= 0x14` (`20..49`, `131.8–254.1 Hz`); `dcs_rx_tpu4_start` (`0x02d354`) also sets bit 4 (`PD2 = 1`) for DCS. However:
  - `multi_knob_adjust_dispatch` (`0x00bd20`, cases `0x25` and `0x26`) calls `ctcss_dcs_sync_mode()` without calling `vfo_mark_dirty()`, leaving `PD2` stale when scrolling across `127.3 ↔ 131.8 Hz` until a VFO, mode, or PTT event triggers `rf_frontend_gpio_update()` (`0x0280dc`).
  - `vector_reset` (`0x0007c8`) invokes `vfo_frequency_synth_task()` *before* `ctcss_dcs_boot_init()` without re-marking synth dirty, leaving `PD2 = 0` on cold boot when starting in TSQL (`67.0–127.3 Hz`) or DCS until the next synth refresh.
- **`PH7` (`MINH` TXAF mic shunt) left stale on DVS playback and stop (`0x02950c`, `0x0293d0`, `0x0293d4`):** On `MAIN-10` (PDF p. 37, `manual`), `PH7` (pin 61, `MINH`) drives `Q1088` (`2SC4081_R`) through `R1398` to shunt the `TXAF` microphone path at `Q1097` (`LM2904PW`). `dvs_channel_play_or_toggle` (`0x02950c`), `dvs_stop_and_clear` (`0x0293d0`), and `dvs_clear_state_and_relays` (`0x0293d4`) call `rf_shift_reg_update()` (which updates `rf_frontend_ph7_flag` bit 7 via `rf_shift_reg_build_tx_rx_byte`, `0x027fa2`) without calling `rf_frontend_gpio_update()` (`0x0280dc`), unlike `dvs_tx_start_playback_hook` (`0x029490`).
- **`PM2` (`BLK`) blanking-pulse truncation (`0x026b5c`):** `synth_detect_band_change_and_pulse` (`0x026b5c`) writes `band_change_pulse_timer = 6` (60 ms) unconditionally without taking `max()`, which can truncate an active 140 ms (`14`-tick) ATT/IPO relay blanking pulse armed by `rf_frontend_gpio_update` (`0x0280dc`).
- **RF DAC CH2 (`Q1076` `A2` / `FREQ`, `05-17 REF FREQ ADJ`) 8-bit wraparound (`0x02c254`):** `rf_dac_ch2_if_ref` computes `~(cal_ref_freq_base + menu_ref_freq_adj)` in modular 8-bit arithmetic (`menu_ref_freq_adj` is signed `-25..+25`) without saturation; factory bases `< 25` or `> 230` wrap `0x00 ↔ 0xff` and rail the TCXO control voltage.
- **AF gain DAC (`io_dadr0` / `AFG`) `< 8` floor clamp bypassed during TX/RX ramp (`0x02c66c`):** `af_gain_dac_update` (`0x02c560`) clamps direct writes `< 8` to `0`, but stores the unclamped byte in `af_dac_last_value`; on TX/RX delayed ramp, `rx_tx_mode_poll_sync` (`0x02c66c`, state `1`) writes `af_dac_last_value` (`1..7`) directly to `io_dadr0` without reapplying the `< 8` floor clamp.
- **RF DAC CH10 (`Q1076` `A10` / `ANCV`, ATAS motor) zeroed on full synth refresh (`0x02c52c`):** `rf_dac_ch10_init_zero` unconditionally writes `0x00` to RF DAC channel 10 whenever `vfo_synth_flags` bit 2 is set, without notifying `atas_tuner_task`.
- **External tuner (`FC-50`) band-code override (`0x027ec6`):** Inside `rf_shift_reg_update` (`0x027e1c`), when `wait_timer_flags` bit 0 is set and `16-15 TUNER SELECT == 1` (`EXT`), `0x027ec6` forces `Q1082` `B-D..B-A` (`rf_shift_reg_byte2[3:0]`) to constant `0x08` across all bands instead of `rf_shift_reg_band_map[synth_tx_lpf_band_index]`.
- **Roofing filter (`PI5` / `3K`) and corrected map roles (`0x02aafa`, `0x02aac8`, `0x02adc0`, `0x003e62`):** `rx_if_gpio_pi5_sync` (`0x02aafa`) drives `PI5 = 1` (3 kHz) for SSB/CW/RTTY/DATA RX and scope sweeps with `< 5 kHz` (`0x1388`) step, and `PI5 = 0` (15 kHz) for AM/FM/mode 10 (even with `NAR`), scope sweeps `>= 5 kHz` step, and always during TX, never triggering `PM2`. `menu_gpio_pi3_sync` (`0x02aac8`) drives `PI3` (`FAN`, pin 66 → `J1008` pin 19) from `05-20 FAN CONTROL` (`0=NORMAL`, `1=CONTEST`), while `pll_unlock_fault_debounce_tick` (`0x02adc0`) debounces `PI0` (`/UL`, pin 63) PLL unlock/fault; `synth_tx_mode_is_rtty` (`0x003e62`) matches both RTTY-L (`6`) and RTTY-U (`7`).

## Supporting synth, RF, DAC, CTCSS/DCS, tuner, scan, scope, and scheduler helpers (`synth-math.tsv`, `rf-scan-timers.tsv`, `meters-dac-helpers.tsv`, `ctcss-tuner-tx-helpers.tsv`)

All remaining routines in `0x26480`–`0x2eebe` are mapped across four topic shards, completing **1,352 / 1,352 (100%)** discovered MAIN `01-10` function coverage:
- `data/map/MAIN-01-10/synth-math.tsv`: clarifier/repeater-shift/5 MHz offsets, TX band checks, VFO frequency clamping/stepping, BCD/Hz math, RF shift-register and ATT/IPO/PREAMP GPIO, PLL/AD9834 DDS boot initializers and fractional dividers, and Port A CS/latch wrappers.
- `data/map/MAIN-01-10/rf-scan-timers.tsv`: DVS state helpers, RX audio mute/squelch/RF-gain gating, scan and spectrum-scope helpers, LED test mode, CW beacon repeat timer, VOX monitor, SWR/fault debounce, TX Time-Out Timer, and Auto Power Off countdown.
- `data/map/MAIN-01-10/meters-dac-helpers.tsv`: UI/boot/DVS/temp-memory timers, ADC conversion trigger, CAT/display meter scalers, 5-point per-band TX power calibration interpolation, all 8 Port-A CS5 audio DAC channels (`audio_dac_update_all` `0x02bd72`), and all 10 Port-A latch-4 RF DAC channels (`rf_dac_update_all` `0x02c1f6`).
- `data/map/MAIN-01-10/ctcss-tuner-tx-helpers.tsv`: periodic CW sync ticks, TPU4 + DAC1 CTCSS/DCS encode/decode helpers and 23-bit Golay codeword loaders, external FC-50 tuner presence/state/SCI6 timer helpers, and TX carrier blanking gate helpers.
