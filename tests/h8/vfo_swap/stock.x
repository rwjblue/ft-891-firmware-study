/* Differential H8SX simulation layout for MAIN 01-10 VFO A/B swap & FRAM persistence. */
ENTRY(_start)
SECTIONS {
    .stub_fram_vfo_mode   0x00266e : { *(.stub_fram_vfo_mode) }
    .vfo_flush_mf         0x002992 : { *(.vfo_flush_mf) }
    .stub_qmb_mt_mf       0x002a50 : { *(.stub_qmb_mt_mf) }
    .stub_mt_mf           0x002a56 : { *(.stub_mt_mf) }
    .vfo_save_and_flush   0x002b72 : { *(.vfo_save_and_flush) }
    .stub_update_band     0x002d1c : { *(.stub_update_band) }
    .stub_resolve_band    0x002d28 : { *(.stub_resolve_band) }
    .vfo_calc_band        0x002e40 : { *(.vfo_calc_band) }
    .stub_save_mt_rec     0x002ee0 : { *(.stub_save_mt_rec) }
    .stub_save_home_rec   0x002f12 : { *(.stub_save_home_rec) }
    .stub_addr_home       0x002f1c : { *(.stub_addr_home) }
    .stub_save_mem_mark   0x002f28 : { *(.stub_save_mem_mark) }
    .stub_addr_mem        0x002f54 : { *(.stub_addr_mem) }
    .stub_save_qmb_mt_rec 0x002f66 : { *(.stub_save_qmb_mt_rec) }
    .stub_save_mem_ch     0x00312e : { *(.stub_save_mem_ch) }
    .stub_vfo_apply       0x003156 : { *(.stub_vfo_apply) }
    .stub_reset_filters   0x003220 : { *(.stub_reset_filters) }
    .stub_load_band_qmb   0x00357c : { *(.stub_load_band_qmb) }
    .stub_fram_wr_byte    0x0037e2 : { *(.stub_fram_wr_byte) }
    .stub_vfo_load_rx     0x003a52 : { *(.stub_vfo_load_rx) }
    .stub_vfo_load_opp    0x003a5e : { *(.stub_vfo_load_opp) }
    .stub_vfo_load_a      0x003a74 : { *(.stub_vfo_load_a) }
    .stub_vfo_load_b      0x003a84 : { *(.stub_vfo_load_b) }
    .stub_vfo_store_work  0x003aa6 : { *(.stub_vfo_store_work) }
    .vfo_swap_raw         0x003ae0 : { *(.vfo_swap_raw) }
    .stub_vfo_mark_dirty  0x003b7e : { *(.stub_vfo_mark_dirty) }
    .stub_vfo_mark_ref    0x003b90 : { *(.stub_vfo_mark_ref) }
    .vfo_swap_ab          0x007046 : { *(.vfo_swap_ab) }
    .stub_tuner_sync      0x008816 : { *(.stub_tuner_sync) }
    .stub_scan_stop       0x029ee6 : { *(.stub_scan_stop) }
    .stub_mem_restore     0x02b0e4 : { *(.stub_mem_restore) }
    .stub_step_ready      0x02eeb4 : { *(.stub_step_ready) }
    .fixture              0x070000 : { *(.fixture) *(.fixture.data) }
    .input                0x090000 : { *(.input) }

    _ram_dial_motion_flags         = 0xff200d;
    _ram_vfo_synth_flags           = 0xff2012;
    _ram_vfo_temp_and_tx_flags     = 0xff201a;
    _ram_quick_dial_rounding_flags = 0xff201c;
    _ram_cw_edit_and_list_flags    = 0xff2024;
    _ram_scan_status_flags         = 0xff2026;
    _ram_panel_list_screen_flags   = 0xff2032;
    _ram_atas_active_and_tx_flags  = 0xff2054;
    _ram_vfo_a_record              = 0xff20ca;
    _ram_vfo_b_record              = 0xff2124;
    _ram_vfo_memory_mode_flags     = 0xff8cd0;
    _ram_vfo_home_and_mt_flags     = 0xff8cd1;
    _ram_proc_eq_and_split_flags   = 0xff8cd3;
    _ram_vfo_band_indices          = 0xff8cda;
    _ram_vfo_band_stack_a          = 0xff8cdc;
    _ram_vfo_band_stack_b          = 0xff8ce0;
}
