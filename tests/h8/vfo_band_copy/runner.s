/* Differential H8SX runner for MAIN 01-10 VFO copy & band selection. */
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

    SIMPLE_STUB .stub_fram_15a,      1
    SIMPLE_STUB .stub_fram_15c,      2
    SIMPLE_STUB .stub_fram_15e,      3
    SIMPLE_STUB .stub_fram_160,      4
    SIMPLE_STUB .stub_fram_162,      5
    SIMPLE_STUB .stub_vfo_flush,     6
    SIMPLE_STUB .stub_update_band,   7
    SIMPLE_STUB .stub_vfo_apply,     8
    SIMPLE_STUB .stub_reset_filters, 9
    SIMPLE_STUB .stub_load_band_qmb, 10
    SIMPLE_STUB .stub_mark_fram_dty, 11
    SIMPLE_STUB .stub_mark_dirty,    12
    SIMPLE_STUB .stub_apply_refresh, 13
    SIMPLE_STUB .stub_mark_refresh,  14
    SIMPLE_STUB .stub_enter_home,    16
    SIMPLE_STUB .stub_mark_b_band,   17
    SIMPLE_STUB .stub_enter_mt,      18
    SIMPLE_STUB .stub_exit_home,     20
    SIMPLE_STUB .stub_tuner_sync,    21
    SIMPLE_STUB .stub_beep_click,    22
    SIMPLE_STUB .stub_beep_error,    23
    SIMPLE_STUB .stub_scan_stop,     24
    SIMPLE_STUB .stub_mem_restore,   25

    .section .stub_is_plain,"ax"
    jmp     @_is_plain_body:24
    .section .fixture,"ax"
_is_plain_body:
    mov.b   #15, r0l
    jsr     @log_call:24
    mov.b   @cfg_cond_flags, r0l
    btst    #1, r0l
    beq     .Lip_clr
    orc     #0x01, ccr
    rts
.Lip_clr:
    andc    #0xfe, ccr
    rts

    .section .stub_get_active_mem,"ax"
    jmp     @_get_mem_body:24
    .section .fixture,"ax"
_get_mem_body:
    mov.b   #19, r0l
    jsr     @log_call:24
    mov.b   @cfg_cond_flags, r0l
    btst    #2, r0l
    beq     .Lgm_clr
    orc     #0x01, ccr
    rts
.Lgm_clr:
    andc    #0xfe, ccr
    rts

    .section .stub_step_ready,"ax"
    jmp     @_step_ready_body:24
    .section .fixture,"ax"
_step_ready_body:
    mov.b   #26, r0l
    jsr     @log_call:24
    mov.b   @cfg_cond_flags, r0l
    btst    #0, r0l
    /* bit 0 == 0 -> Z=1 (ready); bit 0 == 1 -> Z=0 (blocked) */
    rts

    .section .fixture,"ax"
    .global _start

log_call:
    mov.l   er1, @-er7
    mov.l   er2, @-er7
    mov.b   @call_count, r1l
    cmp.b   #16, r1l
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

/* Check if 90-byte buffer at er1 matches seed sequence starting at r0l (1=yes, 0=no). */
check_seq_90:
    mov.b   #90, r4l
.cs_loop:
    mov.b   @er1+, r4h
    cmp.b   r0l, r4h
    bne     .cs_no
    inc.b   r0l
    dec.b   r4l
    bne     .cs_loop
    mov.b   #1, r0l
    rts
.cs_no:
    xor.b   r0l, r0l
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
    mov.l   #call_log, er1
    mov.b   #16, r4l
.clr_calls:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r4l
    bne     .clr_calls

    /* Load 24-byte input vector. */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(0:16, er3), r0l
    mov.b   r0l, @cur_op
    mov.b   @(1:16, er3), r0l
    mov.b   r0l, @_ram_key_event_flags:32
    mov.b   @(2:16, er3), r0l
    mov.b   r0l, @_ram_vfo_synth_flags:32
    mov.b   @(3:16, er3), r0l
    mov.b   r0l, @_ram_vfo_temp_and_tx_flags:32
    mov.b   @(4:16, er3), r0l
    mov.b   r0l, @_ram_quick_dial_rounding:32
    mov.b   @(5:16, er3), r0l
    mov.b   r0l, @_ram_scan_status_flags:32
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @_ram_atas_active_and_tx_flags:32
    mov.b   @(7:16, er3), r0l
    mov.b   r0l, @_ram_vfo_memory_mode_flags:32
    mov.b   @(8:16, er3), r0l
    mov.b   r0l, @_ram_proc_eq_and_split_flags:32
    mov.b   @(9:16, er3), r0l
    mov.b   r0l, @_ram_vfo_band_indices:32
    mov.b   @(10:16, er3), r0l
    mov.b   r0l, @cfg_target_band
    mov.b   @(11:16, er3), r0l
    mov.b   r0l, @cfg_cond_flags
    mov.l   #_ram_vfo_band_stack, er1
    mov.b   @(12:16, er3), r0l
    mov.b   r0l, @(0:16, er1)
    mov.b   @(13:16, er3), r0l
    mov.b   r0l, @(1:16, er1)
    mov.b   @(14:16, er3), r0l
    mov.b   r0l, @(2:16, er1)
    mov.b   @(15:16, er3), r0l
    mov.b   r0l, @(3:16, er1)
    mov.b   @(16:16, er3), r0l
    mov.b   r0l, @(4:16, er1)
    mov.b   @(17:16, er3), r0l
    mov.b   r0l, @(5:16, er1)
    mov.b   @(18:16, er3), r0l
    mov.b   r0l, @(6:16, er1)
    mov.b   @(19:16, er3), r0l
    mov.b   r0l, @(7:16, er1)
    mov.b   @(20:16, er3), r0l
    mov.b   r0l, @cfg_seed_a
    mov.b   @(21:16, er3), r0l
    mov.b   r0l, @cfg_seed_b

    /* Seed work_buf (0xEE), vfo_a_record (seed_a+), vfo_b_record (seed_b+). */
    mov.l   #_ram_vfo_work_buf, er1
    mov.b   #0xee, r0l
    mov.b   #90, r4l
.seed_work:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r4l
    bne     .seed_work

    mov.l   #_ram_vfo_a_record, er1
    mov.l   #_ram_vfo_b_record, er2
    mov.b   @cfg_seed_a, r0l
    mov.b   @cfg_seed_b, r0h
    mov.b   #90, r4l
.seed_ab:
    mov.b   r0l, @er1
    inc.l   #1, er1
    mov.b   r0h, @er2
    inc.l   #1, er2
    inc.b   r0l
    inc.b   r0h
    dec.b   r4l
    bne     .seed_ab

    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    mov.b   @cur_op, r2l
    cmp.b   #0, r2l
    beq     .do_load_rx
    cmp.b   #1, r2l
    beq     .do_load_opp
    cmp.b   #2, r2l
    beq     .do_load_a
    cmp.b   #3, r2l
    beq     .do_load_b
    cmp.b   #4, r2l
    beq     .do_raw_ab
    cmp.b   #5, r2l
    beq     .do_raw_ba
    cmp.b   #6, r2l
    beq     .do_copy_ab
    cmp.b   #7, r2l
    beq     .do_copy_ba
    bra     .do_select_band:16

.do_load_rx:
    jsr     @0x003a52:24
    bra     .after_call:16
.do_load_opp:
    jsr     @0x003a5e:24
    bra     .after_call:16
.do_load_a:
    jsr     @0x003a74:24
    bra     .after_call:16
.do_load_b:
    jsr     @0x003a84:24
    bra     .after_call:16
.do_raw_ab:
    jsr     @0x003ac4:24
    bra     .after_call:16
.do_raw_ba:
    jsr     @0x003ad2:24
    bra     .after_call:16
.do_copy_ab:
    jsr     @0x007100:24
    bra     .after_call:16
.do_copy_ba:
    jsr     @0x0071b4:24
    bra     .after_call:16
.do_select_band:
    mov.b   @cfg_target_band, r0h
    jsr     @0x00b004:24

.after_call:
    mov.b   @_ram_key_event_flags:32, r0l
    mov.b   r0l, @(out_rec + 0)
    mov.b   @_ram_vfo_synth_flags:32, r0l
    mov.b   r0l, @(out_rec + 1)
    mov.b   @_ram_vfo_memory_mode_flags:32, r0l
    mov.b   r0l, @(out_rec + 2)
    mov.b   @_ram_vfo_band_indices:32, r0l
    mov.b   r0l, @(out_rec + 3)

    mov.l   #_ram_vfo_band_stack, er1
    mov.b   @(0:16, er1), r0l
    mov.b   r0l, @(out_rec + 4)
    mov.b   @(1:16, er1), r0l
    mov.b   r0l, @(out_rec + 5)
    mov.b   @(2:16, er1), r0l
    mov.b   r0l, @(out_rec + 6)
    mov.b   @(3:16, er1), r0l
    mov.b   r0l, @(out_rec + 7)
    mov.b   @(4:16, er1), r0l
    mov.b   r0l, @(out_rec + 8)
    mov.b   @(5:16, er1), r0l
    mov.b   r0l, @(out_rec + 9)
    mov.b   @(6:16, er1), r0l
    mov.b   r0l, @(out_rec + 10)
    mov.b   @(7:16, er1), r0l
    mov.b   r0l, @(out_rec + 11)

    /* Classify work_buf: 0=all 0xEE, 1=A, 2=B, 3=other. */
    mov.l   #_ram_vfo_work_buf, er1
    mov.b   @cfg_seed_a, r0l
    jsr     @check_seq_90:24
    cmp.b   #1, r0l
    beq     .work_is_a
    mov.l   #_ram_vfo_work_buf, er1
    mov.b   @cfg_seed_b, r0l
    jsr     @check_seq_90:24
    cmp.b   #1, r0l
    beq     .work_is_b
    mov.l   #_ram_vfo_work_buf, er1
    mov.b   #90, r4l
.chk_ee:
    mov.b   @er1+, r4h
    cmp.b   #0xee, r4h
    bne     .work_other
    dec.b   r4l
    bne     .chk_ee
    xor.b   r0l, r0l
    bra     .work_store
.work_is_a:
    mov.b   #1, r0l
    bra     .work_store
.work_is_b:
    mov.b   #2, r0l
    bra     .work_store
.work_other:
    mov.b   #3, r0l
.work_store:
    mov.b   r0l, @(out_rec + 12)

    /* Classify A/B copy state: 0=A=A&B=B, 1=A=A&B=A, 2=A=B&B=B, 3=other. */
    mov.l   #_ram_vfo_a_record, er1
    mov.b   @cfg_seed_a, r0l
    jsr     @check_seq_90:24
    mov.b   r0l, @tmp_a_is_a
    mov.l   #_ram_vfo_b_record, er1
    mov.b   @cfg_seed_b, r0l
    jsr     @check_seq_90:24
    mov.b   r0l, @tmp_b_is_b
    mov.b   @tmp_a_is_a, r0l
    beq     .chk_ba_copy
    mov.b   @tmp_b_is_b, r0l
    bne     .cp_unchanged
    mov.l   #_ram_vfo_b_record, er1
    mov.b   @cfg_seed_a, r0l
    jsr     @check_seq_90:24
    cmp.b   #1, r0l
    bne     .cp_other
    mov.b   #1, r0l
    bra     .cp_store
.chk_ba_copy:
    mov.b   @tmp_b_is_b, r0l
    beq     .cp_other
    mov.l   #_ram_vfo_a_record, er1
    mov.b   @cfg_seed_b, r0l
    jsr     @check_seq_90:24
    cmp.b   #1, r0l
    bne     .cp_other
    mov.b   #2, r0l
    bra     .cp_store
.cp_unchanged:
    xor.b   r0l, r0l
    bra     .cp_store
.cp_other:
    mov.b   #3, r0l
.cp_store:
    mov.b   r0l, @(out_rec + 13)

    /* Verify er5, er6, er7 preserved. */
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
    mov.b   r0l, @(out_rec + 14)
    mov.b   @call_count, r0l
    mov.b   r0l, @(out_rec + 15)

    mov.l   #call_log, er0
    mov.l   #out_rec + 16, er1
    mov.b   #16, r4l
.copy_calls:
    mov.b   @er0+, r4h
    mov.b   r4h, @er1
    inc.l   #1, er1
    dec.b   r4l
    bne     .copy_calls

    mov.l   #1, er0
    mov.l   #out_rec, er1
    mov.l   #32, er2
    jsr     @0xc7:24

    mov.l   @cur_vec_ptr, er0
    add.l   #24, er0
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
cur_vec_ptr:     .long 0
rem_count:       .long 0
saved_sp:        .long 0
cur_op:          .byte 0
cfg_target_band: .byte 0
cfg_cond_flags:  .byte 0
cfg_seed_a:      .byte 0
cfg_seed_b:      .byte 0
tmp_a_is_a:      .byte 0
tmp_b_is_b:      .byte 0
call_count:      .byte 0
    .balign 4
call_log:        .space 16
    .balign 4
out_rec:         .space 32
done_marker:     .ascii "VBCOPYDONE\n"

    .section .input,"a"
input_vectors:
    .incbin "vectors.local"
