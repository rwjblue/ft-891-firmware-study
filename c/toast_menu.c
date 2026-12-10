/* Original C99 behavioral model of MAIN 01-10 toast overlay & menu edit/save. */
#include "toast_menu.h"

#include <string.h>

static void rec_call(struct toast_menu_result *out, uint8_t id)
{
    if (out->call_count < TM_MAX_CALLS) {
        out->calls[out->call_count++] = id;
    }
}

static void rec_memcpy(struct toast_menu_result *out, uint32_t src_addr,
                       uint8_t dst_off, uint8_t len)
{
    uint8_t i;
    if (out->memcpy_count < TM_MAX_MEMCPY) {
        struct toast_memcpy_rec *m = &out->memcpys[out->memcpy_count++];
        m->src_addr = src_addr;
        m->dst_off = dst_off;
        m->len = len;
    }
    for (i = 0; i < len && (uint16_t)dst_off + i < TM_TOAST_LEN; ++i) {
        out->toast_buf[dst_off + i] = (uint8_t)(0xE0u | (len & 0x1Fu));
    }
}

static void copy_banner(struct toast_menu_result *out, uint8_t entry)
{
    rec_memcpy(out, TM_ROM_BANNER_LABELS + (uint32_t)entry * 14u, 0u, 14u);
}

static void write_off(struct toast_menu_result *out)
{
    out->toast_buf[0x19] = 'O';
    out->toast_buf[0x1A] = 'F';
    out->toast_buf[0x1B] = 'F';
    out->status_overlay_flags |= 1u;
}

static void write_on_off(struct toast_menu_result *out, int is_on)
{
    if (!is_on) {
        write_off(out);
    } else {
        out->toast_buf[0x1A] = 'O';
        out->toast_buf[0x1B] = 'N';
        out->status_overlay_flags |= 1u;
    }
}

/* Replicates stock bin8_to_bcd + panel_toast_format_uint8_3d (0x023fec). */
static void format_uint8_3d(struct toast_menu_result *out, uint8_t val)
{
    uint8_t h = (uint8_t)(val / 100u);
    uint8_t t = (uint8_t)((val / 10u) % 10u);
    uint8_t o = (uint8_t)(val % 10u);

    if (h != 0u) {
        out->toast_buf[0x19] = (uint8_t)('0' + h);
        out->toast_buf[0x1A] = (uint8_t)('0' + t);
    } else if (t != 0u) {
        out->toast_buf[0x1A] = (uint8_t)('0' + t);
    }
    out->toast_buf[0x1B] = (uint8_t)('0' + o);
    out->status_overlay_flags |= 1u;
}

/* Replicates stock bin8_to_bcd 2-digit formatting (DNR & CW speed). */
static void format_uint8_2d(struct toast_menu_result *out, uint8_t val,
                            uint8_t tens_off, uint8_t ones_off)
{
    uint8_t t = (uint8_t)((val / 10u) % 10u);
    uint8_t o = (uint8_t)(val % 10u);
    if (t != 0u) {
        out->toast_buf[tens_off] = (uint8_t)('0' + t);
    }
    out->toast_buf[ones_off] = (uint8_t)('0' + o);
}

/* Replicates stock 0x02381e shared 4-digit + prefix + "Hz" formatter. */
static void format_bcd16_hz(struct toast_menu_result *out, uint16_t mag,
                            uint8_t prefix_ch)
{
    uint8_t d3 = (uint8_t)((mag / 1000u) % 10u);
    uint8_t d2 = (uint8_t)((mag / 100u) % 10u);
    uint8_t d1 = (uint8_t)((mag / 10u) % 10u);
    uint8_t d0 = (uint8_t)(mag % 10u);

    if (d3 != 0u) {
        out->toast_buf[0x15] = prefix_ch;
        out->toast_buf[0x16] = (uint8_t)('0' + d3);
        out->toast_buf[0x17] = (uint8_t)('0' + d2);
        out->toast_buf[0x18] = (uint8_t)('0' + d1);
    } else if (d2 != 0u) {
        out->toast_buf[0x16] = prefix_ch;
        out->toast_buf[0x17] = (uint8_t)('0' + d2);
        out->toast_buf[0x18] = (uint8_t)('0' + d1);
    } else if (d1 != 0u) {
        out->toast_buf[0x17] = prefix_ch;
        out->toast_buf[0x18] = (uint8_t)('0' + d1);
    } else {
        out->toast_buf[0x18] = prefix_ch;
    }
    out->toast_buf[0x19] = (uint8_t)('0' + d0);
    out->toast_buf[0x1A] = 'H';
    out->toast_buf[0x1B] = 'z';
    out->status_overlay_flags |= 1u;
}

/* Replicates stock 0x0237ee signed 16-bit Hz formatter (SHIFT & APF). */
static void format_signed_hz(struct toast_menu_result *out, int16_t val)
{
    if (val == 0) {
        out->toast_buf[0x19] = '0';
        out->toast_buf[0x1A] = 'H';
        out->toast_buf[0x1B] = 'z';
        out->status_overlay_flags |= 1u;
    } else if (val < 0) {
        uint16_t mag = (uint16_t)(0u - (uint16_t)val);
        format_bcd16_hz(out, mag, '-');
    } else {
        format_bcd16_hz(out, (uint16_t)val, '+');
    }
}

/* Replicates stock 0x023880 unsigned 16-bit Hz formatter with 10k digit (NAR & WDH). */
static void format_width_hz(struct toast_menu_result *out, uint16_t val)
{
    uint8_t d4 = (uint8_t)((val / 10000u) % 10u);
    uint8_t prefix = (d4 != 0u) ? (uint8_t)('0' + d4) : ' ';
    format_bcd16_hz(out, val, prefix);
}

static uint8_t get_focused_func_id(const struct toast_menu_input *in)
{
    if (in->cw_edit_and_list_flags & 0x02u) {
        return in->softkey_temp_func_id;
    }
    if (in->panel_popup_screen_flags & 0x80u) {
        return in->softkey_focused_func_id;
    }
    switch (in->softkey_and_scope_flags & 0x03u) {
    case 0:
        return in->soft_key_a;
    case 1:
        return in->soft_key_b;
    case 2:
        return in->soft_key_c;
    default:
        return 0x2Bu;
    }
}

static void build_toast_overlay(const struct toast_menu_input *in,
                                struct toast_menu_result *out)
{
    uint8_t func_id;
    uint8_t mode;

    if (in->softkey_focus_timer == 0u) {
        return;
    }

    memset(out->toast_buf, ' ', TM_TOAST_LEN);
    func_id = get_focused_func_id(in);
    if (func_id > 0x2Cu) {
        return;
    }

    switch (func_id) {
    case 0x01: /* VOX */
        copy_banner(out, 0x01u);
        write_on_off(out, (in->flag_byte & 0x80u) != 0u);
        break;

    case 0x02: /* PROC */
        copy_banner(out, 0x02u);
        if (in->flag_byte & 0x04u) {
            format_uint8_3d(out, in->aux_u8);
        } else {
            write_off(out);
        }
        break;

    case 0x03: /* MONI */
        copy_banner(out, 0x03u);
        rec_call(out, TM_CALL_VFO_LOAD_TX);
        rec_call(out, TM_CALL_GET_OP_MODE);
        mode = (uint8_t)(in->op_mode_id & 0x0Fu);
        if (mode > 10u) {
            return;
        }
        if ((in->flag_byte & 0x01u) == 0u) {
            write_off(out);
        } else {
            rec_call(out, TM_CALL_MONI_LEVEL_GET);
            format_uint8_3d(out, in->moni_level);
        }
        rec_call(out, TM_CALL_VFO_LOAD_ACTIVE);
        break;

    case 0x05: /* IPO/AMP */
        copy_banner(out, 0x05u);
        if ((in->flag_byte & 0x02u) == 0u) {
            out->toast_buf[0x19] = 'I';
            out->toast_buf[0x1A] = 'P';
            out->toast_buf[0x1B] = 'O';
        } else {
            out->toast_buf[0x19] = 'A';
            out->toast_buf[0x1A] = 'M';
            out->toast_buf[0x1B] = 'P';
        }
        out->status_overlay_flags |= 1u;
        break;

    case 0x06: /* ATT */
        copy_banner(out, 0x06u);
        write_on_off(out, (in->flag_byte & 0x01u) != 0u);
        break;

    case 0x07: /* NAR */
        copy_banner(out, 0x07u);
        rec_call(out, TM_CALL_GET_OP_MODE);
        rec_call(out, TM_CALL_GET_EFF_RX_MODE);
        mode = in->eff_rx_mode_id;
        if (mode > 10u) {
            return;
        }
        {
            uint8_t mask;
            switch (mode) {
            case 0:
                mask = 0x80u;
                break;
            case 1:
                mask = 0x40u;
                break;
            case 4:
                mask = 0x02u;
                break;
            case 5:
            case 10:
                mask = 0x10u;
                break;
            case 6:
            case 7:
                mask = 0x08u;
                break;
            case 8:
            case 9:
                mask = 0x04u;
                break;
            default: /* 2, 3 */
                mask = 0x20u;
                break;
            }
            out->toast_buf[0x13] = (in->flag_byte & mask) ? 'N' : 'W';
        }
        rec_call(out, TM_CALL_WIDTH_DISPLAY_LOOKUP);
        format_width_hz(out, in->width_hz);
        break;

    case 0x08: /* NB */
        copy_banner(out, 0x08u);
        if (in->flag_byte & 0x02u) {
            format_uint8_3d(out, (uint8_t)(in->aux_u8 & 0x0Fu));
        } else {
            write_off(out);
        }
        break;

    case 0x09: /* SHIFT */
        copy_banner(out, 0x09u);
        rec_call(out, TM_CALL_GET_OP_MODE);
        mode = in->op_mode_id;
        if (mode > 10u) {
            return;
        }
        if (mode == 4u || mode == 5u || mode == 10u) {
            return;
        }
        format_signed_hz(out, in->shift_hz);
        break;

    case 0x0A: /* WDH */
        copy_banner(out, 0x0Au);
        rec_call(out, TM_CALL_WIDTH_DISPLAY_LOOKUP);
        format_width_hz(out, in->width_hz);
        break;

    case 0x0B: /* NOTCH */
        copy_banner(out, 0x0Bu);
        rec_call(out, TM_CALL_GET_OP_MODE);
        mode = in->op_mode_id;
        if (mode > 10u) {
            return;
        }
        if (mode == 5u || mode == 10u || (in->flag_byte & 0x80u) == 0u) {
            write_off(out);
        } else {
            format_bcd16_hz(out, (uint16_t)(in->freq_10hz * 10u), ' ');
        }
        break;

    case 0x0C: /* MTR */
        copy_banner(out, 0x0Cu);
        rec_memcpy(out, TM_ROM_METER_LABELS + (uint32_t)(in->aux_u8 & 0x0Fu) * 4u,
                   0x18u, 4u);
        out->status_overlay_flags |= 1u;
        break;

    case 0x0E: /* AGC */
        copy_banner(out, 0x0Eu);
        rec_call(out, TM_CALL_AGC_GET_STATE);
        if (in->agc_state & 0x40u) {
            uint8_t idx = (uint8_t)((in->agc_state & 0x30u) >> 4);
            rec_memcpy(out, TM_ROM_AGC_LABELS + (uint32_t)idx * 4u, 0x18u, 4u);
            out->status_overlay_flags |= 1u;
        } else {
            write_off(out);
        }
        break;

    case 0x0F: /* DNR */
        copy_banner(out, 0x0Fu);
        if (in->flag_byte & 0x10u) {
            format_uint8_2d(out, (uint8_t)(in->flag_byte & 0x0Fu), 0x1Au, 0x1Bu);
            out->status_overlay_flags |= 1u;
        } else {
            write_off(out);
        }
        break;

    case 0x10: /* DNF */
        copy_banner(out, 0x10u);
        rec_call(out, TM_CALL_GET_OP_MODE);
        mode = in->op_mode_id;
        if (mode > 10u || mode == 5u || mode == 10u) {
            return;
        }
        write_on_off(out, (in->flag_byte & 0x80u) != 0u);
        break;

    case 0x11: /* CONTOUR */
        copy_banner(out, 0x11u);
        rec_call(out, TM_CALL_GET_OP_MODE);
        mode = in->op_mode_id;
        if (mode > 11u) {
            return;
        }
        if (in->flag_byte & 0x40u) {
            format_bcd16_hz(out, (uint16_t)(in->freq_10hz * 10u), ' ');
        } else {
            write_off(out);
        }
        break;

    case 0x14: /* MIC-EQ */
        copy_banner(out, 0x14u);
        write_on_off(out, (in->flag_byte & 0x01u) != 0u);
        break;

    case 0x1E: /* CW SPEED */
        copy_banner(out, 0x1Eu);
        format_uint8_2d(out, in->aux_u8, 0x17u, 0x18u);
        out->toast_buf[0x19] = 'w';
        out->toast_buf[0x1A] = 'p';
        out->toast_buf[0x1B] = 'm';
        out->status_overlay_flags |= 1u;
        break;

    case 0x20: /* APF */
        copy_banner(out, 0x20u);
        if (in->flag_byte & 0x20u) {
            int16_t hz = (int16_t)((int8_t)in->aux_u8 * 10);
            format_signed_hz(out, hz);
        } else {
            write_off(out);
        }
        break;

    case 0x21: /* CW PITCH */
        copy_banner(out, 0x21u);
        format_bcd16_hz(out, (uint16_t)((uint16_t)in->aux_u8 * 10u + 300u), ' ');
        break;

    case 0x22: /* KEYER */
        copy_banner(out, 0x22u);
        write_on_off(out, (in->flag_byte & 0x40u) != 0u);
        break;

    case 0x24: /* TONE/DCS mode */
        copy_banner(out, 0x24u);
        {
            uint8_t idx = 0u;
            if (in->flag_byte & 0x40u) {
                idx = (uint8_t)(((in->flag_byte & 0x30u) >> 4) + 1u);
            }
            rec_memcpy(out, TM_ROM_TONE_DCS_LABELS + (uint32_t)idx * 14u, 0x0Eu, 14u);
        }
        out->status_overlay_flags |= 1u;
        break;

    case 0x25: /* CTCSS freq */
        copy_banner(out, 0x25u);
        rec_memcpy(out, TM_ROM_CTCSS_LABELS + (uint32_t)in->aux_u8 * 7u, 0x15u, 7u);
        out->status_overlay_flags |= 1u;
        break;

    case 0x26: /* DCS code */
        copy_banner(out, 0x26u);
        rec_memcpy(out, TM_ROM_DCS_LABELS + (uint32_t)in->aux_u8 * 3u, 0x19u, 3u);
        out->status_overlay_flags |= 1u;
        break;

    case 0x27: /* RPT SHIFT */
        copy_banner(out, 0x27u);
        rec_call(out, TM_CALL_VFO_LOAD_TX);
        {
            uint8_t idx = (uint8_t)((in->flag_byte & 0x0Cu) >> 2);
            rec_call(out, TM_CALL_VFO_LOAD_ACTIVE);
            rec_memcpy(out, TM_ROM_RPT_LABELS + (uint32_t)idx * 4u, 0x18u, 4u);
        }
        out->status_overlay_flags |= 1u;
        break;

    case 0x28: /* REV */
        copy_banner(out, 0x28u);
        write_on_off(out, (in->flag_byte & 0x08u) != 0u);
        break;

    case 0x2C: /* SCOPE SPAN */
        copy_banner(out, 0x2Cu);
        rec_memcpy(out, TM_ROM_SCOPE_LABELS + (uint32_t)(in->aux_u8 & 0x0Fu) * 8u,
                   0x14u, 8u);
        out->status_overlay_flags |= 1u;
        break;

    default:
        break;
    }
}

void toast_menu_step(const struct toast_menu_input *in,
                     struct toast_menu_result *out)
{
    memset(out, 0, sizeof(*out));
    memset(out->toast_buf, 0xAA, sizeof(out->toast_buf));
    out->status_overlay_flags = in->status_overlay_flags;
    out->saved_regs_ok = 1u;

    switch (in->op) {
    case TM_OP_MENU_SAVE_IF_DIRTY:
        if (in->radio_mode_flags & 0x02u) {
            rec_call(out, TM_CALL_FRAM_SAVE_156);
            rec_call(out, TM_CALL_FRAM_SAVE_MENU);
            rec_call(out, TM_CALL_SCHED_RESET_TICKS);
            rec_call(out, TM_CALL_VFO_MARK_REFRESH);
        }
        break;

    case TM_OP_MENU_EDIT_STEP:
        if ((in->band_step_flags & 0x04u) == 0u) {
            rec_call(out, TM_CALL_MENU_ITEM_INC);
        } else {
            rec_call(out, TM_CALL_MENU_ITEM_DEC);
        }
        break;

    case TM_OP_SOFTKEY_GET_FOCUSED:
        out->ret_r0l = get_focused_func_id(in);
        break;

    case TM_OP_BUILD_TOAST_VIA_PAYLOAD_TAIL:
        build_toast_overlay(in, out);
        rec_call(out, TM_CALL_STATUS_OVERLAY_BUILDER);
        rec_call(out, TM_CALL_OPERATING_TAIL_AUX);
        /* 0x1c + 0x0a + 0x06 + 0x04 + 0x0a = 0x3a (58 bytes). */
        out->er2_delta = 58u;
        break;

    default:
        break;
    }
}
