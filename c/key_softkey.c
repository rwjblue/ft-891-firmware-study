/* Original C99 behavioral model of MAIN 01-10 downstream key/soft-key/CLAR dispatch. */
#include "key_softkey.h"

#include <string.h>

/* 0x0056ca function_grid_page_table: (base_func_id, count_minus_1) per page 0..5. */
static const uint8_t GRID_PAGE_BASE[6] = {0u, 12u, 30u, 36u, 22u, 41u};
static const uint8_t GRID_PAGE_SPAN[6] = {11u, 9u, 5u, 4u, 7u, 1u};

static void rec_call(struct key_softkey_result *out, uint8_t id)
{
    if (out->call_count < KS_MAX_CALLS) {
        out->calls[out->call_count++] = id;
    }
}

static void rec_call_arg(struct key_softkey_result *out, uint8_t id, uint8_t arg)
{
    out->last_arg_r0l = arg;
    rec_call(out, id);
}

static uint8_t grid_cursor_func(const struct key_softkey_input *in)
{
    if (in->func_grid_page_index > 5u) {
        return in->func_grid_page_index;
    }
    return (uint8_t)(in->page_cursors[in->func_grid_page_index]
                     + GRID_PAGE_BASE[in->func_grid_page_index]);
}

static void grid_page_bounds(const struct key_softkey_input *in,
                             uint8_t *out_r0l, uint8_t *out_r0h)
{
    uint8_t page = in->func_grid_page_index;
    uint8_t base = GRID_PAGE_BASE[page];
    uint8_t span = GRID_PAGE_SPAN[page];
    *out_r0h = (uint8_t)(base + span);
    *out_r0l = (uint8_t)(base + in->page_cursors[page]);
}

static void handle_abc_press(const struct key_softkey_input *in,
                             struct key_softkey_result *out, uint8_t key)
{
    if (in->cw_edit_and_list_flags & 0x80u) {
        rec_call(out, (key == 2u) ? KS_CALL_CW_EDIT_A
                    : (key == 3u) ? KS_CALL_CW_EDIT_B
                                  : KS_CALL_CW_EDIT_C);
        return;
    }
    rec_call(out, KS_CALL_POPUP_CHK_ABC);
    if (in->stub_cond_flags & KS_COND_POPUP_ABC_C) {
        rec_call(out, KS_CALL_BEEP_CLICK);
        out->key_event_flags |= 1u;
        return;
    }
    if (in->panel_special_mode_flags & 0x80u) {
        out->key_event_flags |= 1u;
        return;
    }
    if (in->panel_list_screen_flags & 0x10u) {
        rec_call(out, (key == 2u) ? KS_CALL_QMB_A
                    : (key == 3u) ? KS_CALL_QMB_B
                                  : KS_CALL_QMB_C);
        return;
    }
    if (in->panel_popup_screen_flags & 0x80u) {
        rec_call(out, KS_CALL_BEEP_CLICK);
        return;
    }
    if (in->flags_2026 & 0x80u) {
        rec_call(out, KS_CALL_SCAN_STOP);
        out->key_event_flags |= 1u;
        return;
    }
    /* Stock [B] and [C] guard radio_mode_flags bit 3 (menu); [A] does not. */
    if (key != 2u && (in->radio_mode_flags & 0x08u)) {
        out->key_event_flags |= 1u;
        return;
    }
    if (in->tuner_active_flags & 0x02u) {
        rec_call(out, (key == 2u) ? KS_CALL_SCOPE_A_PRESS
                    : (key == 3u) ? KS_CALL_SCOPE_B_PRESS
                                  : KS_CALL_SCOPE_C_PRESS);
        return;
    }
    if (in->panel_list_screen_flags & 0x80u) {
        rec_call(out, (key == 2u) ? KS_CALL_LIST_A
                    : (key == 3u) ? KS_CALL_LIST_B
                                  : KS_CALL_LIST_C);
        return;
    }
    if (in->flags_201a & 0x40u) {
        if (key == 2u) {
            rec_call(out, KS_CALL_AUX1A_A);
        } else if (key == 5u) {
            rec_call(out, KS_CALL_AUX1A_C);
        }
        /* key == 3 jumps directly to 0x00d012 (no-op rts). */
        return;
    }

    if (key == 2u) {
        out->softkey_pressed_slot = 0u;
        out->active_function_id = out->soft_key_a;
    } else if (key == 3u) {
        out->softkey_pressed_slot = 1u;
        out->active_function_id = out->soft_key_b;
    } else {
        out->softkey_pressed_slot = 2u;
        out->active_function_id = out->soft_key_c;
    }
    rec_call_arg(out, KS_CALL_FUNC_PRESS, out->active_function_id);
}

static void handle_clar_press(const struct key_softkey_input *in,
                              struct key_softkey_result *out)
{
    if (in->panel_special_mode_flags & 0x80u) {
        out->key_event_flags |= 1u;
        return;
    }
    rec_call(out, KS_CALL_POPUP_AUX_CLOSE);
    rec_call(out, KS_CALL_TOAST_CLEAR);
    if (in->radio_mode_flags & 0x08u) {
        if (in->radio_mode_flags & 0x04u) {
            rec_call(out, KS_CALL_MENU_CLAR_CANCEL);
            rec_call(out, KS_CALL_BEEP_CLICK);
        }
        out->key_event_flags |= 1u;
        return;
    }
    rec_call(out, KS_CALL_POPUP_CHK_A);
    if (in->stub_cond_flags & KS_COND_POPUP_A_C) {
        rec_call(out, KS_CALL_TOAST_CLEAR);
        rec_call(out, KS_CALL_POPUP_AUX_CLOSE);
        rec_call(out, KS_CALL_POPUP_MTR_CLOSE);
        rec_call(out, KS_CALL_BEEP_CLICK);
        out->key_event_flags |= 1u;
        return;
    }
    rec_call(out, KS_CALL_POPUP_CHK_B);
    if (in->stub_cond_flags & KS_COND_POPUP_B_C) {
        rec_call(out, KS_CALL_TOAST_CLEAR);
        rec_call(out, KS_CALL_POPUP_AUX_CLOSE);
        rec_call(out, KS_CALL_POPUP_MTR_CLOSE);
        rec_call(out, KS_CALL_BEEP_CLICK);
        out->key_event_flags |= 1u;
        return;
    }
    if (in->radio_mode_flags & 0x80u) {
        rec_call(out, KS_CALL_ALIGN_CLAR);
        if (in->stub_cond_flags & KS_COND_ALIGN_CLAR_C) {
            rec_call(out, KS_CALL_BEEP_CLICK);
        }
        out->key_event_flags |= 1u;
        return;
    }
    rec_call(out, KS_CALL_TX_ACTIVE_CHK);
    if (in->stub_cond_flags & KS_COND_TX_BUSY_NZ) {
        out->key_event_flags |= 1u;
        return;
    }
    if ((in->flags_2054 & 0x20u) || (in->tuner_active_flags & 0x02u) ||
        (in->cw_edit_and_list_flags & 0x80u) || (in->panel_list_screen_flags & 0x80u)) {
        out->key_event_flags |= 1u;
        return;
    }
    rec_call(out, KS_CALL_UI_IDLE_TICK);
    if (in->flags_2026 & 0x80u) {
        rec_call(out, KS_CALL_SCAN_STOP);
        out->key_event_flags |= 1u;
        return;
    }
    rec_call(out, KS_CALL_VFO_LOAD_A);
    if ((out->vfo_memory_mode_flags & 0x02u) != 0u) {
        /* Plain VFO-A: fall through directly to clarifier toggle. */
    } else if ((out->vfo_memory_mode_flags & 0x04u) != 0u) {
        out->vfo_memory_mode_flags |= 0x02u;
        rec_call(out, KS_CALL_FRAM_SAVE_152);
    } else if ((out->vfo_memory_mode_flags & 0x38u) != 0u) {
        /* Bits 3, 4, or 5: fall through directly to clarifier toggle. */
    } else if ((out->vfo_memory_mode_flags & 0x40u) != 0u) {
        rec_call(out, KS_CALL_MEM_HAS_CH);
        if ((in->stub_cond_flags & KS_COND_MEM_HAS_CH_NZ) == 0u) {
            rec_call(out, KS_CALL_BEEP_ERROR);
            out->key_event_flags |= 1u;
            return;
        }
        rec_call(out, KS_CALL_MEM_CLAR_CHK);
        if (in->stub_cond_flags & KS_COND_MEM_CLAR_C) {
            rec_call(out, KS_CALL_MEM_CLAR_PREP);
        }
        rec_call(out, KS_CALL_FRAM_SAVE_152);
    }

    out->clarifier_flags ^= 0x80u;
    rec_call(out, KS_CALL_VFO_SAVE_CLAR);
    rec_call(out, KS_CALL_VFO_STORE_WORK);
    rec_call(out, KS_CALL_VFO_MARK_DIRTY);
    out->softkey_pressed_slot = 3u;
    rec_call_arg(out, KS_CALL_SOFTKEY_FOCUS_CLAR, 0x2Bu);
    if ((out->clarifier_flags & 0x80u) == 0u) {
        rec_call(out, KS_CALL_SOFTKEY_CYCLE);
    }
    rec_call(out, KS_CALL_BEEP_CLICK);
}

static void handle_abc_short_release(const struct key_softkey_input *in,
                                     struct key_softkey_result *out, uint8_t key)
{
    if (key == 3u && (in->tuner_active_flags & 0x02u)) {
        rec_call(out, KS_CALL_SCOPE_B_REL);
        return;
    }
    if (key == 5u && (in->panel_list_screen_flags & 0x10u)) {
        rec_call(out, KS_CALL_QMB_C_REL);
        return;
    }
    if (out->panel_popup_screen_flags & 0x80u) {
        out->panel_popup_screen_flags &= (uint8_t)~0x80u;
        rec_call(out, KS_CALL_TOAST_CLEAR);
        rec_call(out, KS_CALL_POPUP_AUX_CLOSE);
        rec_call(out, KS_CALL_POPUP_MTR_CLOSE);
        return;
    }
    rec_call_arg(out, KS_CALL_FUNC_SHORT_REL, out->active_function_id);
}

static void handle_abc_long_hold(const struct key_softkey_input *in,
                                 struct key_softkey_result *out, uint8_t key)
{
    uint8_t func_id, dummy_h, slot;

    if (key == 5u && (in->panel_list_screen_flags & 0x10u)) {
        rec_call(out, KS_CALL_QMB_C_HOLD);
        return;
    }
    if ((out->panel_popup_screen_flags & 0x80u) == 0u) {
        if (key == 3u && (in->tuner_active_flags & 0x02u)) {
            rec_call(out, KS_CALL_SCOPE_B_HOLD);
            return;
        }
        rec_call_arg(out, KS_CALL_FUNC_LONG_HOLD, out->active_function_id);
        return;
    }

    grid_page_bounds(in, &func_id, &dummy_h);
    if (key == 2u) {
        out->soft_key_a = func_id;
        rec_call(out, KS_CALL_FRAM_SAVE_16E);
        slot = 0u;
    } else if (key == 3u) {
        out->soft_key_b = func_id;
        rec_call(out, KS_CALL_FRAM_SAVE_16E);
        slot = 1u;
    } else {
        out->soft_key_c = func_id;
        rec_call(out, KS_CALL_FRAM_SAVE_170);
        slot = 2u;
    }
    rec_call_arg(out, KS_CALL_FUNC_VALID_MODE, func_id);
    if (in->stub_cond_flags & KS_COND_FUNC_VALID_C) {
        rec_call_arg(out, KS_CALL_SOFTKEY_SEL_SLOT, slot);
        out->softkey_and_scope_flags |= 0x20u;
        rec_call(out, KS_CALL_FRAM_SAVE_16C);
    } else {
        rec_call(out, KS_CALL_SOFTKEY_CYCLE);
    }
    out->panel_popup_screen_flags &= (uint8_t)~0x80u;
    out->key_event_flags |= 1u;
    rec_call(out, KS_CALL_BEEP_CONFIRM);
}

void key_softkey_step(const struct key_softkey_input *in,
                      struct key_softkey_result *out)
{
    uint8_t k = in->active_key_code;

    memset(out, 0, sizeof(*out));
    out->key_event_flags = in->key_event_flags;
    out->panel_popup_screen_flags = in->panel_popup_screen_flags;
    out->clarifier_flags = in->clarifier_flags;
    out->active_function_id = in->active_function_id;
    out->softkey_pressed_slot = in->softkey_pressed_slot;
    out->vfo_memory_mode_flags = in->vfo_memory_mode_flags;
    out->softkey_and_scope_flags = in->softkey_and_scope_flags;
    out->soft_key_a = in->soft_key_a;
    out->soft_key_b = in->soft_key_b;
    out->soft_key_c = in->soft_key_c;
    out->saved_regs_ok = 1u;

    switch (in->op) {
    case KS_OP_GRID_CURSOR:
        out->ret_r0l = grid_cursor_func(in);
        break;

    case KS_OP_GRID_BOUNDS:
        grid_page_bounds(in, &out->ret_r0l, &out->ret_r0h);
        break;

    case KS_OP_KEY_PRESS:
        if (k == 2u || k == 3u || k == 5u) {
            handle_abc_press(in, out, k);
        } else if (k == 4u) {
            handle_clar_press(in, out);
        }
        break;

    case KS_OP_KEY_SHORT_RELEASE:
        if (k == 2u || k == 3u || k == 5u) {
            handle_abc_short_release(in, out, k);
        }
        /* key 4 (CLAR) and out-of-range keys are stock no-ops. */
        break;

    case KS_OP_KEY_LONG_HOLD:
        if (k == 2u || k == 3u || k == 5u) {
            handle_abc_long_hold(in, out, k);
        }
        break;

    case KS_OP_KEY_REPEAT_HOLD:
        if (k == 2u || k == 3u || k == 5u) {
            rec_call_arg(out, KS_CALL_FUNC_REPEAT, out->active_function_id);
        }
        break;

    case KS_OP_KEY_MULTI_PRESS:
        if (k == 2u || k == 3u || k == 5u) {
            rec_call_arg(out, KS_CALL_FUNC_MULTI, out->active_function_id);
        }
        break;

    case KS_OP_KEY_FINAL_RELEASE:
        if (k == 2u || k == 3u || k == 5u) {
            rec_call_arg(out, KS_CALL_FUNC_FINAL_REL, out->active_function_id);
        }
        break;

    default:
        break;
    }
}
