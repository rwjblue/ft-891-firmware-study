#include "key_dispatch.h"

static void emit(unsigned char *events, size_t max_events, size_t *count,
                 unsigned char id)
{
    if (events != NULL && *count < max_events) {
        events[*count] = id;
    }
    (*count)++;
}

static void run_teardown(struct key_dispatch_state *s,
                         unsigned char *events,
                         size_t max_events,
                         size_t *count)
{
    s->quick_dial_rounding_flags &= (unsigned char)~KEY_QUICK_TEARDOWN_BIT;
    s->rx_audio_mute_flags &= (unsigned char)~KEY_RX_MUTE_TEARDOWN_MASK;
    s->tx_band_and_1750_flags &= (unsigned char)~KEY_TX_1750_TEARDOWN_BIT;
    s->key_event_flags &= (unsigned char)~KEY_EVF_TEARDOWN_BIT6;
    emit(events, max_events, count, KEY_EV_CW_SPOT_STOP);
    emit(events, max_events, count, KEY_EV_ATAS_STOP);
    emit(events, max_events, count, KEY_EV_APO_RESET);
    emit(events, max_events, count, KEY_EV_TXW_CLEAR);
    s->dispatch_state = 0;
}

static void run_release_and_teardown(struct key_dispatch_state *s,
                                     unsigned char *events,
                                     size_t max_events,
                                     size_t *count)
{
    s->key_event_flags &= (unsigned char)~KEY_EVF_RELEASE_BIT7;
    if ((s->key_event_flags & KEY_EVF_SUPPRESS) == 0) {
        emit(events, max_events, count, KEY_EV_FINAL_RELEASE);
    }
    run_teardown(s, events, max_events, count);
}

size_t key_dispatch_step(struct key_dispatch_state *s,
                         unsigned char hook_flags,
                         unsigned char *events,
                         size_t max_events)
{
    size_t count = 0;

    emit(events, max_events, &count, KEY_EV_DEBOUNCE);
    emit(events, max_events, &count, KEY_EV_EDGE_SCAN);

    switch (s->dispatch_state) {
    case 0:
        if ((s->boot_link_ready_flags & KEY_BOOT_READY_BIT) == 0) {
            return count;
        }
        if ((s->quick_dial_rounding_flags & KEY_LOCKOUT_BIT) != 0) {
            return count;
        }
        if ((s->key_event_flags & KEY_EVF_EDGE) == 0) {
            return count;
        }
        if ((s->key_event_flags & KEY_EVF_ALL_RELEASED) != 0) {
            return count;
        }
        emit(events, max_events, &count, KEY_EV_CW_SPOT_STOP);
        emit(events, max_events, &count, KEY_EV_CLEAR_TEMP_TOAST);
        if ((s->key_event_flags & KEY_EVF_MULTI) != 0) {
            s->dispatch_state = 2;
            return count;
        }
        s->key_hold_timer = KEY_HOLD_INITIAL_TICKS;
        s->dispatch_state = 1;
        s->cw_beacon_and_ui_flags &= (unsigned char)~KEY_BEACON_LATCH_OUT_BIT;
        if ((s->cw_beacon_and_ui_flags & KEY_BEACON_ACTIVE_BIT) != 0) {
            s->cw_beacon_and_ui_flags |= KEY_BEACON_LATCH_OUT_BIT;
        }
        emit(events, max_events, &count, KEY_EV_CW_BEACON_STOP);
        s->active_key_code = s->key_scan_code;
        s->key_event_flags &= (unsigned char)~KEY_EVF_SUPPRESS;
        emit(events, max_events, &count, KEY_EV_PRESS);
        if ((hook_flags & KEY_HOOK_SUPPRESS_ON_PRESS) != 0) {
            s->key_event_flags |= KEY_EVF_SUPPRESS;
        }
        return count;

    case 1:
        if ((s->key_event_flags & KEY_EVF_EDGE) != 0) {
            if ((s->key_event_flags & KEY_EVF_MULTI) != 0) {
                s->dispatch_state = 2;
                if ((s->key_event_flags & KEY_EVF_SUPPRESS) == 0) {
                    emit(events, max_events, &count, KEY_EV_MULTI_PRESS);
                    if ((hook_flags & KEY_HOOK_SUPPRESS_ON_MULTI_PRESS) != 0) {
                        s->key_event_flags |= KEY_EVF_SUPPRESS;
                    }
                }
                return count;
            }
            if ((s->key_event_flags & KEY_EVF_ALL_RELEASED) == 0) {
                return count;
            }
            /*
             * Subtlety verified against stock 0x00cf90..0x00cfce:
             * If suppress (bit 0) is already set before release, stock jumps
             * straight to teardown (0x00cfd2), skipping short_release,
             * bclr #7 on key_event_flags, and final_release.
             * If bit 0 is clear on entry, short_release (when timer != 0) may
             * set bit 0, which then skips final_release AFTER clearing bit 7.
             */
            if ((s->key_event_flags & KEY_EVF_SUPPRESS) != 0) {
                run_teardown(s, events, max_events, &count);
                return count;
            }
            if (s->key_hold_timer != 0) {
                emit(events, max_events, &count, KEY_EV_SHORT_RELEASE);
                if ((hook_flags & KEY_HOOK_SUPPRESS_ON_SHORT_RELEASE) != 0) {
                    s->key_event_flags |= KEY_EVF_SUPPRESS;
                }
            }
            run_release_and_teardown(s, events, max_events, &count);
            return count;
        }
        if ((s->key_event_flags & KEY_EVF_SUPPRESS) != 0) {
            return count;
        }
        if ((s->dial_motion_flags & KEY_TICK_5MS_BIT) == 0) {
            return count;
        }
        if (s->key_hold_timer == 0) {
            emit(events, max_events, &count, KEY_EV_REPEAT_HOLD);
            return count;
        }
        s->key_hold_timer = (unsigned char)(s->key_hold_timer - 1u);
        if (s->key_hold_timer == 0) {
            emit(events, max_events, &count, KEY_EV_LONG_HOLD);
        }
        return count;

    case 2:
        if ((s->key_event_flags & KEY_EVF_EDGE) == 0) {
            return count;
        }
        if ((s->key_event_flags & KEY_EVF_ALL_RELEASED) == 0) {
            return count;
        }
        run_release_and_teardown(s, events, max_events, &count);
        return count;

    default:
        return count;
    }
}
