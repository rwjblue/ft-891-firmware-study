/* Link stock PANEL 01-01 0x20 RX & draw_operating_screen slices. */
OUTPUT_FORMAT("elf32-h8300")
OUTPUT_ARCH(h8300sx)
ENTRY(_start)

SECTIONS
{
    .stock_draw_op     0x002496 : { *(.stock_draw_op) }
    .stub_draw_24e4    0x0024e4 : { *(.stub_draw_24e4) }
    .stub_draw_27b0    0x0027b0 : { *(.stub_draw_27b0) }
    .stub_draw_overlay 0x0034c6 : { *(.stub_draw_overlay) }
    .stub_draw_4820    0x004820 : { *(.stub_draw_4820) }
    .stub_draw_49c8    0x0049c8 : { *(.stub_draw_49c8) }
    .stub_draw_4a0e    0x004a0e : { *(.stub_draw_4a0e) }
    .stub_draw_4aa4    0x004aa4 : { *(.stub_draw_4aa4) }
    .stub_draw_4b9c    0x004b9c : { *(.stub_draw_4b9c) }
    .stub_draw_4d84    0x004d84 : { *(.stub_draw_4d84) }
    .stub_draw_4df6    0x004df6 : { *(.stub_draw_4df6) }
    .stub_draw_sub     0x004e18 : { *(.stub_draw_sub) }
    .stub_draw_meter   0x004ee2 : { *(.stub_draw_meter) }
    .stub_lcd_flush    0x005a72 : { *(.stub_lcd_flush) }
    .stub_lcd_clear    0x005b88 : { *(.stub_lcd_clear) }
    .stock_memcpy      0x007e3a : { *(.stock_memcpy) }
    .stock_rx_dispatch 0x008e30 : { *(.stock_rx_dispatch) }
    .stub_send_ack_nak 0x009346 : { *(.stub_send_ack_nak) }

    .fixture           0x040000 : { *(.fixture) }
    .fixture.data      0x048000 : { *(.fixture.data) }
    .input             0x050000 : { *(.input) }

    _ram_ring_read_ptr  = 0x00ff2002;
    _ram_ring_write_ptr = 0x00ff2006;
    _ram_ring_buf       = 0x00ff200a;
    _ram_ring_end       = 0x00ff219a;
    _ram_rx_frame_buf   = 0x00ff2345;
    _ram_screen_id      = 0x00ff28c1;
    _ram_op_buf         = 0x00ff295b;
    _ram_startup_timer  = 0x00ff2d1e;
    _ram_status_flags   = 0x00ff2d57;
    _ram_dsp_write_flg  = 0x00ff2d58;
    _ram_blink_flags    = 0x00ff2d5a;
    _ram_misc_flags     = 0x00ff2d5b;
    _ram_splash_hold    = 0x00ff2d5c;
}
