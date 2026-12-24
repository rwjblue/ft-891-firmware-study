# MAIN 01-10 VFO layout, band-stack, memories, scan and FRAM map

MAIN `01-10` represents every VFO, band-stack slot, QMB entry, HOME channel, and memory channel using a uniform 90-byte (`0x5a`) record structure, copied into the working buffer at `0xff2070`–`0xff20c9` during processing and persisted to an external 32 KiB SPI FRAM (`0x0000`–`0x7fff`). Every field offset, state transition, and FRAM address below is `stock-binary` verified against decoded `AH065_M_V0110.bin` (SHA-256 `ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`; see [evidence levels](sources.md#evidence-levels)), extending [MAIN core architecture](main-architecture.md) and [MAIN CAT commands](cat.md). Unknown or unread bytes inside the 90-byte record and unreferenced FRAM gaps are marked explicitly rather than guessed.

## 90-byte VFO working-buffer layout (`0xff2070`–`0xff20c9`)

`vfo_a_record` (`0xff20ca`–`0xff2123`) and `vfo_b_record` (`0xff2124`–`0xff217d`) are identical 90-byte mirrors of the working buffer starting at `operating_mode` (`0xff2070`). Bytes `+0x0a` through `+0x45` consist of **six 10-byte per-mode DSP/filter blocks** (SSB, CW, RTTY, DATA, AM, FM), each laid out as `[option_flags, filter_flags, contour_freq_16, notch_freq_16, narrow_width, normal_width, if_shift_16]`:

| Offset | RAM | Size | Map name | Role (`stock-binary`) |
| --- | --- | ---: | --- | --- |
| `+0x00` | `0xff2070` | 1 | `operating_mode` | Bits 3..0 = mode ID (`0..10`); bit 7 = BFO/offset flag. |
| `+0x01` | `0xff2071` | 1 | *(unnamed)* | Mode/band auxiliary byte saved via `vfo_save_active_to_fram` (wrapper `0x2a86` → `0x2b72`) and restored from defaults in `vfo_validate_band_limits` (`0x3470`); exact bit meaning not yet settled. |
| `+0x02` | `0xff2072` | 1 | `clarifier_flags` | Bit 7 = Clarifier on/off (`CF`, `IF`, `OI`). |
| `+0x03` | `0xff2073` | 1 | `vfo_rx_option_flags` | Bit 1 = NB on/off (`NB`), bits 3..2 = repeater shift (`OS`), bits 6..4 = CTCSS/DCS mode (`CT`). |
| `+0x04` | `0xff2074` | 1 | `rf_attenuator_flags` | Bit 0 = RF Attenuator on/off (`RA`). |
| `+0x05` | `0xff2075` | 1 | `cw_narrow_flags` | Per-mode Narrow (`NAR`) bits: bit 7=LSB, 6=USB, 5=CW, 4=FM, 3=RTTY, 2=DATA, 1=AM. |
| `+0x06` | `0xff2076` | 1 | `preamp_and_tag_flags` | Bit 1 = Pre-amp IPO/AMP (`PA`), bit 7 = memory alpha-tag active (`MT`). |
| `+0x07` | `0xff2077` | 1 | `noise_reduction_state` | Bit 4 = DNR on/off (`NR`), bits 3..0 = DNR level `1..15` (`RL`). |
| `+0x08..+0x09` | `0xff2078`–`0xff2079` | 2 | *(unnamed)* | Touched only in `vfo_validate_band_limits` (`0x3470`); purpose unknown. |
| `+0x0a..+0x13` | `0xff207a`–`0xff2083` | 10 | **SSB filter block** | `+0` `ssb_mode_option_flags` (`0xff207a`), `+1` `active_filter_flags` (`0xff207b`), `+2` `ssb_contour_freq` (`0xff207c`, 2 B), `+4` `ssb_notch_freq` (`0xff207e`, 2 B), `+6` `ssb_narrow_width_code` (`0xff2080`), `+7` `active_filter_width` (`0xff2081`), `+8` `active_filter_shift` (`0xff2082`, 2 B). |
| `+0x14..+0x1d` | `0xff2084`–`0xff208d` | 10 | **CW filter block** | `+0` `cw_bkin_and_apf_flags` (`0xff2084`), `+1` `cw_width_enable_flags` (`0xff2085`), `+2` `cw_contour_freq` (`0xff2086`, 2 B), `+4` `cw_notch_freq` (`0xff2088`, 2 B), `+6` `cw_narrow_width_code` (`0xff208a`), `+7` `cw_normal_width_code` (`0xff208b`), `+8` `cw_if_shift` (`0xff208c`, 2 B). |
| `+0x1e..+0x27` | `0xff208e`–`0xff2097` | 10 | **RTTY filter block** | `+0` `rtty_mode_option_flags` (`0xff208e`), `+1` `rtty_filter_flags` (`0xff208f`), `+2` `rtty_contour_freq` (`0xff2090`, 2 B), `+4` `rtty_notch_freq` (`0xff2092`, 2 B), `+6` `rtty_narrow_width_code` (`0xff2094`), `+7` `rtty_normal_width_code` (`0xff2095`), `+8` `rtty_if_shift` (`0xff2096`, 2 B). |
| `+0x28..+0x31` | `0xff2098`–`0xff20a1` | 10 | **DATA filter block** | `+0` `data_mode_option_flags` (`0xff2098`), `+1` `data_filter_flags` (`0xff2099`), `+2` `data_contour_freq` (`0xff209a`, 2 B), `+4` `data_notch_freq` (`0xff209c`, 2 B), `+6` `data_narrow_width_code` (`0xff209e`), `+7` `data_normal_width_code` (`0xff209f`), `+8` `data_if_shift` (`0xff20a0`, 2 B). |
| `+0x32..+0x3b` | `0xff20a2`–`0xff20ab` | 10 | **AM filter block** | `+0` `am_mode_option_flags` (`0xff20a2`), `+1` `am_filter_flags` (`0xff20a3`), `+2` `am_contour_freq` (`0xff20a4`, 2 B), `+4` `am_notch_freq` (`0xff20a6`, 2 B); `+6..+9` (`0xff20a8`–`0xff20ab`) unreferenced. |
| `+0x3c..+0x45` | `0xff20ac`–`0xff20b5` | 10 | **FM filter block** | `+0` `fm_mode_option_flags` (`0xff20ac`), `+1` `fm_filter_flags` (`0xff20ad`), `+2` `fm_contour_freq` (`0xff20ae`, 2 B), `+4` `fm_notch_freq` (`0xff20b0`, 2 B); `+6..+9` (`0xff20b2`–`0xff20b5`) unreferenced. |
| `+0x46` | `0xff20b6` | 1 | `ctcss_tone_index` | CTCSS tone chart index (`0..49`, `CN00`). |
| `+0x47` | `0xff20b7` | 1 | `dcs_code_index` | DCS code chart index (`0..103`, `CN01`). |
| `+0x48..+0x49` | `0xff20b8` | 2 | `clarifier_offset_hz` | Signed 16-bit clarifier offset (`-9999..+9999` Hz, `RC`/`RD`/`RU`). |
| `+0x4a..+0x4d` | `0xff20ba` | 4 | `active_vfo_freq_hz` | 32-bit binary VFO frequency in Hz. |
| `+0x4e..+0x59` | `0xff20be`–`0xff20c9` | 12 | `memory_alpha_tag` | 12-character ASCII memory tag (`MT`). |

`filter_reset` (`0x00324a`, invoked from `vfo_apply` `0x003156` when `vfo_synth_flags` bit 0 is clear) resets clarifier enable, sets `noise_reduction_state = 1`, zeroes all per-mode IF shifts, resets every contour frequency to `0x001e` (300 Hz) and notch frequency to `0x0096` (1500 Hz), and restores default narrow/normal width codes (`SSB`: `6`/`13`, `CW`: `9`/`15`, `RTTY`/`DATA`: `5`/`9`).

## Band-stack, memory channels, QMB, PMS and HOME (`vfo.tsv`, `memory.tsv`, `fram-fields.tsv`, `vfo-popups.tsv`, `boot-reset.tsv`)

- **Boot, factory reset, and per-field FRAM persistence:** Power-off/reboot, jumper-matrix scanning, boot-key reset modes, and factory FRAM table initializers (`0x0068e`–`0x0249a`) live in `boot-reset.tsv`. Individual 2-byte FRAM setting writers (`0x154`–`0x282`), all 20 `vfo_save_*` active-VFO field writers, and QMB/memory/5 MHz FRAM loaders (`0x0259e`–`0x0373a`) live in `fram-fields.tsv`. VFO record copy/swap/shadow helpers, `mode_is_*` predicates, and PANEL popup/menu/function-grid lifecycle routines (`0x039aa`–`0x04f9a`) live in `vfo-popups.tsv`.

- **Band indexing & recall:** `vfo_lookup_band_from_freq` (`0x002d64`) matches `active_vfo_freq_hz` against the band-edge table at `0x002dd0`–`0x002e37` (bands `0..12`), and `vfo_resolve_band_index` (`0x002d28`) stores the active VFO-A band in `vfo_band_indices` (`0xff8cda` bits 3..0) and VFO-B band in bits 7..4. Factory initialization (`0x001ac2` → `0x001bd0`) reserves three 13-band (`0x492`-byte) banks per VFO (`0x089e`/`0x0d30`/`0x11c2` for VFO-A and `0x1654`/`0x1ae6`/`0x1f78` for VFO-B, `3,510 B = 39 × 90 B` each); `vfo_calc_band_fram_addr` (`0x002e40`) extracts the 2-bit per-band slot from `vfo_a_band_stack_slots` (`0xff8cdc`–`0xff8cdf`) or `vfo_b_band_stack_slots` (`0xff8ce0`–`0xff8ce3`) into `r0h`, then executes `mulxu.b #0x5a, r0` (which overwrites `r0h`), addressing bank 0 at `0x089e + band * 0x5a` (VFO-A) and `0x1654 + band * 0x5a` (VFO-B).
- **VFO operations:** `vfo_swap_a_b` (`0x007046`, CAT `SV`), `vfo_copy_a_to_b` (`0x007100`, CAT `AB`), `vfo_copy_b_to_a` (`0x0071b4`, CAT `BA`), `band_step` (`0x00ab9a`, CAT `BD`/`BU`), `vfo_select_band` (`0x00b004`, CAT `BS`), and direct-frequency entry (`vfo_validate_bcd_freq` `0x00b370`, `vfo_apply_direct_freq` `0x00b3a2`, CAT `FA`/`FB`).
- **Memory channels & occupancy bitmaps:** `fram_addr_memory_channel` (`0x002f54`) computes `0x275c + channel * 0x5a`. Channel occupancy and skip/mask status live in two 16-byte bitmaps at FRAM `0x273c`–`0x275b` (tested via `memory_active_occupied_bit` `0x00309a`, `memory_slot_occupied_bit` `0x0030a0`, `memory_active_skip_bit` `0x003088`, `memory_slot_skip_bit` `0x00308e`; toggled by `memory_toggle_channel_skip` `0x003000`). `fram_save_memory_and_mark` (`0x002f28`) writes the 90-byte record and sets both bitmap bits; `fram_load_memory_by_index` (`0x0035fa`) and `fram_load_active_memory` (`0x0035ee`) read records back. `memory_to_vfo_a_action` (`0x006224`, CAT `MA`), `vfo_a_to_memory_action` (`0x0063e2`, CAT `AM`), `vfo_mem_toggle_action` (`0x0064ee`, CAT `VM`), and `memory_channel_step` (`0x00b9f0`, CAT `CH`) handle front-panel and CAT transitions.
- **QMB, QMB-MT, Memory Tune & HOME:** Five 90-byte QMB slots live at FRAM `0x24c5`–`0x2686`, tracked by 7 metadata bytes at `0x24be`–`0x24c4` (`qmb_occupied_mask` `0xff8e2e`, `qmb_slot_count` `0xff8e2f`, `qmb_slot_ring` `0xff8e30`–`0xff8e34`; loaded by `fram_load_qmb_slot` `0x00371c`, stored/recalled by `qmb_store_action` `0x005dbc` and `qmb_recall_action` `0x005dc4`). QMB-MT uses `0x2687` (`0x2f66`), Memory Tune / PMS-MT uses `0x26e1` (`fram_save_mt_record` `0x002ee0` / `fram_load_mt_record` `0x0035e4`), and HOME uses `0x240a` (`fram_addr_home_record` `0x002f1c` / `fram_load_home_record` `0x0035bc`).

### QMB recall state vs. deferred VFO saves

[Stock dual-MCU regression](../sim/tests/verify-qmb-fram.ts) (`cpu`,
MAIN 01-10 + PANEL 01-01, not a hardware observation):

- FRAM `0x0164` mirrors `0xff8ce4`. Bit 0 marks active QMB recall. The next
  byte (`0x0165` / `0xff8ce5`) packs the slot counter in the high nibble and
  the **current** browse index in the low nibble. With four fresh stores,
  successive recalls save `40 31 22 13` (hex). The live index at `0xff8e36`
  already points to the *next* entry: 1, 2, 3, 0. Tuning away clears the
  active bit but keeps the packed byte.
- Even in plain VFO mode, each tested tuning step runs the QMB exit path
  (`0x0039aa` → `0x005f66` → `0x0026f0`) and rewrites the pair, even when
  already inactive. This is not a save of the tuned frequency. In a clean
  40 m VFO-A record a step sets `0xff200d` bit 6, which stays set even after
  dialing back. The saved frequency stays unchanged until a persistence
  event such as a [VFO swap](studies/vfo-swap.md). The tested CAT `FA` set
  instead completes with the frequency saved and no pending dirty bits.

## 8-state frequency and memory scan (`scan_task`, `0x029b86`, `scan.tsv`)

Started by `scan_start_up` (`0x007448`) or `scan_start_down` (`0x00766a`) and stopped by `scan_stop` (`0x029ee6`), `scan_task` runs whenever `scan_status_flags` bit 7 is set and alignment mode (`radio_mode_flags` bit 7) is clear, switching on `scan_state_id` (`0xff2406`):

| State | Behavior (`stock-binary`) |
| ---: | --- |
| `0` | Clears pause bit 5 of `scan_status_flags`, steps one frequency/channel via `scan_step_next` (`0x029f5c`), arms `scan_dwell_timer` (`0xff23e4`) via `scan_arm_dwell_timer` (`0x02a008`), transitions to state `1`. |
| `1` | Waits for `scan_dwell_timer_tick` (`0x02a052`); if still busy (`rx_busy_flags` bit 0) or PLL unlocked (`scan_status_flags` bit 4 clear), steps again and stays in state `1`; otherwise transitions to state `2`. |
| `2` | Waits for `scan_dwell_timer_tick`; if signal stops scan (`scan_check_squelch_stop` `0x029d92`) jumps to pause entry (`0x29ca4`). On FM with CTCSS/DCS active and `rx_busy_flags` set, arms a 500-tick tone-decode wait in state `3`; otherwise steps to next frequency/channel. |
| `3` | Waits for 500-tick CTCSS/DCS decode window; if squelch/tone opens enters pause (`0x29ca4`), else steps back to state `2`. |
| `4` | **Pause mode** (`0xff8da2` bit 6 = 0): holds on busy channel until carrier drops (`0x029dc4`), then arms 1,500-tick (`0x5dc`) `scan_resume_timer` (`0xff23e6`) and moves to state `5`. |
| `5` | **Pause-mode drop delay:** waits for `scan_resume_timer` (`0x02a072`); returns to state `4` if signal returns, otherwise steps and resumes in state `2`. |
| `6` | **Timed-resume mode** (`0xff8da2` bit 6 = 1): counts down timed-resume hold (`0x02a092`); if carrier drops early arms 1,500-tick `scan_resume_timer` in state `7`, or resumes in state `2` when hold expires. |
| `7` | **Timed-resume drop delay:** waits for either timed-resume expiry (`0x02a092`) or 1,500-tick `scan_resume_timer` (`0x02a072`); returns to state `6` if signal returns before expiry, otherwise resumes in state `2`. |

## 32 KiB SPI FRAM address catalog (`storage.tsv`)

Derived from all 50 callers of `fram_read_byte` (`0x3762`), `fram_read_block` (`0x379c`), `fram_write_byte` (`0x37e2`), and `fram_write_block` (`0x387c`):

| FRAM range | Size | Backing RAM / Role | Verified callers |
| --- | ---: | --- | --- |
| `0x0000`–`0x0001` | 2 B | Unreferenced leading gap | — |
| `0x0002`–`0x0003` | 2 B | Factory alignment validity signature `0xa5, 0x5a` (missing triggers boot `ADJ Err`) | `fram_write_align_sig` (`0x246a`), `fram_erase_align_sig` (`0x2482`), `fram_verify_boot_sig` (`0x249a`) |
| `0x0004`–`0x0005` | 2 B | Initialization signature `0xa5, 0x5a` | `fram_write_signature` (`0x2470`), `fram_erase_signature` (`0x2488`), `fram_read_signature` (`0x24a0`) |
| `0x0006`–`0x0007` | 2 B | `jumper_config_hi`, `jumper_config_lo` (`0xff200a`–`0xff200b`) | `fram_read_jumper_config` (`0x24f0`), `fram_save_jumper_config` (`0x2502`) |
| `0x0008` | 1 B | Hardware/reset flag byte (`0xff2008`) | `fram_read_hw_config` (`0x251c`), `fram_save_hw_config` (`0x253e`) |
| `0x0009` | 1 B | Unreferenced gap byte | — |
| `0x000a`–`0x0137` | 302 B (`0x12e`) | Factory alignment / calibration table (`0xff8ba2`) | `fram_load_boot_tables` (`0x1648`), `fram_save_alignment_table` (`0x24d4`), CAT `SPw`/`SPr`/`SPARD` |
| `0x0138`–`0x014f` | 24 B | Unreferenced gap | — |
| `0x0150`–`0x01e5` | 150 B (`0x96`) | Runtime state & flags (`0xff8cd0`–`0xff8d65`: mode/lock/split/band-stack/soft-keys/pitch/meter/speed) | `fram_load_runtime_flags` (`0x2562`), `fram_save_all_settings` (`0x1822`), `fram_save_vfo_mode_flags` (`0x266e`), `fram_save_fast_lock_flags` (`0x2682`), `fram_save_setting_16c` (`0x2728`), `0x1e3c6` (`0x17e`, 4 B) |
| `0x01e6`–`0x02ad` | 200 B (`0xc8`) | Numbered menu settings block (`0xff8d66`–`0xff8e2d`; dumped by CAT `E0`) | `fram_load_menu_settings` (`0x258a`), `fram_save_menu_settings` (`0x2576`), `cat_init_from_fram` (`0x1d9d2` reads `0x21b`), `cat_command_dispatch` (`PE`/`MG`/`DA`/`NL`/`VG`) |
| `0x02ae`–`0x05a5` | 760 B (`5×0x98`) | 5 CW paddle-recorded keyer message slots (152 B each) | `0x21ec`, `fram_addr_cw_paddle_slot` (`0x214ba`), `0x213e2`, `0x21550` |
| `0x05a6`–`0x06a9` | 260 B (`5×0x34`) | 5 CW text keyer memories (`1 B len + 50 B text + 1 B pad`; CAT `KM`) | `0x229e`, `fram_addr_cw_text_slot` (`0x214c4`), `fram_load_cw_keyer_slot` (`0x25b4`), `fram_load_all_cw_keyer_slots` (`0x25d0`), `fram_save_cw_keyer_slot` (`0x261e`), `fram_save_all_cw_keyer_slots` (`0x2636`), `0x214fe` |
| `0x06aa`–`0x089d` | 500 B | Secondary 50-byte text/beacon init blocks and trailing gap | `0x236a` (writes five 50-byte blocks during factory init) |
| `0x089e`–`0x1653` | 3,510 B (`3×13×90`) | VFO-A per-band 90-byte records: 3 banks initialized (`0x089e`, `0x0d30`, `0x11c2`, stride `0x492`); `vfo_calc_band_fram_addr` addresses bank 0 (`0x089e + band * 0x5a`) | `0x1ac2`, `vfo_calc_band_fram_addr` (`0x2e40`), `vfo_save_band_record` (`0x2e38`), `vfo_load_band_or_qmb` (`0x357c`) |
| `0x1654`–`0x2409` | 3,510 B (`3×13×90`) | VFO-B per-band 90-byte records: 3 banks initialized (`0x1654`, `0x1ae6`, `0x1f78`, stride `0x492`); `vfo_calc_band_fram_addr` addresses bank 0 (`0x1654 + band * 0x5a`) | `0x1ac2`, `vfo_calc_band_fram_addr` (`0x2e40`), `vfo_save_band_record` (`0x2e38`), `vfo_load_band_or_qmb` (`0x357c`) |
| `0x240a`–`0x2463` | 90 B (`0x5a`) | HOME channel 90-byte record | `0x1ac2`, `fram_addr_home_record` (`0x2f1c`), `fram_load_home_record` (`0x35bc`) |
| `0x2464`–`0x24bd` | 90 B (`0x5a`) | Second 90-byte record initialized immediately after HOME during factory reset (unreferenced by `fram_load_home_record`) | `0x1ac2` |
| `0x24be`–`0x24c4` | 7 B | QMB directory (`qmb_occupied_mask`, `qmb_slot_count`, 5-byte `qmb_slot_ring`) | `fram_load_boot_tables` (`0x1648`), `fram_save_qmb_mask` (`0x2f7c`), `fram_save_qmb_count` (`0x2f8c`), `fram_save_qmb_ring` (`0x2f9c`) |
| `0x24c5`–`0x2686` | 450 B (`5×90`) | 5 QMB channel 90-byte records (`0x24c5 + slot * 0x5a`) | `fram_load_qmb_slot` (`0x371c`), `0x2f6e` |
| `0x2687`–`0x26e0` | 90 B (`0x5a`) | QMB-MT (QMB Memory Tune) 90-byte record | `vfo_save_active_to_fram` (`0x2b72`), `0x2f66` |
| `0x26e1`–`0x273a` | 90 B (`0x5a`) | Memory Tune / PMS-MT 90-byte record | `fram_save_mt_record` (`0x2ee0`), `fram_load_mt_record` (`0x35e4`), `fram_save_mt_mode_and_freq` (`0x2a56`), `fram_load_mt_mode_and_freq` (`0x35c2`) |
| `0x273b`–`0x275b` | 33 B (`0x21`) | Memory directory header (`0x273b` active channel `0xff8e37` + 16 B occupied bitmap + 16 B skip/mask bitmap) | `fram_load_memory_header` (`0x167a`), `fram_save_memory_channel` (`0x312e`), `fram_save_memory_and_mark` (`0x2f28`), `memory_toggle_channel_skip` (`0x3000`) |
| `0x275c`–`0x507d` | 10,530 B (`117×90`) | Regular memories `001`–`099` (99) + PMS `P1L`–`P9U` (18); `0x273b`–`0x507d` (`0x2943` = 10,563 B) is the exact span dumped/restored by CAT `E8` | `fram_addr_memory_channel` (`0x2f54`), `fram_load_memory_by_index` (`0x35fa`), `fram_load_active_memory` (`0x35ee`), `fram_load_memory_checked` (`0x361e`), `cat_encode_e8_dump` (`0x1d93e`), `frequency_tx_task` (`0x17bba`) |
| `0x507e`–`0x5569` | 1,260 B (`14×90`) | 5 MHz channels `501`–`513` (`0x507e`–`0x550f`, 13) + `EMG` (`0x5510`–`0x5569`, 1) indexed through `0x275c + ch * 0x5a` (indices `117..130`) | `0x1ac2`, `fram_load_memory_by_index` (`0x35fa`), `fram_read_memory_byte1` (`0x3144`), `fram_read_memory_freq` (`0x36fc`) |
| `0x556a`–`0x7fff` | 10,902 B | Unreferenced by stock MAIN FRAM callers (includes upstream `modekeys` FRAM area at `0x5600`–`0x560d`; writable via CAT `SPW` `< 0x8000`) | — |
