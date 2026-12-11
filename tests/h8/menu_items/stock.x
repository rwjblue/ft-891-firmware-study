/* Link stock MAIN 01-10 menu-item & TX-power slices at original addresses. */
OUTPUT_FORMAT("elf32-h8300")
OUTPUT_ARCH(h8300sx)
ENTRY(_start)

SECTIONS
{
    .stub_vfo_load_active 0x003a1a : { *(.stub_vfo_load_active) }
    .stub_vfo_mark_dirty  0x003b7e : { *(.stub_vfo_mark_dirty) }
    .stock_mode_pred      0x003e1a : { *(.stock_mode_pred) }
    .stock_tx_pwr_cfg     0x00c926 : { *(.stock_tx_pwr_cfg) }
    .stock_menus          0x00fdcc : { *(.stock_menus) }
    .stub_cat_ai          0x0191d8 : { *(.stub_cat_ai) }
    .stock_cw_iambic      0x02107a : { *(.stock_cw_iambic) }
    .stock_switch         0x02a6aa : { *(.stock_switch) }
    .stock_tx_pwr_eff     0x02bba8 : { *(.stock_tx_pwr_eff) }
    .stock_tx_pwr_cap     0x02bd4c : { *(.stock_tx_pwr_cap) }

    .fixture              0x040000 : { *(.fixture) }
    .fixture.data         0x048000 : { *(.fixture.data) }
    .input                0x050000 : { *(.input) }

    _ram_jumper_config_lo        = 0x00ff200b;
    _ram_vfo_synth_flags         = 0x00ff2012;
    _ram_tx_power_misc_flags     = 0x00ff2019;
    _ram_cw_iambic_flags         = 0x00ff2020;
    _ram_radio_mode_flags        = 0x00ff2023;
    _ram_band_step_flags         = 0x00ff2016;
    _ram_wait_tuner_flags        = 0x00ff2027;
    _ram_cw_force_request_flags  = 0x00ff202d;
    _ram_atas_active_tx_flags    = 0x00ff2054;
    _ram_effective_tx_mode       = 0x00ff23ab;
    _ram_synth_tx_pwr_band_group = 0x00ff23af;
    _ram_menu_selected_index     = 0x00ff8cd6;
    _ram_menu_cursor_row         = 0x00ff8cd7;
    _ram_menu_bfo_polarity_flags = 0x00ff8d6c;
    _ram_menu_cw_keyer_type      = 0x00ff8d6d;
    _ram_menu_hf_ssb_pwr         = 0x00ff8dcc;
}
