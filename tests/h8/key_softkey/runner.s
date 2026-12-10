/* Differential H8SX runner for MAIN 01-10 downstream key/soft-key/CLAR dispatch. */
    .h8300sx

    .macro SIMPLE_STUB sec, id
    .section \sec,"ax"
    jmp     @_stub_body_\id:24
    .section .fixture,"ax"
_stub_body_\id:
    mov.b   #\id, r0l
    jsr     @log_call:24
    rts
    .endm

    .macro ARG_STUB sec, id
    .section \sec,"ax"
    jmp     @_stub_body_\id:24
    .section .fixture,"ax"
_stub_body_\id:
    mov.b   r0l, @last_arg_r0l
    mov.b   #\id, r0l
    jsr     @log_call:24
    rts
    .endm

    .macro COND_C_STUB sec, id, bit
    .section \sec,"ax"
    jmp     @_stub_body_\id:24
    .section .fixture,"ax"
_stub_body_\id:
    mov.b   #\id, r0l
    jsr     @log_call:24
    mov.b   @cfg_cond_flags, r0l
    btst    #\bit, r0l
    beq     .Lcc_clr_\id
    orc     #0x01, ccr
    rts
.Lcc_clr_\id:
    andc    #0xfe, ccr
    rts
    .endm

    .macro ARG_COND_C_STUB sec, id, bit
    .section \sec,"ax"
    jmp     @_stub_body_\id:24
    .section .fixture,"ax"
_stub_body_\id:
    mov.b   r0l, @last_arg_r0l
    mov.b   #\id, r0l
    jsr     @log_call:24
    mov.b   @cfg_cond_flags, r0l
    btst    #\bit, r0l
    beq     .Lacc_clr_\id
    orc     #0x01, ccr
    rts
.Lacc_clr_\id:
    andc    #0xfe, ccr
    rts
    .endm

    .macro COND_Z_STUB sec, id, bit
    .section \sec,"ax"
    jmp     @_stub_body_\id:24
    .section .fixture,"ax"
_stub_body_\id:
    mov.b   #\id, r0l
    jsr     @log_call:24
    mov.b   @cfg_cond_flags, r0l
    btst    #\bit, r0l
    /* btst sets Z=1 when bit is 0, Z=0 when bit is 1. */
    rts
    .endm

    SIMPLE_STUB .stub_fram_152,       1
    SIMPLE_STUB .stub_fram_16c,       2
    SIMPLE_STUB .stub_fram_16e,       3
    SIMPLE_STUB .stub_fram_170,       4
    SIMPLE_STUB .stub_vfo_save_clar,  5
    COND_Z_STUB .stub_mem_has_ch,     6, 5
    SIMPLE_STUB .stub_vfo_load_a,     7
    SIMPLE_STUB .stub_vfo_store_work, 8
    SIMPLE_STUB .stub_vfo_mark_dirty, 9
    SIMPLE_STUB .stub_mem_clar_prep,  10
    SIMPLE_STUB .stub_popup_mtr_cls,  11
    SIMPLE_STUB .stub_popup_aux_cls,  12
    COND_C_STUB .stub_popup_chk_a,    13, 2
    COND_C_STUB .stub_popup_chk_b,    14, 3
    COND_C_STUB .stub_popup_chk_abc,  15, 0
    ARG_COND_C_STUB .stub_func_valid, 16, 1
    SIMPLE_STUB .stub_scope_a_press,  17
    SIMPLE_STUB .stub_scope_b_press,  18
    SIMPLE_STUB .stub_scope_b_rel,    19
    SIMPLE_STUB .stub_scope_b_hold,   20
    SIMPLE_STUB .stub_scope_c_press,  21
    SIMPLE_STUB .stub_cw_edit_a,      22
    SIMPLE_STUB .stub_cw_edit_b,      23
    SIMPLE_STUB .stub_cw_edit_c,      24
    SIMPLE_STUB .stub_list_a,         25
    SIMPLE_STUB .stub_list_b,         26
    SIMPLE_STUB .stub_list_c,         27
    SIMPLE_STUB .stub_aux1a_a,        28
    SIMPLE_STUB .stub_aux1a_c,        29
    SIMPLE_STUB .stub_qmb_a,          30

    /* 0x0054e4 (QMB B) is 2 B before 0x0054e6 (QMB C): 2-byte bra to 0x0054d0 trampoline. */
    .section .stub_qmb_b,"ax"
    bra     _qmb_b_tramp
    .section .stub_qmb_b_tramp,"ax"
_qmb_b_tramp:
    jmp     @_stub_body_31:24
    .section .fixture,"ax"
_stub_body_31:
    mov.b   #31, r0l
    jsr     @log_call:24
    rts

    SIMPLE_STUB .stub_qmb_c,          32
    SIMPLE_STUB .stub_qmb_c_rel,      33
    SIMPLE_STUB .stub_qmb_c_hold,     34
    ARG_STUB    .stub_func_press,     35
    ARG_STUB    .stub_func_short_rel, 36
    ARG_STUB    .stub_func_long_hold, 37
    ARG_STUB    .stub_func_repeat,    38
    ARG_STUB    .stub_func_multi,     39
    ARG_STUB    .stub_func_final_rel, 40
    COND_C_STUB .stub_mem_clar_chk,   41, 6
    ARG_STUB    .stub_softkey_clar,   42
    ARG_STUB    .stub_softkey_sel,    43
    SIMPLE_STUB .stub_softkey_cycle,  44
    SIMPLE_STUB .stub_toast_clear,    45
    COND_C_STUB .stub_align_clar,     46, 7
    SIMPLE_STUB .stub_menu_clar_cncl, 47
    SIMPLE_STUB .stub_beep_click,     48
    SIMPLE_STUB .stub_beep_confirm,   49
    SIMPLE_STUB .stub_beep_error,     50
    SIMPLE_STUB .stub_scan_stop,      51
    SIMPLE_STUB .stub_ui_idle_tick,   52
    COND_Z_STUB .stub_tx_active_chk,  53, 4

    .section .fixture,"ax"
    .global _start

log_call:
    mov.l   er1, @-er7
    mov.l   er2, @-er7
    mov.b   @call_count, r1l
    cmp.b   #20, r1l
    bcc     .lc_full
    xor.l   er2, er2
    mov.b   r1l, r2l
    inc.b   r1l
    mov.b   r1l, @call_count
    add.l   #call_log, er2
    mov.b   r0l, @er2
.lc_full:
    mov.l   @er7+, er2
    mov.l   @er7+, er1
    rts

_start:
    mov.l   #0x80000, er7
    mov.l   @input_vectors, er0
    mov.l   er0, @rem_count
    mov.l   #input_vectors + 4, er0
    mov.l   er0, @cur_vec_ptr

.vec_loop:
    mov.l   @rem_count, er0
    beq     .all_done:16

    xor.b   r0l, r0l
    mov.b   r0l, @call_count
    mov.b   r0l, @last_arg_r0l
    mov.l   #call_log, er1
    mov.b   #20, r2l
.clr_calls:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .clr_calls

    /* Load 28-byte input vector into MAIN RAM. */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(0:16, er3), r0l
    mov.b   r0l, @cur_op
    mov.b   @(1:16, er3), r0l
    mov.b   r0l, @_ram_active_key_code:32
    mov.b   @(2:16, er3), r0l
    mov.b   r0l, @_ram_key_event_flags:32
    mov.b   @(3:16, er3), r0l
    mov.b   r0l, @_ram_flags_201a:32
    mov.b   @(4:16, er3), r0l
    mov.b   r0l, @_ram_radio_mode_flags:32
    mov.b   @(5:16, er3), r0l
    mov.b   r0l, @_ram_cw_edit_and_list_flags:32
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @_ram_flags_2026:32
    mov.b   @(7:16, er3), r0l
    mov.b   r0l, @_ram_tuner_active_flags:32
    mov.b   @(8:16, er3), r0l
    mov.b   r0l, @_ram_panel_popup_screen_flags:32
    mov.b   @(9:16, er3), r0l
    mov.b   r0l, @_ram_panel_list_screen_flags:32
    mov.b   @(10:16, er3), r0l
    mov.b   r0l, @_ram_panel_special_mode_flags:32
    mov.b   @(11:16, er3), r0l
    mov.b   r0l, @_ram_flags_2054:32
    mov.b   @(12:16, er3), r0l
    mov.b   r0l, @_ram_clarifier_flags:32
    mov.b   @(13:16, er3), r0l
    mov.b   r0l, @_ram_active_function_id:32
    mov.b   @(14:16, er3), r0l
    mov.b   r0l, @_ram_softkey_pressed_slot:32
    mov.b   @(15:16, er3), r0l
    mov.b   r0l, @_ram_vfo_memory_mode_flags:32
    mov.b   @(16:16, er3), r0l
    mov.b   r0l, @_ram_softkey_and_scope_flags:32
    mov.b   @(17:16, er3), r0l
    mov.b   r0l, @_ram_soft_key_a:32
    mov.b   @(18:16, er3), r0l
    mov.b   r0l, @_ram_soft_key_b:32
    mov.b   @(19:16, er3), r0l
    mov.b   r0l, @_ram_soft_key_c:32
    mov.b   @(20:16, er3), r0l
    mov.b   r0l, @_ram_func_grid_page_index:32

    /* Copy 6 page cursor bytes (21..26) to 0xff8cf2..0xff8cf7. */
    mov.b   @(21:16, er3), r0l
    mov.b   r0l, @(_ram_page_cursors + 0):32
    mov.b   @(22:16, er3), r0l
    mov.b   r0l, @(_ram_page_cursors + 1):32
    mov.b   @(23:16, er3), r0l
    mov.b   r0l, @(_ram_page_cursors + 2):32
    mov.b   @(24:16, er3), r0l
    mov.b   r0l, @(_ram_page_cursors + 3):32
    mov.b   @(25:16, er3), r0l
    mov.b   r0l, @(_ram_page_cursors + 4):32
    mov.b   @(26:16, er3), r0l
    mov.b   r0l, @(_ram_page_cursors + 5):32
    mov.b   @(27:16, er3), r0l
    mov.b   r0l, @cfg_cond_flags

    mov.l   #0x11223344, er4
    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    mov.b   @cur_op, r0l
    cmp.b   #0, r0l
    beq     .do_grid_cursor
    cmp.b   #1, r0l
    beq     .do_grid_bounds
    cmp.b   #2, r0l
    beq     .do_press
    cmp.b   #3, r0l
    beq     .do_short_rel
    cmp.b   #4, r0l
    beq     .do_long_hold
    cmp.b   #5, r0l
    beq     .do_repeat
    cmp.b   #6, r0l
    beq     .do_multi
    bra     .do_final_rel

.do_grid_cursor:
    jsr     @0x0042e0:24
    xor.b   r0h, r0h
    bra     .after_call

.do_grid_bounds:
    jsr     @0x00569e:24
    bra     .after_call

.do_press:
    jsr     @0x00d23c:24
    xor.w   r0, r0
    bra     .after_call

.do_short_rel:
    jsr     @0x00d2c8:24
    xor.w   r0, r0
    bra     .after_call

.do_long_hold:
    jsr     @0x00d354:24
    xor.w   r0, r0
    bra     .after_call

.do_repeat:
    jsr     @0x00d3e0:24
    xor.w   r0, r0
    bra     .after_call

.do_multi:
    jsr     @0x00d46c:24
    xor.w   r0, r0
    bra     .after_call

.do_final_rel:
    jsr     @0x00d4f8:24
    xor.w   r0, r0

.after_call:
    /* Pack 28-byte output record into out_rec. */
    mov.b   r0l, @(out_rec + 0)
    mov.b   r0h, @(out_rec + 1)
    mov.b   @_ram_key_event_flags:32, r0l
    mov.b   r0l, @(out_rec + 2)
    mov.b   @_ram_panel_popup_screen_flags:32, r0l
    mov.b   r0l, @(out_rec + 3)
    mov.b   @_ram_clarifier_flags:32, r0l
    mov.b   r0l, @(out_rec + 4)
    mov.b   @_ram_active_function_id:32, r0l
    mov.b   r0l, @(out_rec + 5)
    mov.b   @_ram_softkey_pressed_slot:32, r0l
    mov.b   r0l, @(out_rec + 6)
    mov.b   @_ram_vfo_memory_mode_flags:32, r0l
    mov.b   r0l, @(out_rec + 7)
    mov.b   @_ram_softkey_and_scope_flags:32, r0l
    mov.b   r0l, @(out_rec + 8)
    mov.b   @_ram_soft_key_a:32, r0l
    mov.b   r0l, @(out_rec + 9)
    mov.b   @_ram_soft_key_b:32, r0l
    mov.b   r0l, @(out_rec + 10)
    mov.b   @_ram_soft_key_c:32, r0l
    mov.b   r0l, @(out_rec + 11)
    mov.b   @last_arg_r0l, r0l
    mov.b   r0l, @(out_rec + 12)

    mov.b   #1, r0l
    cmp.l   #0x11223344, er4
    bne     .regs_bad
    cmp.l   #0x55667788, er5
    bne     .regs_bad
    cmp.l   #0x99aabbcc, er6
    bne     .regs_bad
    mov.l   @saved_sp, er1
    cmp.l   er1, er7
    beq     .regs_ok
.regs_bad:
    xor.b   r0l, r0l
.regs_ok:
    mov.b   r0l, @(out_rec + 13)
    mov.b   @call_count, r0l
    mov.b   r0l, @(out_rec + 14)
    xor.b   r0l, r0l
    mov.b   r0l, @(out_rec + 15)

    mov.l   #call_log, er0
    mov.l   #out_rec + 16, er1
    mov.b   #20, r2l
.copy_calls_out:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_calls_out

    mov.l   #1, er0
    mov.l   #out_rec, er1
    mov.l   #36, er2
    jsr     @0xc7:24

    mov.l   @cur_vec_ptr, er0
    add.l   #28, er0
    mov.l   er0, @cur_vec_ptr
    mov.l   @rem_count, er0
    dec.l   #1, er0
    mov.l   er0, @rem_count
    bra     .vec_loop:16

.all_done:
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
cur_vec_ptr:    .long 0
rem_count:      .long 0
saved_sp:       .long 0
cur_op:         .byte 0
cfg_cond_flags: .byte 0
last_arg_r0l:   .byte 0
call_count:     .byte 0
    .balign 4
call_log:       .space 20
    .balign 4
out_rec:        .space 36
done_marker:    .ascii "KEYSKDONE!\n"

    .section .input,"a"
input_vectors:
    .incbin "vectors.local"
