/* Host unit tests for c/menu_items.c (no firmware required). */
#include "menu_items.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_keyer_type_and_ssb_bfo(void)
{
    struct menu_items_input in;
    struct menu_items_result out;

    /* 04-01 KEYER TYPE inc clears iambic latches, steps bits 6..4, preserves 0x8f */
    memset(&in, 0, sizeof(in));
    in.op = MI_OP_INC;
    in.menu_selected_index = MI_IDX_KEYER_TYPE;
    in.cw_iambic_flags = 0xFFu;
    in.menu_cw_keyer_type = 0x8Fu | 0x40u;
    menu_items_step(&in, &out);
    assert(out.cw_iambic_flags == 0xF9u);
    assert(out.menu_cw_keyer_type == (0x8Fu | 0x50u));
    assert(out.radio_mode_flags == 0x02u);
    assert(out.vfo_synth_flags == 0x80u);
    assert(out.cw_force_request_flags == 0x10u);
    assert(out.call_count == 1u && out.calls[0] == MI_CALL_CAT_AI_FLAG_SET);

    /* 11-07 SSB BFO reset restores AUTO (0x02) preserving bits 7..2 */
    memset(&in, 0, sizeof(in));
    in.op = MI_OP_RESET_DEFAULT;
    in.menu_selected_index = MI_IDX_SSB_BFO;
    in.menu_bfo_polarity_flags = 0xA0u;
    menu_items_step(&in, &out);
    assert(out.menu_bfo_polarity_flags == 0xA2u);
    assert(out.cw_force_request_flags == 0x10u);
}

static void test_tx_power_limits_and_tuner_cap(void)
{
    struct menu_items_input in;
    struct menu_items_result out;

    /* 16-01 HF SSB PWR clears cw_force_request_flags bit 4 and marks VFO dirty */
    memset(&in, 0, sizeof(in));
    in.op = MI_OP_INC;
    in.menu_selected_index = MI_IDX_HF_SSB_PWR;
    in.jumper_config_lo = 0x00u; /* 50 W variant */
    in.tx_pwr_menus[0] = 49u;
    menu_items_step(&in, &out);
    assert(out.tx_pwr_menus[0] == 50u);
    assert(out.cw_force_request_flags == 0x00u);
    assert(out.call_count == 2u);
    assert(out.calls[0] == MI_CALL_CAT_AI_FLAG_SET);
    assert(out.calls[1] == MI_CALL_VFO_MARK_DIRTY);

    /* At cap (50 W), inc does not call vfo_mark_dirty */
    in.tx_pwr_menus[0] = 50u;
    menu_items_step(&in, &out);
    assert(out.tx_pwr_menus[0] == 50u);
    assert(out.call_count == 1u);

    /* Tuner 10 W cap */
    memset(&in, 0, sizeof(in));
    in.op = MI_OP_PWR_CAP_10W;
    in.atas_active_and_tx_flags = 0x20u;
    in.arg_pwr = 50u;
    menu_items_step(&in, &out);
    assert(out.ret_val == 10u);
}

int main(void)
{
    test_keyer_type_and_ssb_bfo();
    test_tx_power_limits_and_tuner_cap();
    puts("Menu items (04-01/11-07/16-xx) & TX power model: host self-tests passed");
    return 0;
}
