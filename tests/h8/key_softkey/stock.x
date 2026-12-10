/* Differential H8SX simulation layout for MAIN 01-10 downstream key/soft-key/CLAR dispatch. */
ENTRY(_start)
SECTIONS {
    .stub_fram_152        0x002682 : { *(.stub_fram_152) }
    .stub_fram_16c        0x002728 : { *(.stub_fram_16c) }
    .stub_fram_16e        0x002736 : { *(.stub_fram_16e) }
    .stub_fram_170        0x002744 : { *(.stub_fram_170) }
    .stub_vfo_save_clar   0x002a92 : { *(.stub_vfo_save_clar) }
    .stub_mem_has_ch      0x00309a : { *(.stub_mem_has_ch) }
    .stub_vfo_load_a      0x003a52 : { *(.stub_vfo_load_a) }
    .stub_vfo_store_work  0x003aa6 : { *(.stub_vfo_store_work) }
    .stub_vfo_mark_dirty  0x003b7e : { *(.stub_vfo_mark_dirty) }
    .stub_mem_clar_prep   0x003d90 : { *(.stub_mem_clar_prep) }
    .stub_popup_mtr_cls   0x003fa0 : { *(.stub_popup_mtr_cls) }
    .stub_popup_aux_cls   0x004024 : { *(.stub_popup_aux_cls) }
    .stub_popup_chk_a     0x0040a4 : { *(.stub_popup_chk_a) }
    .stub_popup_chk_b     0x0040ea : { *(.stub_popup_chk_b) }
    .stub_popup_chk_abc   0x0040f4 : { *(.stub_popup_chk_abc) }
    .grid_cursor          0x0042e0 : { *(.grid_cursor) }
    .stub_func_valid      0x004b4c : { *(.stub_func_valid) }
    .abc_press            0x004fb4 : { *(.abc_press) }
    .stub_scope_a_press   0x00515c : { *(.stub_scope_a_press) }
    .stub_scope_b_press   0x0051a4 : { *(.stub_scope_b_press) }
    .stub_scope_b_rel     0x0051d2 : { *(.stub_scope_b_rel) }
    .stub_scope_b_hold    0x0051e8 : { *(.stub_scope_b_hold) }
    .stub_scope_c_press   0x005202 : { *(.stub_scope_c_press) }
    .stub_cw_edit_a       0x00525a : { *(.stub_cw_edit_a) }
    .stub_cw_edit_b       0x005292 : { *(.stub_cw_edit_b) }
    .stub_cw_edit_c       0x0052ee : { *(.stub_cw_edit_c) }
    .stub_list_a          0x00531e : { *(.stub_list_a) }
    .stub_list_b          0x00537c : { *(.stub_list_b) }
    .stub_list_c          0x0053c0 : { *(.stub_list_c) }
    .stub_aux1a_a         0x005436 : { *(.stub_aux1a_a) }
    .stub_aux1a_c         0x005448 : { *(.stub_aux1a_c) }
    .stub_qmb_a           0x0054c0 : { *(.stub_qmb_a) }
    .stub_qmb_b_tramp     0x0054d0 : { *(.stub_qmb_b_tramp) }
    .stub_qmb_b           0x0054e4 : { *(.stub_qmb_b) }
    .stub_qmb_c           0x0054e6 : { *(.stub_qmb_c) }
    .stub_qmb_c_rel       0x0054ec : { *(.stub_qmb_c_rel) }
    .stub_qmb_c_hold      0x0054fa : { *(.stub_qmb_c_hold) }
    .abc_rel_hold_grid    0x005586 : { *(.abc_rel_hold_grid) }
    .stub_func_press      0x00570c : { *(.stub_func_press) }
    .stub_func_short_rel  0x0057be : { *(.stub_func_short_rel) }
    .stub_func_long_hold  0x005870 : { *(.stub_func_long_hold) }
    .stub_func_repeat     0x005922 : { *(.stub_func_repeat) }
    .stub_func_multi      0x0059d4 : { *(.stub_func_multi) }
    .stub_func_final_rel  0x005a86 : { *(.stub_func_final_rel) }
    .clar_press           0x005c40 : { *(.clar_press) }
    .stub_mem_clar_chk    0x006e5a : { *(.stub_mem_clar_chk) }
    .stub_softkey_clar    0x00bb36 : { *(.stub_softkey_clar) }
    .stub_softkey_sel     0x00bbb8 : { *(.stub_softkey_sel) }
    .stub_softkey_cycle   0x00bc1c : { *(.stub_softkey_cycle) }
    .stub_toast_clear     0x00bcdc : { *(.stub_toast_clear) }
    .noop_rts             0x00d012 : { *(.noop_rts) }
    .key_tables           0x00d23c : { *(.key_tables) }
    .stub_align_clar      0x00d62e : { *(.stub_align_clar) }
    .stub_menu_clar_cncl  0x011fca : { *(.stub_menu_clar_cncl) }
    .stub_beep_click      0x01e7f4 : { *(.stub_beep_click) }
    .stub_beep_confirm    0x01e83a : { *(.stub_beep_confirm) }
    .stub_beep_error      0x01e86c : { *(.stub_beep_error) }
    .stub_scan_stop       0x029ee6 : { *(.stub_scan_stop) }
    .inline_switch        0x02a6aa : { *(.inline_switch) }
    .stub_ui_idle_tick    0x02b0e4 : { *(.stub_ui_idle_tick) }
    .stub_tx_active_chk   0x02eebe : { *(.stub_tx_active_chk) }
    .fixture              0x070000 : { *(.fixture) *(.fixture.data) }
    .input                0x090000 : { *(.input) }

    _ram_key_event_flags          = 0xff200f;
    _ram_flags_201a               = 0xff201a;
    _ram_radio_mode_flags         = 0xff2023;
    _ram_cw_edit_and_list_flags   = 0xff2024;
    _ram_flags_2026               = 0xff2026;
    _ram_tuner_active_flags       = 0xff202b;
    _ram_panel_popup_screen_flags = 0xff2031;
    _ram_panel_list_screen_flags  = 0xff2032;
    _ram_panel_special_mode_flags = 0xff2045;
    _ram_flags_2054               = 0xff2054;
    _ram_clarifier_flags          = 0xff2072;
    _ram_active_key_code          = 0xff2409;
    _ram_active_function_id       = 0xff241c;
    _ram_softkey_pressed_slot     = 0xff2427;
    _ram_vfo_memory_mode_flags    = 0xff8cd0;
    _ram_softkey_and_scope_flags  = 0xff8ced;
    _ram_soft_key_a               = 0xff8cee;
    _ram_soft_key_b               = 0xff8cef;
    _ram_soft_key_c               = 0xff8cf0;
    _ram_func_grid_page_index     = 0xff8cf1;
    _ram_page_cursors             = 0xff8cf2;
}
