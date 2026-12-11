/* Original behavioral C model of MAIN 01-10 menu-item edits (04-01, 11-07,
 * 16-01..16-06) and TX power region/mode clamping helpers.
 *
 * Differentially verified against real stock MAIN 01-10 H8SX bytes:
 *   - 0x003e1a..0x003e61 (72 B): mode_id_is_ssb_stub, mode_is_fm_tx_check
 *   - 0x00c926..0x00c9bf (154 B): cat_tx_power_limit_apply, tx_power_limit_clamp,
 *     tx_power_region_limits, tx_power_default_for_region, tx_power_region_defaults
 *   - 0x00fdcc..0x0129fd (11,314 B): menu_scroll_item, menu_edit_step, and
 *     cases 0x0c (04-01), 0x62 (11-07), 0x84..0x89 (16-01..16-06) of
 *     menu_item_{increment,decrement,is_default,reset_default}
 *   - 0x02107a..0x02108b (18 B): cw_keyer_clear_iambic_memory
 *   - 0x02a6aa..0x02a6c7 (30 B): inline_switch_dispatch
 *   - 0x02bba8..0x02bc03 (92 B): tx_power_setting_ptr_for_mode,
 *     tx_power_clamp_passthrough, tx_power_get_effective
 *   - 0x02bd4c..0x02bd71 (38 B): tx_power_cap_10w_for_tuner
 */
#ifndef FT891_MENU_ITEMS_H
#define FT891_MENU_ITEMS_H

#include <stdint.h>

enum menu_items_op {
    MI_OP_SCROLL = 0,
    MI_OP_INC = 1,
    MI_OP_DEC = 2,
    MI_OP_IS_DEFAULT = 3,
    MI_OP_RESET_DEFAULT = 4,
    MI_OP_CAT_PWR_LIMIT = 5,
    MI_OP_PWR_GET_EFFECTIVE = 6,
    MI_OP_PWR_CAP_10W = 7
};

enum menu_items_call_id {
    MI_CALL_VFO_LOAD_ACTIVE = 1, /* 0x003a1a */
    MI_CALL_VFO_MARK_DIRTY = 2,  /* 0x003b7e */
    MI_CALL_CAT_AI_FLAG_SET = 3  /* 0x0191d8 */
};

#define MI_IDX_KEYER_TYPE   0x0Cu /* Menu 04-01 KEYER TYPE */
#define MI_IDX_SSB_BFO      0x62u /* Menu 11-07 SSB BFO */
#define MI_IDX_HF_SSB_PWR   0x84u /* Menu 16-01 HF SSB PWR */
#define MI_IDX_HF_AM_PWR    0x85u /* Menu 16-02 HF AM PWR */
#define MI_IDX_HF_OTHER_PWR 0x86u /* Menu 16-03 HF PWR */
#define MI_IDX_50M_SSB_PWR  0x87u /* Menu 16-04 50M SSB PWR */
#define MI_IDX_50M_AM_PWR   0x88u /* Menu 16-05 50M AM PWR */
#define MI_IDX_50M_OTHER_PWR 0x89u /* Menu 16-06 50M PWR */

#define MI_MAX_CALLS 6

struct menu_items_input {
    uint8_t op;
    uint8_t menu_selected_index;      /* 0xff8cd6 */
    uint8_t menu_cursor_row;          /* 0xff8cd7 */
    uint8_t band_step_flags;          /* 0xff2016 (bit 2 = decrement) */
    uint8_t jumper_config_lo;         /* 0xff200b (bits 4..3 = power region) */
    uint8_t radio_mode_flags;         /* 0xff2023 (bit 1 = dirty, bit 7 = align) */
    uint8_t vfo_synth_flags;          /* 0xff2012 (bit 7 = synth refresh) */
    uint8_t cw_force_request_flags;   /* 0xff202d (bit 4 = CW/DSP force) */
    uint8_t cw_iambic_flags;          /* 0xff2020 (bits 2..1 cleared by 0x2107a) */
    uint8_t atas_active_and_tx_flags; /* 0xff2054 (bit 5 = ATAS tuning) */
    uint8_t wait_tuner_flags;         /* 0xff2027 (bit 7 = ext tuner tuning) */
    uint8_t synth_tx_pwr_band_group;  /* 0xff23af (0..3 HF, >=4 50MHz) */
    uint8_t effective_tx_mode;        /* 0xff23ab (0/1 SSB, 4 AM, else other) */
    uint8_t menu_bfo_polarity_flags;  /* 0xff8d6c (bits 1..0 = 11-07 SSB BFO) */
    uint8_t menu_cw_keyer_type;       /* 0xff8d6d (bits 6..4 = 04-01 KEYER TYPE) */
    uint8_t tx_pwr_menus[6];          /* 0xff8dcc..0xff8dd1 (16-01..16-06) */
    uint8_t arg_pwr;                  /* r0l for MI_OP_PWR_CAP_10W */
};

struct menu_items_result {
    uint8_t ret_val;                  /* carry (IS_DEFAULT) or watts (GET_EFF/CAP_10W) */
    uint8_t min_pwr;                  /* r2l from CAT_PWR_LIMIT */
    uint8_t max_pwr;                  /* r2h from CAT_PWR_LIMIT */
    uint8_t menu_selected_index;
    uint8_t menu_cursor_row;
    uint8_t radio_mode_flags;
    uint8_t vfo_synth_flags;
    uint8_t cw_force_request_flags;
    uint8_t cw_iambic_flags;
    uint8_t menu_bfo_polarity_flags;
    uint8_t menu_cw_keyer_type;
    uint8_t tx_pwr_menus[6];
    uint8_t saved_regs_ok;
    uint8_t call_count;
    uint8_t calls[MI_MAX_CALLS];
};

void menu_items_step(const struct menu_items_input *in,
                     struct menu_items_result *out);

#endif
