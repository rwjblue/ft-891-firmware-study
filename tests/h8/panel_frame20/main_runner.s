/* Differential H8SX runner for MAIN 01-10 0x20 TX framing & suppression. */
    .h8300sx

    .section .stub_stage_op,"ax"
    jmp     @_stage_op_body:24

    .section .fixture,"ax"
    .global _start

_stage_op_body:
    mov.b   #1, r0l
    mov.b   r0l, @stage_called
    /* Populate 183-byte staging buffer at 0xff2493 from cfg_* fields. */
    mov.l   #_ram_stage_buf, er1
    mov.b   #0x20, r0l
    mov.b   r0l, @er1
    inc.l   #1, er1
    mov.b   @cfg_seed, r0l
    mov.b   #182, r2l
.fill_stage:
    mov.b   r0l, @er1
    inc.l   #1, er1
    inc.b   r0l
    dec.b   r2l
    bne     .fill_stage
    mov.l   #_ram_stage_buf, er1
    mov.b   @cfg_aux168, r0l
    mov.b   r0l, @(169:16, er1)
    mov.b   @cfg_aux169, r0l
    mov.b   r0l, @(170:16, er1)
    mov.b   @cfg_aux180, r0l
    mov.b   r0l, @(181:16, er1)
    mov.b   @cfg_aux181, r0l
    mov.b   r0l, @(182:16, er1)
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
    mov.b   r0l, @stage_called
    mov.b   r0l, @_ram_tx_retries:32
    xor.w   r0, r0
    mov.w   r0, @_ram_tx_len:32
    mov.w   r0, @_ram_tx_index:32
    xor.l   er0, er0
    mov.l   er0, @_ram_tx_buf_ptr:32

    /* Load 16-byte MAIN input vector. */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(0:16, er3), r0l
    mov.b   r0l, @_ram_pace_timer:32
    mov.b   @(1:16, er3), r0l
    mov.b   r0l, @_ram_pace_force_flags:32
    mov.b   @(2:16, er3), r0l
    mov.b   r0l, @_ram_trigger_flags:32
    mov.b   @(3:16, er3), r0l
    mov.b   r0l, @_ram_tx_flags:32
    mov.b   @(4:16, er3), r0l
    mov.b   r0l, @_ram_sci5_scr:32
    mov.b   @(5:16, er3), r0l
    mov.b   r0l, @cfg_same
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @cfg_diff_off
    mov.b   @(7:16, er3), r0l
    mov.b   r0l, @cfg_seed
    mov.b   @(8:16, er3), r0l
    mov.b   r0l, @cfg_aux168
    mov.b   @(9:16, er3), r0l
    mov.b   r0l, @cfg_aux169
    mov.b   @(10:16, er3), r0l
    mov.b   r0l, @cfg_aux180
    mov.b   @(11:16, er3), r0l
    mov.b   r0l, @cfg_aux181

    /* Pre-populate shadow buffer at 0xff2a24 (+ checksum byte = 0). */
    mov.l   #_ram_shadow_buf, er1
    mov.b   #0x20, r0l
    mov.b   r0l, @er1
    inc.l   #1, er1
    mov.b   @cfg_seed, r0l
    mov.b   #182, r2l
.fill_shadow:
    mov.b   r0l, @er1
    inc.l   #1, er1
    inc.b   r0l
    dec.b   r2l
    bne     .fill_shadow
    xor.b   r0l, r0l
    mov.b   r0l, @er1               /* checksum byte at 0xff2adb */

    mov.l   #_ram_shadow_buf, er1
    mov.b   @cfg_aux168, r0l
    mov.b   r0l, @(169:16, er1)
    mov.b   @cfg_aux169, r0l
    mov.b   r0l, @(170:16, er1)
    mov.b   @cfg_aux180, r0l
    mov.b   r0l, @(181:16, er1)
    mov.b   @cfg_aux181, r0l
    mov.b   r0l, @(182:16, er1)

    mov.b   @cfg_same, r0l
    bne     .shadow_ready
    xor.l   er0, er0
    mov.b   @cfg_diff_off, r0l
    add.l   #_ram_shadow_buf + 1, er0
    mov.b   @er0, r1l
    xor.b   #1, r1l
    mov.b   r1l, @er0
.shadow_ready:

    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    jsr     @0x02226c:24

    /* Pack 16-byte output record. */
    xor.b   r0l, r0l
    mov.w   @_ram_tx_len:32, r1
    cmp.w   #184, r1
    bne     .not_started
    mov.b   #1, r0l
.not_started:
    mov.b   r0l, @(out_rec + 0)
    mov.l   #_ram_shadow_buf, er2
    mov.b   @(183:16, er2), r0l
    mov.b   r0l, @(out_rec + 1)
    mov.w   @_ram_tx_len:32, r0
    mov.w   r0, @(out_rec + 2)
    mov.b   @_ram_tx_retries:32, r0l
    mov.b   r0l, @(out_rec + 4)
    mov.b   @_ram_trigger_flags:32, r0l
    mov.b   r0l, @(out_rec + 5)
    mov.b   @_ram_tx_flags:32, r0l
    mov.b   r0l, @(out_rec + 6)
    mov.b   @_ram_sci5_scr:32, r0l
    mov.b   r0l, @(out_rec + 7)
    mov.b   @(169:16, er2), r0l
    mov.b   r0l, @(out_rec + 8)
    mov.b   @(170:16, er2), r0l
    mov.b   r0l, @(out_rec + 9)
    mov.b   @(181:16, er2), r0l
    mov.b   r0l, @(out_rec + 10)
    mov.b   @(182:16, er2), r0l
    mov.b   r0l, @(out_rec + 11)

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
    mov.b   r0l, @(out_rec + 12)
    mov.b   @stage_called, r0l
    mov.b   r0l, @(out_rec + 13)
    xor.w   r0, r0
    mov.w   r0, @(out_rec + 14)

    mov.l   #1, er0
    mov.l   #out_rec, er1
    mov.l   #16, er2
    jsr     @0xc7:24

    mov.l   @cur_vec_ptr, er0
    add.l   #16, er0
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
cfg_same:       .byte 0
cfg_diff_off:   .byte 0
cfg_seed:       .byte 0
cfg_aux168:     .byte 0
cfg_aux169:     .byte 0
cfg_aux180:     .byte 0
cfg_aux181:     .byte 0
stage_called:   .byte 0
    .balign 4
out_rec:        .space 16
done_marker:    .ascii "PF20MDONE!\n"

    .section .input,"a"
input_vectors:
    .incbin "main_vectors.local"
