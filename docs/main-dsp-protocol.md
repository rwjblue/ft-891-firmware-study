# MAIN 01-10 DSP command catalog, filter/mode transitions and CW keyer

MAIN `01-10` controls **DSP `02-05`** over SCI2 (`dsp_sci2_init`, `0x1f214`) through 32 routines concentrated in `0x01f158`–`0x0202b1` that push 3-byte commands or 1-byte polls into the 100-slot circular queue `dsp_tx_queue_buf` (`0xff2d54`) via `dsp_queue_push` (`0x1f0ec`). This page catalogs all 60 `dsp_queue_push` call sites across 54 distinct DSP opcodes (50 three-byte commands + 4 one-byte polls), traces MAIN's filter/mode-switch sequence (`CW → SSB → CW` vs. band recall, connecting to [CW WIDTH across mode switches](studies/cw-width.md)), and maps the CW keyer, break-in, and sidetone subsystem. Unless marked `cpu`, findings below are `stock-binary` verified against decoded `AH065_M_V0110.bin` (SHA-256 `ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`; see [evidence levels](sources.md#evidence-levels)); see [the DSP side](dsp.md) for static analysis of the receiver. Neither static map establishes what happened on a physical radio.

## Complete MAIN → DSP opcode catalog (`data/map/MAIN-01-10/dsp-opcodes.tsv`)

All 3-byte commands stream `[opcode, arg_lo, arg_hi]` via `vector_txi2` (`0x202b2`) and expect a `0x06` ACK in `vector_rxi2` (`0x2031e`). The four 1-byte polls (`0xa1`, `0xa2`, `0xa5`, `0xf0`) transmit a single byte directly to `io_tdr_2` and expect a 2-byte reply handled by `dsp_rx_dispatch` (`0x203de`).

| Opcode | Form | Caller(s) | Shadow cache RAM | Payload & role (`stock-binary`) |
| --- | --- | --- | --- | --- |
| `0x10` | 3 B | `dsp_queue_tx_rx_state` (`0x1fe18`) | — | TX/RX state (`0` = RX, `1` = TX from `wait_display_flags` bit 6). |
| `0x31` | 3 B | `dsp_queue_mode` (`0x1fe32`) | `dsp_last_rx_mode` (`0xff2d3b`) | RX operating mode code mapped via table at `0x1fea6`. |
| `0x32`–`0x38` | 3 B | `dsp_queue_filter_width` (`0x1f360`) | `0xff2d4a`–`0xff2d50` (`lsb_`..`fm_last_queued_width`, incl. `cw_last_queued_width` `0xff2d4c`) | RX filter width code per mode: `0x32`=LSB, `0x33`=USB, `0x34`=CW, `0x35`=RTTY, `0x36`=DATA, `0x37`=AM, `0x38`=FM. |
| `0x39`, `0x3a` | 3 B | `dsp_queue_mode_sync` (`0x1ff3c`) | — | Fixed post-mode-change pair (`0x3a, 0` then `0x39, 1`) sent immediately after `0x31`/`0x51`; ACKed and ignored by DSP `02-05` (`dsp_reg_valid_mask` = 0; see [DSP 02-05](dsp.md)). |
| `0x3b` | 3 B | `dsp_queue_manual_notch` (`0x20192` → `0x201ae`) | `dsp_last_manual_notch` (`0xff2d32`, 2 B) | Manual notch frequency/enable (`0` when disabled or FM, else active mode's `*_notch_freq`). |
| `0x3c`, `0x3f`, `0x40` | 3 B | `dsp_queue_agc` (`0x1fff4`) | `dsp_last_agc_mode` (`0xff2d3f`), `dsp_last_agc_delay` (`0xff2d34`, 2 B), `dsp_last_agc_slope` (`0xff2d36`, 2 B) | AGC control: `0x3c` enable (`0`/`1`), `0x3f` mode (`1`), `0x40` decay delay (`0xff8d70`/`74`/`78`, Menus `01-01`–`01-03`, or `0x14` for FM). |
| `0x3d` | 3 B | `dsp_sync_cmd_3d` (`0x1fb14`) | `dsp_last_queued_3d` (`0xff2d48`) | AGC gain/attenuation byte computed by `0x299f4`; consumed by DSP `dsp_agc_update` (`0x11807a48`, `dsp_reg_agc_atten` `0x11832086`). |
| `0x3e` | 3 B | `dsp_queue_band_gain` (`0x1ffbe`) | `dsp_last_band_gain` (`0xff2d3e`) | Band-dependent RX alignment byte from `0xff8bb1[band]`. |
| `0x41`, `0x59` | 3 B | `dsp_queue_if_shift` (`0x1fda2`), `dsp_queue_if_shift_forced` (`0x1fde0`) | `0xff235c` (2 B) | RX (`0x41`) or TX (`0x59`) IF shift / BFO offset (`0xff2358 / 10` in 10 Hz units). |
| `0x42` | 3 B | `dsp_queue_cw_pitch` (`0x201d4`) | `dsp_last_cw_pitch` (`0xff2d41`) | CW pitch in 10 Hz steps (`active_cw_pitch_code + 30`, i.e., `30..105` for 300–1050 Hz). |
| `0x45` | 3 B | `dsp_queue_dnr` (`0x1f752`) | `dsp_last_dnr_level` (`0xff2d51`) | DNR level (`0` = off, `1..15` from `noise_reduction_state`). |
| `0x46` | 3 B | `dsp_queue_auto_notch` (`0x20162`) | `dsp_last_auto_notch` (`0xff2d40`) | Auto Notch (`DNF`) enable (`0`/`1` from `auto_notch_is_enabled` `0x9d90`). |
| `0x47` | 3 B | `dsp_queue_dvs_start` (`0x20254`), `dsp_queue_dvs_cmd_20` (`0x20268`), `dsp_queue_dvs_cmd_30` (`0x2026e`), `dsp_queue_dvs_init` (`0x20274`), `dsp_queue_dvs_stop` (`0x2027a`) | — | DVS voice memory control: `(ch \| 0x10) << 8` start, `((ch \| 0x20) << 8) \| 0x64` (`0x20268`), `(ch \| 0x30) << 8` (`0x2026e`), [`0x3f00` only on a flagged link init](#when-main-queues-the-dvs-initialization-command), `ch << 8` stop. [DSP parser checks](dsp.md#from-dvs-commands-to-uart-notifications) distinguish the ACK from later [`0xc7` status replies](#dvs-notifications-on-main). |
| `0x49` | 3 B | `dsp_queue_cmd_49` (`0x1ff8e`) | `dsp_last_cmd_49` (`0xff2d3d`) | Queues `0x49, 0` on forced/mode refresh; ACKed and ignored by DSP `02-05` (`dsp_reg_valid_mask` = 0). |
| `0x4a`, `0x4b`, `0x4c` | 3 B | `dsp_queue_contour` (`0x1f7fc`) | `dsp_last_contour_freq` (`0xff2e92`, 2 B) | Contour filter: `0x4a` `frequency \| 0x1000` (`0x1000` when off), `0x4b` level (`0xff8db6`), `0x4c` width (`11 - (0xff8db2 & 0x0f)`). |
| `0x51` | 3 B | `dsp_queue_mode` (`0x1fe32`) | `dsp_last_tx_mode` (`0xff2d3c`) | TX operating mode code mapped via `0x1fea6`. |
| `0x52` | 3 B | `dsp_queue_cmd_52` (`0x2023e`) | — | Queues `0x0032` when `cw_force_request_flags` bit 5 is set. See [startup checks](#startup-command-0x52). |
| `0x55` | 3 B | `dsp_queue_tx_passband` (`0x1fecc`) | — | [TX passband selector](#tx-passband-command-0x55): SSB menu bits 2–0, `2` for AM, `3` for CW/RTTY/DATA, none for FM. |
| `0x56` | 3 B | `dsp_poll_tx_proc_a5` (`0x1fb3e`) | `dsp_last_queued_56` (`0xff2e98`) | TX speech processor level mapped through table `0x1fbe8` (`0x1000` when table byte is `0`). |
| `0x5a` | 3 B | `dsp_queue_cw_wave_shape` (`0x1ff52`) | — | CW wave shape (`((0xff8d6e & 0x0c) >> 2) + 1`, Menu `07-10`). |
| `0x5b` | 3 B | `dsp_queue_tx_tone` (`0x20206`) | `dsp_last_tx_tone` (`0xff2d42`) | TX tone parameter: queues `0` when `cw_force_request_flags` bit 6 is set; otherwise queries `0x003f0c` when bit 7 is set. |
| `0x5c`–`0x64` | 3 B | `dsp_queue_tx_eq` (`0x1f932`), `dsp_queue_contour` (`0x1f7fc`) | — | TX 3-band parametric equalizer (`EQ1`–`3` or `P-EQ1`–`3` depending on speech processor): band 1 (`0x5c` freq, `0x5d` level, `0x5e` bwth), band 2 (`0x5f`, `0x60`, `0x61`), band 3 (`0x62`, `0x63`, `0x64`); zeroes `0x5c`/`0x5f`/`0x62` when EQ is disabled. |
| `0x65`, `0x66` | 3 B | `dsp_queue_rx_hcut_freq` (`0x1fc4e`), `dsp_queue_rx_hcut_slope` (`0x1fd22`) | `dsp_last_hcut_freq` (`0xff2e89`), `dsp_last_hcut_slope` (`0xff2e8b`) | Per-mode RX High-Cut frequency (`+0x0d` when nonzero) and slope (`0` = 6 dB/oct, `1` = 18 dB/oct). |
| `0x67`, `0x68` | 3 B | `dsp_queue_rx_lcut_freq` (`0x1fcb8`), `dsp_queue_rx_lcut_slope` (`0x1fd62`) | `dsp_last_lcut_freq` (`0xff2e8a`), `dsp_last_lcut_slope` (`0xff2e8c`) | Per-mode RX Low-Cut frequency (`+1` when nonzero) and slope (`0` = 6 dB/oct, `1` = 18 dB/oct). |
| `0x69` | 3 B | `dsp_queue_apf` (`0x1f78a`) | `dsp_last_apf` (`0xff2e94`, 2 B) | CW APF: width code (`0x1000`/`0x2000`/`0x3000` from `0xff8e07` bits 3..2) \| `(active_cw_pitch_code + 30 + apf_freq_offset)`, or `0` when off. |
| `0x70` | 3 B | `dsp_queue_scope_gain` (`0x20280`) | `dsp_last_queued_70` (`0xff2e96`, 2 B) | Spectrum scope gain/attenuation (`0`, `0x1000`, or `0x1100`). |
| `0x71`, `0x72` | 3 B | `dsp_queue_nb` (`0x1f252`) | `dsp_last_nb_cfg` (`0xff2e8e`, 2 B), `dsp_last_nb_level` (`0xff2e90`) | Noise Blanker: `0x71` enable (`0x1000`) + width/rejection bits from `nb_level_setting`, `0x72` level `(nb_level_setting & 0x0f) \| 0x1000`. |
| `0xa1` | 1 B poll | `dsp_poll_rx_level_a1` (`0x1f2c6`) | `dsp_rx_smeter_avg` (`0xff2d44`) | Every 30 base ticks in RX; 2-byte reply averaged into `dsp_rx_smeter_avg`. [INT7 readiness](dsp.md#executing-spi1-and-int7) gates the DSP low byte on update. |
| `0xa2` | 1 B poll | `dsp_poll_status_a2` (`0x1f308`) | `dsp_rx_a2_status` (`0xff2d46`, 2 B) | Every 50 base ticks in RX; 2-byte reply stored by `dsp_store_a2_status` (`0x1f358`) — populated on DSP `02-05` by CW zero-beat FFT analyzer `dsp_cw_zerobeat_fft_run` (`0x1180e560`, `dsp_reg_a2_status` `0x11832050`). |
| `0xa5` | 1 B poll | `dsp_poll_tx_proc_a5` (`0x1fb3e`) | `dsp_rx_tx_meter_raw` (`0xff2d49`) | Every 30 base ticks in TX when processor active; reply byte 0 feeds `meter_calc_comp` (`0x2b79a`). |
| `0xf0` | 1 B poll | `dsp_link_init` (`0x1f158`) | `dsp_version_major`/`minor` (`0xff2004`–`0xff2005`) | Boot version query; sets DSP-ready bit 7 of `dsp_link_flags`. |

## When MAIN queues the DVS initialization command

**Link setup alone does not request a voice-memory erase.** MAIN always
queues the version query first. It follows with `0x47` and argument
`0x3f00` only when bit 0 at `0xff202c` is set. It clears that bit before
calling `0x20274`. A second setup on the same flags adds another version
query but no second DVS request. The [DSP helper check](dsp.md#from-dvs-erase-requests-to-completion)
starts with a supplied command. It does not imply that ordinary startup
sends it.

**Isolated MAIN execution.** The [H8SX test](../sim/tests/dvs_setup.rs)
runs `dsp_link_init` (`0x1f158`) through return, including the SCI2 setup,
delays, byte copy and queue helper. The SCI2 control writes go from zero
to `0x20`, `0x30` and `0x70`. The initializer reads **seven**, not eight,
width defaults from `0x1f1f6` and writes `0xff2d4a..50`. On one seed the
second call substitutes seven distinct bytes. All arrive in order; no
write reaches the adjacent DNR cache at `0xff2d51`. These are simulated
I/O writes, not measurements of baud rate or delay.

The same test calls all five `0x47` producers separately. The four
channel-dependent entries use the **whole byte** at `0xff242f`, not
just its low nibble. For example, the `0x20` entry ORs that byte with
`0x20` and supplies low byte 100. Only `0x20274` skips the channel read.

Each entry starts with two register seeds, queue heads 0 and 99,
occupancies 0, 98, 99 and 100, and all 256 link flag bytes (setup) or
channel bytes (direct calls). That gives 4,096 two-setup trials and
20,480 direct calls. The test compares the full queue after every call,
including wraparound and replacement of the oldest entries. The extra
channel values are controls, not available memories.

**Paired simulation.** The [36-step smoke test](../sim/script/examples/stock_smoke.sim.toml)
sees one complete `0x52` command and **no** `0x47` on both the initial boot
and the power cycle retaining FRAM. Neither command appears during the
intervening operating changes. This uses the DSP mock's command log,
which excludes single-byte polls. It does not test factory reset paths,
a physical radio or persistence of any recorded message.

Run the [queue probe](#startup-command-0x52) with MAIN 01-10 and the
[stock script](../sim/README.md) with MAIN 01-10 and PANEL 01-01.

## DVS notifications on MAIN

The single-byte ACK and a voice-memory notification take different paths.
For example, the [DSP stop trial](dsp.md#from-dvs-commands-to-uart-notifications)
produced `c7 22`. Give those bytes to MAIN with channel 2 selected,
no poll expected and DVS flags `0xa0`, and MAIN writes `0xa1`. Change just
the expected reply to mode 3 and MAIN stores `0x22c7` as its poll result
instead. The DVS flags do not change.

**Framing.** The [H8SX probe](../sim/tests/dvs_receive.rs) delivers one
supplied byte per interrupt through vector 153 (RXI2, `0x2031e`). With
link flags `0xa0` at `0xff202c`, MAIN stores the first byte at `0xff2e83`,
sets bit 4 and loads 5 at `0xff2e82`. It stores the second at `0xff2e84`,
clears bit 4 and calls `0x203de`. On return it zeroes the expected mode
(`0xff2d43`) and clears bits 4 and 5 in separate writes. The timer stays
at 5. No ticks run between interrupts.

**Polls take priority.** With `c7 22`, mode 1 takes the RX-level path (no
update with boot bit 3 supplied clear), mode 3 calls `0x1f358`, mode 5
stores `0xc7` as the TX meter byte and mode 6 stores minor `0xc7` and
major `0x22` as the version. All other tested mode bytes reach `0x2046c`.
With mode 0 only a first byte of `0xc7` reaches that handler.

**DVS flags.** The handler skips status `0x3f` even with selector 15.
Otherwise **only the first enabled row** applies, even if the status
does not match. MAIN compares the whole status byte with the family
ORed with the selected channel at `0xff242f`.

| Enabled bit at `0xff2041` | Family | Writes to the same flags on a match |
| --- | --- | --- |
| 4 | `0x30` | Clear bit 4, then set bit 3 |
| 6 | `0x10` | Set bit 2 |
| 5 | `0x40` or `0x20` | Set bit 1 or bit 0 respectively |

**ACK pending.** With link flags `0xa8`, a complete `c7 22` pair leaves
bit 3 set until the `0x06` ACK arrives. Supplying the ACK before the
pair also works. In the synthetic order `c7 06 22` the ACK clears the
partial pair and MAIN treats `0x22` as a new first byte. No status is
latched. This does not show that DSP interleaves replies on the wire.

Run `mise exec -- python -m sim.tests.verify_dsp_queue /path/to/AH065_M_V0110.bin`.
Two register seeds, selectors 0–4 and 15, every status and every DVS flag
byte give 786,432 pairs. The 1,030 controls sweep the first byte and
expected mode separately and try the three ACK positions per seed.
The probe checks ordered non-stack writes, register restoration and
return from each interrupt. It supplies RDR2 and SSR2 (initially `0xff`),
not a timed serial device. MAIN and DSP execute separately, not as a
coupled simulation. The supplied combinations need not occur on a radio.

## Startup command 0x52

MAIN sends this command during startup, even when it comes up in LSB.
The flag's name is not evidence that the command controls CW.

- **Caller (`stock-binary`):** Reset sets bit 5 at `0x0008e4` in the request
  flags at `0xff202d`. The synthesis task (`0x26484`) called at `0x000908`
  reaches the producer (`0x2023e`) via the call at `0x2671c`.
- **Queue (`cpu`):** The [isolated H8SX test](../sim/tests/dsp_queue.rs)
  executes the producer and the stock queue helper (`0x1f0ec`). Only bit
  5 decides whether it appends one `0x52` entry with argument `0x0032`.
  The producer leaves the flags unchanged. A full queue replaces the
  oldest entry and advances the head, including from slot 99 to 0. The
  test compares the complete queue across all 256 flag bytes, 100 heads
  and 101 occupancies (2,585,600 cases).
- **SCI2 (`cpu`):** In the [stock MAIN and PANEL smoke test](../sim/script/examples/stock_smoke.sim.toml),
  the simulated DSP receives one complete matching command during a
  factory-FRAM boot and one after a power cycle retaining FRAM. It sees
  none between those windows during the dial, CAT, menu and PTT steps.
  The log records complete commands **before** the mock decides whether
  to accept them. It does not establish [how DSP uses the value](dsp.md#what-reads-slot-0x52).
- **DSP 02-05 (`cpu`, separate execution):** The DSP initializes the slot to
  `0x0032` before the command arrives. The [INT6 and parser check](dsp.md#executing-the-uart0-interrupt-handler)
  verifies a store even when the value is unchanged. The readback poll in
  that check comes from the probe, not the stock MAIN boot.

Run `mise exec -- python -m sim.tests.verify_dsp_queue /path/to/AH065_M_V0110.bin`
with [verified MAIN 01-10](sources.md#decoding-local-main-panel-and-dsp-images).
The [simulator guide](../sim/README.md) covers the paired stock boot.

## RX and TX mode commands 0x31 and 0x51

**AM and FM read different entries but send the same DSP code.** In MAIN
01-10, AM (ID 4) and FM (ID 5) both give 5 for RX and TX. None of the
12 bytes in the table at `0x1fea6` equals 6. This happens in MAIN, before
the simulator's DSP responder sees the command. The [DSP modulator](dsp.md#executing-tx-modulator-dispatch)
selects its FM routines for 6, not 5. The tests do not identify another
source of code 6 or establish how physical FM audio is routed. MAIN
[selects AM and FM on different Port D bits](main-rf-tx.md#am-and-fm-selection-on-port-d)
even when the DSP mode byte is unchanged. It also
[sets the deviation level over Port A](main-rf-tx.md#fm-deviation-on-port-a)
without consulting the mode byte in that routine.

The [H8SX check](../sim/tests/dsp_queue.rs) runs `dsp_queue_mode`
(`0x1fe32`), its mode helpers and all queue pushes. It supplies a VFO
state that permits fixed BFO selection. On **both** paths the caller:

1. Applies the [effective-mode overrides](#tx-passband-command-0x55),
   then selects the sideband for SSB, CW, RTTY or DATA. AM and FM pass
   through the second step unchanged.
2. Swaps RTTY IDs 6 and 7 if **RX** polarity is reversed (menu 10-06,
   `0xff8da2` bit 3). This also applies to the TX mode command. Changing
   the TX polarity bit (10-07, bit 2) does not change this lookup.
3. Reads one table byte and compares the **translated code**, not the
   MAIN ID, with the selected cache. Bit 6 at `0xff2011` selects TX.

| Path | Cache | When the code matches |
| --- | --- | --- |
| RX (`0x31`) | `0xff2d3b` | Either bit 7 or bit 6 of `0xff201d` skips the cache read and forces a refresh. Otherwise no command. |
| TX (`0x51`) | `0xff2d3c` | No command, even with both refresh bits set. |

A send writes the selected cache before the mode push, clears **only
bit 6** of `0xff201d` and then queues `0x3a = 0` followed by `0x39 = 1`.
A skipped send leaves both caches and the flags unchanged.

The probe checks all ten input IDs on RX and TX, hits and misses, and
empty and full queues starting at slot 99. Each case crosses 16 override
inputs with 64 fixed BFO and polarity combinations, then separately
sweeps the 256 refresh flag bytes. All **102,400 trials** check the
helper arguments, table index, cache accesses and every queue byte.
Two additional controls substitute 6 for the FM table read only. With 5
cached, both paths then queue 6. They do not modify the image or show a
stock request for 6.

## TX passband command 0x55

**MAIN mode IDs and DSP mode codes are different.** The [H8SX check](../sim/tests/dsp_queue.rs)
runs the MAIN 01-10 producer, both mode helpers, inline switch and queue
push. If neither bit 7 nor bit 4 is set at `0xff202d`, it returns without
reading the mode. Otherwise the low nibble at `0xff2070` supplies the
initial mode ID. The switch uses the effective ID, not the translated
`0x51` word:

| Effective MAIN ID | Action |
| --- | --- |
| 0, 1 (SSB) | Read the shared menu byte at `0xff8d8f` and send only bits 2–0. |
| 4 (AM) | Queue 2 without reading the menu. |
| 2, 3, 6, 7, 8, 9 (CW, RTTY, DATA) | Queue 3 without reading the menu. |
| 5 (FM), 10–15 (controls) | No passband command. |

The effective-mode helper substitutes ID 2 if bit 7 at `0xff2055`,
bit 4 at `0xff2054` or bit 1 at `0xff2019` is set. Bit 6 at `0xff2011`
**together with** bit 7 at `0xff2027` does the same except for ID 3.
The probe checks the switch argument itself: IDs 2 and 3 queue the same
word. It covers all 256 flag bytes × 256 mode bytes, then 16 mode IDs ×
32 override combinations × 256 menu bytes × empty/full queues. The
327,680 trials compare all queue bytes, including wrap at slot 99.
The high menu codes are synthetic, not additional settings.

**Simulated SCI2, stock MAIN and PANEL.** The [mode-selection test](../sim/tests/verify_mode_selection.py)
sets menu 11-09 over CAT in SSB. Values 0–4 each produce the matching
word, including a repeat of 4. Values 5–9 return `?;`, leave the previous
setting at 1 and produce no `0x55`. In twelve mode selections followed by
simulated MIC PTT, the passband word, when present, precedes `0x10 = 1`.
AM and FM both use **DSP code 5** here, but only AM sends the selector
(2). CW, RTTY and DATA send 3 even though the [DSP passband caller](dsp.md#executing-tx-passband-selection-per-block)
forces filter 6 for the corresponding codes in these trials. These are
separate probes, not a claim that every mode runs the full TX chain.

Run the [queue check above](#startup-command-0x52) and
`mise exec -- python -m sim.tests.verify_mode_selection /path/to/decoded-directory`.

## Filter helpers and the `CW → SSB → CW` mode-switch path (`data/map/MAIN-01-10/filters.tsv`)

All per-mode DSP filter features share 11-way mode switches reading/writing the six 10-byte filter blocks mapped in [MAIN VFO & FRAM](main-vfo-memory.md): Narrow (`narrow_toggle` `0x8f96`, `narrow_is_enabled` `0x9088`), Noise Blanker (`nb_enable_and_save` `0x91da`, `nb_save_and_refresh` `0x91e2`), IF Shift (`if_shift_toggle` `0x92dc`, `if_shift_is_enabled` `0x9350`, `if_shift_get_value` `0x29126`, `if_shift_set_value` `0x291ac`), Width (`width_toggle` `0x94a2`, `width_is_enabled` `0x9516`), Manual Notch (`manual_notch_is_enabled` `0x968e`, `manual_notch_get_freq` `0x96fa`, `manual_notch_set_freq` `0x9788`, `manual_notch_toggle` `0x9814`), AGC (`agc_get_mode_state` `0x9a64`, `agc_set_mode_state` `0x9ad0`), Auto Notch (`auto_notch_toggle` `0x9caa`, `auto_notch_is_enabled` `0x9d90`), and Contour (`contour_toggle` `0x9e98`, `contour_is_enabled` `0x9f18`, `contour_get_freq` `0x9f86`, `contour_set_freq` `0xa014`).

Tracing a **same-band, same-VFO `CW → SSB → CW` mode change** (`vfo_apply_mode_change` `0x006d24` → `vfo_set_operating_mode` `0x006c1c`) vs. a **band/memory recall** (`vfo_apply` `0x003156`) connects directly to the [CW WIDTH study](studies/cw-width.md):

1. **Same-band mode change (`vfo_set_operating_mode`, `0x006c1c`):** Updates `operating_mode` low nibble, adjusts display offset (`0x006e64`), calls `vfo_store_working`, sets `vfo_synth_flags` bit 7 (`vfo_mark_full_refresh`), and persists to FRAM. It does **not** call `filter_reset` (`0x00324a`) and does **not** set `cw_force_request_flags` bit 4.
2. **Synthesis & DSP sync (`vfo_frequency_synth_task`, `0x026484`):** Runs `dsp_queue_filter_width` (`0x01f360`) **before** `dsp_queue_mode` (`0x01fe32`):
   - On `CW → SSB`, `dsp_queue_filter_width` queues `0x32` (LSB) or `0x33` (USB) without altering `cw_last_queued_width` (`0xff2d4c`), and `dsp_queue_mode` queues `0x31` (SSB) + `0x3a, 0` + `0x39, 1`.
   - On `SSB → CW`, the VFO record's CW width settings (`cw_narrow_width_code`, `cw_normal_width_code`, `cw_narrow_flags`, `cw_width_enable_flags`) are still intact, so `cw_width_selector` (`0x1f560`) returns the same width code already stored in `cw_last_queued_width`. Because `cw_force_request_flags` bit 4 is clear, `cw_request_decision` (`0x1f3f8`) skips queuing `0x34`, and `dsp_queue_mode` sends `0x31` (CW) + `0x3a, 0` + `0x39, 1`.
3. **Band/memory recall (`vfo_apply`, `0x003156`):** Unlike same-band mode switching, `vfo_apply` calls `filter_reset` (`0x00324a`) whenever `vfo_synth_flags` bit 0 is clear, overwriting per-mode filter fields with factory defaults (`cw_narrow_width_code = 9`, `cw_normal_width_code = 15`).
4. **Evidence boundary:** The stock [MAIN and PANEL regression](studies/cw-width.md#stock-dual-mcu-regression-cpu-plus-a-dsp-decision-model) observes the skipped `0x34`. A separate [C674x run](dsp.md#executing-the-rx-mode-change) checks retention of the command and invalidation of the incoming cached width (`cpu`). The subsequent filter rebuild is inferred, not executed. Physical confirmation still rests on the [receive-only test](studies/cw-width.md#receive-only-bench-card--still-open).

### Which width codes reach SCI2?

Run `python -m sim.tests.verify_rx_widths /path/to/decoded` with stock MAIN
01-10 and PANEL 01-01. The [generator](../sim/tests/verify_rx_widths.py)
checks CAT numbers 1–21 with NAR off and on, starting each of ten runs on
fresh simulator FRAM (`cpu`). USB is forced on 40 m to avoid the AUTO rule.
The ranges below are **zero-based DSP codes**, not CAT numbers.

| Mode | Command | NAR off | NAR on |
| --- | --- | --- | --- |
| LSB / USB | `0x32` / `0x33` | 8–20 | 0–8 |
| CW / RTTY / DATA | `0x34` / `0x35` / `0x36` | 9–16 | 0–9 |

Across 210 requests, 98 succeed and 112 are rejected. Rejections must
preserve a prior non-boundary selection, with no mode or width command.
Changing an accepted selection sends the CAT number minus one. The
[SSB exceptions](dsp.md#numerical-checks-against-startup-data) are in the
numerical comparison, not a hole in MAIN’s command numbering.

## CW keyer, break-in and sidetone (`data/map/MAIN-01-10/cw-keyer.tsv`)

- **Sidetone & beep PWM (`vector_tgi3a` `0x1e58c`):** Generates sine-wave audio on TPU3 (`io_tgrb_3`) using `sidetone_sine_table` (`0x1e6d0`) with a 45-step attack/decay envelope. `sidetone_start_cw_pitch` (`0x01e8ee`) maps `active_cw_pitch_code` through pitch table `0x01edcf`/`0x01ee24` into `sidetone_phase_step` via `sidetone_tone_load` (`0x01ea0c`); `sidetone_stop` (`0x01ea62`, 8 callers) triggers the 45-step decay ramp; `beep_delay_tick` (`0x01eaa4`) and `sidetone_pitch_track_tick` (`0x01eb28`) run inside `scheduler_and_timers_task` (`0x02a86c`).
- **Keying & break-in supervision (`cw_keying_task` `0x020760`, `cw_mode_and_auto_check` `0x020a3e`, `cw_get_qsk_delay` `0x020a8a`, `cw_get_bkin_delay` `0x020ab6`):** `cw_keying_task` runs a 2-state keying gate (`cw_keying_state` `0xff895f`) driving `mox_flags` bit 5 and `cw_spot_flags` bit 4. `tx_rx_sequencer_task` (`0x02e64e`) queries `cw_get_qsk_delay` (`0x020a8a`: returns `12` in full QSK or table `0x020ab2` for Menu `07-13` semi-break-in) and `cw_get_bkin_delay` (`0x020ab6`: returns `0` in full QSK or `active_cw_bkin_delay_ms` for Menu `07-09`).
- **Electronic keyer & memory playback (`cw_paddle_keyer_task` `0x020aee`, `cw_paddle_playback_task` `0x021136`, `cw_paddle_record_task` `0x021252`, `cw_text_playback_task` `0x0215d6`):** All four run from `scheduler_and_timers_task` (`0x02a86c`):
  - `cw_paddle_keyer_task` (`0x020aee`): 9-state (`0..8`) iambic/bug/straight-key engine driven by `cw_keyer_state` (`0xff8974`) and `vox_and_keyer_flags` bit 6 (`KR`).
  - `cw_paddle_record_task` (`0x021252`) & `cw_paddle_record_save` (`0x0213e2`): 3-state (`cw_paddle_rec_state` `0xff8982`, 1,000-tick timeout `cw_paddle_rec_timer` `0xff896a`) recorder saving to FRAM `0x02ae + slot * 0x98`; replayed by `cw_paddle_mem_load` (`0x021550`) → `cw_paddle_playback_task` (`0x021136`, `cw_paddle_play_state` `0xff8980`).
  - `cw_text_mem_load` (`0x0214fe`) & `cw_text_playback_task` (`0x0215d6`): loads 50-char text memories from FRAM `0x05a6 + slot * 0x34` (CAT `KM`) and runs an 8-state (`cw_text_play_state` `0xff8975`) Morse encoder for CAT `KY` playback.
- **Supporting CW, DSP update, and CAT AI helpers (`data/map/MAIN-01-10/{cat-ai-atas-dsp,cw-keyer-helpers}.tsv`):** Maps the SCI4 ↔ SCI2 DSP firmware-update passthrough bridge (`dsp_firmware_passthrough_bridge` `0x0204ea`, toggling DSP reset on `io_pidr` bits 6..7 and notifying PANEL `0x5a` via SCI5), DVS DSP ack reply parsing (`dsp_rx_dvs_reply_handler` `0x02046c`), beep/1750 Hz/RTTY sidetone helpers, CAT Auto-Information (`AI`) state-diff engine (`0x017c06`–`0x0191c4`), and the full CW break-in, iambic memory, contest serial cut-number, and paddle debounce helpers (`0x02080a`–`0x021f38`).
