/* Differential H8SX simulation layout for MAIN 01-10 MULTI knob routing. */
SECTIONS {
    .stub_fram_172 0x002752 : { *(.stub_fram_172) }
    .stub_fram_174 0x002760 : { *(.stub_fram_174) }
    .stub_fram_176 0x00276e : { *(.stub_fram_176) }
    .stub_vfo_load_a 0x003a74 : { *(.stub_vfo_load_a) }
    .stub_vfo_store_working 0x003aa6 : { *(.stub_vfo_store_working) }
    .stub_vfo_save_mode_apply 0x003b88 : { *(.stub_vfo_save_mode_apply) }
    .stub_vfo_mark_refresh 0x003b90 : { *(.stub_vfo_mark_refresh) }
    .stub_mode_is_mem_only 0x003bea : { *(.stub_mode_is_mem_only) }
    .stub_mode_is_vfo_plain 0x003c36 : { *(.stub_mode_is_vfo_plain) }
    .stub_mode_is_home_or_mt 0x003d0c : { *(.stub_mode_is_home_or_mt) }
    .stub_vfo_clear_home_mt 0x003dc0 : { *(.stub_vfo_clear_home_mt) }
    .stub_vfo_enter_mt 0x003e04 : { *(.stub_vfo_enter_mt) }
    .stub_popup_aux_close 0x004024 : { *(.stub_popup_aux_close) }
    .stub_factory_timer 0x004164 : { *(.stub_factory_timer) }
    .stub_mem_banner_clear 0x0064de : { *(.stub_mem_banner_clear) }
    .stub_get_active_mem 0x006e5a : { *(.stub_get_active_mem) }
    .stub_key_up_step 0x007368 : { *(.stub_key_up_step) }
    .stub_vfo_exit_home 0x0073e2 : { *(.stub_vfo_exit_home) }
    .stub_key_down_step 0x007564 : { *(.stub_key_down_step) }
    .stub_cw_text_step 0x0083ba : { *(.stub_cw_text_step) }
    .stub_mem_list_step 0x00855a : { *(.stub_mem_list_step) }
    .stub_qmb_list_step 0x008702 : { *(.stub_qmb_list_step) }
    .stub_vfo_enter_mt_if_mem 0x00b6ca : { *(.stub_vfo_enter_mt_if_mem) }
    .multi_knob_handler 0x00b902 : { *(.multi_knob_handler) }
    .stub_mem_chan_step 0x00b9f0 : { *(.stub_mem_chan_step) }
    .stub_step_0_to_2 0x00ba52 : { *(.stub_step_0_to_2) }
    .softkey_get_temp 0x00bae4 : { *(.softkey_get_temp) }
    .stub_toast_clear 0x00bcdc : { *(.stub_toast_clear) }
    .multi_knob_adjust 0x00bd20 : { *(.multi_knob_adjust) }
    .stub_align_scroll 0x00d584 : { *(.stub_align_scroll) }
    .stub_align_adjust 0x00d5ea : { *(.stub_align_adjust) }
    .stub_menu_scroll 0x00fdcc : { *(.stub_menu_scroll) }
    .stub_menu_edit 0x00fe20 : { *(.stub_menu_edit) }
    .stub_vfo_opp_single 0x027342 : { *(.stub_vfo_opp_single) }
    .stub_vfo_opp_tx 0x0273b6 : { *(.stub_vfo_opp_tx) }
    .stub_clar_step 0x0273fe : { *(.stub_clar_step) }
    .inline_switch 0x02a6aa : { *(.inline_switch) }
    .stub_apo_reset 0x02afd8 : { *(.stub_apo_reset) }
    .stub_mem_temp_rearm 0x02b114 : { *(.stub_mem_temp_rearm) }
    .fixture 0x070000 : { *(.fixture) *(.fixture.data) }
    .input 0x090000 : { *(.input) }
    _ram_wait_display_flags = 0xff2011;
    _ram_band_step_flags = 0xff2016;
    _ram_vfo_temp_and_tx_flags = 0xff201a;
    _ram_quick_dial_rounding_flags = 0xff201c;
    _ram_radio_mode_flags = 0xff2023;
    _ram_cw_edit_and_list_flags = 0xff2024;
    _ram_tuner_active_flags = 0xff202b;
    _ram_panel_popup_screen_flags = 0xff2031;
    _ram_panel_list_screen_flags = 0xff2032;
    _ram_panel_refresh_req_flags = 0xff204d;
    _ram_clarifier_flags = 0xff2072;
    _ram_cat_multi_knob_steps = 0xff2420;
    _ram_multi_knob_prev_raw = 0xff2421;
    _ram_panel_enc2_raw = 0xff2422;
    _ram_softkey_temp_func_id = 0xff2426;
    _ram_softkey_focused_func_id = 0xff2428;
    _ram_softkey_focus_timer = 0xff247a;
    _ram_panel_meter_agc_popup_type = 0xff2c2c;
    _ram_panel_toast_feature_id = 0xff2c2d;
    _ram_vfo_memory_mode_flags = 0xff8cd0;
    _ram_proc_eq_and_split_flags = 0xff8cd3;
    _ram_softkey_and_scope_flags = 0xff8ced;
    _ram_soft_key_a = 0xff8cee;
    _ram_soft_key_b = 0xff8cef;
    _ram_soft_key_c = 0xff8cf0;
    _ram_func_grid_page_index = 0xff8cf1;
    _ram_func_grid_page_cursors = 0xff8cf2;
}
