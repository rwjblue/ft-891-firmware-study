/* Differential H8SX runner for MAIN 01-10 TX/RX meter selection (0x02b37e-0x02b4e9). */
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

    SIMPLE_STUB .stub_update_vdd, 1
    SIMPLE_STUB .stub_update_id,  2
    SIMPLE_STUB .stub_update_alc, 3
    SIMPLE_STUB .stub_update_swr, 6

    .section .stub_rx_smeter,"ax"
    jmp     @_rx_smeter_body:24
    .section .fixture,"ax"
_rx_smeter_body:
    mov.b   #4, r0l
    jsr     @log_call:24
    mov.b   @cfg_rx_smeter, r0l
    xor.b   r1l, r1l
    rts

    .section .stub_tx_rx_state,"ax"
    jmp     @_tx_rx_state_body:24
    .section .fixture,"ax"
_tx_rx_state_body:
    mov.b   #5, r0l
    jsr     @log_call:24
    mov.b   @cfg_tx_rx_nz, r0l
    cmp.b   #0, r0l
    rts

    .section .stub_alc_scaled,"ax"
    jmp     @_alc_scaled_body:24
    .section .fixture,"ax"
_alc_scaled_body:
    mov.b   #7, r0l
    jsr     @log_call:24
    mov.b   @cfg_alc_scaled, r1l
    rts

    .section .stub_calc_comp,"ax"
    jmp     @_calc_comp_body:24
    .section .fixture,"ax"
_calc_comp_body:
    mov.b   #8, r0l
    jsr     @log_call:24
    mov.b   @cfg_comp_bar, r0l
    rts

    .section .stub_comp_disp,"ax"
    jmp     @_comp_disp_body:24
    .section .fixture,"ax"
_comp_disp_body:
    mov.b   #9, r0l
    jsr     @log_call:24
    mov.b   @cfg_comp_cat, r1l
    rts

    .section .stub_id_scaled,"ax"
    jmp     @_id_scaled_body:24
    .section .fixture,"ax"
_id_scaled_body:
    mov.b   #10, r0l
    jsr     @log_call:24
    mov.b   @cfg_id_scaled, r1l
    rts

    .section .fixture,"ax"
    .global _start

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

    xor.b   r0l, r0l
    mov.b   r0l, @call_count
    mov.l   #call_log, er1
    mov.b   #10, r2l
.clr_calls:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .clr_calls

    /* Load 26-byte input vector. */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(0:16, er3), r0l
    mov.b   r0l, @cur_op
    mov.b   @(1:16, er3), r0l
    mov.b   r0l, @_ram_dial_motion_flags:32
    mov.b   @(2:16, er3), r0l
    mov.b   r0l, @_ram_wait_display_flags:32
    mov.b   @(3:16, er3), r0l
    mov.b   r0l, @_ram_swr_display_flags:32
    mov.b   @(4:16, er3), r0l
    mov.b   r0l, @_ram_radio_mode_flags:32
    mov.b   @(5:16, er3), r0l
    mov.b   r0l, @_ram_wait_tuner_flags:32
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @_ram_atas_and_tx:32
    mov.b   @(7:16, er3), r0l
    mov.b   r0l, @_io_phdr:32
    mov.b   @(8:16, er3), r0l
    mov.b   r0l, @_ram_tx_meter_select:32
    mov.b   @(9:16, er3), r0l
    mov.b   r0l, @_ram_align_meter_select:32
    mov.b   @(10:16, er3), r0l
    mov.b   r0l, @_ram_panel_meter_value:32
    mov.b   @(11:16, er3), r0l
    mov.b   r0l, @cfg_tx_rx_nz
    mov.b   @(12:16, er3), r0l
    mov.b   r0l, @cfg_rx_smeter
    mov.b   @(13:16, er3), r0l
    mov.b   r0l, @_ram_tx_meter_po_bar:32
    mov.b   @(14:16, er3), r0l
    mov.b   r0l, @_ram_tx_meter_po_cat:32
    mov.b   @(15:16, er3), r0l
    mov.b   r0l, @_ram_tx_meter_alc:32
    mov.b   @(16:16, er3), r0l
    mov.b   r0l, @cfg_alc_scaled
    mov.b   @(17:16, er3), r0l
    mov.b   r0l, @_ram_tx_meter_swr_bar:32
    mov.b   @(18:16, er3), r0l
    mov.b   r0l, @_ram_tx_meter_swr_cat:32
    mov.b   @(19:16, er3), r0l
    mov.b   r0l, @cfg_comp_bar
    mov.b   @(20:16, er3), r0l
    mov.b   r0l, @cfg_comp_cat
    mov.b   @(21:16, er3), r0l
    mov.b   r0l, @_ram_tx_meter_id:32
    mov.b   @(22:16, er3), r0l
    mov.b   r0l, @cfg_id_scaled
    mov.b   @(23:16, er3), r0l
    mov.b   r0l, @_ram_vdd_decivolts:32
    mov.b   @(24:16, er3), r0l
    mov.b   r0l, @_ram_vdd_meter_scaled:32

    mov.l   #0x11223344, er4
    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    xor.l   er0, er0
    xor.l   er1, er1
    mov.b   @cur_op, r2l
    cmp.b   #0, r2l
    beq     .do_update_task
    cmp.b   #1, r2l
    beq     .do_select_tx
    bra     .do_select_align

.do_update_task:
    jsr     @0x02b37e:24
    xor.b   r0l, r0l
    xor.b   r1l, r1l
    bra     .after_call

.do_select_tx:
    jsr     @0x02b458:24
    cmp.l   #0x0002b478, er1
    bne     .after_call
    xor.b   r1l, r1l
    bra     .after_call

.do_select_align:
    jsr     @0x02b410:24
    cmp.l   #0x0002b428, er1
    bne     .after_call
    xor.b   r1l, r1l

.after_call:
    mov.b   r0l, @(out_rec + 0)
    mov.b   r1l, @(out_rec + 1)
    mov.b   @_ram_panel_meter_value:32, r0l
    mov.b   r0l, @(out_rec + 2)
    mov.b   @_ram_swr_display_flags:32, r0l
    mov.b   r0l, @(out_rec + 3)

    mov.b   #1, r0l
    cmp.l   #0x11223344, er4
    bne     .regs_bad
    cmp.l   #0x55667788, er5
    bne     .regs_bad
    cmp.l   #0x99aabbcc, er6
    bne     .regs_bad
    mov.l   @saved_sp, er2
    cmp.l   er2, er7
    beq     .regs_ok
.regs_bad:
    xor.b   r0l, r0l
.regs_ok:
    mov.b   r0l, @(out_rec + 4)
    mov.b   @call_count, r0l
    mov.b   r0l, @(out_rec + 5)

    mov.l   #call_log, er0
    mov.l   #out_rec + 6, er1
    mov.b   #10, r2l
.copy_calls_out:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_calls_out

    mov.l   #1, er0
    mov.l   #out_rec, er1
    mov.l   #16, er2
    jsr     @0xc7:24

    mov.l   @cur_vec_ptr, er0
    add.l   #26, er0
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
cfg_tx_rx_nz:   .byte 0
cfg_rx_smeter:  .byte 0
cfg_alc_scaled: .byte 0
cfg_comp_bar:   .byte 0
cfg_comp_cat:   .byte 0
cfg_id_scaled:  .byte 0
call_count:     .byte 0
    .balign 4
call_log:       .space 10
    .balign 4
out_rec:        .space 16
done_marker:    .ascii "MMTR-DONE!\n"

    .section .input,"a"
input_vectors:
    .incbin "vectors.local"
