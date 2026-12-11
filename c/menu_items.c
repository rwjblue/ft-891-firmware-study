/* Original C99 behavioral model of MAIN 01-10 menu-item edits (04-01, 11-07,
 * 16-01..16-06) and TX power region/mode clamping helpers.
 */
#include "menu_items.h"

#include <string.h>

/* Stock tx_power_region_limits (0x00c968): 18 x (min_w, max_w). */
static const uint8_t REGION_LIMITS[18][2] = {
    {5, 100}, {5, 50}, {5, 10}, /* HF SSB  (16-01): 100W / 50W / 10W */
    {5, 40},  {5, 40}, {5, 10}, /* HF AM   (16-02) */
    {5, 100}, {5, 50}, {5, 10}, /* HF OTH  (16-03) */
    {5, 100}, {5, 50}, {5, 20}, /* 50M SSB (16-04) */
    {5, 40},  {5, 40}, {5, 20}, /* 50M AM  (16-05) */
    {5, 100}, {5, 50}, {5, 20}, /* 50M OTH (16-06) */
};

/* Stock tx_power_region_defaults (0x00c9ae): 18 defaults. */
static const uint8_t REGION_DEFAULTS[18] = {
    100, 50, 10, /* HF SSB  (16-01) */
    25,  25, 10, /* HF AM   (16-02) */
    100, 50, 10, /* HF OTH  (16-03) */
    100, 50, 20, /* 50M SSB (16-04) */
    25,  25, 20, /* 50M AM  (16-05) */
    100, 50, 20, /* 50M OTH (16-06) */
};

static void rec_call(struct menu_items_result *out, uint8_t id)
{
    if (out->call_count < MI_MAX_CALLS) {
        out->calls[out->call_count++] = id;
    }
}

static uint8_t region_offset(uint8_t jumper_lo)
{
    uint8_t bits = (uint8_t)(jumper_lo & 0x18u);
    if (bits == 0x18u) {
        return 0u; /* 100 W variant */
    }
    if (bits == 0x00u) {
        return 1u; /* 50 W variant */
    }
    return 2u; /* 10 W / 20 W variant */
}

static uint8_t power_slot_for_mode(uint8_t band_group, uint8_t tx_mode)
{
    uint8_t slot = (band_group < 4u) ? 0u : 3u;
    if (tx_mode == 0u || tx_mode == 1u) {
        return slot; /* SSB */
    }
    if (tx_mode == 4u) {
        return (uint8_t)(slot + 1u); /* AM */
    }
    return (uint8_t)(slot + 2u); /* CW / RTTY / DATA / FM */
}

static void menu_edit_prologue(struct menu_items_result *out)
{
    rec_call(out, MI_CALL_CAT_AI_FLAG_SET);
    out->radio_mode_flags |= 0x02u;
    out->vfo_synth_flags |= 0x80u;
    out->cw_force_request_flags |= 0x10u;
}

static void do_scroll(const struct menu_items_input *in,
                      struct menu_items_result *out)
{
    if ((in->band_step_flags & 0x04u) == 0u) {
        uint8_t next = (uint8_t)(out->menu_selected_index + 1u);
        if (next < 0x9Fu) {
            out->menu_selected_index = next;
            if (out->menu_cursor_row < 3u) {
                out->menu_cursor_row = (uint8_t)(out->menu_cursor_row + 1u);
            }
        }
    } else {
        if (out->menu_selected_index != 0u) {
            out->menu_selected_index = (uint8_t)(out->menu_selected_index - 1u);
            if (out->menu_cursor_row != 0u) {
                out->menu_cursor_row = (uint8_t)(out->menu_cursor_row - 1u);
            }
        }
    }
}

static void do_inc(const struct menu_items_input *in,
                   struct menu_items_result *out)
{
    menu_edit_prologue(out);
    if (in->menu_selected_index == MI_IDX_KEYER_TYPE) {
        out->cw_iambic_flags &= (uint8_t)~0x06u;
        uint8_t hi = (uint8_t)(out->menu_cw_keyer_type & 0x8Fu);
        uint8_t val = (uint8_t)(out->menu_cw_keyer_type & 0x70u);
        if (val != 0x50u) {
            val = (uint8_t)(val + 0x10u);
            if (val > 0x50u) {
                val = 0x50u;
            }
            out->menu_cw_keyer_type = (uint8_t)(hi | val);
        }
    } else if (in->menu_selected_index == MI_IDX_SSB_BFO) {
        uint8_t hi = (uint8_t)(out->menu_bfo_polarity_flags & 0xFCu);
        uint8_t val = (uint8_t)((out->menu_bfo_polarity_flags + 1u) & 0x03u);
        if (val >= 3u) {
            val = 2u;
        }
        out->menu_bfo_polarity_flags = (uint8_t)(hi | val);
    } else if (in->menu_selected_index >= MI_IDX_HF_SSB_PWR &&
               in->menu_selected_index <= MI_IDX_50M_OTHER_PWR) {
        uint8_t slot = (uint8_t)(in->menu_selected_index - MI_IDX_HF_SSB_PWR);
        uint8_t idx = (uint8_t)(slot * 3u + region_offset(in->jumper_config_lo));
        uint8_t max_w = REGION_LIMITS[idx][1];
        out->cw_force_request_flags &= (uint8_t)~0x10u;
        if (out->tx_pwr_menus[slot] < max_w) {
            out->tx_pwr_menus[slot] = (uint8_t)(out->tx_pwr_menus[slot] + 1u);
            rec_call(out, MI_CALL_VFO_MARK_DIRTY);
        }
    }
}

static void do_dec(const struct menu_items_input *in,
                   struct menu_items_result *out)
{
    menu_edit_prologue(out);
    if (in->menu_selected_index == MI_IDX_KEYER_TYPE) {
        out->cw_iambic_flags &= (uint8_t)~0x06u;
        uint8_t hi = (uint8_t)(out->menu_cw_keyer_type & 0x8Fu);
        uint8_t val = (uint8_t)(out->menu_cw_keyer_type & 0x70u);
        if (val != 0u) {
            val = (val < 0x10u) ? 0u : (uint8_t)(val - 0x10u);
            out->menu_cw_keyer_type = (uint8_t)(hi | val);
        }
    } else if (in->menu_selected_index == MI_IDX_SSB_BFO) {
        uint8_t hi = (uint8_t)(out->menu_bfo_polarity_flags & 0xFCu);
        uint8_t val = (uint8_t)(out->menu_bfo_polarity_flags & 0x03u);
        val = (val == 0u) ? 0u : (uint8_t)(val - 1u);
        out->menu_bfo_polarity_flags = (uint8_t)(hi | val);
    } else if (in->menu_selected_index >= MI_IDX_HF_SSB_PWR &&
               in->menu_selected_index <= MI_IDX_50M_OTHER_PWR) {
        uint8_t slot = (uint8_t)(in->menu_selected_index - MI_IDX_HF_SSB_PWR);
        uint8_t idx = (uint8_t)(slot * 3u + region_offset(in->jumper_config_lo));
        uint8_t min_w = REGION_LIMITS[idx][0];
        uint8_t dec = (uint8_t)(out->tx_pwr_menus[slot] - 1u);
        out->cw_force_request_flags &= (uint8_t)~0x10u;
        /* Stock dec.b wraps 0x00 -> 0xff, which satisfies dec >= min_w. */
        if (dec >= min_w) {
            out->tx_pwr_menus[slot] = dec;
            rec_call(out, MI_CALL_VFO_MARK_DIRTY);
        }
    }
}

static void do_is_default(const struct menu_items_input *in,
                          struct menu_items_result *out)
{
    if (in->menu_selected_index == MI_IDX_KEYER_TYPE) {
        out->ret_val = ((out->menu_cw_keyer_type & 0x70u) == 0x30u) ? 1u : 0u;
    } else if (in->menu_selected_index == MI_IDX_SSB_BFO) {
        out->ret_val = ((out->menu_bfo_polarity_flags & 0x03u) == 0x02u) ? 1u : 0u;
    } else if (in->menu_selected_index >= MI_IDX_HF_SSB_PWR &&
               in->menu_selected_index <= MI_IDX_50M_OTHER_PWR) {
        uint8_t slot = (uint8_t)(in->menu_selected_index - MI_IDX_HF_SSB_PWR);
        uint8_t idx = (uint8_t)(slot * 3u + region_offset(in->jumper_config_lo));
        out->ret_val = (out->tx_pwr_menus[slot] == REGION_DEFAULTS[idx]) ? 1u : 0u;
    }
}

static void do_reset_default(const struct menu_items_input *in,
                             struct menu_items_result *out)
{
    menu_edit_prologue(out);
    if (in->menu_selected_index == MI_IDX_KEYER_TYPE) {
        out->menu_cw_keyer_type =
            (uint8_t)((out->menu_cw_keyer_type & 0x8Fu) | 0x30u);
    } else if (in->menu_selected_index == MI_IDX_SSB_BFO) {
        out->menu_bfo_polarity_flags =
            (uint8_t)((out->menu_bfo_polarity_flags & 0xFCu) | 0x02u);
    } else if (in->menu_selected_index >= MI_IDX_HF_SSB_PWR &&
               in->menu_selected_index <= MI_IDX_50M_OTHER_PWR) {
        uint8_t slot = (uint8_t)(in->menu_selected_index - MI_IDX_HF_SSB_PWR);
        uint8_t idx = (uint8_t)(slot * 3u + region_offset(in->jumper_config_lo));
        out->cw_force_request_flags &= (uint8_t)~0x10u;
        out->tx_pwr_menus[slot] = REGION_DEFAULTS[idx];
        rec_call(out, MI_CALL_VFO_MARK_DIRTY);
    }
}

void menu_items_step(const struct menu_items_input *in,
                     struct menu_items_result *out)
{
    memset(out, 0, sizeof(*out));
    out->menu_selected_index = in->menu_selected_index;
    out->menu_cursor_row = in->menu_cursor_row;
    out->radio_mode_flags = in->radio_mode_flags;
    out->vfo_synth_flags = in->vfo_synth_flags;
    out->cw_force_request_flags = in->cw_force_request_flags;
    out->cw_iambic_flags = in->cw_iambic_flags;
    out->menu_bfo_polarity_flags = in->menu_bfo_polarity_flags;
    out->menu_cw_keyer_type = in->menu_cw_keyer_type;
    memcpy(out->tx_pwr_menus, in->tx_pwr_menus, sizeof(out->tx_pwr_menus));
    out->saved_regs_ok = 1u;

    switch (in->op) {
    case MI_OP_SCROLL:
        do_scroll(in, out);
        break;
    case MI_OP_INC:
        do_inc(in, out);
        break;
    case MI_OP_DEC:
        do_dec(in, out);
        break;
    case MI_OP_IS_DEFAULT:
        do_is_default(in, out);
        break;
    case MI_OP_RESET_DEFAULT:
        do_reset_default(in, out);
        break;
    case MI_OP_CAT_PWR_LIMIT: {
        uint8_t slot = power_slot_for_mode(in->synth_tx_pwr_band_group,
                                           in->effective_tx_mode);
        uint8_t idx = (uint8_t)(slot * 3u + region_offset(in->jumper_config_lo));
        rec_call(out, MI_CALL_VFO_LOAD_ACTIVE);
        out->min_pwr = REGION_LIMITS[idx][0];
        out->max_pwr = REGION_LIMITS[idx][1];
        break;
    }
    case MI_OP_PWR_GET_EFFECTIVE:
        if ((in->radio_mode_flags & 0x80u) != 0u) {
            out->ret_val = (in->effective_tx_mode == 4u) ? 40u : 100u;
        } else {
            uint8_t slot = power_slot_for_mode(in->synth_tx_pwr_band_group,
                                               in->effective_tx_mode);
            out->ret_val = in->tx_pwr_menus[slot];
        }
        break;
    case MI_OP_PWR_CAP_10W: {
        uint8_t pwr = in->arg_pwr;
        if (((in->atas_active_and_tx_flags & 0x20u) != 0u ||
             (in->wait_tuner_flags & 0x80u) != 0u) &&
            pwr >= 11u) {
            pwr = 10u;
        }
        out->ret_val = pwr;
        break;
    }
    default:
        break;
    }
}
