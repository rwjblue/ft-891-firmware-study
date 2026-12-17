# MAIN 01-10 CAT commands and state

MAIN `01-10` implements Yaesu's serial CAT (Computer-Aided Transceiver) protocol on SCI4 using a 121-entry command table (`0x19598`) paired with a 121-entry handler jump table (`0x193b4`) inside `cat_command_dispatch` (`0x193a0`). This page maps every table entry (`stock-binary` verified against decoded `AH065_M_V0110.bin`, SHA-256 `ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`, cross-checked against `manual` definitions in Yaesu's [FT-891 CAT Operation Reference Book, 1909-C](sources.md); see [evidence levels](sources.md#evidence-levels)), lists every manual divergence and undocumented command, and names the radio RAM state each handler touches. Page numbers below are printed manual pages, not PDF viewer page numbers.

After [setup](../CONTRIBUTING.md#setup), run `mise run study cat "$MAIN"` to validate and list all 121 entries offline, or add `--code FA` to show just one. The Node command checks the decoded stock MAIN size and SHA-256 and reads only the local image; it does not open a serial connection. The Python `ft891study.cat` API is unchanged.

For Menu Favorites 1.7+ (1.9 bundled)’s simulator-tested use of `FK`, see [Button assignments over CAT](configuration-protocol.md) and [JSON presets](configuration-presets.md). The table below describes stock firmware. See the [11-07 SSB BFO study](studies/ssb-bfo-cat.md) for the simulator-only qualification of this one stock `EX` write.

## Dispatcher and transport

- **UART (`cat_sci4_init`, `0x1d9ee`):** Uses SCI4 in asynchronous 8-bit, no-parity, 2-stop-bit mode (`io_smr_4 = 0x08`, `io_scr_4 = 0x70`, `io_scmr_4 = 0xf2`). Bits 1..0 of `cat_rate_and_emg_flags` (`0xff8d9b`) select `io_brr_4` from `0x8e`, `0x47`, `0x23`, or `0x11` (corresponding to Menu `05-06 CAT RATE` values 4800, 9600, 19200, and 38400 bps).
- **Queue & lookup (`cat_command_poll`, `0x1926c`):** Pops one 60-byte slot from the 30-slot circular queue `cat_rx_queue` (`0xff8207`) into `cat_cmd_buffer` (`0xff81c8`) and stores the parameter length (excluding the 2-character opcode and `;`) in `cat_cmd_param_len` (`0xff8204`). It linearly scans the 121 two-character opcodes in `cat_command_table` (`0x19598`, 242 bytes), stores the matching index `0..120` in `cat_cmd_index` (`0xff2ec8`), and invokes `cat_command_dispatch` (`0x193a0`). Unknown opcodes fall through to `cat_send_error` (`0x19358`), which replies `?;`.
- **Dispatch (`cat_command_dispatch`, `0x193a0`):** Clears `cat_control_flags` (`0xff2034`) bit 0 and dispatches through `inline_switch_dispatch` (`0x2a6aa`) using `cat_handler_table_max` (`0x193b2`, value `120`) and the 121 big-endian 32-bit addresses in `cat_handler_table` (`0x193b4`, 484 bytes). All 121 handlers are in-dispatcher cases (`label` rows in `data/map/MAIN-01-10/cat.tsv`).
- **Replies (`cat_send_ack` `0x19354`, `cat_send_error` `0x19358`):** `0x19354` sends `A;` (used by `SP` service writes); `0x19358` sends `?;`. Formatted replies jump to `0x1936a`, which copies `cat_cmd_buffer` into `cat_tx_buffer` (`0xff5849`), sets `cat_tx_length` (`0xff2ec4`), sets `cat_control_flags` bit 5, and enables SCI4 `TXI4`.

## Command table (all 121 entries)

Counts: **89 documented** commands (1909-C pp. 4–18), **7 undocumented active** commands (`PE`, `SP`, `VE`, `JP`, `ZZ`, `E0`, `E8`), and **25 rejected stubs** (4-byte `bra` to `cat_send_error` `0x19358` returning `?;`).

| # | Cmd | Manual (1909-C) | Set | Read | Answer | Handler | State touched |
| ---: | --- | --- | --- | --- | --- | --- | --- |
| 0 | `AB` | p. 4 (VFO-A to VFO-B) | `AB;` | — | — | `0x19902` (`cat_cmd_ab`) | Invokes VFO-A→VFO-B copy (`0x7100`). |
| 1 | `AC` | p. 4 (Antenna Tuner) | `AC00<0..2>;` | `AC;` | `AC00<0..2>;` | `0x1990e` (`cat_cmd_ac`) | `tuner_active_flags` (`0xff202b` bit 0), `wait_tuner_flags` (`0xff2027` bit 7). |
| 2 | `AG` | p. 4 (AF Gain) | `AG0<000..255>;` | `AG0;` | `AG0<000..255>;` | `0x1999c` (`cat_cmd_ag`) | `cat_af_gain_override_flags` (`0xff2035` bit 7), `cat_af_gain_value` (`0xff8938`), `active_af_gain_value` (`0xff244d`). |
| 3 | `AI` | p. 4 (Auto Information) | `AI<0\|1>;` | `AI;` | `AI<0\|1>;` | `0x19a50` (`cat_cmd_ai`) | `cat_control_flags` (`0xff2034` bit 3). |
| 4 | `AM` | p. 4 (VFO-A to Memory) | `AM;` | — | — | `0x19aa6` (`cat_cmd_am`) | Invokes VFO-A→Memory store (`0x63e2`). |
| 5 | `AN` | Undocumented (stub) | — | — | `?;` | `0x19ab2` (`cat_cmd_an`) | Branches directly to `cat_send_error` (`0x19358`). |
| 6 | `BA` | p. 4 (VFO-B to VFO-A) | `BA;` | — | — | `0x19ab6` (`cat_cmd_ba`) | Invokes VFO-B→VFO-A copy (`0x71b4`). |
| 7 | `BC` | p. 4 (Auto Notch) | `BC0<0\|1>;` | `BC0;` | `BC0<0\|1>;` | `0x19ac2` (`cat_cmd_bc`) | Auto-notch query/toggle helpers (`0x9d90`, `0x9caa`). |
| 8 | `BD` | p. 4 (Band Down) | `BD0;` | — | — | `0x19b28` (`cat_cmd_bd`) | Sets `band_step_flags` (`0xff2016` bit 2), calls `band_step` (`0xab9a`). |
| 9 | `BG` | Undocumented (stub) | — | — | `?;` | `0x19b52` (`cat_cmd_bg`) | Branches directly to `cat_send_error` (`0x19358`). |
| 10 | `BI` | p. 5 (Break-In) | `BI<0\|1>;` | `BI;` | `BI<0\|1>;` | `0x19b56` (`cat_cmd_bi`) | `cw_bkin_and_apf_flags` (`0xff2084` bit 1). |
| 11 | `BM` | Undocumented (stub) | — | — | `?;` | `0x19bfa` (`cat_cmd_bm`) | Branches directly to `cat_send_error` (`0x19358`). |
| 12 | `BP` | p. 5 (Manual Notch) | `BP0<0\|1><000..320>;` | `BP0<0\|1>;` | `BP0<0\|1><000..320>;` | `0x19bfe` (`cat_cmd_bp`) | Manual-notch helpers (`0x968e`, `0x96fa`, `0x9788`, `0x9814`). |
| 13 | `BS` | p. 5 (Band Select) | `BS<00..12>;` | — | — | `0x19d14` (`cat_cmd_bs`) | Band selector helpers (`0xb004`, `0xb2ee`), `scan_status_flags` (`0xff2026` bit 7). |
| 14 | `BU` | p. 5 (Band Up) | `BU0;` | — | — | `0x19d8a` (`cat_cmd_bu`) | Clears `band_step_flags` (`0xff2016` bit 2), calls `band_step` (`0xab9a`). |
| 15 | `BY` | p. 5 (Busy) | — | `BY;` | `BY<0\|1>0;` | `0x19db4` (`cat_cmd_by`) | `rx_busy_flags` (`0xff2017` bit 0). |
| 16 | `CF` | p. 5 (Clarifier) | `CF0<0\|1>0;` | `CF0;` | `CF0<0\|1>0;` | `0x19de4` (`cat_cmd_cf`) | `clarifier_flags` (`0xff2072` bit 7). |
| 17 | `CH` | p. 5 (Channel Up/Down) | `CH<0\|1>;` | — | — | `0x19e80` (`cat_cmd_ch`) | Sets/clears `band_step_flags` (`0xff2016` bit 2), calls channel step (`0xb9f0`). |
| 18 | `CN` | pp. 5–6 (CTCSS/DCS Number) | `CN0<0\|1><000..103>;` | `CN0<0\|1>;` | `CN0<0\|1><000..103>;` | `0x19ec0` (`cat_cmd_cn`) | `ctcss_tone_index` (`0xff20b6`, 0..49), `dcs_code_index` (`0xff20b7`, 0..103). |
| 19 | `CO` | p. 6 (Contour / APF) | `CO0<0..3><nnnn>;` | `CO0<0..3>;` | `CO0<0..3><nnnn>;` | `0x19fae` (`cat_cmd_co`) | Contour helpers (`0x9e98`–`0xa014`), `cw_bkin_and_apf_flags` (`0xff2084` bit 5), `apf_freq_offset` (`0xff8d12`). |
| 20 | `CS` | p. 6 (CW Spot) | `CS<0\|1>;` | `CS;` | `CS<0\|1>;` | `0x1a19e` (`cat_cmd_cs`) | `cw_spot_flags` (`0xff2019` bit 2). |
| 21 | `CT` | p. 6 (CTCSS Mode) | `CT0<0..3>;` | `CT0;` | `CT0<0..3>;` | `0x1a1e8` (`cat_cmd_ct`) | `vfo_rx_option_flags` (`0xff2073` bits 6..4). |
| 22 | `DA` | p. 6 (Dimmer) | `DA<4×2 digits>;` | `DA;` | `DA<4×2 digits>;` | `0x1a2cc` (`cat_cmd_da`) | `dimmer_tx_and_backlit` (`0xff8d8b`), `contrast_and_lcd_dimmer` (`0xff8d8c`). |
| 23 | `DN` | p. 7 (Mic Down) | `DN;` | — | — | `0x1a476` (`cat_cmd_dn`) | `quick_dial_rounding_flags` (`0xff201c` bit 4), calls step-down (`0x7564`). |
| 24 | `DP` | Undocumented (stub) | — | — | `?;` | `0x1a49a` (`cat_cmd_dp`) | Branches directly to `cat_send_error` (`0x19358`). |
| 25 | `DS` | Undocumented (stub) | — | — | `?;` | `0x1a49e` (`cat_cmd_ds`) | Branches directly to `cat_send_error` (`0x19358`). |
| 26 | `DT` | Undocumented (stub) | — | — | `?;` | `0x1a4a2` (`cat_cmd_dt`) | Branches directly to `cat_send_error` (`0x19358`). |
| 27 | `ED` | p. 7 (Encoder Down) | `ED<0\|8><01..99>;` | — | — | `0x1a4a6` (`cat_cmd_ed`) | Sets `band_step_flags` bit 2, writes `cat_main_dial_steps` (`0xff241d`) or `cat_multi_knob_steps` (`0xff2420`). |
| 28 | `EK` | p. 7 (ENT Key) | `EK;` | — | — | `0x1a532` (`cat_cmd_ek`) | Invokes ENT action (`0xaf6e`). |
| 29 | `EM` | Undocumented (stub) | — | — | `?;` | `0x1a53e` (`cat_cmd_em`) | Branches directly to `cat_send_error` (`0x19358`). |
| 30 | `EN` | Undocumented (stub) | — | — | `?;` | `0x1a542` (`cat_cmd_en`) | Branches directly to `cat_send_error` (`0x19358`). |
| 31 | `EU` | p. 7 (Encoder Up) | `EU<0\|8><01..99>;` | — | — | `0x1a546` (`cat_cmd_eu`) | Clears `band_step_flags` bit 2, shares `ED` path (`0x1a4b4`). |
| 32 | `EX` | pp. 7–9 (Menu) | `EX<mm><ii><val>;` | `EX<mm><ii>;` | `EX<mm><ii><val>;` | `0x1a558` (`cat_cmd_ex`) | Validates against `menu_section_counts`/`menu_section_bases`, delegates to menu read (`0x17036`) / write (`0x15a84`). |
| 33 | `FA` | p. 9 (Frequency VFO-A) | `FA<9 digits>;` | `FA;` | `FA<9 digits>;` | `0x1a5fe` (`cat_cmd_fa`) | `vfo_a_freq_bcd` (`0xff2372`), `cat_freq_bcd_scratch` (`0xff8b8e`), `vfo_memory_mode_flags` (`0xff8cd0`). |
| 34 | `FB` | p. 9 (Frequency VFO-B) | `FB<9 digits>;` | `FB;` | `FB<9 digits>;` | `0x1a754` (`cat_cmd_fb`) | `vfo_b_freq_bcd` (`0xff2376`), shares `FA` write/format paths (`0x1a61e`/`0x1a6dc`). |
| 35 | `FI` | Undocumented (stub) | — | — | `?;` | `0x1a770` (`cat_cmd_fi`) | Branches directly to `cat_send_error` (`0x19358`). |
| 36 | `FK` | Undocumented (stub) | — | — | `?;` | `0x1a774` (`cat_cmd_fk`) | Branches directly to `cat_send_error` (`0x19358`). |
| 37 | `FO` | Undocumented (stub) | — | — | `?;` | `0x1a778` (`cat_cmd_fo`) | Branches directly to `cat_send_error` (`0x19358`). |
| 38 | `FR` | Undocumented (stub) | — | — | `?;` | `0x1a77c` (`cat_cmd_fr`) | Branches directly to `cat_send_error` (`0x19358`). |
| 39 | `FS` | p. 10 (Fast Step) | `FS<0\|1>;` | `FS;` | `FS<0\|1>;` | `0x1a780` (`cat_cmd_fs`) | `fast_and_lock_flags` (`0xff8cd2` bit 7). |
| 40 | `FT` | Undocumented (stub) | — | — | `?;` | `0x1a7d8` (`cat_cmd_ft`) | Branches directly to `cat_send_error` (`0x19358`). |
| 41 | `GT` | p. 10 (AGC Function) | `GT0<0..4>;` | `GT0;` | `GT0<0..6>;` | `0x1a7dc` (`cat_cmd_gt`) | AGC helpers (`0x9a64`, `0x9ad0`), `scan_status_flags` (`0xff2026`). |
| 42 | `HR` | Undocumented (stub) | — | — | `?;` | `0x1a89a` (`cat_cmd_hr`) | Branches directly to `cat_send_error` (`0x19358`). |
| 43 | `HW` | Undocumented (stub) | — | — | `?;` | `0x1a89e` (`cat_cmd_hw`) | Branches directly to `cat_send_error` (`0x19358`). |
| 44 | `ID` | p. 10 (Identification) | — | `ID;` (`ID0891;`) | `ID0650;` (`ID08910110;`) | `0x1a8a2` (`cat_cmd_id`) | Constant model ID `0650`; undocumented `ID0891;` returns MAIN version `0110`. |
| 45 | `IF` | p. 10 (Information) | — | `IF;` | `IF<25 chars>;` | `0x1a99c` (`cat_cmd_if`) | `active_vfo_freq_hz` (`0xff20ba`), `clarifier_offset_hz` (`0xff20b8`), `clarifier_flags` (`0xff2072`), `operating_mode` (`0xff2070`), `vfo_memory_mode_flags` (`0xff8cd0`), `vfo_rx_option_flags` (`0xff2073`). |
| 46 | `IS` | p. 10 (IF-Shift) | `IS0<0\|1><±nnnn>;` | `IS0;` | `IS0<0\|1><±nnnn>;` | `0x1aada` (`cat_cmd_is`) | IF-shift helpers (`0x92dc`, `0x9350`, `0x29126`, `0x291ac`). |
| 47 | `KC` | Undocumented (stub) | — | — | `?;` | `0x1ac1c` (`cat_cmd_kc`) | Branches directly to `cat_send_error` (`0x19358`). |
| 48 | `KM` | p. 10 (Keyer Memory) | `KM<1..5><text>;` | `KM<1..5>;` | `KM<1..5><text>;` | `0x1ac20` (`cat_cmd_km`) | `cw_keyer_memory_buf` (`0xff2c37`, up to 50 chars terminated by `}`). |
| 49 | `KP` | p. 10 (Key Pitch) | `KP<00..75>;` | `KP;` | `KP<00..75>;` | `0x1acd4` (`cat_cmd_kp`) | `cw_pitch_setting` (`0xff8ce8`), `active_cw_pitch_code` (`0xff2441`). |
| 50 | `KR` | p. 11 (Keyer) | `KR<0\|1>;` | `KR;` | `KR<0\|1>;` | `0x1ad54` (`cat_cmd_kr`) | `vox_and_keyer_flags` (`0xff8cd4` bit 6). |
| 51 | `KS` | p. 11 (Key Speed) | `KS<004..060>;` | `KS;` | `KS<004..060>;` | `0x1add4` (`cat_cmd_ks`) | `cw_key_speed_wpm` (`0xff8d18`). |
| 52 | `KY` | p. 11 (CW Keying) | `KY<1..9\|A>;` | — | — | `0x1ae66` (`cat_cmd_ky`) | `cw_keyer_playback_ch` (`0xff8a29`). |
| 53 | `LK` | p. 11 (Lock) | `LK<0\|1>;` | `LK;` | `LK<0\|1>;` | `0x1aeda` (`cat_cmd_lk`) | `fast_and_lock_flags` (`0xff8cd2` bit 5). |
| 54 | `LM` | p. 11 (Load Message) | `LM0<0..5>;` | `LM0;` | `LM0<0..5>;` | `0x1af36` (`cat_cmd_lm`) | `dvs_channel_state` (`0xff2e9c`), `dvs_status_flags` (`0xff2040`). |
| 55 | `MA` | p. 11 (Memory to VFO-A) | `MA;` | — | — | `0x1b014` (`cat_cmd_ma`) | Invokes Memory→VFO-A recall (`0x6224`). |
| 56 | `MB` | Undocumented (stub) | — | — | `?;` | `0x1b024` (`cat_cmd_mb`) | Branches directly to `cat_send_error` (`0x19358`). |
| 57 | `MC` | p. 11 (Memory Channel) | `MC<ch3>;` | `MC;` | `MC<ch3>;` | `0x1b028` (`cat_cmd_mc`) | `cat_special_memory_names` (`0x1b1c8`), `cat_memory_channel_req` (`0xff893b`), `0xff8e37`, `vfo_memory_mode_flags` (`0xff8cd0`), `cat_rate_and_emg_flags` (`0xff8d9b` bit 2). |
| 58 | `MD` | p. 11 (Operating Mode) | `MD0<1..9\|B\|C\|D>;` | `MD0;` | `MD0<1..9\|B\|C\|D>;` | `0x1b228` (`cat_cmd_md`) | `operating_mode` (`0xff2070`), `cw_narrow_flags` (`0xff2075`), `cat_mode_chars` (`0x1b2f8`). |
| 59 | `MG` | p. 12 (Mic Gain) | `MG<000..100>;` | `MG;` | `MG<000..100>;` | `0x1b304` (`cat_cmd_mg`) | `ssb_mic_gain` (`0xff8dd4`), `data_mic_gain` (`0xff8dd5`), `am_mic_gain` (`0xff8dd6`), `fm_mic_gain` (`0xff8dd7`). |
| 60 | `MK` | Undocumented (stub) | — | — | `?;` | `0x1b4d0` (`cat_cmd_mk`) | Branches directly to `cat_send_error` (`0x19358`). |
| 61 | `ML` | p. 12 (Monitor Level) | `ML<0\|1><000..100>;` | `ML<0\|1>;` | `ML<0\|1><000..100>;` | `0x1b4d4` (`cat_cmd_ml`) | Monitor helpers (`0x8a1c`, `0x8bec`, `0x8cb8`, `0x8d00`). |
| 62 | `MR` | p. 12 (Memory Read) | — | `MR<ch3>;` | `MR<25 chars>;` | `0x1b5be` (`cat_cmd_mr`) | `cat_special_memory_names` (`0x1b1c8`), `cat_memory_channel_req` (`0xff893b`), shares `IF` formatter (`0x1a9a6`). |
| 63 | `MS` | p. 12 (Meter Switch) | `MS<0..4>;` | `MS;` | `MS<0..4>;` | `0x1b69a` (`cat_cmd_ms`) | `tx_meter_select` (`0xff8d1f`), `cat_ms_to_internal_meter` (`0x1b6fc`), `cat_internal_to_ms_meter` (`0x1b702`). |
| 64 | `MT` | p. 12 (Memory Write & Tag) | `MT<38 chars>;` | `MT<ch3>;` | `MT<38 chars>;` | `0x1b708` (`cat_cmd_mt`) | `cat_control_flags` (`0xff2034` bit 0), `preamp_and_tag_flags` (`0xff2076` bit 7), `memory_alpha_tag` (`0xff20be`). |
| 65 | `MW` | p. 13 (Memory Write) | `MW<25 chars>;` | — | — | `0x1b772` (`cat_cmd_mw`) | `cat_memory_channel_req` (`0xff893b`), `0xff8e37`, `cat_parse_memory_record` (`0x1b850`), `vfo_apply` (`0x3156`). |
| 66 | `MX` | p. 13 (MOX Set) | `MX<0\|1>;` | `MX;` | `MX<0\|1>;` | `0x1ba52` (`cat_cmd_mx`) | `mox_flags` (`0xff2018` bit 6). |
| 67 | `NA` | p. 13 (Narrow) | `NA0<0\|1>;` | `NA0;` | `NA0<0\|1>;` | `0x1baa4` (`cat_cmd_na`) | Narrow status/toggle helpers (`0x9088`, `0x8f96`). |
| 68 | `NB` | p. 13 (Noise Blanker) | `NB0<0\|1>;` | `NB0;` | `NB0<0\|1>;` | `0x1bb0a` (`cat_cmd_nb`) | `vfo_rx_option_flags` (`0xff2073` bit 1). |
| 69 | `NL` | p. 13 (Noise Blanker Level) | `NL0<000..010>;` | `NL0;` | `NL0<000..010>;` | `0x1bb70` (`cat_cmd_nl`) | `nb_level_setting` (`0xff8dc5` bits 3..0). |
| 70 | `NR` | p. 13 (Noise Reduction) | `NR0<0\|1>;` | `NR0;` | `NR0<0\|1>;` | `0x1bc1c` (`cat_cmd_nr`) | `noise_reduction_state` (`0xff2077` bit 4). |
| 71 | `OI` | p. 14 (Opposite Band Info) | — | `OI;` | `OI<25 chars>;` | `0x1bca6` (`cat_cmd_oi`) | Loads opposite VFO via `0x3a5e`, shares `IF` formatter (`0x1a9a6`). |
| 72 | `OS` | p. 14 (Repeater Offset) | `OS0<0..2>;` | `OS0;` | `OS0<0..2>;` | `0x1bcb4` (`cat_cmd_os`) | `vfo_rx_option_flags` (`0xff2073` bits 3..2). |
| 73 | `PA` | p. 14 (Pre-Amp / IPO) | `PA0<0\|1>;` | `PA0;` | `PA0<0\|1>;` | `0x1bd54` (`cat_cmd_pa`) | `preamp_and_tag_flags` (`0xff2076` bit 1). |
| 74 | `PB` | p. 14 (Play Back) | `PB0<0..5>;` | `PB0;` | `PB0<0..5>;` | `0x1bdbe` (`cat_cmd_pb`) | `dvs_channel_state` (`0xff2e9c`), `dvs_status_flags` (`0xff2040`). |
| 75 | `PC` | p. 14 (Power Control) | `PC<005..100>;` | `PC;` | `PC<005..100>;` | `0x1be6e` (`cat_cmd_pc`) | Per-band/mode power table lookup (`0xc926`, `0x2bbda`) and FRAM save (`0x37e2`). |
| 76 | `PE` | Undocumented (active) | `PE<0\|2><0..2><0..2><val3>;` | `PE<0\|2><0..2><0..2>;` | `PE<0\|2><0..2><0..2><val3>;` | `0x1bf1e` (`cat_cmd_pe`) | Parametric EQ settings `0xff8db3`–`0xff8dc4` (`eq*` / `peq*`). |
| 77 | `PL` | p. 14 (Processor Level) | `PL<000..100>;` | `PL;` | `PL<000..100>;` | `0x1c3b8` (`cat_cmd_pl`) | `speech_proc_level` (`0xff8d1a`). |
| 78 | `PR` | p. 14 (Speech Processor / EQ) | `PR<0\|1><0\|1>;` | `PR<0\|1>;` | `PR<0\|1><0\|1>;` | `0x1c446` (`cat_cmd_pr`) | `proc_eq_and_split_flags` (`0xff8cd3` bit 2 = PROC, bit 0 = P-EQ). |
| 79 | `PS` | p. 15 (Power Switch) | `PS0;` (`PS1;` → `?;`) | `PS;` | `PS1;` | `0x1c51c` (`cat_cmd_ps`) | Calls power-off (`0x1094`) on `PS0;`; Read always reports `PS1;`. |
| 80 | `QI` | p. 15 (QMB Store) | `QI;` | — | — | `0x1c54c` (`cat_cmd_qi`) | Invokes QMB store (`0x5dbc`). |
| 81 | `QR` | p. 15 (QMB Recall) | `QR;` | — | — | `0x1c558` (`cat_cmd_qr`) | Invokes QMB recall (`0x5dc4`). |
| 82 | `QS` | p. 15 (Quick Split) | `QS;` | — | — | `0x1c564` (`cat_cmd_qs`) | Invokes quick split (`0x8df2`). |
| 83 | `RA` | p. 15 (RF Attenuator) | `RA0<0\|1>;` | `RA0;` | `RA0<0\|1>;` | `0x1c570` (`cat_cmd_ra`) | `rf_attenuator_flags` (`0xff2074` bit 0). |
| 84 | `RC` | p. 15 (Clarifier Clear) | `RC;` | — | — | `0x1c5e2` (`cat_cmd_rc`) | Zeroes `clarifier_offset_hz` (`0xff20b8`). |
| 85 | `RD` | p. 15 (Clarifier Down) | `RD<0000..9999>;` | — | — | `0x1c604` (`cat_cmd_rd`) | Subtracts from `clarifier_offset_hz` (`0xff20b8`, clamped to `-9999`). |
| 86 | `RF` | Undocumented (stub) | — | — | `?;` | `0x1c686` (`cat_cmd_rf`) | Branches directly to `cat_send_error` (`0x19358`). |
| 87 | `RG` | p. 15 (RF Gain) | `RG0<000..030>;` | `RG0;` | `RG0<000..030>;` | `0x1c68a` (`cat_cmd_rg`) | `cat_rg_sq_override_flags` (`0xff2036` bit 7), `cat_rf_gain_value` (`0xff8939`). |
| 88 | `RI` | p. 16 (Radio Information) | — | `RI<0\|3\|4\|A\|B\|C>;` | `RI<p1><0\|1>;` | `0x1c736` (`cat_cmd_ri`) | `swr_display_flags` (`0xff2013` bit 4), `dvs_status_flags` (`0xff2040` bits 1, 0), `radio_led_status_flags` (`0xff2037` bits 7, 6), `proc_eq_and_split_flags` (`0xff8cd3` bit 4 for undoc `C`). |
| 89 | `RL` | p. 16 (NR Level) | `RL0<01..15>;` | `RL0;` | `RL0<01..15>;` | `0x1c7c0` (`cat_cmd_rl`) | `noise_reduction_state` (`0xff2077` bits 3..0). |
| 90 | `RM` | p. 16 (Read Meter) | — | `RM<0..7>;` | `RM<0..7><000..255>;` | `0x1c866` (`cat_cmd_rm`) | Calls meter reader (`0x2b504`). |
| 91 | `RO` | Undocumented (stub) | — | — | `?;` | `0x1c8c2` (`cat_cmd_ro`) | Branches directly to `cat_send_error` (`0x19358`). |
| 92 | `RS` | p. 16 (Radio Status) | — | `RS;` | `RS<0\|1>;` | `0x1c8c6` (`cat_cmd_rs`) | `radio_mode_flags` (`0xff2023` bit 3). |
| 93 | `RT` | Undocumented (stub) | — | — | `?;` | `0x1c8ee` (`cat_cmd_rt`) | Branches directly to `cat_send_error` (`0x19358`). |
| 94 | `RU` | p. 16 (Clarifier Up) | `RU<0000..9999>;` | — | — | `0x1c8f2` (`cat_cmd_ru`) | Adds to `clarifier_offset_hz` (`0xff20b8`, clamped to `+9999`). |
| 95 | `SC` | p. 16 (Scan) | `SC<0..2>;` | `SC;` | `SC<0..2>;` | `0x1c974` (`cat_cmd_sc`) | `scan_status_flags` (`0xff2026` bits 7, 6). |
| 96 | `SD` | p. 16 (CW Break-In Delay) | `SD<0030..3000>;` | `SD;` | `SD<0030..3000>;` | `0x1ca0e` (`cat_cmd_sd`) | `cw_bkin_delay_setting_ms` (`0xff8dfc`), `active_cw_bkin_delay_ms` (`0xff2442`). |
| 97 | `SF` | Undocumented (stub) | — | — | `?;` | `0x1cac8` (`cat_cmd_sf`) | Branches directly to `cat_send_error` (`0x19358`). |
| 98 | `SH` | pp. 16–17 (Width) | `SH0<0\|1><00..21>;` | `SH0;` | `SH0<0\|1><00..21>;` | `0x1cacc` (`cat_cmd_sh`) | `cw_narrow_flags` (`0xff2075`), `ssb_narrow_width_code` (`0xff2080`), `active_filter_width` (`0xff2081`), `cw_narrow_width_code` (`0xff208a`), `cw_normal_width_code` (`0xff208b`), `rtty_narrow_width_code` (`0xff2094`), `rtty_normal_width_code` (`0xff2095`), `data_narrow_width_code` (`0xff209e`), `data_normal_width_code` (`0xff209f`). |
| 99 | `SM` | p. 17 (S-Meter) | — | `SM0;` | `SM0<000..255>;` | `0x1cdb6` (`cat_cmd_sm`) | `s_meter_value` (`0xff893c`). |
| 100 | `SQ` | p. 17 (Squelch Level) | `SQ0<000..100>;` | `SQ0;` | `SQ0<000..100>;` | `0x1ce02` (`cat_cmd_sq`) | `cat_rg_sq_override_flags` (`0xff2036` bit 3), `cat_squelch_level` (`0xff893a`). |
| 101 | `ST` | p. 17 (Split) | `ST<0..2>;` | `ST;` | `ST<0\|1>;` | `0x1ce9c` (`cat_cmd_st`) | `proc_eq_and_split_flags` (`0xff8cd3` bit 4). |
| 102 | `SV` | p. 17 (Swap VFO) | `SV;` | — | — | `0x1cee2` (`cat_cmd_sv`) | Invokes VFO-A/VFO-B swap (`0x7046`). |
| 103 | `TS` | p. 17 (TXW) | `TS<0\|1>;` | `TS;` | `TS<0\|1>;` | `0x1ceee` (`cat_cmd_ts`) | `quick_dial_rounding_flags` (`0xff201c` bit 7). |
| 104 | `TX` | p. 18 (TX Set) | `TX<0\|1>;` | `TX;` | `TX<0..2>;` | `0x1cf4c` (`cat_cmd_tx`) | `cat_control_flags` (`0xff2034` bit 7 = CAT TX), `wait_display_flags` (`0xff2011` bit 7 = radio TX). |
| 105 | `UL` | p. 18 (PLL Unlock) | — | `UL;` | `UL<0\|1>;` | `0x1cfaa` (`cat_cmd_ul`) | `swr_display_flags` (`0xff2013` bit 6). |
| 106 | `UP` | p. 18 (Mic Up) | `UP;` | — | — | `0x1cfd2` (`cat_cmd_up`) | `quick_dial_rounding_flags` (`0xff201c` bit 4), calls step-up (`0x7368`). |
| 107 | `VD` | p. 18 (VOX Delay) | `VD<0030..3000>;` | `VD;` | `VD<0030..3000>;` | `0x1cff6` (`cat_cmd_vd`) | `vox_select_flags` (`0xff8dad` bit 6), `mic_vox_delay_ms` (`0xff8e02`), `data_vox_delay_ms` (`0xff8dae`), `active_vox_delay_ms` (`0xff23e0`). |
| 108 | `VF` | Undocumented (stub) | — | — | `?;` | `0x1d0c8` (`cat_cmd_vf`) | Branches directly to `cat_send_error` (`0x19358`). |
| 109 | `VG` | p. 18 (VOX Gain) | `VG<000..100>;` | `VG;` | `VG<000..100>;` | `0x1d0cc` (`cat_cmd_vg`) | `vox_select_flags` (`0xff8dad` bit 6), `mic_vox_gain` (`0xff8e04`), `data_vox_gain` (`0xff8db0`). |
| 110 | `VM` | p. 18 (VFO/Mem Toggle) | `VM;` | — | — | `0x1d190` (`cat_cmd_vm`) | Invokes V/M toggle (`0x64ee`). |
| 111 | `VS` | Undocumented (stub) | — | — | `?;` | `0x1d19c` (`cat_cmd_vs`) | Branches directly to `cat_send_error` (`0x19358`). |
| 112 | `VX` | p. 18 (VOX Status) | `VX<0\|1>;` | `VX;` | `VX<0\|1>;` | `0x1d1a0` (`cat_cmd_vx`) | `vox_and_keyer_flags` (`0xff8cd4` bit 7). |
| 113 | `XT` | Undocumented (stub) | — | — | `?;` | `0x1d204` (`cat_cmd_xt`) | Branches directly to `cat_send_error` (`0x19358`). |
| 114 | `ZI` | p. 18 (Zero In) | `ZI;` | — | — | `0x1d208` (`cat_cmd_zi`) | Invokes CW zero-in (`0xa440`). |
| 115 | `SP` | Undocumented (active) | Checksummed service subcommands | Checksummed service subcommands | `A;` or checksummed reply | `0x1d214` (`cat_cmd_sp`) | FRAM R/W (`0x3762`/`0x37e2`), alignment RAM (`0xff8ba2`), `alignment_item_number` (`0xff8d14`), `radio_mode_flags` (`0xff2023` bit 7). |
| 116 | `VE` | Undocumented (active) | — | `VERAH065H;` | `VER MV01-10 DSPxx-xx LCDxx-xx;` | `0x1d642` (`cat_cmd_ve`) | `dsp_version_major` (`0xff2004`), `dsp_version_minor` (`0xff2005`), `panel_version_major` (`0xff2006`), `panel_version_minor` (`0xff2007`). |
| 117 | `JP` | Undocumented (active) | `JP0891<4 hex><4 ~hex>;` | `JP0891;` | `JP0891<4 hex><4 ~hex>;` | `0x19728` (`cat_cmd_jp`) | `jumper_config_hi` (`0xff200a`), `jumper_config_lo` (`0xff200b`). |
| 118 | `ZZ` | Undocumented (active) | `ZZPE0891<00..06>;` | — | — | `0x1968a` (`cat_cmd_zz`) | Writes `0xff2001` (`0..6`) and invokes `0x0726`. |
| 119 | `E0` | Undocumented (active) | — | `E0;` | 227-byte obfuscated dump | `0x1d830` (`cat_cmd_e0`) | Encodes 200 bytes starting at `0xff8d66` via `cat_encode_e0_dump` (`0x1d854`). |
| 120 | `E8` | Undocumented (active) | — | `E8;` | 10,570-byte obfuscated dump | `0x1d912` (`cat_cmd_e8`) | Encodes 10,563 bytes from FRAM `0x273b` via `cat_encode_e8_dump` (`0x1d93e`). |

## Divergences from the manual

Comparing stock MAIN 01-10 against the 1909-C CAT Operation Reference Book turns up nine concrete differences:

1. **`DA` (Dimmer, p. 6):** The manual allows `00`–`15` for `P3` (LCD dimmer) and `P4` (TX/BUSY dimmer). Stock `cat_cmd_da` (`0x1a2cc`) requires `01`–`15` for all four fields and rejects `00` with `?;` (matching the `01`–`15` ranges of Menus `02-01` through `02-04`).
2. **`ID` (Identification, p. 10):** Documented as a parameterless Read (`ID;` → `ID0650;`). Stock `cat_cmd_id` (`0x1a8a2`) also accepts the four-digit query `ID0891;` (`0x37b` = 891) and replies `ID08910110;` (reporting MAIN revision `0110`).
3. **`IF` (Information, p. 10):** The manual's `IF` table lists only `P7` values `0` (VFO), `1` (Memory), `2` (Memory Tune), and `5` (PMS). Stock `cat_cmd_if` (`0x1a99c`) shares its formatter (`0x1a9a6`) with `OI` (p. 14) and emits all seven values `0`–`6` (including `3` = QMB, `4` = QMB-MT, and `6` = HOME).
4. **`MC` and `MR` (Memory Channel / Read, pp. 11–12):** On p. 11, `MC` lists only `001`–`099` and `P1L`–`P9U` (omitting 5 MHz channels and `EMG`), while `MR` (p. 12), `IF` (p. 10), and `OI` (p. 14) list ten 5 MHz channels (`501`–`510`) and `EMG`. Stock `cat_cmd_mc` (`0x1b028`) and `cat_cmd_mr` (`0x1b5be`) both scan all 32 entries of `cat_special_memory_names` (`0x1b1c8`), accepting thirteen 5 MHz channels (`501`–`513`) alongside `P1L`–`P9U` and `EMG`.
5. **`MT` (Memory Write & Tag, pp. 3 & 12):** The summary table on p. 3 marks `MT` as Set-only (`O X X X`), contradicting the detailed specification on p. 12 which defines both a 3-character Read (`MT<ch3>;`) and a 41-byte Answer (`MT<38 chars>;`). Stock `cat_cmd_mt` (`0x1b708`) follows p. 12, setting `cat_control_flags` (`0xff2034`) bit 0 and jumping into `MR`'s path (`0x1b5c4` → `0x1a9a6`) to append the 1-digit tag-active flag (`preamp_and_tag_flags` bit 7) and 12-character `memory_alpha_tag` (`0xff20be`).
6. **`PS` (Power Switch, p. 15):** Documented with both `PS0;` and `PS1;`. Inside the running CAT dispatcher (`cat_cmd_ps`, `0x1c51c`), only `PS0;` is accepted (calling power-off at `0x1094`); `PS1;` is rejected with `?;` while the radio is already on, and `PS;` always answers `PS1;`.
7. **`RI` (Radio Information, p. 16):** Documented with `P1` in `{0, 3, 4, A, B}`. Stock `cat_cmd_ri` (`0x1c736`) also accepts `P1 = C` (`0x43`), returning `proc_eq_and_split_flags` (`0xff8cd3`) bit 4 (SPLIT status, the same bit returned by `ST;`).
8. **`AC` (Antenna Tuner Control, p. 4):** Stock `cat_cmd_ac` (`0x1990e`) checks only that the parameter length is 3 and inspects `P3` (`0xff81cc`), without verifying that `P1` and `P2` are `'0'`.
9. **`CF` (Clarifier, p. 5):** On Set (`CF0<P2><P3>;`), stock `cat_cmd_cf` (`0x19de4`) requires `P3 == '0'` when `P2 == '0'` (OFF), but ignores `P3` when `P2 == '1'` (ON).

## Undocumented commands handled by stock firmware

### Active handlers (7 commands)

1. **`PE` (`0x1bf1e`):** Parametric microphone equalizer control (`PE<P1><P2><P3>[<P4>];`), covering the same settings as Menus `15-01` through `15-18`. `P1` selects normal EQ (`0`) or processor P-EQ (`2`); `P2` selects band 1–3 (`0`/`1`/`2`); `P3` selects frequency (`0`: `000`–`007`/`009`/`018`), level (`1`: `-20`..`+10`, or `000`/`+00`/`-00`), or bandwidth (`2`: `001`–`010`). Reads take 3 parameter bytes and return 6 (`9` total including `PE` and `;`); writes take 6 parameter bytes, update `0xff8db3`–`0xff8dc4`, and persist to FRAM via `0x37e2`.
2. **`SP` (`0x1d214`):** Factory service and alignment protocol. Every subcommand carries an 8-bit modular-sum checksum byte immediately before `;`; write subcommands reply `A;` (`cat_send_ack` at `0x19354`):
   - `SPW<addr16><b0><b1><sum>;` / `SPR<addr16><sum>;`: 2-byte FRAM write/read for addresses `< 0x8000` via `0x37e2`/`0x3762`.
   - `SPw<idx16><pad><val><sum>;` / `SPr<idx16><sum>;`: 1-byte write/read into the 302-byte alignment RAM buffer at `0xff8ba2` (`10 <= idx < 0x138`).
   - `SPMTR<sum>;`: Calls `0x2b5de` and returns a 14-byte checksummed meter/ADC snapshot.
   - `SPN<sum>;` / `SPN<val16><sum>;`: Gated on alignment-mode bit 7 of `radio_mode_flags` (`0xff2023`); reads or sets `alignment_item_number` (`0xff8d14`, `< 226`) and calls `0xd5e4`.
   - `SPAWE<sum>;` / `SPARD<sum>;` / `SPACL<sum>;`: Gated on `radio_mode_flags` bit 7; saves (`0x4f78`), bulk-dumps all 302 bytes from `0xff8ba2` (309-byte reply), or reloads (`0x16c4`) alignment data.
3. **`VE` (`0x1d642`):** Firmware version query. Requires the 7-byte payload `RAH065H` (`VERAH065H;`) and answers `VER MV01-10 DSPxx-xx LCDxx-xx;` using literal `01-10` for MAIN, `dsp_version_major`/`minor` (`0xff2004`–`0xff2005`), and `panel_version_major`/`minor` (`0xff2006`–`0xff2007`).
4. **`JP` (`0x19728`):** Hardware jumper / configuration bytes. Requires prefix `0891`. `JP0891;` returns 4 uppercase hex digits for `jumper_config_hi`/`lo` (`0xff200a`–`0xff200b`) followed by 4 hex digits for their bitwise complement. A 12-byte Set validates that the two 16-bit hex words are bitwise complements (`^ == 0xff`), updates bits 4..0 of `jumper_config_lo`, and persists via `0x2502`.
5. **`ZZ` (`0x1968a`):** Requires the 8-byte payload `PE0891<00..06>` (`ZZPE0891dd;`), stores `0..6` in `0xff2001`, and invokes `0x0726`.
6. **`E0` (`0x1d830`):** Calls `cat_encode_e0_dump` (`0x1d854`) to pack 200 settings bytes starting at `0xff8d66` into 20 checksummed 10-byte blocks obfuscated with the byte at `0xff23cb`, and transmits 227 bytes (`0xe3`) ending in `;`. A matching decoder exists at `cat_decode_e0_dump` (`0x1d8a8`).
7. **`E8` (`0x1d912`):** Calls `cat_encode_e8_dump` (`0x1d93e`) to read 10,563 bytes (`0x2943`) of FRAM starting at `0x273b`, obfuscate with `0xff23cb` and a trailing 8-bit sum, and transmit 10,570 bytes (`0x294a`) ending in `;`. A matching decoder exists at `cat_decode_e8_dump` (`0x1d996`).

### Full FRAM backup over Enhanced USB CAT

MAIN `01-10` (`stock-binary` evidence, [decoded image fingerprint](main-vfo-memory.md)): the dispatcher at `0x0193a0` routes service commands to `0x01d214`. The receiver at `0x01dac8` supports binary framing. This is **not** a bench-verified restore procedure. The CLI study tools only check local files; use a separate read-only capture tool (or the read-only `SPR` backup step in `flash.html`, which never emits `SPW`) with exclusive access to the Enhanced port in normal CAT mode, not programming mode.

| Frame | Bytes in wire order | Length |
| --- | --- | --- |
| Read request | `S P R hi lo sum ;` | 7 |
| Read reply | `S P R hi lo b0 b1 sum ;` | 9 |
| Restore request only | `S P W hi lo b0 b1 sum ;` | 9 |

Letters and the final semicolon are ASCII. All other fields are raw octets. `hi lo` is the address, high byte first. `sum` is the sum of **all** preceding frame bytes modulo 256, excluding itself and the terminator (for a read request, `(0x53 + 0x50 + 0x52 + hi + lo) & 0xff`). Read fixed lengths, never split on `0x3b`: even the address or checksum can contain it.

1. Keep the radio idle and settings unchanged. Request one pair at a time at even addresses `0x0000` through `0x7ffe` inclusive. Reject odd or out-of-range starts: `0x7fff` wraps the second byte to zero on this 15-bit part.
2. Verify reply length, prefix, echoed address, checksum and final terminator before appending just `b0 b1` in that order. Stop on timeout, unexpected traffic or any error; never pad or skip. Each pass takes 16,384 replies for exactly 32,768 bytes.
3. Repeat the **entire read** independently and follow the [Stage 0 gate](bench-playbook.md#stage-0--zero-flash-stock-baseline-receive-only). Matching files show repeatability, not proof of correct calibration or a working restore.

**Never send `SPW` during backup.** It overwrites both bytes immediately, including factory alignment if addressed there. For service recovery only, restrict writes to the same even address range and a verified backup of that exact unit. The `A;` acknowledgment does not prove persistence; stop on any error and independently read back with `SPR`. Do not experiment with writes to test a backup.

### Rejected stubs (25 commands)

The following 25 opcodes exist in `cat_command_table` (`0x19598`) and `cat_handler_table` (`0x193b4`), but each entry points to a 4-byte branch directly to `cat_send_error` (`0x19358`) returning `?;`:

`AN`, `BG`, `BM`, `DP`, `DS`, `DT`, `EM`, `EN`, `FI`, `FK`, `FO`, `FR`, `FT`, `HR`, `HW`, `KC`, `MB`, `MK`, `RF`, `RO`, `RT`, `SF`, `VF`, `VS`, `XT`.
