/* Host unit tests for c/panel_frame20.c (no firmware required). */
#include "panel_frame20.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_main_diff_suppression_and_aux_bytes(void)
{
    struct pf20_main_input in;
    struct pf20_main_result out;

    /* Identical frame without trigger bit suppresses TX */
    memset(&in, 0, sizeof(in));
    in.same_as_prev = 1u;
    in.aux168 = 0x23u;
    in.aux169 = 0x45u;
    pf20_main_step(&in, &out);
    assert(out.stage_called == 1u);
    assert(out.tx_started == 0u);

    /* Changing offset 168 (dual-tx-meter) automatically breaks suppression */
    in.same_as_prev = 0u;
    in.diff_offset = PF20_OFF_DUAL_METER_0;
    pf20_main_step(&in, &out);
    assert(out.tx_started == 1u);
    assert(out.tx_len == 184u);
    assert(out.tx_retries == 3u);
    assert(out.shadow_aux168 == 0x23u);
    assert(out.shadow_aux169 == 0x45u);
    assert((out.tx_flags & 0x40u) != 0u);
    assert((out.sci5_scr & 0x80u) != 0u);
}

static void test_panel_ring_wrap_and_render_order(void)
{
    struct pf20_panel_input in;
    struct pf20_panel_result out;

    memset(&in, 0, sizeof(in));
    in.ring_start_off = 399u; /* wraps length + payload across 400-byte ring */
    in.aux168 = 0x11u;
    in.aux169 = 0x22u;
    in.aux180 = 0x33u;
    in.aux181 = 0x44u;
    pf20_panel_step(&in, &out);
    assert(out.next_ring_off == 184u);
    assert(out.payload_ok == 1u);
    assert(out.rx_aux168 == 0x11u && out.rx_aux169 == 0x22u);
    assert(out.rx_aux180 == 0x33u && out.rx_aux181 == 0x44u);
    assert(out.screen_id == 1u);
    assert(out.call_count == 14u);
    assert(out.calls[0] == PF20_PCALL_SEND_ACK_NAK);
    assert(out.calls[9] == PF20_PCALL_DRAW_SUB);
    assert(out.calls[12] == PF20_PCALL_DRAW_OVERLAYS);
    assert(out.calls[13] == PF20_PCALL_LCD_FLUSH);
    assert(pf20_expected_cmd_length(0x20u) == 182u);
}

int main(void)
{
    test_main_diff_suppression_and_aux_bytes();
    test_panel_ring_wrap_and_render_order();
    puts("Cross-board MAIN->PANEL 0x20 frame model: host self-tests passed");
    return 0;
}
