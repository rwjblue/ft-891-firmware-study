/* Host unit tests for c/toast_menu.c (no firmware required). */
#include "toast_menu.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_menu_save_and_edit_step(void)
{
    struct toast_menu_input in;
    struct toast_menu_result out;

    memset(&in, 0, sizeof(in));
    in.op = TM_OP_MENU_SAVE_IF_DIRTY;
    in.radio_mode_flags = 0xFDu; /* bit 1 clear */
    toast_menu_step(&in, &out);
    assert(out.call_count == 0u);

    in.radio_mode_flags = 0x02u; /* bit 1 set */
    toast_menu_step(&in, &out);
    assert(out.call_count == 4u);
    assert(out.calls[0] == TM_CALL_FRAM_SAVE_156);
    assert(out.calls[1] == TM_CALL_FRAM_SAVE_MENU);
    assert(out.calls[2] == TM_CALL_SCHED_RESET_TICKS);
    assert(out.calls[3] == TM_CALL_VFO_MARK_REFRESH);

    in.op = TM_OP_MENU_EDIT_STEP;
    in.band_step_flags = 0x00u;
    toast_menu_step(&in, &out);
    assert(out.call_count == 1u && out.calls[0] == TM_CALL_MENU_ITEM_INC);

    in.band_step_flags = 0x04u;
    toast_menu_step(&in, &out);
    assert(out.call_count == 1u && out.calls[0] == TM_CALL_MENU_ITEM_DEC);
}

static void test_softkey_focus_priority(void)
{
    struct toast_menu_input in;
    struct toast_menu_result out;

    memset(&in, 0, sizeof(in));
    in.op = TM_OP_SOFTKEY_GET_FOCUSED;
    in.softkey_temp_func_id = 0x0Au;
    in.softkey_focused_func_id = 0x09u;
    in.soft_key_a = 0x01u;
    in.soft_key_b = 0x02u;
    in.soft_key_c = 0x03u;

    /* Temp focus wins over popup and normal */
    in.cw_edit_and_list_flags = 0x02u;
    in.panel_popup_screen_flags = 0x80u;
    toast_menu_step(&in, &out);
    assert(out.ret_r0l == 0x0Au);

    /* Popup focus wins over normal */
    in.cw_edit_and_list_flags = 0x00u;
    toast_menu_step(&in, &out);
    assert(out.ret_r0l == 0x09u);

    /* Normal selects A/B/C/CLAR (0x2b) */
    in.panel_popup_screen_flags = 0x00u;
    in.softkey_and_scope_flags = 0u;
    toast_menu_step(&in, &out);
    assert(out.ret_r0l == 0x01u);
    in.softkey_and_scope_flags = 3u;
    toast_menu_step(&in, &out);
    assert(out.ret_r0l == 0x2Bu);
}

static void test_toast_formatting_and_tail_cursor(void)
{
    struct toast_menu_input in;
    struct toast_menu_result out;

    memset(&in, 0, sizeof(in));
    in.op = TM_OP_BUILD_TOAST_VIA_PAYLOAD_TAIL;
    in.softkey_focus_timer = 10u;
    in.cw_edit_and_list_flags = 0x02u;
    in.softkey_temp_func_id = 0x09u; /* SHIFT */
    in.op_mode_id = 2u; /* CW-U */
    in.shift_hz = -120;
    toast_menu_step(&in, &out);
    assert(out.er2_delta == 58u);
    assert(out.status_overlay_flags == 1u);
    assert(memcmp(out.toast_buf + 0x16, "-120Hz", 6) == 0);
    assert(out.memcpy_count == 1u);
    assert(out.memcpys[0].src_addr == TM_ROM_BANNER_LABELS + 9u * 14u);

    /* Zero timer leaves toast buffer untouched (0xAA canary) */
    in.softkey_focus_timer = 0u;
    toast_menu_step(&in, &out);
    assert(out.toast_buf[0] == 0xAAu);
    assert(out.status_overlay_flags == 0u);
    assert(out.er2_delta == 58u);
}

int main(void)
{
    test_menu_save_and_edit_step();
    test_softkey_focus_priority();
    test_toast_formatting_and_tail_cursor();
    puts("Toast & menu edit/save model: host behavioral self-tests passed");
    return 0;
}
