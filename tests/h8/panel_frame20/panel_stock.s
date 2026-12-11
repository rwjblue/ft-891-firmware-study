/* Real stock PANEL 01-01 slices for 0x20 RX & draw_operating_screen. */
    .h8300sx

    .section .stock_draw_op,"ax"
    .incbin "panel_draw_op.local"

    .section .stock_memcpy,"ax"
    .incbin "panel_memcpy.local"

    .section .stock_rx_dispatch,"ax"
    .incbin "panel_rx_dispatch.local"
