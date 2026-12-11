/* Real stock MAIN 01-10 slices for 0x20 TX verification. */
    .h8300sx

    .section .stock_panel_tx,"ax"
    .incbin "main_panel_tx.local"

    .section .stock_memcmp,"ax"
    .incbin "main_memcmp.local"
