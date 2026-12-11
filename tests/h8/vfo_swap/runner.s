/* Differential H8SX runner for MAIN 01-10 VFO A/B swap & FRAM persistence. */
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

    SIMPLE_STUB .stub_fram_vfo_mode,   1
    SIMPLE_STUB .stub_qmb_mt_mf,       2
    SIMPLE_STUB .stub_mt_mf,           3
    SIMPLE_STUB .stub_update_band,     4
    SIMPLE_STUB .stub_save_mt_rec,     6
    SIMPLE_STUB .stub_save_home_rec,   7
    SIMPLE_STUB .stub_save_mem_mark,   9
    SIMPLE_STUB .stub_save_qmb_mt_rec, 11
    SIMPLE_STUB .stub_save_mem_ch,     12
    SIMPLE_STUB .stub_vfo_apply,       13
    SIMPLE_STUB .stub_reset_filters,   14
    SIMPLE_STUB .stub_load_band_qmb,   15
    SIMPLE_STUB .stub_vfo_store_work,  21
    SIMPLE_STUB .stub_vfo_mark_dirty,  22
    SIMPLE_STUB .stub_vfo_mark_ref,    23
    SIMPLE_STUB .stub_tuner_sync,      24
    SIMPLE_STUB .stub_scan_stop,       25
    SIMPLE_STUB .stub_mem_restore,     26

    .section .stub_resolve_band,"ax"
    jmp     @_resolve_band_body:24
    .section .fixture,"ax"
_resolve_band_body:
    mov.b   #5, r0l
    jsr     @log_call:24
    mov.b   @cfg_cond_flags, r0l
    btst    #0, r0l
    beq     .Lrb_clr
    orc     #0x01, ccr
    rts
.Lrb_clr:
    andc    #0xfe, ccr
    rts

    .section .stub_addr_home,"ax"
    jmp     @_addr_home_body:24
    .section .fixture,"ax"
_addr_home_body:
    mov.b   #8, r0l
    jsr     @log_call:24
    mov.w   @cfg_home_addr, r4
    rts

    .section .stub_addr_mem,"ax"
    jmp     @_addr_mem_body:24
    .section .fixture,"ax"
_addr_mem_body:
    mov.b   #10, r0l
    jsr     @log_call:24
    mov.w   @cfg_mem_addr, r4
    rts

    .section .stub_fram_wr_byte,"ax"
    jmp     @_fram_wr_byte_body:24
    .section .fixture,"ax"
_fram_wr_byte_body:
    mov.b   r0l, @out_wr_byte
    mov.w   r1, @out_wr_addr
    mov.b   #16, r0l
    jsr     @log_call:24
    rts

    .section .stub_step_ready,"ax"
    jmp     @_step_ready_body:24
    .section .fixture,"ax"
_step_ready_body:
    mov.b   #27, r0l
    jsr     @log_call:24
    mov.b   @cfg_cond_flags, r0l
    btst    #1, r0l
    /* bit 1 == 0 -> Z=1 (ready); bit 1 == 1 -> Z=0 (blocked) */
    rts

    .section .stub_vfo_load_rx,"ax"
    jmp     @_vfo_load_rx_body:24
    .section .fixture,"ax"
_vfo_load_rx_body:
    mov.b   #17, r0l
    jsr     @log_call:24
    btst    #7, @_ram_proc_eq_and_split_flags:32
    bne     .Llrx_b
    bclr    #3, @_ram_vfo_synth_flags:32
    rts
.Llrx_b:
    bset    #3, @_ram_vfo_synth_flags:32
    rts

    .section .stub_vfo_load_opp,"ax"
    jmp     @_vfo_load_opp_body:24
    .section .fixture,"ax"
_vfo_load_opp_body:
    mov.b   #18, r0l
    jsr     @log_call:24
    btst    #7, @_ram_proc_eq_and_split_flags:32
    bne     .Llopp_a
    bset    #3, @_ram_vfo_synth_flags:32
    rts
.Llopp_a:
    bclr    #3, @_ram_vfo_synth_flags:32
    rts

    .section .stub_vfo_load_a,"ax"
    jmp     @_vfo_load_a_body:24
    .section .fixture,"ax"
_vfo_load_a_body:
    mov.b   #19, r0l
    jsr     @log_call:24
    bclr    #3, @_ram_vfo_synth_flags:32
    rts

    .section .stub_vfo_load_b,"ax"
    jmp     @_vfo_load_b_body:24
    .section .fixture,"ax"
_vfo_load_b_body:
    mov.b   #20, r0l
    jsr     @log_call:24
    bset    #3, @_ram_vfo_synth_flags:32
    rts

    .section .fixture,"ax"
    .global _start

log_call:
    mov.l   er1, @-er7
    mov.l   er2, @-er7
    mov.b   @call_count, r1l
    cmp.b   #24, r1l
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
    mov.b   r0l, @out_wr_byte
    xor.w   r0, r0
    mov.w   r0, @out_wr_addr
    mov.l   #call_log, er1
    mov.b   #24, r2l
.clr_calls:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .clr_calls

    /* Load 24-byte input vector into MAIN RAM. */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(0:16, er3), r0l
    mov.b   r0l, @cur_op
    mov.b   @(1:16, er3), r0l
    mov.b   r0l, @_ram_dial_motion_flags:32
    mov.b   @(2:16, er3), r0l
    mov.b   r0l, @_ram_vfo_synth_flags:32
    mov.b   @(3:16, er3), r0l
    mov.b   r0l, @_ram_vfo_temp_and_tx_flags:32
    mov.b   @(4:16, er3), r0l
    mov.b   r0l, @_ram_quick_dial_rounding_flags:32
    mov.b   @(5:16, er3), r0l
    mov.b   r0l, @_ram_cw_edit_and_list_flags:32
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @_ram_scan_status_flags:32
    mov.b   @(7:16, er3), r0l
    mov.b   r0l, @_ram_panel_list_screen_flags:32
    mov.b   @(8:16, er3), r0l
    mov.b   r0l, @_ram_atas_active_and_tx_flags:32
    mov.b   @(9:16, er3), r0l
    mov.b   r0l, @_ram_vfo_memory_mode_flags:32
    mov.b   @(10:16, er3), r0l
    mov.b   r0l, @_ram_vfo_home_and_mt_flags:32
    mov.b   @(11:16, er3), r0l
    mov.b   r0l, @_ram_proc_eq_and_split_flags:32
    mov.b   @(12:16, er3), r0l
    mov.b   r0l, @_ram_vfo_band_indices:32
    mov.b   @(13:16, er3), r0l
    mov.b   r0l, @cfg_field_off
    mov.b   @(14:16, er3), r0l
    mov.b   r0l, @cfg_data_byte
    mov.b   @(15:16, er3), r0l
    mov.b   r0l, @cfg_cond_flags
    mov.w   @(16:16, er3), r0
    mov.w   r0, @cfg_home_addr
    mov.w   @(18:16, er3), r0
    mov.w   r0, @cfg_mem_addr
    mov.b   @(20:16, er3), r0l
    mov.b   r0l, @cfg_seed_a
    mov.b   @(21:16, er3), r0l
    mov.b   r0l, @cfg_seed_b

    /* Seed non-zero band-stack bytes (0xff8cdc..0xff8ce3) to prove bank-0 invariance. */
    mov.b   #0x5a, r0l
    mov.b   r0l, @(_ram_vfo_band_stack_a + 0):32
    mov.b   r0l, @(_ram_vfo_band_stack_a + 1):32
    mov.b   r0l, @(_ram_vfo_band_stack_a + 2):32
    mov.b   r0l, @(_ram_vfo_band_stack_a + 3):32
    mov.b   #0xa5, r0l
    mov.b   r0l, @(_ram_vfo_band_stack_b + 0):32
    mov.b   r0l, @(_ram_vfo_band_stack_b + 1):32
    mov.b   r0l, @(_ram_vfo_band_stack_b + 2):32
    mov.b   r0l, @(_ram_vfo_band_stack_b + 3):32

    /* Seed 90-byte vfo_a_record (0xff20ca) and vfo_b_record (0xff2124). */
    mov.l   #_ram_vfo_a_record, er1
    mov.l   #_ram_vfo_b_record, er2
    mov.b   @cfg_seed_a, r0l
    mov.b   @cfg_seed_b, r0h
    mov.b   #90, r3l
.seed_vfo:
    mov.b   r0l, @er1
    inc.l   #1, er1
    mov.b   r0h, @er2
    inc.l   #1, er2
    inc.b   r0l
    inc.b   r0h
    dec.b   r3l
    bne     .seed_vfo

    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    xor.l   er4, er4
    mov.b   @cur_op, r2l
    cmp.b   #0, r2l
    beq     .do_calc_band
    cmp.b   #1, r2l
    beq     .do_swap_raw
    cmp.b   #2, r2l
    beq     .do_save_active
    cmp.b   #3, r2l
    beq     .do_flush
    bra     .do_swap_ab

.do_calc_band:
    jsr     @0x002e40:24
    bra     .after_call

.do_swap_raw:
    jsr     @0x003ae0:24
    xor.w   r4, r4
    bra     .after_call

.do_save_active:
    xor.l   er0, er0
    xor.l   er1, er1
    mov.b   @cfg_data_byte, r0l
    mov.b   @cfg_field_off, r1l
    jsr     @0x002b72:24
    xor.w   r4, r4
    bra     .after_call

.do_flush:
    jsr     @0x002c2c:24
    xor.w   r4, r4
    bra     .after_call

.do_swap_ab:
    jsr     @0x007046:24
    xor.w   r4, r4

.after_call:
    /* Pack 36-byte output record into out_rec. */
    mov.w   r4, @(out_rec + 0)
    mov.w   @out_wr_addr, r0
    mov.w   r0, @(out_rec + 2)
    mov.b   @out_wr_byte, r0l
    mov.b   r0l, @(out_rec + 4)
    mov.b   @_ram_dial_motion_flags:32, r0l
    mov.b   r0l, @(out_rec + 5)
    mov.b   @_ram_vfo_synth_flags:32, r0l
    mov.b   r0l, @(out_rec + 6)
    mov.b   @_ram_vfo_home_and_mt_flags:32, r0l
    mov.b   r0l, @(out_rec + 7)

    /* Verify whether all 90 bytes of A/B are unchanged (0), swapped (1), or corrupt (2). */
    mov.l   #_ram_vfo_a_record, er1
    mov.l   #_ram_vfo_b_record, er2
    mov.b   @cfg_seed_a, r0l
    mov.b   @cfg_seed_b, r0h
    mov.b   #90, r3l
    mov.b   #1, r4l             /* unchanged_ok */
    mov.b   #1, r4h             /* swapped_ok */
.chk_vfo:
    mov.b   @er1+, r3h
    cmp.b   r0l, r3h
    beq     .chk_a_same
    xor.b   r4l, r4l
.chk_a_same:
    cmp.b   r0h, r3h
    beq     .chk_a_swap
    xor.b   r4h, r4h
.chk_a_swap:
    mov.b   @er2+, r3h
    cmp.b   r0h, r3h
    beq     .chk_b_same
    xor.b   r4l, r4l
.chk_b_same:
    cmp.b   r0l, r3h
    beq     .chk_b_swap
    xor.b   r4h, r4h
.chk_b_swap:
    inc.b   r0l
    inc.b   r0h
    dec.b   r3l
    bne     .chk_vfo

    mov.b   #2, r0l
    cmp.b   #1, r4h
    bne     .chk_not_swapped
    mov.b   #1, r0l
    bra     .chk_done
.chk_not_swapped:
    cmp.b   #1, r4l
    bne     .chk_done
    xor.b   r0l, r0l
.chk_done:
    mov.b   r0l, @(out_rec + 8)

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
    mov.b   r0l, @(out_rec + 9)
    mov.b   @call_count, r0l
    mov.b   r0l, @(out_rec + 10)
    xor.b   r0l, r0l
    mov.b   r0l, @(out_rec + 11)

    mov.l   #call_log, er0
    mov.l   #out_rec + 12, er1
    mov.b   #24, r2l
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
cur_vec_ptr:    .long 0
rem_count:      .long 0
saved_sp:       .long 0
cfg_home_addr:  .word 0
cfg_mem_addr:   .word 0
out_wr_addr:    .word 0
cur_op:         .byte 0
cfg_field_off:  .byte 0
cfg_data_byte:  .byte 0
cfg_cond_flags: .byte 0
cfg_seed_a:     .byte 0
cfg_seed_b:     .byte 0
out_wr_byte:    .byte 0
call_count:     .byte 0
    .balign 4
call_log:       .space 24
    .balign 4
out_rec:        .space 36
done_marker:    .ascii "VFOSWPDONE\n"

    .section .input,"a"
input_vectors:
    .incbin "vectors.local"
