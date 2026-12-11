/* Differential H8SX runner for MAIN 01-10 menu_items & TX power helpers. */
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

    SIMPLE_STUB .stub_vfo_load_active, 1
    SIMPLE_STUB .stub_vfo_mark_dirty,  2
    SIMPLE_STUB .stub_cat_ai,          3

    .section .fixture,"ax"
    .global _start

log_call:
    mov.l   er1, @-er7
    mov.l   er2, @-er7
    mov.b   @call_count, r1l
    cmp.b   #6, r1l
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
    mov.b   r0l, @out_ret
    mov.b   r0l, @out_min
    mov.b   r0l, @out_max
    mov.b   r0l, @_ram_tx_power_misc_flags:32
    mov.l   #call_log, er1
    mov.b   #6, r2l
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
    mov.b   r0l, @_ram_menu_selected_index:32
    mov.b   @(2:16, er3), r0l
    mov.b   r0l, @_ram_menu_cursor_row:32
    mov.b   @(3:16, er3), r0l
    mov.b   r0l, @_ram_band_step_flags:32
    mov.b   @(4:16, er3), r0l
    mov.b   r0l, @_ram_jumper_config_lo:32
    mov.b   @(5:16, er3), r0l
    mov.b   r0l, @_ram_radio_mode_flags:32
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @_ram_vfo_synth_flags:32
    mov.b   @(7:16, er3), r0l
    mov.b   r0l, @_ram_cw_force_request_flags:32
    mov.b   @(8:16, er3), r0l
    mov.b   r0l, @_ram_cw_iambic_flags:32
    mov.b   @(9:16, er3), r0l
    mov.b   r0l, @_ram_atas_active_tx_flags:32
    mov.b   @(10:16, er3), r0l
    mov.b   r0l, @_ram_wait_tuner_flags:32
    mov.b   @(11:16, er3), r0l
    mov.b   r0l, @_ram_synth_tx_pwr_band_group:32
    mov.b   @(12:16, er3), r0l
    mov.b   r0l, @_ram_effective_tx_mode:32
    mov.b   @(13:16, er3), r0l
    mov.b   r0l, @_ram_menu_bfo_polarity_flags:32
    mov.b   @(14:16, er3), r0l
    mov.b   r0l, @_ram_menu_cw_keyer_type:32
    mov.l   #_ram_menu_hf_ssb_pwr, er1
    mov.b   @(15:16, er3), r0l
    mov.b   r0l, @(0:16, er1)
    mov.b   @(16:16, er3), r0l
    mov.b   r0l, @(1:16, er1)
    mov.b   @(17:16, er3), r0l
    mov.b   r0l, @(2:16, er1)
    mov.b   @(18:16, er3), r0l
    mov.b   r0l, @(3:16, er1)
    mov.b   @(19:16, er3), r0l
    mov.b   r0l, @(4:16, er1)
    mov.b   @(20:16, er3), r0l
    mov.b   r0l, @(5:16, er1)
    mov.b   @(21:16, er3), r0l
    mov.b   r0l, @cfg_arg_pwr

    mov.l   #0x55667788, er5
    mov.l   er7, @saved_sp

    mov.b   @cur_op, r2l
    cmp.b   #0, r2l
    beq     .do_scroll
    cmp.b   #1, r2l
    beq     .do_inc
    cmp.b   #2, r2l
    beq     .do_dec
    cmp.b   #3, r2l
    beq     .do_is_def
    cmp.b   #4, r2l
    beq     .do_reset
    cmp.b   #5, r2l
    beq     .do_cat_pwr
    cmp.b   #6, r2l
    beq     .do_get_eff
    bra     .do_cap_10w:16

.do_scroll:
    jsr     @0x00fdcc:24
    bra     .after_call:16

.do_inc:
    jsr     @0x00fe36:24
    bra     .after_call:16

.do_dec:
    jsr     @0x010a20:24
    bra     .after_call:16

.do_is_def:
    mov.b   @_ram_menu_selected_index:32, r0l
    jsr     @0x011598:24
    bcs     .is_def_yes
    xor.b   r0l, r0l
    bra     .is_def_store
.is_def_yes:
    mov.b   #1, r0l
.is_def_store:
    mov.b   r0l, @out_ret
    bra     .after_call:16

.do_reset:
    jsr     @0x011fca:24
    bra     .after_call:16

.do_cat_pwr:
    jsr     @0x00c926:24
    mov.b   r2l, @out_min
    mov.b   r2h, @out_max
    bra     .after_call:16

.do_get_eff:
    jsr     @0x02bbda:24
    mov.b   r0l, @out_ret
    bra     .after_call:16

.do_cap_10w:
    mov.b   @cfg_arg_pwr, r0l
    jsr     @0x02bd4c:24
    mov.b   r0l, @out_ret

.after_call:
    mov.b   @out_ret, r0l
    mov.b   r0l, @(out_rec + 0)
    mov.b   @out_min, r0l
    mov.b   r0l, @(out_rec + 1)
    mov.b   @out_max, r0l
    mov.b   r0l, @(out_rec + 2)
    mov.b   @_ram_menu_selected_index:32, r0l
    mov.b   r0l, @(out_rec + 3)
    mov.b   @_ram_menu_cursor_row:32, r0l
    mov.b   r0l, @(out_rec + 4)
    mov.b   @_ram_radio_mode_flags:32, r0l
    mov.b   r0l, @(out_rec + 5)
    mov.b   @_ram_vfo_synth_flags:32, r0l
    mov.b   r0l, @(out_rec + 6)
    mov.b   @_ram_cw_force_request_flags:32, r0l
    mov.b   r0l, @(out_rec + 7)
    mov.b   @_ram_cw_iambic_flags:32, r0l
    mov.b   r0l, @(out_rec + 8)
    mov.b   @_ram_menu_bfo_polarity_flags:32, r0l
    mov.b   r0l, @(out_rec + 9)
    mov.b   @_ram_menu_cw_keyer_type:32, r0l
    mov.b   r0l, @(out_rec + 10)
    mov.l   #_ram_menu_hf_ssb_pwr, er1
    mov.b   @(0:16, er1), r0l
    mov.b   r0l, @(out_rec + 11)
    mov.b   @(1:16, er1), r0l
    mov.b   r0l, @(out_rec + 12)
    mov.b   @(2:16, er1), r0l
    mov.b   r0l, @(out_rec + 13)
    mov.b   @(3:16, er1), r0l
    mov.b   r0l, @(out_rec + 14)
    mov.b   @(4:16, er1), r0l
    mov.b   r0l, @(out_rec + 15)
    mov.b   @(5:16, er1), r0l
    mov.b   r0l, @(out_rec + 16)

    /* Verify er5 and stack pointer er7 preserved (note: mode predicates clobber r6l). */
    mov.b   #1, r0l
    cmp.l   #0x55667788, er5
    bne     .regs_bad
    mov.l   @saved_sp, er1
    cmp.l   er1, er7
    beq     .regs_ok
.regs_bad:
    xor.b   r0l, r0l
.regs_ok:
    mov.b   r0l, @(out_rec + 17)
    mov.b   @call_count, r0l
    mov.b   r0l, @(out_rec + 18)
    xor.b   r0l, r0l
    mov.b   r0l, @(out_rec + 19)

    mov.l   #call_log, er0
    mov.l   #out_rec + 20, er1
    mov.b   #6, r2l
.copy_calls:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_calls

    mov.l   #1, er0
    mov.l   #out_rec, er1
    mov.l   #28, er2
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
cur_op:         .byte 0
cfg_arg_pwr:    .byte 0
out_ret:        .byte 0
out_min:        .byte 0
out_max:        .byte 0
call_count:     .byte 0
    .balign 4
call_log:       .space 6
    .balign 4
out_rec:        .space 28
done_marker:    .ascii "MENUITDONE\n"

    .section .input,"a"
input_vectors:
    .incbin "vectors.local"
