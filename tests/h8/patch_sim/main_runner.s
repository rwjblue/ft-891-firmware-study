/* H8SX patched-MAIN end-to-end execution harness.
 *
 * Executes real patched stock MAIN 01-10 slices + installed caves/pointer tables
 * across 5 scenarios:
 *   1. Unhooked key press (key 7) through real key_dispatch_hook (0x00ce82)
 *   2. [F] + [A] multi-press chord through real key_dispatch_hook (0x00ce82)
 *   3. [F] + [CLAR] multi-press chord through real key_dispatch_hook (0x00ce82)
 *   4. MULTI knob turn through real multi_knob_handler (0x00b902)
 *   5. Operating-screen payload tail (0x022f62..0x022fae) on RX and TX
 */
    .h8300sx

    .section .fixture,"ax"
    .global _start
    .global _stub_fram_16e
    .global _stub_fram_170
    .global _stub_fram_read_block
    .global _stub_fram_write_block
    .global _stub_menu_save_if_dirty
    .global _stub_func_press
    .global _stub_func_release
    .global _stub_multi_enc_read
    .global _stub_multi_adjust
    .global _stub_key_debounce
    .global _stub_key_edge_scan
    .global _stub_key_press
    .global _stub_key_short_rel
    .global _stub_key_long_hold
    .global _stub_key_repeat
    .global _stub_key_multi
    .global _stub_key_final_rel
    .global _stub_menu_edit_step
    .global _stub_beep_click
    .global _stub_beep_confirm
    .global _stub_fmt_func_label
    .global _stub_build_toast
    .global _stub_fmt_242b0
    .global _stub_fmt_status_badge

/* Clean boundary stubs (unpatched stock callees). */
_stub_fram_16e:
_stub_fram_170:
_stub_menu_save_if_dirty:
_stub_func_press:
_stub_func_release:
_stub_key_short_rel:
_stub_key_long_hold:
_stub_key_repeat:
_stub_key_final_rel:
_stub_menu_edit_step:
_stub_beep_click:
_stub_beep_confirm:
_stub_fmt_func_label:
_stub_build_toast:
_stub_fmt_242b0:
    rts

_stub_fram_read_block:
    /* Match stock fram_read_block ABI (docs/studies/fram-io.md):
     * fill er3 with r2 bytes of 0xFF and return r1 += count, r2 = 0, er3 += count. */
    mov.b   #0xff, r0l
.fr_loop:
    mov.w   r2, r2
    beq     .fr_done
    mov.b   r0l, @er3
    inc.l   #1, er3
    inc.w   #1, r1
    dec.w   #1, r2
    bra     .fr_loop
.fr_done:
    rts

_stub_fram_write_block:
    /* Match stock fram_write_block ABI: r1 += count, r2 = 0, er3 += count. */
.fw_loop:
    mov.w   r2, r2
    beq     .fw_done
    inc.l   #1, er3
    inc.w   #1, r1
    dec.w   #1, r2
    bra     .fw_loop
.fw_done:
    rts

_stub_multi_enc_read:
    /* Return +1 step in 0xff2407 (panel_enc2_raw delta = 1). */
    mov.b   @0xff2407:32, r0l
    inc.b   r0l
    mov.b   r0l, @0xff2407:32
    rts

_stub_multi_adjust:
    mov.b   @cnt_multi_adj, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_multi_adj
    rts

_stub_key_debounce:
    rts

_stub_key_edge_scan:
    /* Stock key_edge_scan writes the scanned key code into key_scan_code (0xff240a). */
    mov.b   @cfg_scan_key, r0l
    mov.b   r0l, @0xff240a:32
    rts

_stub_key_press:
    mov.b   @cnt_key_press, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_key_press
    rts

_stub_key_multi:
    mov.b   @cnt_key_multi, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_key_multi
    rts

_stub_fmt_status_badge:
    mov.b   @cnt_status_badge, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_status_badge
    rts

/* Zero common MAIN state bytes before each scenario. */
clear_main_state:
    xor.b   r0l, r0l
    mov.b   r0l, @0xff200d:32       /* dial_motion_flags */
    mov.b   #0x08, r0l
    mov.b   r0l, @0xff200e:32       /* boot_link_ready_flags (bit 3 = ready) */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff200f:32       /* key_event_flags */
    mov.b   r0l, @0xff201c:32       /* quick_dial_rounding_flags */
    mov.b   r0l, @0xff201d:32       /* cw_beacon_and_ui_flags */
    mov.b   r0l, @0xff2011:32       /* wait_display_flags */
    mov.b   r0l, @0xff2012:32       /* vfo_synth_flags */
    mov.b   r0l, @0xff2023:32       /* radio_mode_flags */
    mov.b   r0l, @0xff2024:32       /* cw_edit_and_list_flags */
    mov.b   r0l, @0xff202b:32       /* tuner_active_flags */
    mov.b   r0l, @0xff2031:32       /* panel_popup_screen_flags */
    mov.b   r0l, @0xff2032:32       /* panel_list_screen_flags */
    mov.b   r0l, @0xff2045:32       /* panel_special_mode_flags */
    mov.b   r0l, @0xff2408:32       /* key_dispatch_state */
    mov.b   r0l, @0xff2409:32       /* active_key_code */
    mov.b   r0l, @0xff240a:32       /* key_scan_code */
    mov.b   r0l, @0xff240b:32       /* key_hold_timer */
    mov.b   r0l, @0xff2410:32       /* debounced_key_matrix[0..3] */
    mov.b   r0l, @0xff2411:32
    mov.b   r0l, @0xff2412:32
    mov.b   r0l, @0xff2413:32
    mov.b   r0l, @0xff241c:32       /* active_function_id */
    mov.b   r0l, @0xff2426:32       /* softkey_temp_func_id */
    mov.b   r0l, @0xff247a:32       /* softkey_focus_timer */
    mov.b   r0l, @0xff253c:32       /* 0x20 payload[168] */
    mov.b   r0l, @0xff253d:32       /* 0x20 payload[169] */
    mov.b   r0l, @0xff8ced:32       /* softkey_and_scope_flags */
    mov.b   #1, r0l
    mov.b   r0l, @0xff8cee:32       /* soft_key_a (idle/non-adjustable) */
    mov.b   #2, r0l
    mov.b   r0l, @0xff8cef:32       /* soft_key_b */
    mov.b   #3, r0l
    mov.b   r0l, @0xff8cf0:32       /* soft_key_c */
    rts

check_sp:
    /* Account for the 4-byte return address pushed by jsr @check_sp:24. */
    mov.l   @saved_sp, er1
    sub.l   #4, er1
    cmp.l   er1, er7
    beq     .csp_ok
    xor.b   r0l, r0l
    mov.b   r0l, @all_sp_ok
.csp_ok:
    rts

_start:
    mov.l   #0x80000, er7
    mov.b   #1, r0l
    mov.b   r0l, @all_sp_ok
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_key_press
    mov.b   r0l, @cnt_key_multi
    mov.b   r0l, @cnt_multi_adj
    mov.b   r0l, @cnt_status_badge
    /* Clear scratch patch RAM 0xff9000..0xff901f. */
    mov.l   #0x00ff9000, er1
    mov.b   #32, r2l
.clr_patch_ram:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .clr_patch_ram

    /* Scenario 1: Unhooked key press (key 7) through real key_dispatch_hook (0x00ce82). */
    jsr     @clear_main_state:24
    mov.b   #0x08, r0l              /* KEY_EVF_EDGE */
    mov.b   r0l, @0xff200f:32
    mov.b   #7, r0l
    mov.b   r0l, @cfg_scan_key
    mov.b   #0x80, r0l              /* bit 7 = key 7 pressed in debounced_key_matrix[0] */
    mov.b   r0l, @0xff2410:32
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @cnt_key_press, r0l
    mov.b   r0l, @(out_buf + 1)

    /* Scenario 2: [F] held (state=1, active_key=1) + [A] (key 2) multi-press chord. */
    jsr     @clear_main_state:24
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_key_multi
    mov.b   #0x02, r0l              /* KEY_EVF_MULTI */
    mov.b   r0l, @0xff200f:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32       /* state = 1 (holding first key) */
    mov.b   r0l, @0xff2409:32       /* active_key_code = 1 ([F]) */
    mov.b   #0x06, r0l              /* bits 1 & 2 pressed ([F] + [A]) */
    mov.b   r0l, @0xff2410:32
    mov.b   #2, r0l
    mov.b   r0l, @cfg_scan_key
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @cnt_key_multi, r0l
    mov.b   r0l, @(out_buf + 2)

    /* Scenario 3: [F] held + [CLAR] (key 4) multi-press chord. */
    jsr     @clear_main_state:24
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_key_multi
    mov.b   #0x02, r0l              /* KEY_EVF_MULTI */
    mov.b   r0l, @0xff200f:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32
    mov.b   r0l, @0xff2409:32
    mov.b   #0x12, r0l              /* bits 1 & 4 pressed ([F] + [CLAR]) */
    mov.b   r0l, @0xff2410:32
    mov.b   #4, r0l
    mov.b   r0l, @cfg_scan_key
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @cnt_key_multi, r0l
    mov.b   r0l, @(out_buf + 3)

    /* Scenario 4: MULTI knob CW click through real multi_knob_handler (0x00b902). */
    jsr     @clear_main_state:24
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_multi_adj
    mov.b   #0x10, r0l
    mov.b   r0l, @0xff2407:32       /* panel_enc2_raw */
    mov.b   #0x0f, r0l
    mov.b   r0l, @0xff241f:32       /* prev_enc2_raw (delta = +1) */
    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp
    jsr     @0x00b902:24
    jsr     @check_sp:24
    mov.b   @cnt_multi_adj, r0l
    mov.b   r0l, @(out_buf + 4)

    /* Scenario 5a: Operating payload tail (0x022f62..0x022fae) on RX. */
    jsr     @clear_main_state:24
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2011:32       /* wait_display_flags (RX) */
    mov.b   r0l, @0xfffba4:32       /* io_phdr (unkeyed) */
    mov.b   r0l, @0xff2c2e:32       /* panel_meter_mode_byte = PO */
    mov.b   #0x77, r0l
    mov.b   r0l, @0xff2448:32       /* tx_meter_swr_bar */
    mov.b   #0xaa, r0l
    mov.b   r0l, @0xff253c:32
    mov.b   r0l, @0xff253d:32
    mov.l   #0x00ff2510, er2        /* exact staging tail pointer: +0x1c+0x0a = 0xff2536 */
    mov.l   er7, @saved_sp
    jsr     @0x022f62:24
    jsr     @check_sp:24
    mov.b   @0xff253c:32, r0l
    mov.b   r0l, @(out_buf + 5)
    mov.b   @0xff253d:32, r0l
    mov.b   r0l, @(out_buf + 6)

    /* Scenario 5b: Operating payload tail on TX (wait_display bit 7 + io_phdr bit 2, PO -> SWR). */
    jsr     @clear_main_state:24
    mov.b   #0x80, r0l
    mov.b   r0l, @0xff2011:32       /* wait_display_flags bit 7 = TX display active */
    mov.b   #0x04, r0l
    mov.b   r0l, @0xfffba4:32       /* io_phdr bit 2 = hardware PTT active */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2c2e:32       /* panel_meter_mode_byte = PO */
    mov.b   #0x77, r0l
    mov.b   r0l, @0xff2448:32       /* tx_meter_swr_bar */
    mov.l   #0x00ff2510, er2
    mov.l   er7, @saved_sp
    jsr     @0x022f62:24
    jsr     @check_sp:24
    mov.b   @0xff253c:32, r0l
    mov.b   r0l, @(out_buf + 7)
    mov.b   @0xff253d:32, r0l
    mov.b   r0l, @(out_buf + 8)

    mov.b   @cnt_status_badge, r0l
    mov.b   r0l, @(out_buf + 9)
    mov.b   @all_sp_ok, r0l
    mov.b   r0l, @(out_buf + 0)

    mov.l   #1, er0
    mov.l   #out_buf, er1
    mov.l   #16, er2
    jsr     @0xc7:24

    mov.l   #1, er0
    mov.l   #done_marker, er1
    mov.l   #11, er2
    jsr     @0xc7:24

    mov.b   #37, r0h
    xor.b   r0l, r0l
    mov.w   #0xdead, r1
    mov.w   #0xbeef, r2
    sleep

    .section .fixture.data,"aw"
    .balign 4
saved_sp:         .long 0
all_sp_ok:        .byte 0
cfg_scan_key:     .byte 0
cnt_key_press:    .byte 0
cnt_key_multi:    .byte 0
cnt_multi_adj:    .byte 0
cnt_status_badge: .byte 0
    .balign 4
out_buf:          .space 16
done_marker:      .ascii "PSIMMDONE!\n"
