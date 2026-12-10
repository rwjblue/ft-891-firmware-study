/* Differential H8SX simulation layout for PANEL 01-01 meter rendering, decay & peak hold. */
ENTRY(_start)
SECTIONS {
    .synth_scale_ptrs   0x001cf8 : { *(.synth_scale_ptrs) }
    .synth_badge_ptrs   0x001d10 : { *(.synth_badge_ptrs) }
    .stub_draw_overlays 0x0034c6 : { *(.stub_draw_overlays) }
    .panel_meter_draw   0x004ee2 : { *(.panel_meter_draw) }
    .stub_load_sprite   0x005084 : { *(.stub_load_sprite) }
    .stub_blit_sprite   0x0058e2 : { *(.stub_blit_sprite) }
    .stub_lcd_flush     0x005a72 : { *(.stub_lcd_flush) }
    .panel_meter_ticks  0x007f28 : { *(.panel_meter_ticks) }
    .fixture            0x070000 : { *(.fixture) *(.fixture.data) }
    .input              0x090000 : { *(.input) }

    _fb_page2                    = 0xff264b;
    _fb_page3                    = 0xff26eb;
    _ram_render_bit_offset       = 0xff28bd;
    _ram_op_meter_mode           = 0xff2967;
    _ram_op_meter_value          = 0xff2968;
    _ram_meter_peak_subtimer     = 0xff2d47;
    _ram_meter_peak_timer        = 0xff2d48;
    _ram_meter_peak_duration_cfg = 0xff2d49;
    _ram_meter_tx_scale_cached   = 0xff2d4b;
    _ram_meter_peak_value        = 0xff2d4c;
    _ram_meter_target_cols       = 0xff2d50;
    _ram_meter_current_cols      = 0xff2d51;
    _ram_meter_decay_timer       = 0xff2d52;
    _ram_scheduler_tick_flags    = 0xff2d56;
    _ram_panel_boot_flags        = 0xff2d57;
    _ram_display_state           = 0xff2d59;
    _ram_meter_and_bcd_flags     = 0xff2d5d;
}
