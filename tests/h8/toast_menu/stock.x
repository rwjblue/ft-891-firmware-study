/* Differential H8SX simulation layout for MAIN 01-10 toast overlay & menu edit/save. */
ENTRY(_start)
SECTIONS {
    .stub_fram_save_menu 0x002576 : { *(.stub_fram_save_menu) }
    .stub_fram_save_156  0x00269a : { *(.stub_fram_save_156) }
    .stub_vfo_load_act   0x003a1a : { *(.stub_vfo_load_act) }
    .stub_vfo_load_tx    0x003a24 : { *(.stub_vfo_load_tx) }
    .stub_vfo_mark_ref   0x003b90 : { *(.stub_vfo_mark_ref) }
    .menu_save_if_dirty  0x004e38 : { *(.menu_save_if_dirty) }
    .stub_moni_level     0x008cb8 : { *(.stub_moni_level) }
    .stub_agc_state      0x009a64 : { *(.stub_agc_state) }
    .softkey_focused     0x00ba8c : { *(.softkey_focused) }
    .menu_edit_step      0x00fe20 : { *(.menu_edit_step) }
    .stub_menu_inc       0x00fe36 : { *(.stub_menu_inc) }
    .stub_menu_dec       0x010a20 : { *(.stub_menu_dec) }
    .stub_width_lookup   0x01f66c : { *(.stub_width_lookup) }
    .payload_tail        0x022f66 : { *(.payload_tail) }
    .toast_overlay       0x0234c8 : { *(.toast_overlay) }
    .stub_status_ovl     0x0242b0 : { *(.stub_status_ovl) }
    .stub_tail_aux       0x024328 : { *(.stub_tail_aux) }
    .stub_get_op_mode    0x026952 : { *(.stub_get_op_mode) }
    .stub_get_rx_mode    0x0269d6 : { *(.stub_get_rx_mode) }
    .inline_switch       0x02a6aa : { *(.inline_switch) }
    .stub_bin16_bcd      0x02a6c8 : { *(.stub_bin16_bcd) }
    .stub_bin8_bcd       0x02a6cc : { *(.stub_bin8_bcd) }
    .stub_memcpy_bytes   0x02a7d6 : { *(.stub_memcpy_bytes) }
    .stub_sched_reset    0x02c7a6 : { *(.stub_sched_reset) }
    .fixture             0x070000 : { *(.fixture) *(.fixture.data) }
    .input               0x090000 : { *(.input) }

    _ram_band_step_flags          = 0xff2016;
    _ram_radio_mode_flags         = 0xff2023;
    _ram_cw_edit_and_list_flags   = 0xff2024;
    _ram_repeater_rev_flags       = 0xff202a;
    _ram_panel_popup_screen_flags = 0xff2031;
    _ram_vfo_rx_option_flags      = 0xff2073;
    _ram_rf_attenuator_flags      = 0xff2074;
    _ram_cw_narrow_flags          = 0xff2075;
    _ram_preamp_and_tag_flags     = 0xff2076;
    _ram_noise_reduction_state    = 0xff2077;
    _ram_ssb_mode_option_flags    = 0xff207a;
    _ram_active_filter_record     = 0xff207b;
    _ram_ssb_contour_freq         = 0xff207c;
    _ram_ssb_notch_freq           = 0xff207e;
    _ram_active_filter_shift      = 0xff2082;
    _ram_cw_bkin_and_apf_flags    = 0xff2084;
    _ram_cw_width_enable_flags    = 0xff2085;
    _ram_cw_contour_freq          = 0xff2086;
    _ram_cw_notch_freq            = 0xff2088;
    _ram_cw_if_shift              = 0xff208c;
    _ram_rtty_mode_option_flags   = 0xff208e;
    _ram_rtty_filter_flags        = 0xff208f;
    _ram_rtty_contour_freq        = 0xff2090;
    _ram_rtty_notch_freq          = 0xff2092;
    _ram_rtty_if_shift            = 0xff2096;
    _ram_data_mode_option_flags   = 0xff2098;
    _ram_data_filter_flags        = 0xff2099;
    _ram_data_contour_freq        = 0xff209a;
    _ram_data_notch_freq          = 0xff209c;
    _ram_data_if_shift            = 0xff20a0;
    _ram_am_mode_option_flags     = 0xff20a2;
    _ram_am_filter_flags          = 0xff20a3;
    _ram_am_contour_freq          = 0xff20a4;
    _ram_am_notch_freq            = 0xff20a6;
    _ram_fm_mode_option_flags     = 0xff20ac;
    _ram_fm_contour_freq          = 0xff20ae;
    _ram_ctcss_tone_index         = 0xff20b6;
    _ram_dcs_code_index           = 0xff20b7;
    _ram_softkey_temp_func_id     = 0xff2426;
    _ram_softkey_focused_func_id  = 0xff2428;
    _ram_softkey_focus_timer      = 0xff247a;
    _ram_status_overlay_flags     = 0xff249b;
    _ram_proc_eq_and_split_flags  = 0xff8cd3;
    _ram_vox_and_keyer_flags      = 0xff8cd4;
    _ram_cw_pitch_setting         = 0xff8ce8;
    _ram_softkey_and_scope_flags  = 0xff8ced;
    _ram_soft_key_a               = 0xff8cee;
    _ram_soft_key_b               = 0xff8cef;
    _ram_soft_key_c               = 0xff8cf0;
    _ram_apf_freq_offset          = 0xff8d12;
    _ram_cw_key_speed_wpm         = 0xff8d18;
    _ram_speech_proc_level        = 0xff8d1a;
    _ram_tx_meter_select          = 0xff8d1f;
    _ram_nb_level_setting         = 0xff8dc5;
    _ram_menu_scope_span_freq     = 0xff8e08;
}
