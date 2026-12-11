/* Differential H8SX runner for PANEL 01-01 0x20 RX & draw_operating_screen. */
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

    SIMPLE_STUB .stub_send_ack_nak, 1
    SIMPLE_STUB .stub_lcd_clear,    2
    SIMPLE_STUB .stub_draw_4b9c,    3
    SIMPLE_STUB .stub_draw_4d84,    4
    SIMPLE_STUB .stub_draw_4df6,    5
    SIMPLE_STUB .stub_draw_4820,    6
    SIMPLE_STUB .stub_draw_49c8,    7
    SIMPLE_STUB .stub_draw_4aa4,    8
    SIMPLE_STUB .stub_draw_4a0e,    9
    SIMPLE_STUB .stub_draw_meter,   10
    SIMPLE_STUB .stub_draw_sub,     11
    SIMPLE_STUB .stub_draw_24e4,    12
    SIMPLE_STUB .stub_draw_27b0,    13
    SIMPLE_STUB .stub_draw_overlay, 14
    SIMPLE_STUB .stub_lcd_flush,    15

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

/* Push byte r0l into ring buffer at er1, wrapping at _ram_ring_end -> _ram_ring_buf. */
ring_push:
    mov.b   r0l, @er1
    inc.l   #1, er1
    cmp.l   #_ram_ring_end, er1
    bne     .rp_done
    mov.l   #_ram_ring_buf, er1
.rp_done:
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
    mov.b   r0l, @_ram_screen_id:32
    mov.b   r0l, @_ram_dsp_write_flg:32
    mov.b   r0l, @_ram_blink_flags:32
    mov.b   r0l, @_ram_misc_flags:32
    mov.b   #0x08, r0l
    mov.b   r0l, @_ram_status_flags:32

    /* Clear call log and operating buffer. */
    mov.l   #call_log, er1
    mov.b   #16, r2l
    xor.b   r0l, r0l
.clr_calls:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .clr_calls

    mov.l   #_ram_op_buf, er1
    mov.b   #182, r2l
.clr_op:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .clr_op

    /* Load 16-byte PANEL input vector. */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(0:16, er3), r0l
    mov.b   r0l, @cfg_empty
    mov.b   @(1:16, er3), r0l
    mov.b   r0l, @_ram_splash_hold:32
    mov.w   @(2:16, er3), r0
    mov.w   r0, @_ram_startup_timer:32
    mov.w   @(4:16, er3), r0
    mov.w   r0, @cfg_ring_off
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @cfg_p19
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

    /* Build expected 182-byte payload in exp_payload. */
    mov.l   #exp_payload, er1
    mov.b   @cfg_seed, r0l
    mov.b   #182, r2l
.fill_exp:
    mov.b   r0l, @er1
    inc.l   #1, er1
    inc.b   r0l
    dec.b   r2l
    bne     .fill_exp
    mov.l   #exp_payload, er1
    mov.b   @cfg_p19, r0l
    mov.b   r0l, @(19:16, er1)
    mov.b   @cfg_aux168, r0l
    mov.b   r0l, @(168:16, er1)
    mov.b   @cfg_aux169, r0l
    mov.b   r0l, @(169:16, er1)
    mov.b   @cfg_aux180, r0l
    mov.b   r0l, @(180:16, er1)
    mov.b   @cfg_aux181, r0l
    mov.b   r0l, @(181:16, er1)

    /* Compute starting ring pointer _ram_ring_buf + cfg_ring_off. */
    xor.l   er1, er1
    mov.w   @cfg_ring_off, r1
    add.l   #_ram_ring_buf, er1
    mov.l   er1, @_ram_ring_read_ptr:32

    mov.b   @cfg_empty, r0l
    beq     .populate_ring
    mov.l   er1, @_ram_ring_write_ptr:32
    bra     .ring_ready:16

.populate_ring:
    /* Write [0x00, 0xb7 (183)], [0x20], [182 payload bytes] with wrap. */
    xor.b   r0l, r0l
    jsr     @ring_push:24
    mov.b   #183, r0l
    jsr     @ring_push:24
    mov.b   #0x20, r0l
    jsr     @ring_push:24
    mov.l   #exp_payload, er2
    mov.b   #182, r3l
.push_payload:
    mov.b   @er2+, r0l
    jsr     @ring_push:24
    dec.b   r3l
    bne     .push_payload
    mov.l   er1, @_ram_ring_write_ptr:32

.ring_ready:
    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    jsr     @0x008e30:24

    /* Compute next_ring_off = rx_ring_read_ptr - _ram_ring_buf (modulo 400). */
    mov.l   @_ram_ring_read_ptr:32, er0
    cmp.l   #_ram_ring_end, er0
    bne     .off_no_wrap
    mov.l   #_ram_ring_buf, er0
.off_no_wrap:
    sub.l   #_ram_ring_buf, er0
    mov.w   r0, @(out_rec + 0)
    mov.b   @_ram_screen_id:32, r0l
    mov.b   r0l, @(out_rec + 2)
    mov.b   @_ram_status_flags:32, r0l
    mov.b   r0l, @(out_rec + 3)

    /* Compare all 182 bytes at _ram_op_buf (0xff295b) against exp_payload. */
    mov.l   #_ram_op_buf, er1
    mov.l   #exp_payload, er2
    mov.b   #182, r4l
    mov.b   #1, r0l
.cmp_op:
    mov.b   @er1+, r3l
    mov.b   @er2+, r3h
    cmp.b   r3h, r3l
    beq     .cmp_next
    xor.b   r0l, r0l
.cmp_next:
    dec.b   r4l
    bne     .cmp_op
    mov.b   r0l, @(out_rec + 4)

    mov.l   #_ram_op_buf, er1
    mov.b   @(168:16, er1), r0l
    mov.b   r0l, @(out_rec + 5)
    mov.b   @(169:16, er1), r0l
    mov.b   r0l, @(out_rec + 6)
    mov.b   @(180:16, er1), r0l
    mov.b   r0l, @(out_rec + 7)
    mov.b   @(181:16, er1), r0l
    mov.b   r0l, @(out_rec + 8)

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
    mov.b   #16, r2l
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
cfg_ring_off:   .word 0
cfg_empty:      .byte 0
cfg_p19:        .byte 0
cfg_seed:       .byte 0
cfg_aux168:     .byte 0
cfg_aux169:     .byte 0
cfg_aux180:     .byte 0
cfg_aux181:     .byte 0
call_count:     .byte 0
    .balign 4
call_log:       .space 16
    .balign 4
exp_payload:    .space 182
    .balign 4
out_rec:        .space 28
done_marker:    .ascii "PF20PDONE!\n"

    .section .input,"a"
input_vectors:
    .incbin "panel_vectors.local"
