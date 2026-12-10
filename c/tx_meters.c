/* Original cross-board C99 behavioral model of MAIN & PANEL TX/RX meters. */
#include "tx_meters.h"

#include <string.h>

/* ---------------- MAIN 01-10 ---------------- */

static void mm_call(struct main_meter_result *out, uint8_t id)
{
    if (out->call_count < MM_MAX_CALLS) {
        out->calls[out->call_count++] = id;
    }
}

static void mm_select_case(const struct main_meter_input *in,
                           struct main_meter_result *out, uint8_t sel,
                           uint8_t *r0l, uint8_t *r1l)
{
    switch (sel) {
    case 0: /* PO */
        *r0l = in->tx_meter_po_bar;
        *r1l = in->tx_meter_po_cat;
        break;
    case 1: /* ALC */
        *r0l = in->tx_meter_alc;
        mm_call(out, MM_CALL_ALC_SCALED);
        *r1l = in->alc_scaled_ret;
        break;
    case 2: /* SWR */
        *r0l = in->tx_meter_swr_bar;
        *r1l = in->tx_meter_swr_cat;
        break;
    case 3: /* COMP */
        mm_call(out, MM_CALL_CALC_COMP);
        *r0l = in->comp_bar_ret;
        mm_call(out, MM_CALL_COMP_DISPLAY);
        *r1l = in->comp_cat_ret;
        break;
    case 4: /* ID */
        *r0l = in->tx_meter_id;
        mm_call(out, MM_CALL_ID_SCALED);
        *r1l = in->id_scaled_ret;
        break;
    case 5: /* VDD */
        *r0l = in->vdd_decivolts;
        *r1l = in->vdd_meter_scaled;
        break;
    default: /* out-of-range index returns r0l = sel untouched */
        *r0l = sel;
        *r1l = 0u;
        break;
    }
}

static void mm_select_tx_display(const struct main_meter_input *in,
                                 struct main_meter_result *out,
                                 uint8_t *r0l, uint8_t *r1l)
{
    if ((in->atas_active_and_tx & 0x20u) || (in->wait_tuner_flags & 0x80u)) {
        mm_select_case(in, out, 2u, r0l, r1l);
        return;
    }
    mm_select_case(in, out, (uint8_t)(in->tx_meter_select & 0x0Fu), r0l, r1l);
}

static void mm_select_align_display(const struct main_meter_input *in,
                                    struct main_meter_result *out,
                                    uint8_t *r0l, uint8_t *r1l)
{
    uint8_t sel = in->align_meter_select;
    if (in->wait_display_flags & 0x80u) {
        mm_call(out, MM_CALL_UPDATE_SWR);
    }
    if (sel == 0u) {
        if (in->wait_display_flags & 0x80u) {
            *r0l = in->tx_meter_po_bar;
            *r1l = in->tx_meter_po_cat;
        } else {
            mm_call(out, MM_CALL_UPDATE_RX_SMTR);
            *r0l = in->rx_smeter_ret;
            *r1l = 0u;
        }
        return;
    }
    mm_select_case(in, out, sel, r0l, r1l);
}

void main_meter_step(const struct main_meter_input *in,
                     struct main_meter_result *out)
{
    uint8_t r0l = 0u, r1l = 0u;

    memset(out, 0, sizeof(*out));
    out->panel_meter_value = in->panel_meter_value;
    out->swr_display_flags = in->swr_display_flags;
    out->saved_regs_ok = 1u;

    switch (in->op) {
    case MM_OP_UPDATE_TASK:
        if ((in->dial_motion_flags & 0x01u) == 0u) {
            break;
        }
        mm_call(out, MM_CALL_UPDATE_VDD);
        mm_call(out, MM_CALL_UPDATE_ID);
        if (in->io_phdr & 0x04u) {
            mm_call(out, MM_CALL_UPDATE_ALC);
        }
        out->swr_display_flags &= (uint8_t)~0x18u;
        if (in->radio_mode_flags & 0x80u) {
            mm_select_align_display(in, out, &r0l, &r1l);
            out->panel_meter_value = r0l;
            break;
        }
        if ((in->wait_display_flags & 0x80u) == 0u) {
            mm_call(out, MM_CALL_UPDATE_RX_SMTR);
            out->panel_meter_value = in->rx_smeter_ret;
            break;
        }
        if ((in->io_phdr & 0x04u) == 0u) {
            out->panel_meter_value = 0u;
            break;
        }
        mm_call(out, MM_CALL_TX_RX_STATE);
        if (in->tx_rx_state_nz != 0u || (in->io_phdr & 0x04u) == 0u) {
            out->panel_meter_value = 0u;
            break;
        }
        mm_call(out, MM_CALL_UPDATE_SWR);
        mm_select_tx_display(in, out, &r0l, &r1l);
        out->panel_meter_value = r0l;
        break;

    case MM_OP_SELECT_TX_DISPLAY:
        mm_select_tx_display(in, out, &r0l, &r1l);
        out->ret_r0l = r0l;
        out->ret_r1l = r1l;
        break;

    case MM_OP_SELECT_ALIGN_DISPLAY:
        mm_select_align_display(in, out, &r0l, &r1l);
        out->ret_r0l = r0l;
        out->ret_r1l = r1l;
        break;

    default:
        break;
    }
}

/* ---------------- PANEL 01-01 ---------------- */

uint16_t panel_meter_synth_scale_word(uint8_t scale_idx, uint8_t col)
{
    uint8_t lo = (uint8_t)(((uint16_t)(scale_idx + 1u) * 0x13u + col) & 0x0Fu);
    uint8_t hi = (uint8_t)(((uint16_t)(scale_idx + 1u) * 0x29u + col * 3u) & 0x0Fu);
    return (uint16_t)(((uint16_t)hi << 8) | lo);
}

uint8_t panel_meter_scale_cols(uint8_t raw_val)
{
    uint16_t prod = (uint16_t)((uint16_t)raw_val * 98u);
    uint8_t cols = (uint8_t)(prod >> 8);
    if ((prod & 0xFFu) >= 0x80u) {
        cols++;
    }
    return cols;
}

static void pm_call(struct panel_meter_result *out, uint8_t id)
{
    if (out->call_count < PM_MAX_CALLS) {
        out->calls[out->call_count++] = id;
    }
}

static uint8_t decode_peak_dur(uint8_t mode)
{
    uint8_t d = (uint8_t)((mode >> 6) & 0x03u);
    return (d == 3u) ? 4u : d;
}

static void pm_peak_timer_reload(struct panel_meter_result *out)
{
    out->meter_peak_subtimer = 50u;
    out->meter_peak_timer = out->meter_peak_duration_cfg;
}

static void pm_peak_reset(struct panel_meter_result *out)
{
    out->meter_peak_value = 0u;
    out->meter_peak_subtimer = 0u;
    out->meter_peak_timer = 0u;
}

static int pm_peak_hold_update(const struct panel_meter_input *in,
                               struct panel_meter_result *out)
{
    uint8_t tx_bit = (uint8_t)((in->op_meter_mode >> 4) & 1u);
    uint8_t scale = (uint8_t)(in->op_meter_mode & 7u);
    uint8_t dur = decode_peak_dur(in->op_meter_mode);

    if ((out->display_state & 0x40u) == 0u) {
        out->display_state |= 0x40u;
        out->meter_and_bcd_flags =
            (uint8_t)((out->meter_and_bcd_flags & ~0x02u) | (tx_bit << 1));
        out->meter_peak_duration_cfg = dur;
        out->meter_tx_scale_cached = scale;
        return 0;
    }

    if (tx_bit != ((out->meter_and_bcd_flags >> 1) & 1u) ||
        out->meter_tx_scale_cached != scale) {
        out->meter_tx_scale_cached = scale;
        out->meter_and_bcd_flags =
            (uint8_t)((out->meter_and_bcd_flags & ~0x02u) | (tx_bit << 1));
        pm_peak_reset(out);
        return 0;
    }

    if (out->meter_peak_duration_cfg == dur) {
        if (dur == 0u) {
            return 0;
        }
        if (in->op_meter_value > out->meter_peak_value) {
            out->meter_peak_value = in->op_meter_value;
            pm_peak_timer_reload(out);
        }
        return 1;
    }

    if (dur == 0u) {
        out->meter_peak_duration_cfg = 0u;
        pm_peak_reset(out);
        return 0;
    }

    {
        int was_on = (out->meter_peak_duration_cfg != 0u);
        out->meter_peak_duration_cfg = dur;
        if (!was_on || in->op_meter_value > out->meter_peak_value) {
            out->meter_peak_value = in->op_meter_value;
            pm_peak_timer_reload(out);
        }
        return 1;
    }
}

static void pm_draw_bar_and_peak(const struct panel_meter_input *in,
                                 struct panel_meter_result *out,
                                 uint8_t target_cols)
{
    uint8_t draw_cols = target_cols;
    uint8_t i;

    if (out->meter_current_cols != target_cols) {
        if (out->meter_current_cols < target_cols) {
            out->meter_current_cols = target_cols;
            out->meter_decay_timer = 0u;
        } else {
            out->meter_current_cols--;
            draw_cols = out->meter_current_cols;
            out->meter_decay_timer = 2u;
        }
    }

    if (draw_cols == 0u) {
        if ((in->op_meter_mode & 7u) == 2u) {
            draw_cols = 1u; /* SWR meter minimum 1-column indicator */
        }
    } else if (draw_cols > PM_BAR_COLS) {
        draw_cols = PM_BAR_COLS;
    }

    for (i = 0; i < draw_cols; ++i) {
        out->fb_page3[PM_BAR_OFFSET + i] |= 0x7Cu;
    }

    if ((out->meter_and_bcd_flags & 0x04u) == 0u &&
        pm_peak_hold_update(in, out)) {
        uint8_t pk = panel_meter_scale_cols(out->meter_peak_value);
        if (pk != 0u) {
            if (pk > PM_BAR_COLS) {
                pk = PM_BAR_COLS;
            }
            pk--;
            out->fb_page3[PM_BAR_OFFSET + pk] |= 0x7Cu;
            if (pk != 0u) {
                out->fb_page3[PM_BAR_OFFSET + pk - 1u] |= 0x7Cu;
            }
        }
    }
}

void panel_meter_step(const struct panel_meter_input *in,
                      struct panel_meter_result *out)
{
    uint8_t i;

    memset(out, 0, sizeof(*out));
    memset(out->fb_page2, in->fb_seed_byte, sizeof(out->fb_page2));
    memset(out->fb_page3, in->fb_seed_byte, sizeof(out->fb_page3));
    out->display_state = in->display_state;
    out->meter_and_bcd_flags = in->meter_and_bcd_flags;
    out->meter_tx_scale_cached = in->meter_tx_scale_cached;
    out->meter_peak_value = in->meter_peak_value;
    out->meter_peak_subtimer = in->meter_peak_subtimer;
    out->meter_peak_timer = in->meter_peak_timer;
    out->meter_peak_duration_cfg = in->meter_peak_duration_cfg;
    out->meter_target_cols = in->meter_target_cols;
    out->meter_current_cols = in->meter_current_cols;
    out->meter_decay_timer = in->meter_decay_timer;
    out->saved_regs_ok = 1u;

    switch (in->op) {
    case PM_OP_DRAW_METER_AND_SCALE: {
        uint8_t scale_idx = 0u;
        uint8_t tx_bit = (uint8_t)((in->op_meter_mode >> 4) & 1u);
        uint8_t scale = (uint8_t)(in->op_meter_mode & 7u);

        out->render_bit_offset = 4u;
        if (tx_bit != 0u && (uint8_t)(scale + 1u) < 6u) {
            scale_idx = (uint8_t)(scale + 1u);
        }
        for (i = 0; i < PM_SCALE_COLS; ++i) {
            uint16_t w = (uint16_t)(panel_meter_synth_scale_word(scale_idx, i) << 4);
            out->fb_page2[i] |= (uint8_t)(w & 0xFFu);
            out->fb_page3[i] = (uint8_t)(w >> 8);
        }
        out->badge_idx = scale;
        pm_call(out, PM_CALL_LOAD_SPRITE);
        pm_call(out, PM_CALL_BLIT_SPRITE_7PX);

        if (tx_bit != ((out->meter_and_bcd_flags >> 1) & 1u) ||
            out->meter_tx_scale_cached != scale) {
            out->meter_current_cols = 0u;
        }
        out->meter_target_cols = panel_meter_scale_cols(in->op_meter_value);
        pm_draw_bar_and_peak(in, out, out->meter_target_cols);
        break;
    }

    case PM_OP_TICK_DECAY:
        if ((in->panel_boot_flags & 0x02u) &&
            out->meter_current_cols != out->meter_target_cols &&
            (in->scheduler_tick_flags & 0x10u)) {
            out->meter_decay_timer--;
            if (out->meter_decay_timer == 0u) {
                for (i = 0; i < PM_BAR_COLS; ++i) {
                    out->fb_page3[PM_BAR_OFFSET + i] &= 0x83u;
                }
                pm_draw_bar_and_peak(in, out, out->meter_target_cols);
                pm_call(out, PM_CALL_DRAW_OVERLAYS);
                pm_call(out, PM_CALL_LCD_FLUSH);
            }
        }
        break;

    case PM_OP_TICK_PEAK_HOLD:
        if ((out->display_state & 0x40u) && out->meter_peak_timer != 0u) {
            out->meter_peak_subtimer--;
            if (out->meter_peak_subtimer == 0u) {
                out->meter_peak_subtimer = 50u;
                out->meter_peak_timer--;
                if (out->meter_peak_timer == 0u) {
                    out->meter_peak_value = 0u;
                    for (i = 0; i < PM_BAR_COLS; ++i) {
                        out->fb_page3[PM_BAR_OFFSET + i] &= 0x83u;
                    }
                    out->meter_and_bcd_flags |= 0x04u;
                    pm_draw_bar_and_peak(in, out, out->meter_current_cols);
                    out->meter_and_bcd_flags &= (uint8_t)~0x04u;
                    pm_call(out, PM_CALL_DRAW_OVERLAYS);
                    pm_call(out, PM_CALL_LCD_FLUSH);
                }
            }
        }
        break;

    case PM_OP_STATE_RESET:
        out->meter_current_cols = 0u;
        pm_peak_reset(out);
        break;

    case PM_OP_PEAK_RESET:
        pm_peak_reset(out);
        break;

    default:
        break;
    }
}
