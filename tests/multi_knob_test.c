#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "multi_knob.h"

static void fail(const char *msg)
{
    fprintf(stderr, "multi_knob_test FAIL: %s\n", msg);
    exit(1);
}

static void expect_events(const unsigned char *got, size_t got_n,
                          const unsigned char *want, size_t want_n,
                          const char *label)
{
    if (got_n != want_n || (want_n > 0 && memcmp(got, want, want_n) != 0)) {
        size_t i;
        fprintf(stderr, "multi_knob_test FAIL (%s): got %zu events [", label, got_n);
        for (i = 0; i < got_n; i++) {
            fprintf(stderr, "%s0x%02x", i ? "," : "", got[i]);
        }
        fprintf(stderr, "], want %zu [", want_n);
        for (i = 0; i < want_n; i++) {
            fprintf(stderr, "%s0x%02x", i ? "," : "", want[i]);
        }
        fprintf(stderr, "]\n");
        exit(1);
    }
}

static struct multi_knob_state operating_idle(void)
{
    struct multi_knob_state s;
    memset(&s, 0, sizeof s);
    s.soft_key_a = 4;  /* SPL (non-adjustable toggle) */
    s.soft_key_b = 10; /* WDH (adjustable) */
    s.soft_key_c = 1;  /* non-adjustable */
    return s;
}

static void test_delta_wraparound_and_noop(void)
{
    struct multi_knob_state s = operating_idle();
    unsigned char ev[16];
    unsigned char steps = 0xff;
    size_t n;

    /* Equal encoder counts -> zero callees, clears stale cat_multi_knob_steps */
    s.multi_knob_prev_raw = 0x40;
    s.panel_enc2_raw = 0x40;
    s.cat_multi_knob_steps = 7;
    n = multi_knob_step(&s, 0, &steps, ev, sizeof ev);
    if (n != 0 || steps != 0 || s.cat_multi_knob_steps != 0) {
        fail("no-motion case mismatch");
    }

    /* CW wraparound 0xff -> 0x01 (+2) */
    s.multi_knob_prev_raw = 0xff;
    s.panel_enc2_raw = 0x01;
    s.softkey_and_scope_flags = 1; /* focused [B] = WDH (10) */
    n = multi_knob_step(&s, 0, &steps, ev, sizeof ev);
    {
        const unsigned char want[] = { MK_EV_APO_RESET, MK_EV_ADJUST_BASE + 10 };
        expect_events(ev, n, want, sizeof want, "CW wraparound +2");
    }
    if (steps != 2 || (s.band_step_flags & 0x04) == 0 || s.cat_multi_knob_steps != 0) {
        fail("CW wraparound direction/steps mismatch");
    }

    /* CCW wraparound 0x01 -> 0xff (-2) */
    s.panel_enc2_raw = 0xff;
    n = multi_knob_step(&s, 0, &steps, ev, sizeof ev);
    if (steps != 2 || (s.band_step_flags & 0x04) != 0) {
        fail("CCW wraparound direction/steps mismatch");
    }

    /* Extreme signed -128 (0x00 -> 0x80) */
    s.multi_knob_prev_raw = 0x00;
    s.panel_enc2_raw = 0x80;
    n = multi_knob_step(&s, 0, &steps, ev, sizeof ev);
    if (steps != 0x80 || (s.band_step_flags & 0x04) != 0) {
        fail("-128 delta direction/steps mismatch");
    }
}

static void test_idle_fallback_and_adjustable_set(void)
{
    unsigned int id;
    int adj_count = 0;

    /* Verify exact 18 adjustable vs 27 idle no-op IDs across 0..44 + out-of-range */
    for (id = 0; id <= 50; id++) {
        struct multi_knob_state s = operating_idle();
        unsigned char ev[16];
        unsigned char steps = 0;
        size_t n;

        s.panel_enc2_raw = 1;
        s.soft_key_a = (unsigned char)id;
        n = multi_knob_step(&s, 0, &steps, ev, sizeof ev);
        if (multi_knob_is_adjustable_func((unsigned char)id)) {
            const unsigned char want[] = { MK_EV_APO_RESET, (unsigned char)(MK_EV_ADJUST_BASE + id) };
            expect_events(ev, n, want, sizeof want, "adjustable func");
            adj_count++;
        } else {
            const unsigned char want[] = { MK_EV_APO_RESET };
            expect_events(ev, n, want, sizeof want, "idle no-op func");
        }
    }
    if (adj_count != 18) {
        fail("expected exactly 18 adjustable function IDs");
    }
}

static void test_temp_func_and_flist_cursor_wrap(void)
{
    struct multi_knob_state s = operating_idle();
    unsigned char ev[16];
    size_t n;

    /* Temp adjustable focus (menu-favorites / Issue #3 Dial 1): overrides idle [A] */
    s.panel_enc2_raw = 1;
    s.cw_edit_and_list_flags = 0x02;
    s.softkey_temp_func_id = 30; /* SPD/WPM */
    n = multi_knob_step(&s, 0, NULL, ev, sizeof ev);
    {
        const unsigned char want[] = { MK_EV_APO_RESET, MK_EV_ADJUST_BASE + 30 };
        expect_events(ev, n, want, sizeof want, "temp func override");
    }

    /* F-LIST page 0 cursor wrap: CW (bit 2 = 1) decrements 0 -> 11 */
    s = operating_idle();
    s.panel_enc2_raw = 1;
    s.panel_popup_screen_flags = 0x80;
    s.func_grid_page_index = 0;
    s.func_grid_page_cursors[0] = 0;
    n = multi_knob_step(&s, 0, NULL, ev, sizeof ev);
    {
        const unsigned char want[] = { MK_EV_APO_RESET, MK_EV_TOAST_CLEAR, MK_EV_FRAM_SAVE_172 };
        expect_events(ev, n, want, sizeof want, "F-LIST CW wrap 0->11");
    }
    if (s.func_grid_page_cursors[0] != 11) {
        fail("F-LIST CW wrap should land on 11");
    }

    /* CCW (bit 2 = 0) increments 11 -> 0 */
    s.panel_enc2_raw = 0;
    n = multi_knob_step(&s, 0, NULL, ev, sizeof ev);
    if (s.func_grid_page_cursors[0] != 0) {
        fail("F-LIST CCW wrap should land on 0");
    }
}

static void test_screen_priorities_and_tuner_guard(void)
{
    struct multi_knob_state s = operating_idle();
    unsigned char ev[16];
    size_t n;

    /* Menu browse vs menu edit */
    s.panel_enc2_raw = 1;
    s.radio_mode_flags = 0x08;
    n = multi_knob_step(&s, 0, NULL, ev, sizeof ev);
    {
        const unsigned char want[] = { MK_EV_APO_RESET, MK_EV_MENU_SCROLL };
        expect_events(ev, n, want, sizeof want, "menu scroll");
    }
    s.panel_enc2_raw = 2;
    s.radio_mode_flags = 0x0c;
    n = multi_knob_step(&s, 0, NULL, ev, sizeof ev);
    {
        const unsigned char want[] = { MK_EV_APO_RESET, MK_EV_MENU_EDIT };
        expect_events(ev, n, want, sizeof want, "menu edit");
    }

    /* Tuner active allows SPAN (0x2c) through popup path, blocks non-0x2c */
    s = operating_idle();
    s.panel_enc2_raw = 1;
    s.tuner_active_flags = 0x02;
    s.panel_popup_screen_flags = 0x80;
    s.softkey_focus_timer = 10;
    s.softkey_focused_func_id = 0x2c;
    n = multi_knob_step(&s, 0, NULL, ev, sizeof ev);
    {
        const unsigned char want[] = { MK_EV_APO_RESET, MK_EV_ADJUST_BASE + 0x2c };
        expect_events(ev, n, want, sizeof want, "tuner active allows SPAN 0x2c");
    }
    s.panel_enc2_raw = 2;
    s.softkey_focused_func_id = 10;
    n = multi_knob_step(&s, 0, NULL, ev, sizeof ev);
    {
        const unsigned char want[] = { MK_EV_APO_RESET };
        expect_events(ev, n, want, sizeof want, "tuner active blocks WDH");
    }
}

/*
 * Batch binary oracle layout for tools/h8-sim/multi-knob.ts:
 *   Input  (34 bytes): 33 state bytes (softkey_focus_timer big-endian) + 1 pred_flags byte
 *   Output (48 bytes): 33 state bytes + 1 observed_steps + 1 event_count + 13 event IDs
 */
static int run_batch_mode(void)
{
    unsigned char in[34];
    while (fread(in, 1, sizeof in, stdin) == sizeof in) {
        struct multi_knob_state s;
        unsigned char out[48];
        unsigned char steps = 0;
        size_t n;
        int i;

        s.wait_display_flags = in[0];
        s.band_step_flags = in[1];
        s.vfo_temp_and_tx_flags = in[2];
        s.quick_dial_rounding_flags = in[3];
        s.radio_mode_flags = in[4];
        s.cw_edit_and_list_flags = in[5];
        s.tuner_active_flags = in[6];
        s.panel_popup_screen_flags = in[7];
        s.panel_list_screen_flags = in[8];
        s.panel_refresh_req_flags = in[9];
        s.clarifier_flags = in[10];
        s.cat_multi_knob_steps = in[11];
        s.multi_knob_prev_raw = in[12];
        s.panel_enc2_raw = in[13];
        s.softkey_temp_func_id = in[14];
        s.softkey_focused_func_id = in[15];
        s.softkey_focus_timer = (unsigned short)(((unsigned short)in[16] << 8) | in[17]);
        s.panel_meter_agc_popup_type = in[18];
        s.panel_toast_feature_id = in[19];
        s.vfo_memory_mode_flags = in[20];
        s.proc_eq_and_split_flags = in[21];
        s.softkey_and_scope_flags = in[22];
        s.soft_key_a = in[23];
        s.soft_key_b = in[24];
        s.soft_key_c = in[25];
        s.func_grid_page_index = in[26];
        for (i = 0; i < 6; i++) {
            s.func_grid_page_cursors[i] = in[27 + i];
        }

        memset(out, 0, sizeof out);
        n = multi_knob_step(&s, in[33], &steps, out + 35, 13);
        if (n > 13) {
            fail("event trace exceeded 13 entries");
        }
        out[0] = s.wait_display_flags;
        out[1] = s.band_step_flags;
        out[2] = s.vfo_temp_and_tx_flags;
        out[3] = s.quick_dial_rounding_flags;
        out[4] = s.radio_mode_flags;
        out[5] = s.cw_edit_and_list_flags;
        out[6] = s.tuner_active_flags;
        out[7] = s.panel_popup_screen_flags;
        out[8] = s.panel_list_screen_flags;
        out[9] = s.panel_refresh_req_flags;
        out[10] = s.clarifier_flags;
        out[11] = s.cat_multi_knob_steps;
        out[12] = s.multi_knob_prev_raw;
        out[13] = s.panel_enc2_raw;
        out[14] = s.softkey_temp_func_id;
        out[15] = s.softkey_focused_func_id;
        out[16] = (unsigned char)(s.softkey_focus_timer >> 8);
        out[17] = (unsigned char)(s.softkey_focus_timer & 0xffu);
        out[18] = s.panel_meter_agc_popup_type;
        out[19] = s.panel_toast_feature_id;
        out[20] = s.vfo_memory_mode_flags;
        out[21] = s.proc_eq_and_split_flags;
        out[22] = s.softkey_and_scope_flags;
        out[23] = s.soft_key_a;
        out[24] = s.soft_key_b;
        out[25] = s.soft_key_c;
        out[26] = s.func_grid_page_index;
        for (i = 0; i < 6; i++) {
            out[27 + i] = s.func_grid_page_cursors[i];
        }
        out[33] = steps;
        out[34] = (unsigned char)n;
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
    test_delta_wraparound_and_noop();
    test_idle_fallback_and_adjustable_set();
    test_temp_func_and_flist_cursor_wrap();
    test_screen_priorities_and_tuner_guard();
    puts("Multi knob model: host behavioral self-tests passed");
    return 0;
}
