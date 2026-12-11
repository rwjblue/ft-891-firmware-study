/* Link stock MAIN 01-10 VFO loader, A/B copy, and band-select slices. */
OUTPUT_FORMAT("elf32-h8300")
OUTPUT_ARCH(h8300sx)
ENTRY(_start)

SECTIONS
{
    .stub_fram_15a       0x0026b2 : { *(.stub_fram_15a) }
    .stub_fram_15c       0x0026be : { *(.stub_fram_15c) }
    .stub_fram_15e       0x0026ca : { *(.stub_fram_15e) }
    .stub_fram_160       0x0026d6 : { *(.stub_fram_160) }
    .stub_fram_162       0x0026e2 : { *(.stub_fram_162) }
    .stub_vfo_flush      0x002c2c : { *(.stub_vfo_flush) }
    .stub_update_band    0x002d1c : { *(.stub_update_band) }
    .stub_vfo_apply      0x003156 : { *(.stub_vfo_apply) }
    .stub_reset_filters  0x003220 : { *(.stub_reset_filters) }
    .stub_load_band_qmb  0x00357c : { *(.stub_load_band_qmb) }
    .stub_mark_fram_dty  0x003988 : { *(.stub_mark_fram_dty) }
    .stock_vfo_loaders   0x003a52 : { *(.stock_vfo_loaders) }
    .stub_mark_dirty     0x003b7e : { *(.stub_mark_dirty) }
    .stub_apply_refresh  0x003b8c : { *(.stub_apply_refresh) }
    .stub_mark_refresh   0x003b90 : { *(.stub_mark_refresh) }
    .stub_is_plain       0x003b9e : { *(.stub_is_plain) }
    .stub_enter_home     0x003da6 : { *(.stub_enter_home) }
    .stub_mark_b_band    0x003dda : { *(.stub_mark_b_band) }
    .stub_enter_mt       0x003e04 : { *(.stub_enter_mt) }
    .stub_get_active_mem 0x006e5a : { *(.stub_get_active_mem) }
    .stock_vfo_copy      0x007100 : { *(.stock_vfo_copy) }
    .stub_exit_home      0x0073e2 : { *(.stub_exit_home) }
    .stub_tuner_sync     0x008816 : { *(.stub_tuner_sync) }
    .stock_select_band   0x00b004 : { *(.stock_select_band) }
    .stub_beep_click     0x01e7f4 : { *(.stub_beep_click) }
    .stub_beep_error     0x01e86c : { *(.stub_beep_error) }
    .stub_scan_stop      0x029ee6 : { *(.stub_scan_stop) }
    .stub_mem_restore    0x02b0e4 : { *(.stub_mem_restore) }
    .stub_step_ready     0x02eeb4 : { *(.stub_step_ready) }

    .fixture             0x040000 : { *(.fixture) }
    .fixture.data        0x048000 : { *(.fixture.data) }
    .input               0x050000 : { *(.input) }

    _ram_key_event_flags          = 0x00ff200f;
    _ram_vfo_synth_flags          = 0x00ff2012;
    _ram_vfo_temp_and_tx_flags    = 0x00ff201a;
    _ram_quick_dial_rounding      = 0x00ff201c;
    _ram_scan_status_flags        = 0x00ff2026;
    _ram_atas_active_and_tx_flags = 0x00ff2054;
    _ram_vfo_work_buf             = 0x00ff2070;
    _ram_vfo_a_record             = 0x00ff20ca;
    _ram_vfo_b_record             = 0x00ff2124;
    _ram_vfo_memory_mode_flags    = 0x00ff8cd0;
    _ram_proc_eq_and_split_flags  = 0x00ff8cd3;
    _ram_vfo_band_indices         = 0x00ff8cda;
    _ram_vfo_band_stack           = 0x00ff8cdc;
}
