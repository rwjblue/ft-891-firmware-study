#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "key_dispatch.h"

static void fail(const char *msg)
{
    fprintf(stderr, "key_dispatch_test FAIL: %s\n", msg);
    exit(1);
}

static void expect_events(const unsigned char *got, size_t got_n,
                          const unsigned char *want, size_t want_n,
                          const char *label)
{
    if (got_n != want_n || (want_n > 0 && memcmp(got, want, want_n) != 0)) {
        size_t i;
        fprintf(stderr, "key_dispatch_test FAIL (%s): got %zu events [", label, got_n);
        for (i = 0; i < got_n; i++) {
            fprintf(stderr, "%s%u", i ? "," : "", got[i]);
        }
        fprintf(stderr, "], want %zu [", want_n);
        for (i = 0; i < want_n; i++) {
            fprintf(stderr, "%s%u", i ? "," : "", want[i]);
        }
        fprintf(stderr, "]\n");
        exit(1);
    }
}

static struct key_dispatch_state ready_idle(void)
{
    struct key_dispatch_state s;
    memset(&s, 0, sizeof s);
    s.boot_link_ready_flags = KEY_BOOT_READY_BIT;
    return s;
}

static void test_short_press_and_release(void)
{
    struct key_dispatch_state s = ready_idle();
    unsigned char ev[16];
    size_t n;

    s.key_scan_code = 0x02;
    s.key_event_flags = KEY_EVF_EDGE | KEY_EVF_SUPPRESS | KEY_EVF_RELEASE_BIT7 | KEY_EVF_TEARDOWN_BIT6;
    s.cw_beacon_and_ui_flags = KEY_BEACON_ACTIVE_BIT;
    s.quick_dial_rounding_flags = KEY_QUICK_TEARDOWN_BIT;
    s.rx_audio_mute_flags = 0x0f;
    s.tx_band_and_1750_flags = 0x07;

    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = {
            KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN, KEY_EV_CW_SPOT_STOP,
            KEY_EV_CLEAR_TEMP_TOAST, KEY_EV_CW_BEACON_STOP, KEY_EV_PRESS
        };
        expect_events(ev, n, want, sizeof want, "short press");
    }
    if (s.dispatch_state != 1 || s.key_hold_timer != 200 || s.active_key_code != 0x02) {
        fail("short press state mismatch");
    }
    if ((s.key_event_flags & KEY_EVF_SUPPRESS) != 0) {
        fail("press must clear stale suppress bit");
    }
    if ((s.cw_beacon_and_ui_flags & KEY_BEACON_LATCH_OUT_BIT) == 0) {
        fail("press must latch beacon bit 1 into bit 0");
    }

    /* Release after 1 tick (timer = 199 != 0) */
    s.key_event_flags = KEY_EVF_RELEASE_BIT7 | KEY_EVF_TEARDOWN_BIT6;
    s.dial_motion_flags = KEY_TICK_5MS_BIT;
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = { KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN };
        expect_events(ev, n, want, sizeof want, "hold tick 1");
    }
    if (s.key_hold_timer != 199) {
        fail("hold timer should decrement to 199");
    }

    s.key_event_flags = KEY_EVF_EDGE | KEY_EVF_ALL_RELEASED | KEY_EVF_RELEASE_BIT7 | KEY_EVF_TEARDOWN_BIT6;
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = {
            KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN, KEY_EV_SHORT_RELEASE,
            KEY_EV_FINAL_RELEASE, KEY_EV_CW_SPOT_STOP, KEY_EV_ATAS_STOP,
            KEY_EV_APO_RESET, KEY_EV_TXW_CLEAR
        };
        expect_events(ev, n, want, sizeof want, "short release");
    }
    if (s.dispatch_state != 0 || (s.key_event_flags & (KEY_EVF_RELEASE_BIT7 | KEY_EVF_TEARDOWN_BIT6)) != 0) {
        fail("short release teardown state mismatch");
    }
    if (s.quick_dial_rounding_flags != 0 || s.rx_audio_mute_flags != 0x03 || s.tx_band_and_1750_flags != 0x05) {
        fail("short release teardown flag masks mismatch");
    }
}

static void test_long_hold_and_repeat(void)
{
    struct key_dispatch_state s = ready_idle();
    unsigned char ev[16];
    size_t n;
    int i;

    s.key_scan_code = 0x01;
    s.key_event_flags = KEY_EVF_EDGE;
    key_dispatch_step(&s, 0, ev, sizeof ev);

    s.key_event_flags = 0;
    s.dial_motion_flags = KEY_TICK_5MS_BIT;
    for (i = 0; i < 199; i++) {
        n = key_dispatch_step(&s, 0, ev, sizeof ev);
        if (n != 2) {
            fail("unexpected event before 200th hold tick");
        }
    }
    if (s.key_hold_timer != 1) {
        fail("expected timer == 1 after 199 ticks");
    }

    /* 200th tick fires long_hold */
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = { KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN, KEY_EV_LONG_HOLD };
        expect_events(ev, n, want, sizeof want, "200th tick long hold");
    }
    if (s.key_hold_timer != 0) {
        fail("timer must be 0 after long hold");
    }

    /* 201st tick fires repeat_hold */
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = { KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN, KEY_EV_REPEAT_HOLD };
        expect_events(ev, n, want, sizeof want, "201st tick repeat hold");
    }

    /* Release after long hold skips short_release, runs final_release + teardown */
    s.key_event_flags = KEY_EVF_EDGE | KEY_EVF_ALL_RELEASED | KEY_EVF_RELEASE_BIT7;
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = {
            KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN, KEY_EV_FINAL_RELEASE,
            KEY_EV_CW_SPOT_STOP, KEY_EV_ATAS_STOP, KEY_EV_APO_RESET, KEY_EV_TXW_CLEAR
        };
        expect_events(ev, n, want, sizeof want, "release after long hold");
    }
    if (s.dispatch_state != 0 || (s.key_event_flags & KEY_EVF_RELEASE_BIT7) != 0) {
        fail("post-long-hold release cleanup mismatch");
    }
}

static void test_menu_favorites_short_release_suppress(void)
{
    /* Simulates menu-favorites _fav_short_release setting key_event_flags |= 1 */
    struct key_dispatch_state s = ready_idle();
    unsigned char ev[16];
    size_t n;

    s.dispatch_state = 1;
    s.key_hold_timer = 150;
    s.key_event_flags = KEY_EVF_EDGE | KEY_EVF_ALL_RELEASED | KEY_EVF_RELEASE_BIT7 | KEY_EVF_TEARDOWN_BIT6;
    n = key_dispatch_step(&s, KEY_HOOK_SUPPRESS_ON_SHORT_RELEASE, ev, sizeof ev);
    {
        const unsigned char want[] = {
            KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN, KEY_EV_SHORT_RELEASE,
            KEY_EV_CW_SPOT_STOP, KEY_EV_ATAS_STOP, KEY_EV_APO_RESET, KEY_EV_TXW_CLEAR
        };
        expect_events(ev, n, want, sizeof want, "short_release hook sets suppress");
    }
    if (s.dispatch_state != 0) {
        fail("state must return to 0");
    }
    if ((s.key_event_flags & KEY_EVF_RELEASE_BIT7) != 0) {
        fail("short_release suppress must still clear bit 7 before checking bit 0");
    }
    if ((s.key_event_flags & KEY_EVF_SUPPRESS) == 0) {
        fail("suppress bit should remain set after hook");
    }
}

static void test_idle_multi_async_suppress(void)
{
    /*
     * Simulates Issue #3 Dial 2: [F] pressed (state 1), then MULTI rotated
     * setting key_event_flags |= 1 asynchronously. Subsequent 5 ms ticks must
     * not fire long_hold/repeat_hold, and releasing [F] jumps straight to
     * teardown (skipping short_release, bit 7 clear, and final_release).
     */
    struct key_dispatch_state s = ready_idle();
    unsigned char ev[16];
    size_t n;

    s.key_scan_code = 0x01;
    s.key_event_flags = KEY_EVF_EDGE;
    key_dispatch_step(&s, 0, ev, sizeof ev);

    /* Async MULTI turn sets suppress bit 0; bit 7 also present to verify stock branch */
    s.key_event_flags = KEY_EVF_SUPPRESS | KEY_EVF_RELEASE_BIT7 | KEY_EVF_TEARDOWN_BIT6;
    s.dial_motion_flags = KEY_TICK_5MS_BIT;
    s.key_hold_timer = 1;
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = { KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN };
        expect_events(ev, n, want, sizeof want, "suppressed hold tick");
    }
    if (s.key_hold_timer != 1) {
        fail("suppressed hold tick must not decrement timer");
    }

    /* Release [F] */
    s.key_event_flags = KEY_EVF_EDGE | KEY_EVF_ALL_RELEASED | KEY_EVF_SUPPRESS | KEY_EVF_RELEASE_BIT7 | KEY_EVF_TEARDOWN_BIT6;
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = {
            KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN,
            KEY_EV_CW_SPOT_STOP, KEY_EV_ATAS_STOP, KEY_EV_APO_RESET, KEY_EV_TXW_CLEAR
        };
        expect_events(ev, n, want, sizeof want, "async suppress release");
    }
    if (s.dispatch_state != 0) {
        fail("async suppress release must reset state to 0");
    }
    if ((s.key_event_flags & KEY_EVF_RELEASE_BIT7) == 0) {
        fail("stock 0x00cf90->0x00cfd2 path skips bclr #7 on pre-suppressed state 1 release");
    }
    if ((s.key_event_flags & KEY_EVF_TEARDOWN_BIT6) != 0) {
        fail("teardown must still clear bit 6");
    }
}

static void test_chord_and_multi_press_suppress(void)
{
    /* [F]+[A] chord where hook sets suppress on multi_press -> release skips final_release */
    struct key_dispatch_state s = ready_idle();
    unsigned char ev[16];
    size_t n;

    s.dispatch_state = 1;
    s.key_event_flags = KEY_EVF_EDGE | KEY_EVF_MULTI | KEY_EVF_RELEASE_BIT7;
    n = key_dispatch_step(&s, KEY_HOOK_SUPPRESS_ON_MULTI_PRESS, ev, sizeof ev);
    {
        const unsigned char want[] = { KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN, KEY_EV_MULTI_PRESS };
        expect_events(ev, n, want, sizeof want, "multi_press chord");
    }
    if (s.dispatch_state != 2) {
        fail("multi_press must transition to state 2");
    }

    /* Releasing all keys in state 2 clears bit 7 and skips final_release */
    s.key_event_flags = KEY_EVF_EDGE | KEY_EVF_ALL_RELEASED | KEY_EVF_SUPPRESS | KEY_EVF_RELEASE_BIT7;
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = {
            KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN,
            KEY_EV_CW_SPOT_STOP, KEY_EV_ATAS_STOP, KEY_EV_APO_RESET, KEY_EV_TXW_CLEAR
        };
        expect_events(ev, n, want, sizeof want, "state 2 suppressed release");
    }
    if (s.dispatch_state != 0 || (s.key_event_flags & KEY_EVF_RELEASE_BIT7) != 0) {
        fail("state 2 release must clear bit 7 and return to state 0");
    }

    /* Pre-suppressed chord in state 1 enters state 2 WITHOUT calling multi_press */
    s = ready_idle();
    s.dispatch_state = 1;
    s.key_event_flags = KEY_EVF_EDGE | KEY_EVF_MULTI | KEY_EVF_SUPPRESS;
    n = key_dispatch_step(&s, 0, ev, sizeof ev);
    {
        const unsigned char want[] = { KEY_EV_DEBOUNCE, KEY_EV_EDGE_SCAN };
        expect_events(ev, n, want, sizeof want, "pre-suppressed chord");
    }
    if (s.dispatch_state != 2) {
        fail("pre-suppressed chord must still enter state 2");
    }
}

static int run_batch_mode(void)
{
    /*
     * Binary differential oracle mode for tools/h8-sim/key-dispatch.ts:
     * Reads 12-byte records [11 state bytes, 1 hook_flags byte] from stdin and
     * writes 24-byte records [11 output state bytes, 1 event_count, 12 event IDs]
     * to stdout.
     */
    unsigned char in[12];
    while (fread(in, 1, sizeof in, stdin) == sizeof in) {
        struct key_dispatch_state s;
        unsigned char out[24];
        size_t n;

        s.dial_motion_flags = in[0];
        s.boot_link_ready_flags = in[1];
        s.key_event_flags = in[2];
        s.rx_audio_mute_flags = in[3];
        s.tx_band_and_1750_flags = in[4];
        s.quick_dial_rounding_flags = in[5];
        s.cw_beacon_and_ui_flags = in[6];
        s.dispatch_state = in[7];
        s.active_key_code = in[8];
        s.key_scan_code = in[9];
        s.key_hold_timer = in[10];

        memset(out, 0, sizeof out);
        n = key_dispatch_step(&s, in[11], out + 12, 12);
        if (n > 12) {
            fail("event trace exceeded 12 entries");
        }
        out[0] = s.dial_motion_flags;
        out[1] = s.boot_link_ready_flags;
        out[2] = s.key_event_flags;
        out[3] = s.rx_audio_mute_flags;
        out[4] = s.tx_band_and_1750_flags;
        out[5] = s.quick_dial_rounding_flags;
        out[6] = s.cw_beacon_and_ui_flags;
        out[7] = s.dispatch_state;
        out[8] = s.active_key_code;
        out[9] = s.key_scan_code;
        out[10] = s.key_hold_timer;
        out[11] = (unsigned char)n;
        if (fwrite(out, 1, sizeof out, stdout) != sizeof out) {
            fail("stdout write error");
        }
    }
    return 0;
}

int main(int argc, char **argv)
{
    if (argc == 2 && strcmp(argv[1], "--batch") == 0) {
        return run_batch_mode();
    }
    test_short_press_and_release();
    test_long_hold_and_repeat();
    test_menu_favorites_short_release_suppress();
    test_idle_multi_async_suppress();
    test_chord_and_multi_press_suppress();
    puts("Key dispatch model: host behavioral self-tests passed");
    return 0;
}
