/* H8SX patched-PANEL end-to-end execution harness.
 *
 * Executes real patched stock PANEL 01-01 draw_operating_screen (0x002496)
 * with real ROM badge descriptors, load_sprite_descriptor (0x005084), and
 * blit_sprite_7px (0x0058e2) across RX (0xff2a03 == 0) and TX (0xff2a03 = 4).
 */
    .h8300sx

    .section .fixture,"ax"
    .global _start
    .global _stub_draw_24e4
    .global _stub_draw_27b0
    .global _stub_draw_overlays
    .global _stub_draw_4820
    .global _stub_draw_49c8
    .global _stub_draw_4a0e
    .global _stub_draw_4aa4
    .global _stub_draw_4b9c
    .global _stub_draw_4d84
    .global _stub_draw_4df6
    .global _stub_draw_sub
    .global _stub_draw_meter
    .global _stub_lcd_flush
    .global _stub_lcd_clear

_stub_draw_24e4:
_stub_draw_27b0:
_stub_draw_4820:
_stub_draw_49c8:
_stub_draw_4a0e:
_stub_draw_4aa4:
_stub_draw_4b9c:
_stub_draw_4d84:
_stub_draw_4df6:
_stub_draw_meter:
_stub_lcd_clear:
    rts

_stub_draw_sub:
    mov.b   #1, r0l
    jsr     @record_cb:24
    rts

_stub_draw_overlays:
    mov.b   #2, r0l
    jsr     @record_cb:24
    rts

_stub_lcd_flush:
    mov.b   #3, r0l
    jsr     @record_cb:24
    rts

clear_page4:
    mov.l   #0x00ff2776, er1
    mov.w   #160, r2
    xor.b   r0l, r0l
.cp4:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.w   #1, r2
    bne     .cp4
    rts

record_cb:
    /* Record callback ID r0l into active sequence buffer (@cur_seq_ptr, max 4). */
    mov.l   er1, @-er7
    mov.l   er2, @-er7
    mov.b   @cur_seq_len, r1l
    cmp.b   #4, r1l
    bcc     .rcb_full
    xor.l   er2, er2
    mov.b   r1l, r2l
    inc.b   r1l
    mov.b   r1l, @cur_seq_len
    mov.l   @cur_seq_ptr, er1
    add.l   er2, er1
    mov.b   r0l, @er1
.rcb_full:
    mov.l   @er7+, er2
    mov.l   @er7+, er1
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

    /* Scenario 1: RX (0xff2a03 = 0, 0xff2a04 = 0) */
    jsr     @clear_page4:24
    xor.b   r0l, r0l
    mov.b   r0l, @cur_seq_len
    mov.l   #out_buf + 2, er0
    mov.l   er0, @cur_seq_ptr
    xor.l   er0, er0
    mov.l   er0, @(out_buf + 2)
    mov.b   r0l, @0xff296e:32
    mov.b   r0l, @0xff2a03:32
    mov.b   r0l, @0xff2a04:32
    mov.l   er7, @saved_sp
    jsr     @0x002496:24
    jsr     @check_sp:24
    mov.b   @cur_seq_len, r0l
    mov.b   r0l, @(out_buf + 1)

    /* Scenario 2: TX (0xff2a03 = 0x82 active SWR badge, 0xff2a04 = 0x80 half-scale bar) */
    jsr     @clear_page4:24
    xor.b   r0l, r0l
    mov.b   r0l, @cur_seq_len
    mov.l   #out_buf + 7, er0
    mov.l   er0, @cur_seq_ptr
    xor.l   er0, er0
    mov.l   er0, @(out_buf + 7)
    mov.b   #0x82, r0l
    mov.b   r0l, @0xff2a03:32
    mov.b   #0x80, r0l
    mov.b   r0l, @0xff2a04:32
    mov.l   er7, @saved_sp
    jsr     @0x002496:24
    jsr     @check_sp:24
    mov.b   @cur_seq_len, r0l
    mov.b   r0l, @(out_buf + 6)

    /* Count non-zero pixels rendered onto Page 4 (0xff2776..0xff2815, 160 B). */
    mov.l   #0x00ff2776, er1
    mov.w   #160, r2
    xor.w   r3, r3
.cnt_p4:
    mov.b   @er1+, r0l
    beq     .cnt_next
    inc.w   #1, r3
.cnt_next:
    dec.w   #1, r2
    bne     .cnt_p4
    mov.w   r3, @(out_buf + 12)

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
saved_sp:    .long 0
cur_seq_ptr: .long 0
all_sp_ok:   .byte 0
cur_seq_len: .byte 0
    .balign 4
out_buf:     .space 16
done_marker: .ascii "PSIMPDONE!\n"
