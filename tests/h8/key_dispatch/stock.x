/* Differential H8SX simulation layout for MAIN 01-10 key_dispatch_hook. */
SECTIONS {
    .stub_txw_clear 0x00a182 : { *(.stub_txw_clear) }
    .stub_cw_spot_stop 0x00a5e6 : { *(.stub_cw_spot_stop) }
    .stub_clear_temp_toast 0x00be0a : { *(.stub_clear_temp_toast) }
    .key_dispatch 0x00ce82 : { *(.key_dispatch) }
    .stub_debounce 0x00d014 : { *(.stub_debounce) }
    .stub_edge_scan 0x00d0bc : { *(.stub_edge_scan) }
    .stub_press 0x00d23c : { *(.stub_press) }
    .stub_short_release 0x00d2c8 : { *(.stub_short_release) }
    .stub_long_hold 0x00d354 : { *(.stub_long_hold) }
    .stub_repeat_hold 0x00d3e0 : { *(.stub_repeat_hold) }
    .stub_multi_press 0x00d46c : { *(.stub_multi_press) }
    .stub_final_release 0x00d4f8 : { *(.stub_final_release) }
    .stub_atas_stop 0x01e566 : { *(.stub_atas_stop) }
    .inline_switch 0x02a6aa : { *(.inline_switch) }
    .stub_cw_beacon_stop 0x02ac44 : { *(.stub_cw_beacon_stop) }
    .stub_apo_reset 0x02afd8 : { *(.stub_apo_reset) }
    .fixture 0x070000 : { *(.fixture) *(.fixture.data) }
    .input 0x090000 : { *(.input) }
    _ram_dial_motion_flags = 0xff200d;
    _ram_boot_link_ready_flags = 0xff200e;
    _ram_key_event_flags = 0xff200f;
    _ram_rx_audio_mute_flags = 0xff2015;
    _ram_tx_band_and_1750_flags = 0xff201b;
    _ram_quick_dial_rounding_flags = 0xff201c;
    _ram_cw_beacon_and_ui_flags = 0xff201d;
    _ram_key_dispatch_state = 0xff2408;
    _ram_active_key_code = 0xff2409;
    _ram_key_scan_code = 0xff240a;
    _ram_key_hold_timer = 0xff240b;
}
