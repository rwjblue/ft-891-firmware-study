/* Differential H8SX runner for MAIN 01-10 toast overlay & menu edit/save. */
    .h8300sx

    .macro SIMPLE_STUB sec, id
    .section \sec,"ax"
    jmp     @_stub_body_\id:24
    .section .fixture,"ax"
_stub_body_\id:
    mov.l   er0, @-er7
    mov.b   #\id, r0l
    jsr     @log_call:24
    mov.l   @er7+, er0
    rts
    .endm

    SIMPLE_STUB .stub_fram_save_156,  1
    SIMPLE_STUB .stub_fram_save_menu, 2
    SIMPLE_STUB .stub_sched_reset,    3
    SIMPLE_STUB .stub_vfo_mark_ref,   4
    SIMPLE_STUB .stub_menu_inc,       5
    SIMPLE_STUB .stub_menu_dec,       6
    SIMPLE_STUB .stub_vfo_load_tx,    7
    SIMPLE_STUB .stub_vfo_load_act,   8
    SIMPLE_STUB .stub_status_ovl,     14
    SIMPLE_STUB .stub_tail_aux,       15

    .section .stub_moni_level,"ax"
    mov.b   #9, r0l
    jsr     @log_call:24
    mov.b   @cfg_moni_level, r0l
    rts

    .section .stub_agc_state,"ax"
    mov.b   #10, r0l
    jsr     @log_call:24
    mov.b   @cfg_agc_state, r0l
    rts

    .section .stub_width_lookup,"ax"
    mov.b   #11, r0l
    jsr     @log_call:24
    mov.w   @cfg_width_hz, r1
    rts

    .section .stub_get_op_mode,"ax"
    mov.b   #12, r0l
    jsr     @log_call:24
    mov.b   @cfg_op_mode, r0l
    rts

    .section .stub_get_rx_mode,"ax"
    mov.b   #13, r0l
    jsr     @log_call:24
    mov.b   @cfg_rx_mode, r0l
    rts

    /* Exact DAA-free BCD stubs for bin16_to_bcd (0x02a6c8) and bin8_to_bcd (0x02a6cc).
     * GNU GDB h8300-elf-run 17.2-cw1 has a bug in DAA when H=1 and low_nibble<=3
     * with high_nibble>=0xA (e.g. bin16_to_bcd(226) -> 0x0220 instead of 0x0226).
     * These stubs match the exact stock ABI (input r0/r0l -> packed BCD in r4l:r1,
     * clobbering r0, er2, er3, r4h; preserving er5, er6, er7). */
    .section .stub_bin16_bcd,"ax"
    jmp     @_bin16_bcd_body:24
    .section .stub_bin8_bcd,"ax"
    jmp     @_bin8_bcd_body:24

    .section .fixture,"ax"
_bin8_bcd_body:
    and.w   #0x00ff, r0
_bin16_bcd_body:
    extu.l  er0
    /* d0 = er0 % 10, er0 /= 10 */
    mov.w   #10, r2
    divxu.w r2, er0
    mov.w   e0, r3
    mov.b   r3l, r1l
    extu.l  er0
    /* d1 */
    divxu.w r2, er0
    mov.w   e0, r3
    shll.b  r3l
    shll.b  r3l
    shll.b  r3l
    shll.b  r3l
    or.b    r3l, r1l
    extu.l  er0
    /* d2 */
    divxu.w r2, er0
    mov.w   e0, r3
    mov.b   r3l, r1h
    extu.l  er0
    /* d3 */
    divxu.w r2, er0
    mov.w   e0, r3
    shll.b  r3l
    shll.b  r3l
    shll.b  r3l
    shll.b  r3l
    or.b    r3l, r1h
    extu.l  er0
    /* d4 (ten-thousands digit in r4l) */
    divxu.w r2, er0
    mov.w   e0, r4
    xor.b   r4h, r4h
    mov.l   #0xdeadbeef, er3
    rts

    .section .stub_memcpy_bytes,"ax"
    /* memcpy_bytes (0x02a7d6): er1=src, er2=dst, r0h=len; preserves er3, er4-er6. */
    mov.l   er0, @-er7
    mov.l   er1, @-er7
    mov.l   er2, @-er7
    mov.l   er3, @-er7

    /* Compute dst_off = er2 - toast_buf into r3l. */
    mov.l   er2, er3
    sub.l   #toast_buf, er3

    mov.b   @mc_count, r0l
    cmp.b   #2, r0l
    bcc     .mc_fill
    inc.b   r0l
    mov.b   r0l, @mc_count
    dec.b   r0l
    bne     .mc_slot1
    mov.l   er1, @mc0_src
    mov.b   r3l, @mc0_off
    mov.b   r0h, @mc0_len
    bra     .mc_fill
.mc_slot1:
    mov.l   er1, @mc1_src
    mov.b   r3l, @mc1_off
    mov.b   r0h, @mc1_len

.mc_fill:
    /* Write deterministic placeholder (0xE0 | (len & 0x1F)) without reading stock ROM strings. */
    mov.b   r0h, r1l
    beq     .mc_done
    mov.b   r0h, r1h
    and.b   #0x1f, r1h
    or.b    #0xe0, r1h
.mc_loop:
    mov.b   r1h, @er2
    inc.l   #1, er2
    dec.b   r1l
    bne     .mc_loop
.mc_done:
    mov.l   @er7+, er3
    mov.l   @er7+, er2
    mov.l   @er7+, er1
    mov.l   @er7+, er0
    rts

    .section .fixture,"ax"
    .global _start

/* Log 1-byte call ID in r0l; preserves all registers except r0l. */
log_call:
    mov.l   er1, @-er7
    mov.l   er2, @-er7
    mov.b   @call_count, r1l
    cmp.b   #10, r1l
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

    /* Reset per-vector trace and fill toast_buf with 0xAA canary. */
    xor.b   r0l, r0l
    mov.b   r0l, @call_count
    mov.b   r0l, @mc_count
    xor.l   er0, er0
    mov.l   er0, @mc0_src
    mov.l   er0, @mc1_src
    mov.b   r0l, @mc0_off
    mov.b   r0l, @mc0_len
    mov.b   r0l, @mc1_off
    mov.b   r0l, @mc1_len

    mov.l   #call_log, er1
    mov.b   #10, r2l
.clr_calls:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .clr_calls

    mov.l   #toast_buf, er1
    mov.b   #0xaa, r0l
    mov.b   #28, r2l
.fill_toast:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .fill_toast

    /* Load vector fields from @cur_vec_ptr (28-byte input vector). */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(0:16, er3), r0l
    mov.b   r0l, @cur_op
    mov.b   @(1:16, er3), r0l
    mov.b   r0l, @_ram_radio_mode_flags:32
    mov.b   @(2:16, er3), r0l
    mov.b   r0l, @_ram_band_step_flags:32
    mov.b   @(3:16, er3), r0l
    mov.b   r0l, @_ram_cw_edit_and_list_flags:32
    mov.b   @(4:16, er3), r0l
    mov.b   r0l, @_ram_panel_popup_screen_flags:32
    mov.b   @(5:16, er3), r0l
    mov.b   r0l, @_ram_softkey_and_scope_flags:32
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @_ram_softkey_temp_func_id:32
    mov.b   @(7:16, er3), r0l
    mov.b   r0l, @_ram_softkey_focused_func_id:32
    mov.b   @(8:16, er3), r0l
    mov.b   r0l, @_ram_soft_key_a:32
    mov.b   @(9:16, er3), r0l
    mov.b   r0l, @_ram_soft_key_b:32
    mov.b   @(10:16, er3), r0l
    mov.b   r0l, @_ram_soft_key_c:32
    mov.b   @(11:16, er3), r0l
    mov.b   r0l, @_ram_status_overlay_flags:32
    mov.w   @(12:16, er3), r0
    mov.w   r0, @_ram_softkey_focus_timer:32
    mov.b   @(14:16, er3), r0l
    mov.b   r0l, @cfg_op_mode
    mov.b   @(15:16, er3), r0l
    mov.b   r0l, @cfg_rx_mode
    mov.b   @(16:16, er3), r0l
    mov.b   r0l, @cfg_moni_level
    mov.b   @(17:16, er3), r0l
    mov.b   r0l, @cfg_agc_state
    mov.w   @(18:16, er3), r0
    mov.w   r0, @cfg_width_hz

    /* Seed flag_byte into all relevant option/mode/status flag bytes. */
    mov.b   @(20:16, er3), r0l
    mov.b   r0l, @_ram_repeater_rev_flags:32
    mov.b   r0l, @_ram_vfo_rx_option_flags:32
    mov.b   r0l, @_ram_rf_attenuator_flags:32
    mov.b   r0l, @_ram_cw_narrow_flags:32
    mov.b   r0l, @_ram_preamp_and_tag_flags:32
    mov.b   r0l, @_ram_noise_reduction_state:32
    mov.b   r0l, @_ram_ssb_mode_option_flags:32
    mov.b   r0l, @_ram_active_filter_record:32
    mov.b   r0l, @_ram_cw_bkin_and_apf_flags:32
    mov.b   r0l, @_ram_cw_width_enable_flags:32
    mov.b   r0l, @_ram_rtty_mode_option_flags:32
    mov.b   r0l, @_ram_rtty_filter_flags:32
    mov.b   r0l, @_ram_data_mode_option_flags:32
    mov.b   r0l, @_ram_data_filter_flags:32
    mov.b   r0l, @_ram_am_mode_option_flags:32
    mov.b   r0l, @_ram_am_filter_flags:32
    mov.b   r0l, @_ram_fm_mode_option_flags:32
    mov.b   r0l, @_ram_proc_eq_and_split_flags:32
    mov.b   r0l, @_ram_vox_and_keyer_flags:32

    /* Seed aux_u8 into level/index/WPM/pitch/span/APF bytes. */
    mov.b   @(21:16, er3), r0l
    mov.b   r0l, @_ram_ctcss_tone_index:32
    mov.b   r0l, @_ram_dcs_code_index:32
    mov.b   r0l, @_ram_cw_pitch_setting:32
    mov.b   r0l, @_ram_apf_freq_offset:32
    mov.b   r0l, @_ram_cw_key_speed_wpm:32
    mov.b   r0l, @_ram_speech_proc_level:32
    mov.b   r0l, @_ram_tx_meter_select:32
    mov.b   r0l, @_ram_nb_level_setting:32
    mov.b   r0l, @_ram_menu_scope_span_freq:32

    /* Seed shift_hz into all 4 IF shift words. */
    mov.w   @(22:16, er3), r0
    mov.w   r0, @_ram_active_filter_shift:32
    mov.w   r0, @_ram_cw_if_shift:32
    mov.w   r0, @_ram_rtty_if_shift:32
    mov.w   r0, @_ram_data_if_shift:32

    /* Seed freq_10hz into all notch and contour 10-Hz words. */
    mov.w   @(24:16, er3), r0
    mov.w   r0, @_ram_ssb_contour_freq:32
    mov.w   r0, @_ram_ssb_notch_freq:32
    mov.w   r0, @_ram_cw_contour_freq:32
    mov.w   r0, @_ram_cw_notch_freq:32
    mov.w   r0, @_ram_rtty_contour_freq:32
    mov.w   r0, @_ram_rtty_notch_freq:32
    mov.w   r0, @_ram_data_contour_freq:32
    mov.w   r0, @_ram_data_notch_freq:32
    mov.w   r0, @_ram_am_contour_freq:32
    mov.w   r0, @_ram_am_notch_freq:32
    mov.w   r0, @_ram_fm_contour_freq:32

    /* Set sentinels in er4-er6 and save sp. */
    mov.l   #0x11223344, er4
    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    mov.b   @cur_op, r0l
    cmp.b   #0, r0l
    beq     .do_menu_save
    cmp.b   #1, r0l
    beq     .do_menu_edit
    cmp.b   #2, r0l
    beq     .do_softkey_focused
    bra     .do_toast_tail

.do_menu_save:
    xor.l   er2, er2
    jsr     @0x004e38:24
    xor.b   r0l, r0l
    xor.w   r2, r2
    bra     .after_call

.do_menu_edit:
    xor.l   er2, er2
    jsr     @0x00fe20:24
    xor.b   r0l, r0l
    xor.w   r2, r2
    bra     .after_call

.do_softkey_focused:
    xor.l   er2, er2
    jsr     @0x00ba8c:24
    xor.w   r2, r2
    bra     .after_call

.do_toast_tail:
    mov.l   #toast_buf, er2
    jsr     @0x022f66:24
    sub.l   #toast_buf, er2
    xor.b   r0l, r0l

.after_call:
    mov.b   r0l, @out_rec
    mov.b   @_ram_status_overlay_flags:32, r0l
    mov.b   r0l, @(out_rec + 1)
    mov.w   r2, @(out_rec + 2)

    /* Verify er5, er6, er7 preserved (note bin16_to_bcd writes r4l, so check er5/er6/er7). */
    mov.b   #1, r0l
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
    mov.b   r0l, @(out_rec + 4)
    mov.b   @call_count, r0l
    mov.b   r0l, @(out_rec + 5)

    /* Copy call_log (10 B) to out_rec + 6. */
    mov.l   #call_log, er0
    mov.l   #out_rec + 6, er1
    mov.b   #10, r2l
.copy_calls_out:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_calls_out

    /* Pack memcpy records (1 + 6 + 6 + 1 pad = 14 B) at out_rec + 16..29. */
    mov.b   @mc_count, r0l
    mov.b   r0l, @(out_rec + 16)
    mov.l   @mc0_src, er0
    mov.l   er0, @(out_rec + 17)
    mov.b   @mc0_off, r0l
    mov.b   r0l, @(out_rec + 21)
    mov.b   @mc0_len, r0l
    mov.b   r0l, @(out_rec + 22)
    mov.l   @mc1_src, er0
    mov.l   er0, @(out_rec + 23)
    mov.b   @mc1_off, r0l
    mov.b   r0l, @(out_rec + 27)
    mov.b   @mc1_len, r0l
    mov.b   r0l, @(out_rec + 28)
    xor.b   r0l, r0l
    mov.b   r0l, @(out_rec + 29)

    /* Copy toast_buf (28 B) to out_rec + 30..57 and zero pad 58..63. */
    mov.l   #toast_buf, er0
    mov.l   #out_rec + 30, er1
    mov.b   #28, r2l
.copy_toast_out:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_toast_out

    xor.b   r0l, r0l
    mov.b   r0l, @(out_rec + 58)
    mov.b   r0l, @(out_rec + 59)
    mov.b   r0l, @(out_rec + 60)
    mov.b   r0l, @(out_rec + 61)
    mov.b   r0l, @(out_rec + 62)
    mov.b   r0l, @(out_rec + 63)

    /* Emit 64-byte record to stdout. */
    mov.l   #1, er0
    mov.l   #out_rec, er1
    mov.l   #64, er2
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
mc0_src:        .long 0
mc1_src:        .long 0
cfg_width_hz:   .word 0
cur_op:         .byte 0
cfg_op_mode:    .byte 0
cfg_rx_mode:    .byte 0
cfg_moni_level: .byte 0
cfg_agc_state:  .byte 0
call_count:     .byte 0
mc_count:       .byte 0
mc0_off:        .byte 0
mc0_len:        .byte 0
mc1_off:        .byte 0
mc1_len:        .byte 0
    .balign 4
call_log:       .space 10
    .balign 4
toast_buf:      .space 28
    .balign 4
out_rec:        .space 64
done_marker:    .ascii "TOASTDONE!\n"

    .section .input,"a"
input_vectors:
    .incbin "vectors.local"
