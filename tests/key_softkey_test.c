/* Host unit tests for c/key_softkey.c (no firmware required). */
#include "key_softkey.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_grid_cursor_and_bounds(void)
{
    struct key_softkey_input in;
    struct key_softkey_result out;
    static const uint8_t expected_base[6] = {0, 12, 30, 36, 22, 41};
    static const uint8_t expected_end[6] = {11, 21, 35, 40, 29, 42};
    uint8_t p;

    memset(&in, 0, sizeof(in));
    for (p = 0; p < 6; ++p) {
        in.func_grid_page_index = p;
        in.page_cursors[p] = 2u;
        in.op = KS_OP_GRID_CURSOR;
        key_softkey_step(&in, &out);
        assert(out.ret_r0l == expected_base[p] + 2u);

        in.op = KS_OP_GRID_BOUNDS;
        key_softkey_step(&in, &out);
        assert(out.ret_r0l == expected_base[p] + 2u);
        assert(out.ret_r0h == expected_end[p]);
    }
}

static void test_clar_noop_events_and_toggle(void)
{
    struct key_softkey_input in;
    struct key_softkey_result out;
    uint8_t op;

    memset(&in, 0, sizeof(in));
    in.active_key_code = 4u; /* CLAR */
    for (op = KS_OP_KEY_SHORT_RELEASE; op <= KS_OP_KEY_FINAL_RELEASE; ++op) {
        in.op = op;
        key_softkey_step(&in, &out);
        assert(out.call_count == 0u);
    }

    in.op = KS_OP_KEY_PRESS;
    in.vfo_memory_mode_flags = 0x02u; /* plain VFO-A */
    in.clarifier_flags = 0x00u;       /* turning ON */
    key_softkey_step(&in, &out);
    assert(out.clarifier_flags == 0x80u);
    assert(out.softkey_pressed_slot == 3u);
    assert(out.last_arg_r0l == 0x2Bu);

    in.clarifier_flags = 0x80u; /* turning OFF -> cycles valid slot */
    key_softkey_step(&in, &out);
    assert(out.clarifier_flags == 0x00u);
    assert(out.calls[out.call_count - 2] == KS_CALL_SOFTKEY_CYCLE);
    assert(out.calls[out.call_count - 1] == KS_CALL_BEEP_CLICK);

    /* Longest 17-call memory-mode CLAR OFF path must retain final beep without overflow */
    in.vfo_memory_mode_flags = 0x40u;
    in.clarifier_flags = 0x80u;
    in.stub_cond_flags = KS_COND_MEM_HAS_CH_NZ | KS_COND_MEM_CLAR_C;
    key_softkey_step(&in, &out);
    assert(out.call_count == 17u);
    assert(out.calls[15] == KS_CALL_SOFTKEY_CYCLE);
    assert(out.calls[16] == KS_CALL_BEEP_CLICK);
}

static void test_abc_rebind_and_dispatch(void)
{
    struct key_softkey_input in;
    struct key_softkey_result out;

    memset(&in, 0, sizeof(in));
    in.op = KS_OP_KEY_LONG_HOLD;
    in.active_key_code = 5u; /* [C] */
    in.panel_popup_screen_flags = 0x80u;
    in.func_grid_page_index = 1u;
    in.page_cursors[1] = 3u; /* 12 + 3 = 15 */
    in.stub_cond_flags = KS_COND_FUNC_VALID_C;
    key_softkey_step(&in, &out);
    assert(out.soft_key_c == 15u);
    assert(out.panel_popup_screen_flags == 0x00u);
    assert(out.softkey_and_scope_flags == 0x20u);
    assert(out.key_event_flags == 0x01u);
    assert(out.last_arg_r0l == 2u); /* slot 2 */
}

int main(void)
{
    test_grid_cursor_and_bounds();
    test_clar_noop_events_and_toggle();
    test_abc_rebind_and_dispatch();
    puts("Downstream key/soft-key/CLAR model: host behavioral self-tests passed");
    return 0;
}
