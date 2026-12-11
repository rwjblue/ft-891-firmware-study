/* H8SX patched-MAIN end-to-end execution harness with virtual 32 KiB FRAM.
 *
 * Executes real patched stock MAIN 01-10 slices + installed caves/pointer tables
 * across 7 multi-step behavioral scenarios:
 *   1. Unhooked key press (key 7) through real key_dispatch_hook (0x00ce82)
 *   2. [F] hold ergonomics & Shift preview (250 ms preview, 1.0 s -> 2.0 s hold
 *      extension, quiet preview release cancel, and 2.0 s stock long-hold)
 *   3. Menu-favorite program (long-hold [A] in menu browse) -> virtual FRAM ->
 *      simulated reboot (clear RAM cache) -> [F]+[A] recall from FRAM
 *   4. Soft-key paging ([F]+[CLAR] -> Page 1) -> virtual FRAM -> simulated reboot
 *      -> second [F]+[CLAR] restoring Page 0 from FRAM
 *   5. Idle & shifted MULTI knob (plain Dial 1 + [F]+MULTI Dial 2 + menu toast)
 *   6. Operating-screen payload tail (0x022f62..0x022fae) on RX and TX
 *   7. Operating-screen frame-stage hook (0x022280) with live stock bin8_to_bcd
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
    .global _stub_txw_clear
    .global _stub_cw_spot_stop
    .global _stub_multi_enc_read
    .global _stub_multi_adjust
    .global _stub_clear_temp_toast
    .global _stub_key_debounce
    .global _stub_key_edge_scan
    .global _stub_key_press
    .global _stub_key_short_rel
    .global _stub_key_long_hold
    .global _stub_key_repeat
    .global _stub_key_multi
    .global _stub_key_final_rel
    .global _stub_menu_edit_step
    .global _stub_menu_item_fmt
    .global _stub_atas_stop
    .global _stub_beep_click
    .global _stub_beep_confirm
    .global _stub_stage_operating_frame
    .global _stub_fmt_func_label
    .global _stub_build_toast
    .global _stub_fmt_242b0
    .global _stub_fmt_status_badge
    .global _stub_cw_beacon_stop
    .global _stub_apo_reset
    .global _stub_meter_vdd

/* Clean no-op boundary stubs (unpatched stock callees). */
_stub_fram_16e:
_stub_fram_170:
_stub_menu_save_if_dirty:
_stub_func_press:
_stub_func_release:
_stub_txw_clear:
_stub_cw_spot_stop:
_stub_clear_temp_toast:
_stub_key_debounce:
_stub_key_repeat:
_stub_key_final_rel:
_stub_atas_stop:
_stub_beep_click:
_stub_beep_confirm:
_stub_fmt_func_label:
_stub_build_toast:
_stub_fmt_242b0:
_stub_cw_beacon_stop:
_stub_apo_reset:
    rts

_stub_fram_read_block:
    /* Virtual 32 KiB FRAM read matching stock ABI (docs/studies/fram-io.md):
     * read r2 bytes from virtual_fram[r1 & 0x7fff] into @er3; return r1 += n,
     * r2 = 0, er3 += n, preserving er4..er6. */
    mov.l   er4, @-er7
.fr_loop:
    mov.w   r2, r2
    beq     .fr_done
    xor.l   er4, er4
    mov.w   r1, r4
    and.w   #0x7fff, r4
    add.l   #virtual_fram, er4
    mov.b   @er4, r0l
    mov.b   r0l, @er3
    inc.l   #1, er3
    inc.w   #1, r1
    dec.w   #1, r2
    bra     .fr_loop
.fr_done:
    mov.l   @er7+, er4
    rts

_stub_fram_write_block:
    /* Virtual 32 KiB FRAM write matching stock ABI: write r2 bytes from @er3
     * into virtual_fram[r1 & 0x7fff]; return r1 += n, r2 = 0, er3 += n. */
    mov.l   er4, @-er7
.fw_loop:
    mov.w   r2, r2
    beq     .fw_done
    xor.l   er4, er4
    mov.w   r1, r4
    and.w   #0x7fff, r4
    add.l   #virtual_fram, er4
    mov.b   @er3, r0l
    mov.b   r0l, @er4
    inc.l   #1, er3
    inc.w   #1, r1
    dec.w   #1, r2
    bra     .fw_loop
.fw_done:
    mov.l   @er7+, er4
    rts

_stub_multi_enc_read:
    rts

_stub_multi_adjust:
    mov.b   @cnt_multi_adj, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_multi_adj
    mov.w   #200, r0
    mov.w   r0, @0xff247a:32        /* arm softkey_focus_timer like stock adjust */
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

_stub_key_short_rel:
    mov.b   @cnt_key_short_rel, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_key_short_rel
    rts

_stub_key_long_hold:
    mov.b   @cnt_key_long_hold, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_key_long_hold
    rts

_stub_key_multi:
    mov.b   @cnt_key_multi, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_key_multi
    rts

_stub_menu_edit_step:
    mov.b   @cnt_menu_edit, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_menu_edit
    rts

_stub_menu_item_fmt:
    mov.b   @cnt_menu_fmt, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_menu_fmt
    mov.b   #0x35, r0l              /* '5' */
    mov.b   r0l, @(0:16, er3)
    mov.b   #0x30, r0l              /* '0' */
    mov.b   r0l, @(1:16, er3)
    mov.b   #0x57, r0l              /* 'W' */
    mov.b   r0l, @(2:16, er3)
    rts

_stub_stage_operating_frame:
    mov.b   @cnt_stage_op, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_stage_op
    rts

_stub_fmt_status_badge:
    mov.b   @cnt_status_badge, r0l
    inc.b   r0l
    mov.b   r0l, @cnt_status_badge
    rts

_stub_meter_vdd:
    /* Return 138 decivolts (13.8 V) in r0 for real stock bin8_to_bcd (0x02a6cc). */
    mov.w   #138, r0
    rts

/* Zero common MAIN state bytes before each scenario (leaves virtual_fram intact). */
clear_main_state:
    xor.b   r0l, r0l
    mov.b   r0l, @0xff200d:32       /* dial_motion_flags */
    mov.b   #0x08, r0l
    mov.b   r0l, @0xff200e:32       /* boot_link_ready_flags (bit 3 = ready) */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff200f:32       /* key_event_flags */
    mov.b   r0l, @0xff2011:32       /* wait_display_flags */
    mov.b   r0l, @0xff2012:32       /* vfo_synth_flags */
    mov.b   r0l, @0xff2015:32       /* rx_audio_mute_flags */
    mov.b   r0l, @0xff201b:32       /* tx_band_and_1750_flags */
    mov.b   r0l, @0xff201c:32       /* quick_dial_rounding_flags */
    mov.b   r0l, @0xff201d:32       /* cw_beacon_and_ui_flags */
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
    xor.w   r0, r0
    mov.w   r0, @0xff247a:32        /* softkey_focus_timer (16-bit) */
    mov.b   r0l, @0xff253c:32       /* 0x20 payload[168] */
    mov.b   r0l, @0xff253d:32       /* 0x20 payload[169] */
    mov.b   r0l, @0xff2548:32       /* 0x20 payload[180] */
    mov.b   r0l, @0xff2549:32       /* 0x20 payload[181] */
    mov.b   r0l, @0xff8cd6:32       /* menu_selected_index */
    mov.b   r0l, @0xff8cd7:32       /* menu_cursor_row */
    mov.b   r0l, @0xff8ced:32       /* softkey_and_scope_flags */
    mov.b   #1, r0l
    mov.b   r0l, @0xff8cee:32       /* soft_key_a (VOX, non-adjustable) */
    mov.b   #2, r0l
    mov.b   r0l, @0xff8cef:32       /* soft_key_b */
    mov.b   #3, r0l
    mov.b   r0l, @0xff8cf0:32       /* soft_key_c */
    rts

clear_patch_ram:
    /* Clear scratch patch RAM 0xff9000..0xff901f (simulates power-cycle RAM loss). */
    xor.b   r0l, r0l
    mov.l   #0x00ff9000, er1
    mov.b   #32, r2l
.cpr_loop:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .cpr_loop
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
    mov.b   r0l, @cnt_key_short_rel
    mov.b   r0l, @cnt_key_long_hold
    mov.b   r0l, @cnt_key_multi
    mov.b   r0l, @cnt_multi_adj
    mov.b   r0l, @cnt_menu_edit
    mov.b   r0l, @cnt_menu_fmt
    mov.b   r0l, @cnt_stage_op
    mov.b   r0l, @cnt_status_badge

    /* Initialize entire 32 KiB virtual FRAM to 0xFF (erased). */
    mov.l   #virtual_fram, er1
    mov.w   #0x8000, r2
    mov.b   #0xff, r0l
.init_fram:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.w   #1, r2
    bne     .init_fram

    jsr     @clear_patch_ram:24

    /* ---------------------------------------------------------------------
     * Scenario 1: Unhooked key press (key 7) through real key_dispatch_hook.
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    mov.b   #0x08, r0l              /* KEY_EVF_EDGE */
    mov.b   r0l, @0xff200f:32
    mov.b   #7, r0l
    mov.b   r0l, @cfg_scan_key
    mov.b   #0x80, r0l              /* bit 7 = key 7 pressed */
    mov.b   r0l, @0xff2410:32
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @cnt_key_press, r0l
    mov.b   r0l, @(out_buf + 1)

    /* ---------------------------------------------------------------------
     * Scenario 2a: [F] held >= 250 ms -> live Shift preview at 0x022f62.
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    jsr     @clear_patch_ram:24
    xor.l   er0, er0
    mov.l   er0, @0xff250a:32       /* op_softkey_3[0..3] */
    mov.l   er0, @0xff24bd:32       /* op_sub_text_line[0..3] */
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32       /* state = 1 */
    mov.b   r0l, @0xff2409:32       /* active_key = 1 ([F]) */
    mov.b   #140, r0l               /* <= 150 (>= 250 ms held) */
    mov.b   r0l, @0xff240b:32
    mov.l   #0x00ff2510, er2        /* payload_base (0xff2494) + 124 */
    mov.l   er7, @saved_sp
    jsr     @0x022f62:24
    jsr     @check_sp:24
    mov.l   @0xff250a:32, er0
    mov.l   er0, @(out_buf + 8)
    mov.l   @0xff24bd:32, er0
    mov.l   er0, @(out_buf + 12)

    /* ---------------------------------------------------------------------
     * Scenario 2b: [F] first 1.0 s expiry -> key-bus extends to 2.0 s.
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    jsr     @clear_patch_ram:24
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_key_long_hold
    mov.b   #0x02, r0l              /* KEY_TICK_5MS_BIT */
    mov.b   r0l, @0xff200d:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32       /* state = 1 */
    mov.b   r0l, @0xff2409:32       /* active_key = 1 ([F]) */
    mov.b   r0l, @0xff240b:32       /* key_hold_timer = 1 -> decrements to 0 */
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @0xff9016:32, r0l       /* kb_f_hold_flags (expect 1) */
    mov.b   r0l, @(out_buf + 2)
    mov.b   @0xff240b:32, r0l       /* key_hold_timer (expect 200) */
    mov.b   r0l, @(out_buf + 3)
    mov.b   @cnt_key_long_hold, r0l /* expect 0 (extended, not stock Menu) */
    mov.b   r0l, @(out_buf + 4)

    /* ---------------------------------------------------------------------
     * Scenario 2c: [F] release while in preview -> quiet cancel (no F-LIST).
     * --------------------------------------------------------------------- */
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_key_short_rel
    mov.b   #0x0c, r0l              /* KEY_EVF_EDGE | KEY_EVF_ALL_RELEASED */
    mov.b   r0l, @0xff200f:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32
    mov.b   r0l, @0xff2409:32
    mov.b   #190, r0l               /* non-zero timer in phase 2 */
    mov.b   r0l, @0xff240b:32
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @0xff9016:32, r0l       /* kb_f_hold_flags (expect 0) */
    mov.b   r0l, @(out_buf + 5)
    mov.b   @cnt_key_short_rel, r0l /* expect 0 (suppressed F-LIST) */
    mov.b   r0l, @(out_buf + 6)

    /* ---------------------------------------------------------------------
     * Scenario 2d: [F] second 1.0 s expiry (2.0 s total) -> stock long-hold.
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_key_long_hold
    mov.b   #1, r0l
    mov.b   r0l, @0xff9016:32       /* already in phase 2 */
    mov.b   #0x02, r0l              /* KEY_TICK_5MS_BIT */
    mov.b   r0l, @0xff200d:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32
    mov.b   r0l, @0xff2409:32
    mov.b   r0l, @0xff240b:32       /* timer = 1 -> 0 */
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @cnt_key_long_hold, r0l /* expect 1 (stock Menu opened) */
    mov.b   r0l, @(out_buf + 7)

    /* ---------------------------------------------------------------------
     * Scenario 3: menu-favorites save in Menu browse -> reboot -> [F]+[A] recall.
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    jsr     @clear_patch_ram:24
    mov.b   #0x08, r0l              /* radio_mode_flags = Menu browse */
    mov.b   r0l, @0xff2023:32
    mov.b   #0x42, r0l              /* menu_selected_index = 0x42 */
    mov.b   r0l, @0xff8cd6:32
    mov.b   #0x02, r0l              /* KEY_TICK_5MS_BIT */
    mov.b   r0l, @0xff200d:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32       /* state = 1 */
    mov.b   #2, r0l
    mov.b   r0l, @0xff2409:32       /* active_key = 2 ([A]) */
    mov.b   #1, r0l
    mov.b   r0l, @0xff240b:32       /* timer = 1 -> long hold */
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24

    /* Inspect virtual FRAM 0x5800..0x5801 directly. */
    mov.l   #virtual_fram + 0x5800, er1
    mov.b   @er1+, r0l
    mov.b   r0l, @(out_buf + 16)    /* expect 'F' (0x46) */
    mov.b   @er1, r0l
    mov.b   r0l, @(out_buf + 17)    /* expect 0x42 */

    /* Simulate reboot (wipe RAM cache, keep virtual FRAM) and recall via [F]+[A]. */
    jsr     @clear_main_state:24
    jsr     @clear_patch_ram:24
    mov.b   #0x0a, r0l              /* KEY_EVF_EDGE | KEY_EVF_MULTI */
    mov.b   r0l, @0xff200f:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32       /* state = 1 */
    mov.b   r0l, @0xff2409:32       /* active_key = 1 ([F]) */
    mov.b   #0x06, r0l              /* bits 1 & 2 ([F] + [A]) */
    mov.b   r0l, @0xff2410:32
    mov.b   #2, r0l
    mov.b   r0l, @cfg_scan_key
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @0xff8cd6:32, r0l       /* recalled menu_selected_index (expect 0x42) */
    mov.b   r0l, @(out_buf + 18)
    mov.b   @0xff2023:32, r0l       /* recalled radio_mode_flags (expect 0x08) */
    mov.b   r0l, @(out_buf + 19)

    /* ---------------------------------------------------------------------
     * Scenario 4: softkey-pages [F]+[CLAR] -> Page 1 -> reboot -> Page 0.
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    jsr     @clear_patch_ram:24
    mov.b   #0x0a, r0l              /* KEY_EVF_EDGE | KEY_EVF_MULTI */
    mov.b   r0l, @0xff200f:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32
    mov.b   r0l, @0xff2409:32
    mov.b   #0x12, r0l              /* bits 1 & 4 ([F] + [CLAR]) */
    mov.b   r0l, @0xff2410:32
    mov.b   #4, r0l
    mov.b   r0l, @cfg_scan_key
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @0xff8cee:32, r0l       /* expect 10 (WDH) */
    mov.b   r0l, @(out_buf + 20)
    mov.b   @0xff8cef:32, r0l       /* expect 12 (DNR) */
    mov.b   r0l, @(out_buf + 21)
    mov.b   @0xff8cf0:32, r0l       /* expect 3 (MON) */
    mov.b   r0l, @(out_buf + 22)

    /* Simulate reboot (wipe RAM cache, keep virtual FRAM) and toggle back to Page 0. */
    jsr     @clear_main_state:24
    jsr     @clear_patch_ram:24
    mov.b   #10, r0l
    mov.b   r0l, @0xff8cee:32
    mov.b   #12, r0l
    mov.b   r0l, @0xff8cef:32
    mov.b   #3, r0l
    mov.b   r0l, @0xff8cf0:32
    mov.b   #0x0a, r0l              /* KEY_EVF_EDGE | KEY_EVF_MULTI */
    mov.b   r0l, @0xff200f:32
    mov.b   #1, r0l
    mov.b   r0l, @0xff2408:32
    mov.b   r0l, @0xff2409:32
    mov.b   #0x12, r0l              /* bits 1 & 4 ([F] + [CLAR]) */
    mov.b   r0l, @0xff2410:32
    mov.b   #4, r0l
    mov.b   r0l, @cfg_scan_key
    mov.l   er7, @saved_sp
    jsr     @0x00ce82:24
    jsr     @check_sp:24
    mov.b   @0xff8cee:32, r0l       /* expect 1 */
    mov.b   r0l, @(out_buf + 23)
    mov.b   @0xff8cef:32, r0l       /* expect 2 */
    mov.b   r0l, @(out_buf + 24)
    mov.b   @0xff8cf0:32, r0l       /* expect 3 */
    mov.b   r0l, @(out_buf + 25)

    /* ---------------------------------------------------------------------
     * Scenario 5a: idle-multi Dial 1 (plain idle MULTI CW -> WDH adjust).
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    jsr     @clear_patch_ram:24
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_multi_adj
    mov.b   #0x10, r0l
    mov.b   r0l, @0xff2422:32       /* panel_enc2_raw */
    mov.b   #0x0f, r0l
    mov.b   r0l, @0xff2421:32       /* multi_knob_prev_raw (delta = +1) */
    mov.l   er7, @saved_sp
    jsr     @0x00b902:24
    jsr     @check_sp:24
    mov.b   @cnt_multi_adj, r0l
    mov.b   r0l, @(out_buf + 26)

    /* ---------------------------------------------------------------------
     * Scenario 5b+c: idle-multi Dial 2 ([F] + MULTI CW -> Menu 16-01 + toast).
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_menu_edit
    mov.b   r0l, @cnt_menu_fmt
    mov.b   #1, r0l
    mov.b   r0l, @0xff2409:32       /* active_key = 1 ([F]) */
    mov.b   #0x02, r0l
    mov.b   r0l, @0xff2410:32       /* debounced_key_matrix = [0x02, 0, 0, 0] */
    mov.b   #0x10, r0l
    mov.b   r0l, @0xff2422:32
    mov.b   #0x0f, r0l
    mov.b   r0l, @0xff2421:32
    mov.l   er7, @saved_sp
    jsr     @0x00b902:24
    jsr     @check_sp:24
    mov.b   @cnt_menu_edit, r0l
    mov.b   r0l, @(out_buf + 27)
    mov.b   @0xff200f:32, r0l       /* key_event_flags bit 0 = suppress [F] release */
    and.b   #0x01, r0l
    mov.b   r0l, @(out_buf + 29)

    /* Immediately run payload tail (0x022f62..0x022fae) so _im_toast_overlay runs! */
    mov.l   #0x00ff2510, er2
    mov.l   er7, @saved_sp
    jsr     @0x022f62:24
    jsr     @check_sp:24
    mov.b   @cnt_menu_fmt, r0l
    mov.b   r0l, @(out_buf + 28)

    /* ---------------------------------------------------------------------
     * Scenario 6a: Operating payload tail (0x022f62..0x022fae) on RX.
     * --------------------------------------------------------------------- */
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
    mov.l   #0x00ff2510, er2
    mov.l   er7, @saved_sp
    jsr     @0x022f62:24
    jsr     @check_sp:24
    mov.b   @0xff253c:32, r0l
    mov.b   r0l, @(out_buf + 30)
    mov.b   @0xff253d:32, r0l
    mov.b   r0l, @(out_buf + 31)

    /* ---------------------------------------------------------------------
     * Scenario 6b: Operating payload tail on TX (PO + SWR=0x77 -> 0x82, 0x77).
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    mov.b   #0x80, r0l
    mov.b   r0l, @0xff2011:32       /* wait_display_flags bit 7 = TX */
    mov.b   #0x04, r0l
    mov.b   r0l, @0xfffba4:32       /* io_phdr bit 2 = PTT */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff2c2e:32       /* panel_meter_mode_byte = PO */
    mov.b   #0x77, r0l
    mov.b   r0l, @0xff2448:32       /* tx_meter_swr_bar */
    mov.l   #0x00ff2510, er2
    mov.l   er7, @saved_sp
    jsr     @0x022f62:24
    jsr     @check_sp:24
    mov.b   @0xff253c:32, r0l
    mov.b   r0l, @(out_buf + 32)
    mov.b   @0xff253d:32, r0l
    mov.b   r0l, @(out_buf + 33)

    /* ---------------------------------------------------------------------
     * Scenario 7: Operating-screen frame-stage hook at 0x022280 (voltmeter).
     *   Reads the 24-bit jsr target at 0x022280 (stock 0x0225a2 or patched
     *   0x02f130) and invokes it. With voltmeter stacked, runs real stock
     *   bin8_to_bcd (0x02a6cc) on 138 -> writes (0x01, 0x38) at 0xff2548..49.
     * --------------------------------------------------------------------- */
    jsr     @clear_main_state:24
    xor.b   r0l, r0l
    mov.b   r0l, @cnt_stage_op
    mov.l   @0x022280:24, er0
    and.l   #0x00ffffff, er0
    mov.l   er7, @saved_sp
    jsr     @er0
    jsr     @check_sp:24
    mov.b   @0xff2548:32, r0l
    mov.b   r0l, @(out_buf + 34)
    mov.b   @0xff2549:32, r0l
    mov.b   r0l, @(out_buf + 35)
    mov.b   @cnt_stage_op, r0l
    mov.b   r0l, @(out_buf + 36)

    mov.b   @cnt_status_badge, r0l
    mov.b   r0l, @(out_buf + 37)
    mov.b   @all_sp_ok, r0l
    mov.b   r0l, @(out_buf + 0)

    mov.l   #1, er0
    mov.l   #out_buf, er1
    mov.l   #40, er2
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
virtual_fram:     .space 0x8000
    .balign 4
saved_sp:         .long 0
all_sp_ok:        .byte 0
cfg_scan_key:     .byte 0
cnt_key_press:    .byte 0
cnt_key_short_rel:.byte 0
cnt_key_long_hold:.byte 0
cnt_key_multi:    .byte 0
cnt_multi_adj:    .byte 0
cnt_menu_edit:    .byte 0
cnt_menu_fmt:     .byte 0
cnt_stage_op:     .byte 0
cnt_status_badge: .byte 0
    .balign 4
out_buf:          .space 40
done_marker:      .ascii "PSIMMDONE!\n"
