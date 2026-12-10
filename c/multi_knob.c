#include "multi_knob.h"

static void emit(unsigned char *events, size_t max_events, size_t *count,
                 unsigned char id)
{
    if (events != NULL && *count < max_events) {
        events[*count] = id;
    }
    (*count)++;
}

int multi_knob_is_adjustable_func(unsigned char func_id)
{
    if (func_id > 44u) {
        return 0;
    }
    return (MULTI_KNOB_ADJUSTABLE_MASK & (1ULL << func_id)) != 0;
}

static void knob_step_u8_wrap(struct multi_knob_state *s,
                              unsigned char *cursor,
                              unsigned char max_val)
{
    /* Verified against 0x00bf8c..0x00bfb0:
     * band_step_flags bit 2 == 0 -> increment with wrap (0..max_val)
     * band_step_flags bit 2 == 1 -> decrement with wrap (max_val..0) */
    if ((s->band_step_flags & 0x04u) == 0) {
        if (*cursor >= max_val) {
            *cursor = 0;
        } else {
            *cursor = (unsigned char)(*cursor + 1u);
        }
    } else {
        if (*cursor == 0) {
            *cursor = max_val;
        } else {
            *cursor = (unsigned char)(*cursor - 1u);
        }
    }
}

static void quick_dial_step(struct multi_knob_state *s,
                            unsigned char *events,
                            size_t max_events,
                            size_t *count)
{
    /* 0x00c054..0x00c082 */
    if ((s->wait_display_flags & 0x80u) != 0) {
        return;
    }
    emit(events, max_events, count, MK_EV_VFO_LOAD_A);
    if ((s->band_step_flags & 0x04u) == 0) {
        emit(events, max_events, count, MK_EV_KEY_UP_STEP);
    } else {
        emit(events, max_events, count, MK_EV_KEY_DOWN_STEP);
    }
    emit(events, max_events, count, MK_EV_VFO_STORE_WORKING);
    s->panel_refresh_req_flags |= 0x20u;
}

static void dispatch_func(struct multi_knob_state *s,
                          unsigned char func_id,
                          unsigned char *events,
                          size_t max_events,
                          size_t *count)
{
    /* 0x00c084..0x00c14f */
    if ((s->tuner_active_flags & 0x02u) != 0 && func_id != 0x2cu) {
        return;
    }
    if (multi_knob_is_adjustable_func(func_id)) {
        emit(events, max_events, count, (unsigned char)(MK_EV_ADJUST_BASE + func_id));
    }
}

static void run_adjust_dispatch(struct multi_knob_state *s,
                                unsigned char pred_flags,
                                unsigned char *events,
                                size_t max_events,
                                size_t *count)
{
    static const unsigned char meter_agc_lut[2] = { 12, 14 };
    static const unsigned char toast_feature_lut[8] = { 9, 10, 11, 15, 17, 17, 32, 0 };
    static const unsigned char flist_max[6] = { 11, 9, 5, 4, 7, 1 };
    static const unsigned char flist_fram_ev[6] = {
        MK_EV_FRAM_SAVE_172, MK_EV_FRAM_SAVE_172,
        MK_EV_FRAM_SAVE_174, MK_EV_FRAM_SAVE_174,
        MK_EV_FRAM_SAVE_176, MK_EV_FRAM_SAVE_176
    };
    unsigned char func_id;

    if ((s->panel_popup_screen_flags & 0x10u) != 0) {
        /* 0x00beb0: meter/AGC popup LUT at 0x00bec6 */
        func_id = meter_agc_lut[s->panel_meter_agc_popup_type & 1u];
        dispatch_func(s, func_id, events, max_events, count);
        return;
    }

    if ((s->panel_popup_screen_flags & 0x08u) != 0) {
        /* 0x00bec8: toast feature LUT at 0x00bede */
        func_id = toast_feature_lut[s->panel_toast_feature_id & 7u];
        dispatch_func(s, func_id, events, max_events, count);
        return;
    }

    if ((s->panel_popup_screen_flags & 0x80u) != 0) {
        /* 0x00bee6: F-LIST open */
        if (s->softkey_focus_timer != 0) {
            dispatch_func(s, s->softkey_focused_func_id, events, max_events, count);
            return;
        }
        emit(events, max_events, count, MK_EV_TOAST_CLEAR);
        if (s->func_grid_page_index <= 5u) {
            unsigned char page = s->func_grid_page_index;
            knob_step_u8_wrap(s, &s->func_grid_page_cursors[page], flist_max[page]);
            emit(events, max_events, count, flist_fram_ev[page]);
        }
        return;
    }

    if ((s->panel_popup_screen_flags & 0x60u) != 0) {
        /* 0x00bd44..0x00bd58: branches to 0x00b990 (zeroes steps & returns) */
        s->cat_multi_knob_steps = 0;
        return;
    }

    if ((s->tuner_active_flags & 0x02u) != 0) {
        /* 0x00bd5c -> 0x00c04a */
        if ((s->softkey_and_scope_flags & 0x80u) != 0) {
            quick_dial_step(s, events, max_events, count);
        }
        return;
    }

    /* 0x00bd68: softkey_get_temp_func_id() */
    func_id = s->softkey_temp_func_id;
    if ((s->cw_edit_and_list_flags & 0x02u) != 0) {
        dispatch_func(s, func_id, events, max_events, count);
        return;
    }

    if (s->softkey_focus_timer == 0 && (s->softkey_and_scope_flags & 0x80u) != 0) {
        if ((s->softkey_and_scope_flags & 0x40u) == 0) {
            /* 0x00bd98: Quick Dial / Memory / CLAR path */
            int matched = 0;
            emit(events, max_events, count, MK_EV_MODE_IS_HOME_OR_MT);
            if ((pred_flags & MULTI_PRED_HOME_OR_MT) != 0) {
                matched = 1;
            } else {
                emit(events, max_events, count, MK_EV_MODE_IS_VFO_PLAIN);
                if ((pred_flags & MULTI_PRED_VFO_PLAIN) != 0) {
                    matched = 1;
                } else {
                    emit(events, max_events, count, MK_EV_MODE_IS_MEM_ONLY);
                    if ((pred_flags & MULTI_PRED_MEMORY_ONLY) != 0) {
                        matched = 1;
                    }
                }
            }
            if (!matched) {
                quick_dial_step(s, events, max_events, count);
                return;
            }
            emit(events, max_events, count, MK_EV_VFO_LOAD_A);
            if ((s->clarifier_flags & 0x80u) != 0) {
                emit(events, max_events, count, MK_EV_CLAR_STEP);
                return;
            }
            emit(events, max_events, count, MK_EV_MODE_IS_HOME_OR_MT);
            if ((pred_flags & MULTI_PRED_HOME_OR_MT) != 0) {
                emit(events, max_events, count, MK_EV_CLEAR_HOME_MT);
                emit(events, max_events, count, MK_EV_SAVE_MODE_APPLY);
                return;
            }
            emit(events, max_events, count, MK_EV_MODE_IS_VFO_PLAIN);
            if ((pred_flags & MULTI_PRED_VFO_PLAIN) != 0) {
                emit(events, max_events, count, MK_EV_CLEAR_HOME_MT);
                emit(events, max_events, count, MK_EV_SAVE_MODE_APPLY);
                return;
            }
            emit(events, max_events, count, MK_EV_MEM_CHAN_STEP);
            return;
        }

        /* 0x00bdae: VFO-B / opposite VFO / CLAR path */
        if ((s->proc_eq_and_split_flags & 0x10u) == 0) {
            emit(events, max_events, count, MK_EV_VFO_LOAD_A);
            if ((s->clarifier_flags & 0x80u) != 0) {
                emit(events, max_events, count, MK_EV_CLAR_STEP);
                return;
            }
        }
        /* 0x00bfbc */
        if ((s->wait_display_flags & 0x80u) != 0 &&
            (s->proc_eq_and_split_flags & 0x10u) != 0) {
            emit(events, max_events, count, MK_EV_VFO_OPP_TX);
            return;
        }
        if ((s->quick_dial_rounding_flags & 0x80u) != 0 &&
            (s->vfo_memory_mode_flags & 0x02u) == 0) {
            if ((s->vfo_memory_mode_flags & 0x04u) != 0) {
                emit(events, max_events, count, MK_EV_VFO_ENTER_MT);
                emit(events, max_events, count, MK_EV_VFO_MARK_REFRESH);
            } else if ((s->vfo_memory_mode_flags & 0x08u) == 0) {
                if ((s->vfo_memory_mode_flags & 0x10u) != 0) {
                    emit(events, max_events, count, MK_EV_VFO_EXIT_HOME);
                    emit(events, max_events, count, MK_EV_VFO_MARK_REFRESH);
                } else if ((s->vfo_memory_mode_flags & 0x20u) == 0 &&
                           (s->vfo_memory_mode_flags & 0x40u) != 0) {
                    if ((s->vfo_temp_and_tx_flags & 0x01u) != 0) {
                        return;
                    }
                    emit(events, max_events, count, MK_EV_GET_ACTIVE_MEM);
                    if ((pred_flags & MULTI_PRED_ACTIVE_MEM_CH) == 0) {
                        return;
                    }
                    emit(events, max_events, count, MK_EV_VFO_ENTER_MT_IF_MEM);
                    emit(events, max_events, count, MK_EV_VFO_MARK_REFRESH);
                }
            }
        }
        emit(events, max_events, count, MK_EV_VFO_OPP_SINGLE);
        return;
    }

    /* 0x00bdce: focused [A] / [B] / [C] / CLAR selector */
    switch (s->softkey_and_scope_flags & 0x03u) {
    case 0:
        func_id = s->soft_key_a;
        break;
    case 1:
        func_id = s->soft_key_b;
        break;
    case 2:
        func_id = s->soft_key_c;
        break;
    default:
        emit(events, max_events, count, MK_EV_CLAR_STEP);
        return;
    }
    dispatch_func(s, func_id, events, max_events, count);
}

size_t multi_knob_step(struct multi_knob_state *s,
                       unsigned char pred_flags,
                       unsigned char *observed_steps,
                       unsigned char *events,
                       size_t max_events)
{
    size_t count = 0;
    unsigned char raw_diff;
    unsigned char steps = 0;

    if (s->panel_enc2_raw != s->multi_knob_prev_raw) {
        raw_diff = (unsigned char)(s->panel_enc2_raw - s->multi_knob_prev_raw);
        s->multi_knob_prev_raw = s->panel_enc2_raw;
        s->band_step_flags |= 0x04u;
        if ((raw_diff & 0x80u) != 0) {
            s->band_step_flags &= (unsigned char)~0x04u;
            steps = (unsigned char)(0u - raw_diff);
        } else {
            steps = raw_diff;
        }
        s->cat_multi_knob_steps = steps;
        emit(events, max_events, &count, MK_EV_APO_RESET);

        /* multi_knob_clear_temp_toast (0x00be0a) */
        if (s->panel_toast_feature_id == 7u) {
            emit(events, max_events, &count, MK_EV_POPUP_AUX_CLOSE);
        }

        if ((s->radio_mode_flags & 0x01u) != 0) {
            emit(events, max_events, &count, MK_EV_STEP_0_TO_2);
            emit(events, max_events, &count, MK_EV_FACTORY_TIMER);
        } else if ((s->radio_mode_flags & 0x08u) != 0) {
            if ((s->radio_mode_flags & 0x04u) == 0) {
                emit(events, max_events, &count, MK_EV_MENU_SCROLL);
            } else {
                emit(events, max_events, &count, MK_EV_MENU_EDIT);
            }
        } else if ((s->radio_mode_flags & 0x80u) != 0) {
            if ((s->radio_mode_flags & 0x40u) == 0) {
                emit(events, max_events, &count, MK_EV_ALIGN_SCROLL);
            } else {
                emit(events, max_events, &count, MK_EV_ALIGN_ADJUST);
            }
        } else if ((s->cw_edit_and_list_flags & 0x80u) != 0) {
            emit(events, max_events, &count, MK_EV_CW_TEXT_STEP);
        } else if ((s->panel_list_screen_flags & 0x80u) != 0) {
            emit(events, max_events, &count, MK_EV_MEM_BANNER_CLEAR);
            emit(events, max_events, &count, MK_EV_MEM_LIST_STEP);
        } else if ((s->vfo_temp_and_tx_flags & 0x40u) != 0) {
            emit(events, max_events, &count, MK_EV_MEM_TEMP_REARM);
            emit(events, max_events, &count, MK_EV_MEM_LIST_STEP);
        } else if ((s->panel_list_screen_flags & 0x10u) != 0) {
            emit(events, max_events, &count, MK_EV_QMB_LIST_STEP);
        } else {
            run_adjust_dispatch(s, pred_flags, events, max_events, &count);
        }
    }

    if (observed_steps != NULL) {
        *observed_steps = steps;
    }
    s->cat_multi_knob_steps = 0;
    return count;
}
