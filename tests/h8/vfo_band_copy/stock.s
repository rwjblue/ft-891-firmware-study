/* Real stock MAIN 01-10 slices for vfo_band_copy differential verification. */
    .h8300sx

    .section .stock_vfo_loaders,"ax"
    .incbin "vfo_loaders.local"

    .section .stock_vfo_copy,"ax"
    .incbin "vfo_copy.local"

    .section .stock_select_band,"ax"
    .incbin "select_band.local"
