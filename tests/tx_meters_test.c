/* Host unit tests for c/tx_meters.c (no firmware required). */
#include "tx_meters.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_main_tx_selection_and_swr_override(void)
{
    struct main_meter_input in;
    struct main_meter_result out;

    memset(&in, 0, sizeof(in));
    in.op = MM_OP_SELECT_TX_DISPLAY;
    in.tx_meter_po_bar = 0x55u;
    in.tx_meter_po_cat = 0xAAu;
    in.tx_meter_swr_bar = 0x22u;
    in.tx_meter_swr_cat = 0x33u;
    in.tx_meter_select = 0u; /* PO */

    main_meter_step(&in, &out);
    assert(out.ret_r0l == 0x55u && out.ret_r1l == 0xAAu);

    /* ATAS bit 5 overrides PO selection to SWR */
    in.atas_active_and_tx = 0x20u;
    main_meter_step(&in, &out);
    assert(out.ret_r0l == 0x22u && out.ret_r1l == 0x33u);

    /* Full TX tick clears swr_display_flags bits 4..3 and stores panel_meter_value */
    in.op = MM_OP_UPDATE_TASK;
    in.dial_motion_flags = 0x01u;
    in.wait_display_flags = 0x80u;
    in.io_phdr = 0x04u;
    in.swr_display_flags = 0xFFu;
    main_meter_step(&in, &out);
    assert(out.swr_display_flags == 0xE7u);
    assert(out.panel_meter_value == 0x22u);
}

static void test_panel_scaling_bar_and_peak_hold(void)
{
    struct panel_meter_input in;
    struct panel_meter_result out;

    assert(panel_meter_scale_cols(0u) == 0u);
    assert(panel_meter_scale_cols(128u) == 49u);
    assert(panel_meter_scale_cols(255u) == 98u);

    /* SWR mode (scale 2) draws at least 1 bar column even when raw value == 0 */
    memset(&in, 0, sizeof(in));
    in.op = PM_OP_DRAW_METER_AND_SCALE;
    in.op_meter_mode = 0x52u; /* peak=1, TX=1, scale=2 (SWR) */
    in.op_meter_value = 0u;
    in.display_state = 0x40u;
    in.meter_and_bcd_flags = 0x02u;
    in.meter_tx_scale_cached = 2u;
    in.meter_peak_duration_cfg = 1u;
    in.meter_peak_value = 128u; /* col 49 -> marker at indices 48 & 47 */
    panel_meter_step(&in, &out);
    assert(out.meter_current_cols == 0u);
    assert((out.fb_page3[PM_BAR_OFFSET + 0] & 0x7Cu) == 0x7Cu);
    assert((out.fb_page3[PM_BAR_OFFSET + 48] & 0x7Cu) == 0x7Cu);
    assert((out.fb_page3[PM_BAR_OFFSET + 47] & 0x7Cu) == 0x7Cu);

    /* Peak expiry clears peak value and flushes */
    in.op = PM_OP_TICK_PEAK_HOLD;
    in.meter_peak_subtimer = 1u;
    in.meter_peak_timer = 1u;
    in.meter_current_cols = 10u;
    panel_meter_step(&in, &out);
    assert(out.meter_peak_value == 0u);
    assert(out.meter_peak_subtimer == 50u);
    assert(out.meter_peak_timer == 0u);
    assert(out.call_count == 2u);
    assert(out.calls[0] == PM_CALL_DRAW_OVERLAYS && out.calls[1] == PM_CALL_LCD_FLUSH);
}

int main(void)
{
    test_main_tx_selection_and_swr_override();
    test_panel_scaling_bar_and_peak_hold();
    puts("Cross-board TX/RX meter model: host behavioral self-tests passed");
    return 0;
}
