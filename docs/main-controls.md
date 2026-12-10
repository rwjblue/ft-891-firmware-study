# MAIN 01-10 numbered menus, front-panel controls and meter path

MAIN `01-10` dispatches all 159 numbered menu settings (`01-01`–`18-03`) through seven 159-way inline jump tables (`0x00fe36`–`0x017036`), routes front-panel keys and rotary encoders through a six-phase key/function dispatch engine (`0x00ce82`–`0x00d4f8`, `0x00570c`–`0x005a86`), and samples all RX/TX meters (`S`, `PO`, `ALC`, `SWR`, `COMP`, `ID`, and supply voltage `VDD`) every 10 base ticks before selecting a single meter value for PANEL. Every address, state machine, and RAM role below is `stock-binary` verified against decoded `AH065_M_V0110.bin` (SHA-256 `ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`; see [evidence levels](sources.md#evidence-levels)), extending [MAIN core architecture](main-architecture.md), [MAIN CAT commands](cat.md), and the [operator map](studies/operator-map.md).

## Numbered menu dispatch (`data/map/MAIN-01-10/menus.tsv`)

All 159 menu items (`01-01` through `18-03`, zero-based index `0..158` = `0x00..0x9e`) share two state bytes — `menu_selected_index` (`0xff8cd6`) and visible 4-row cursor offset `menu_cursor_row` (`0xff8cd7`, `0..3`) — and seven parallel 159-way inline-switch dispatchers:

| Address | Map name | Caller(s) | Role (`stock-binary`) |
| --- | --- | --- | --- |
| `0x00fdcc` | `menu_scroll_item` | `multi_knob_handler` (`0xb902`, shared tail `0xb940`) | Steps `menu_selected_index` (`0..158`) and `menu_cursor_row` (`0..3`) when browsing the menu list (`radio_mode_flags` bit 3 set, bit 2 clear). |
| `0x00fe20` | `menu_edit_step` | `multi_knob_handler` (`0xb902`, shared tail `0xb940`) | Routes MULTI knob rotation during menu editing (`radio_mode_flags` bit 2 set) to `menu_item_increment` or `menu_item_decrement` based on `band_step_flags` bit 2. |
| `0x00fe36` | `menu_item_increment` | `menu_edit_step` (`0xfe20`) | 159-way inline switch incrementing the selected item's backing RAM/FRAM value, flagging `cat_ai_flag_set` and synthesis refresh (contains `quick_dial_increment_hook` at `0x1075e`). |
| `0x010a20` | `menu_item_decrement` | `menu_edit_step` (`0xfe20`) | 159-way inline switch decrementing the selected item's backing value (contains `quick_dial_decrement_hook` at `0x112e8`). |
| `0x011598` | `menu_item_is_default` | `panel_build_menu_screen` (`0x252f8`) | 159-way inline switch checking whether item `0..158` currently matches its factory default (contains `quick_dial_bounds_edit` at `0x11d0c`). |
| `0x011fca` | `menu_item_reset_default` | `key_press_dispatch` (`0xd23c`) | 159-way inline switch resetting the selected item to its factory default. |
| `0x0129fe` | `menu_item_format_value` | `panel_build_menu_screen` (`0x252f8`) | 159-way inline switch formatting the item's live value into the 15-byte (`0x0f`) space-padded ASCII value field for PANEL command `0x40` (PANEL renders the first 10 chars; contains `quick_dial_label_branch` at `0x1357a`). |
| `0x015a84` | `menu_cat_ex_write` | `cat_command_dispatch` (`cat_cmd_ex`) | 159-way inline switch parsing and applying CAT `EX` Set payloads (contains `quick_dial_cat_write_hook` at `0x16c84`). |
| `0x017036` | `menu_cat_ex_read` | `cat_command_dispatch` (`cat_cmd_ex`) | 159-way inline switch formatting CAT `EX` Read replies (contains `quick_dial_cat_read_hook` at `0x178bc`). |
| `0x0252f8` | `panel_build_menu_screen` | `panel_tx_build_frame` (`0x2200c`) | Assembles the 386-byte PANEL command `0x40` frame from `menu_labels` (`0x138f0`), `menu_selected_index`, `menu_cursor_row`, `menu_item_is_default`, and `menu_item_format_value`. |

## Front-panel controls, encoders and 44 function actions (`data/map/MAIN-01-10/controls.tsv`)

### Key matrix & 6-phase event dispatch

1. **Key debounce (`key_debounce`, `0x00d014`):** Every 10 base ticks once PANEL is ready (`panel_link_flags` bit 7), merges four sources into a 4-byte matrix (`0xff2418`–`0xff241b`): byte 0 = `panel_keys_port0_raw` (`0xff2476`, from PANEL `0xe0`), byte 1 = `band_fast_key_bits` (`0xff2477`, from PANEL `0xe0`), bytes 2–3 = decoded microphone/keypad bits from `mic_key_matrix_decode` (`0x00d1f4`) ORed with inverted `io_portb` bits 1..3. Two identical consecutive 4-byte snapshots commit to `debounced_key_matrix` (`0xff2410`).
2. **Edge scan (`key_edge_scan`, `0x00d0bc`):** Compares `debounced_key_matrix` against the prior snapshot (`0xff240c`–`0xff240f`), sets `key_event_flags` (`0xff200f`) bit 3 on change and bit 2 on all-keys-released, and encodes a single active bit index (`0..31`) into `key_scan_code` (`0xff240a`), or sets bit 1 without updating `key_scan_code` when multiple keys are held simultaneously.
3. **3-state press/hold/release engine (`key_dispatch_hook`, `0x00ce82`):** Driven by `key_dispatch_state` (`0xff2408`) with a 200-step long-press countdown (`key_hold_timer` `0xff240b`, decremented on `dial_motion_flags` bit 1) and active key latch (`active_key_code` `0xff2409`), invoking six 32-way key dispatchers:
   - `key_press_dispatch` (`0x00d23c`): initial key-down transition (state 0 → 1).
   - `key_short_release_dispatch` (`0x00d2c8`): key released before `key_hold_timer` expires.
   - `key_long_hold_dispatch` (`0x00d354`): long-press trigger when `key_hold_timer` reaches 0.
   - `key_repeat_hold_dispatch` (`0x00d3e0`): continuous-hold repeat after long-press.
   - `key_multi_press_dispatch` (`0x00d46c`): second key pressed while holding (state 1 → 2).
   - `key_final_release_dispatch` (`0x00d4f8`): final all-released cleanup (state 1/2 → 0).

### Front-panel 44-function actions (`function_labels` at `0x5b38`)

Soft keys `A`, `B`, `C` (`soft_key_assignments` at `0xff8cee`–`0xff8cf0`) and the `F-LIST` grid bind to the 44 front-panel function IDs (`0..43`, e.g., `0=TNR`, `1=VOX`, `3=MON`, `4=SPL`, `7=NAR`, `10=WDH`, `12=MTR`, `13=SCP`). When a soft key or function-list item is triggered, `key_press_dispatch` latches the ID into `active_function_id` (`0xff241c`) and invokes six parallel 43-entry (`0..42`) inline-switch action tables mirroring the six key phases:

- `function_press_dispatch` (`0x00570c`) — initial press (called from `key_press_dispatch`)
- `function_short_release_dispatch` (`0x0057be`) — short release (called from `key_short_release_dispatch`)
- `function_long_hold_dispatch` (`0x005870`) — long press (called from `key_long_hold_dispatch`)
- `function_repeat_hold_dispatch` (`0x005922`) — continuous hold (called from `key_repeat_hold_dispatch`)
- `function_multi_press_dispatch` (`0x0059d4`) — chorded press (called from `key_multi_press_dispatch`)
- `function_release_dispatch` (`0x005a86`) — final release (called from `key_final_release_dispatch`)

For rendering on PANEL, `panel_format_function_label` (`0x0230fe`) copies a 6-byte record from `function_labels` (`0x5b38`) and queries `function_is_active` (`0x023138`, a 44-way inline switch covering IDs `0..43`) to set inverted-box bit 7 when that feature is engaged.

### Rotary encoders (`display_task` `0x00b51e` → `0x00b532` / `0x00b902`)

Every 2 base ticks (`dial_motion_flags` bit 2), `display_task` (`0x00b51e`) polls both fast encoders received in PANEL `0xe1`:
- **`main_dial_handler` (`0x00b532`):** Diffs `panel_enc1_raw` (`0xff241f`) against `main_dial_prev_raw` (`0xff241e`), writes magnitude to `cat_main_dial_steps` (`0xff241d`) and direction to `band_step_flags` bit 2, clears active popups/toasts, resets APO, and dispatches via `main_dial_step_dispatch` (`0x00b592`) to tune the active VFO, enter Memory Tune (`vfo_enter_mt_if_memory` `0x00b6ca`), or scroll list screens.
- **`multi_knob_handler` (`0x00b902` → `multi_knob_route_dispatch` `0x00b940`):** Diffs `panel_enc2_raw` (`0xff2422`) against `multi_knob_prev_raw` (`0xff2421`), writes magnitude to `cat_multi_knob_steps` (`0xff2420`) and direction to `band_step_flags` bit 2, and routes rotation by current screen mode: alignment scroll/edit (`0x00d584`/`0x00d5ea`), numbered menu browse (`menu_scroll_item` `0x00fdcc`) or edit (`menu_edit_step` `0x00fe20`), memory/group navigation (`memory_channel_step_n` `0x00cb48`, `memory_group_step_n` `0x00cd6c`, `band_step_up`/`down` `0x00c9c0`/`0x00ca7a`), or active-function parameter adjustment (`multi_knob_adjust_dispatch` `0x00bd20` + clamped steppers `0x00c82e`–`0x00c8e2`).
- **VFO/mode/keyer actions and text/filter action handlers (`data/map/MAIN-01-10/{vfo-mode-actions,editor-filter-actions}.tsv`):** Covers QMB slot sync, M→A / A→M commit flows, VFO/MEM/HOME toggle, mode popup timer and 14 per-mode apply helpers, VFO copy/refresh, mic/panel UP/DOWN step & repeat, CW/DVS memory playback, CW text and memory-tag editors, and front-panel/CAT feature handlers (TUNE, VOX, MONI, SPLIT/quick-split, NAR, NB, SHIFT, WIDTH, NOTCH, DNR, CONTOUR, TXW, PROC, EQ, CW ZIN, SPOT, BK-IN, APF, CTCSS/DCS, REV, LOCK, and band/direct-frequency selection).
- **Soft-key focus, direct frequency entry, QMB & mic ladder (`data/map/MAIN-01-10/ui-actions.tsv`):** Covers QMB list/store/delete/banner helpers (`0x0054c0`–`0x005ffa`), direct keypad frequency entry (`vfo_direct_freq_key_handle` `0x00b248`, `vfo_direct_freq_commit` `0x00b3b0`), A/B/C soft-key slot selection and 200-tick focus timer (`0x00ba7c`–`0x00bcf0`), region TX power limit clamping (`tx_power_limit_clamp` `0x00c934`, `tx_power_default_for_region` `0x00c98c`), and microphone resistor-ladder scanning (`mic_adc_key_scan_tick` `0x00d174`).
- **Service Alignment Mode (`data/map/MAIN-01-10/alignment.tsv`):** When `radio_mode_flags` bit 7 is set, `alignment_item_apply_setup` (`0x00dd7c`) loads 10-byte per-item radio configs from `0x0deb0`, `alignment_value_adjust_dispatch` (`0x00d996`) edits calibration values, `alignment_item_lookup_meta` (`0x00d7fe`) classifies active items, and `alignment_capture_*` hooks (`0x00d5f0`–`0x00d7d6`) latch live ADC/S-meter/ID/COMP/power calibration samples (`alignment_commit_current_item` `0x00d62e`).

## TX/RX meter and supply-voltage (`VDD`) path (`data/map/MAIN-01-10/meters.tsv`)

### ADC & DSP inputs (`adc_sample_all_channels`, `0x02b24a`)

`adc_sample_all_channels` runs from `scheduler_and_timers_task` (`0x02a86c`) and calls blocking single-channel `adc_convert_channel` (`0x02b32c`):

| ADC / DSP source | RAM | Rate & condition | Role (`stock-binary`) |
| --- | --- | --- | --- |
| `AN3` (`io_addrd`) | `adc_scope_level_raw` (`0xff2434`) | Every loop pass while `scope_sweep_state != 0` | Spectrum scope bin amplitude. |
| `AN1` (`io_addrb`) | `adc_rev_power_raw` (`0xff243c`) | Every loop pass while TX (`wait_display_flags` bit 7) | Reflected RF power (scaled by `meter_update_rev_power` `0x02ba44` → `tx_rev_power_cal` `0xff2e9e`). |
| `AN2` (`io_addrc`) | `adc_fwd_power_raw` (`0xff243b`) | Every loop pass while TX | Forward RF power (`PO` and `SWR` denominator). |
| `AN0` (`io_addra`) | `adc_alc_raw` (`0xff2435`) | Every 5 base ticks while TX | ALC voltage (`meter_update_alc` `0x02b8ac` → `tx_meter_alc` `0xff2447`). |
| `AN3` (`io_addrd`) | `adc_id_current_raw` (`0xff2438`) | Every 5 base ticks while TX | PA drain current `ID` (`meter_update_id` `0x02b852` → `tx_meter_id` `0xff244a`). |
| `AN2` (`io_addrc`) | `adc_fm_smeter_raw` (`0xff2433`) | Every 5 base ticks while RX | FM S-meter input (`meter_calc_fm_smeter` `0x02b70c`). |
| `AN4` (`io_addre`) | `adc_vdd_raw` (`0xff2439`) | Every 5 base ticks (always) | DC supply voltage `VDD` (`meter_scale_vdd` `0x02ba96`, `meter_update_vdd` `0x02ba78` → `vdd_decivolts` `0xff2449` and `vdd_meter_scaled` `0xff893e`). |
| DSP `0xa1` reply | `dsp_rx_smeter_avg` (`0xff2d44`) | Every 30 base ticks while RX | Non-FM RX S-meter input (`meter_calc_rx_smeter` `0x02b66c` → `meter_interp_smeter` `0x02b6c6`). |
| DSP `0xa5` reply | `dsp_rx_tx_meter_raw` (`0xff2d49`) | Every 30 base ticks while TX | Speech-processor `COMP` input (`meter_calc_comp` `0x02b79a`). |

### Periodic scaling, CAT `RM`/`SM` and PANEL delivery

1. **Per-loop-pass RF power scaling (`scheduler_and_timers_task`, `0x02a86c`):** On every loop pass before `meter_update_task`, `meter_update_rev_power` (`0x02ba44`) scales `adc_rev_power_raw` into `tx_rev_power_cal` (`0xff2e9e`), and `0x02bab4` → `meter_update_po` (`0x02bad6`) updates forward power (`tx_meter_po` `0xff893f` and `tx_meter_po_bar` `0xff2402`).
2. **Every 10 base ticks (`meter_update_task`, `0x02b37e`):** Always updates `VDD` (`meter_update_vdd` `0x02ba78`) and `ID` (`meter_update_id` `0x02b852`), and updates `ALC` (`meter_update_alc` `0x02b8ac`) when TX gate `io_phdr` bit 2 is high. When transmitting with `io_phdr` bit 2 high, it computes `SWR` (`meter_update_swr` `0x02b904` → `tx_meter_swr` `0xff893d`, setting `swr_display_flags` bit 3 on high SWR) and calls `meter_select_tx_display` (`0x02b458`). When receiving, it calls `meter_update_rx_smeter` (`0x02b4ea`), updating `s_meter_value` (`0xff893c`) for CAT `SM0;`/`RM1;`.
3. **Single-meter selection (`meter_select_tx_display`, `0x02b458`):** Indexes `tx_meter_select & 0x0f` (`0=PO`, `1=ALC`, `2=SWR`, `3=COMP`, `4=ID`, `5=VDD`; forced to `SWR` during ATAS/tuner TX) and stores the selected bar reading in `panel_meter_value` (`0xff2444`). All six underlying TX/voltage metrics (`tx_meter_po`, `tx_meter_alc`, `tx_meter_swr`, `dsp_rx_tx_meter_raw`, `tx_meter_id`, `vdd_decivolts`/`vdd_meter_scaled`) remain simultaneously live in RAM.
4. **Delivery to PANEL (`panel_build_operating_payload`, `0x0225b0`):** Packs byte 12 (`op_meter_mode`, `panel_meter_mode_byte` at `0xff2c2e`) from `tx_meter_select`, `wait_display_flags` bit 7 (TX vs RX), and Menu `02-05` peak hold (`0xff8d8d << 6`), gates `panel_meter_value` (`0xff2444`) to `0` while scope is active (`tuner_active_flags` bit 1) or TX gate `io_phdr` bit 2 is low during TX, and passes it through a ±2-count hysteresis cache (`0xff2445`, bypassed on mode change) into byte 13 (`op_meter_value`) of the 182-byte PANEL payload. Separately, `panel_build_startup_message` (`0x025e90`) calls `meter_sample_vdd_decivolts` (`0x02b360`) + `bin8_to_bcd` (`0x02a6cc`) to pack the two-byte BCD startup voltage into PANEL command `0x70`.
5. **CAT & service readout (`cat_read_meter_value` `0x02b504`, `sp_fill_meter_snapshot` `0x02b5de`):** `cat_cmd_rm` (`RM0`–`RM7`) reads `s_meter_value`, `tx_meter_po`, `tx_meter_swr`, `ALC`, `COMP`, or `ID` directly from the same scaled variables without changing `tx_meter_select`.
