/* Link stock MAIN 01-10 0x20 TX slices at original addresses. */
OUTPUT_FORMAT("elf32-h8300")
OUTPUT_ARCH(h8300sx)
ENTRY(_start)

SECTIONS
{
    .stock_panel_tx   0x02226c : { *(.stock_panel_tx) }
    .stub_stage_op    0x0225a2 : { *(.stub_stage_op) }
    .stock_memcmp     0x02a806 : { *(.stock_memcmp) }

    .fixture          0x040000 : { *(.fixture) }
    .fixture.data     0x048000 : { *(.fixture.data) }
    .input            0x050000 : { *(.input) }

    _ram_pace_force_flags = 0x00ff2011;
    _ram_tx_flags         = 0x00ff202f;
    _ram_trigger_flags    = 0x00ff2030;
    _ram_pace_timer       = 0x00ff2404;
    _ram_tx_buf_ptr       = 0x00ff2482;
    _ram_tx_len           = 0x00ff2486;
    _ram_tx_index         = 0x00ff2488;
    _ram_tx_retries       = 0x00ff248a;
    _ram_stage_buf        = 0x00ff2493;
    _ram_shadow_buf       = 0x00ff2a24;
    _ram_sci5_scr         = 0x00fff602;
}
