/* Differential H8SX simulation layout for MAIN 01-10 TX/RX meter update & selection. */
ENTRY(_start)
SECTIONS {
    .inline_switch       0x02a6aa : { *(.inline_switch) }
    .meter_core          0x02b37e : { *(.meter_core) }
    .stub_rx_smeter      0x02b4ea : { *(.stub_rx_smeter) }
    .stub_calc_comp      0x02b79a : { *(.stub_calc_comp) }
    .stub_comp_disp      0x02b806 : { *(.stub_comp_disp) }
    .stub_update_id      0x02b852 : { *(.stub_update_id) }
    .stub_id_scaled      0x02b88a : { *(.stub_id_scaled) }
    .stub_update_alc     0x02b8ac : { *(.stub_update_alc) }
    .stub_alc_scaled     0x02b8e2 : { *(.stub_alc_scaled) }
    .stub_update_swr     0x02b904 : { *(.stub_update_swr) }
    .stub_update_vdd     0x02ba78 : { *(.stub_update_vdd) }
    .stub_tx_rx_state    0x02ee96 : { *(.stub_tx_rx_state) }
    .fixture             0x070000 : { *(.fixture) *(.fixture.data) }
    .input               0x090000 : { *(.input) }

    _ram_dial_motion_flags  = 0xff200d;
    _ram_wait_display_flags = 0xff2011;
    _ram_swr_display_flags  = 0xff2013;
    _ram_radio_mode_flags   = 0xff2023;
    _ram_wait_tuner_flags   = 0xff2027;
    _ram_atas_and_tx        = 0xff2054;
    _ram_tx_meter_po_bar    = 0xff2402;
    _ram_panel_meter_value  = 0xff2444;
    _ram_tx_meter_alc       = 0xff2447;
    _ram_tx_meter_swr_bar   = 0xff2448;
    _ram_vdd_decivolts      = 0xff2449;
    _ram_tx_meter_id        = 0xff244a;
    _ram_align_meter_select = 0xff2e9d;
    _ram_tx_meter_swr_cat   = 0xff893d;
    _ram_vdd_meter_scaled   = 0xff893e;
    _ram_tx_meter_po_cat    = 0xff893f;
    _ram_tx_meter_select    = 0xff8d1f;
    _io_phdr                = 0xfffba4;
}
