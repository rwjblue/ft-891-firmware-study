/* Real stock MAIN 01-10 slices for menu_items differential verification. */
    .h8300sx

    .section .stock_mode_pred,"ax"
    .incbin "mode_pred.local"

    .section .stock_tx_pwr_cfg,"ax"
    .incbin "tx_pwr_cfg.local"

    .section .stock_menus,"ax"
    .incbin "menus.local"

    .section .stock_cw_iambic,"ax"
    .incbin "cw_iambic.local"

    .section .stock_switch,"ax"
    .incbin "inline_switch.local"

    .section .stock_tx_pwr_eff,"ax"
    .incbin "tx_pwr_eff.local"

    .section .stock_tx_pwr_cap,"ax"
    .incbin "tx_pwr_cap.local"
