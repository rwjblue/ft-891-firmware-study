/* H8SX patched-PANEL end-to-end execution harness.
 *
 * Executes real patched stock PANEL 01-01 draw_operating_screen (0x002496)
 * with real ROM badge descriptors, load_sprite_descriptor (0x005084),
 * blit_sprite_7px (0x0058e2), and live lcd_flush entry (0x005a72 -> watchdog
 * 0x0083c6 + flush continuation 0x005a76) across RX, TX, and non-operating
 * screen tag (0x40), proving dual-tx-meter (Page 4) + voltmeter (Page 0)
 * coexistence using MAIN's live 0x20 wire bytes.
 */
    .h8300sx

    .ifndef CFG_RX_AUX168
    .equ CFG_RX_AUX168, 0x00
    .endif
    .ifndef CFG_RX_AUX169
    .equ CFG_RX_AUX169, 0x00
    .endif
    .ifndef CFG_TX_AUX168
    .equ CFG_TX_AUX168, 0x82
    .endif
    .ifndef CFG_TX_AUX169
    .equ CFG_TX_AUX169, 0x77
    .endif
    .ifndef CFG_VOLT180
    .equ CFG_VOLT180, 0x01
    .endif
    .ifndef CFG_VOLT181
    .equ CFG_VOLT181, 0x38
    .endif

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
    .global _stub_lcd_flush_cont
    .global _stub_lcd_clear
    .global _stub_watchdog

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

_stub_watchdog:
    mov.b   #3, r0l
    jsr     @record_cb:24
    rts

_stub_lcd_flush_cont:
    mov.b   #4, r0l
    jsr     @record_cb:24
    rts

/* Zero entire 960-byte LCD framebuffer (0xff24f6..0xff28b5). */
clear_framebuffer:
    mov.l   #0x00ff24f6, er1
    mov.w   #960, r2
    xor.b   r0l, r0l
.cfb:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.w   #1, r2
    bne     .cfb
    rts

/* Count non-zero bytes in [er1 .. er1 + r2); returns count in r0l (max 255). */
count_nonzero:
    xor.b   r0l, r0l
.cnz_loop:
    mov.w   r2, r2
    beq     .cnz_done
    mov.b   @er1+, r0h
    beq     .cnz_next
    inc.b   r0l
.cnz_next:
    dec.w   #1, r2
    bra     .cnz_loop
.cnz_done:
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

    /* ---------------------------------------------------------------------
     * Scenario 1: RX operating screen (tag 0x20, MAIN RX aux + MAIN volt BCD).
     * --------------------------------------------------------------------- */
    jsr     @clear_framebuffer:24
    xor.b   r0l, r0l
    mov.b   r0l, @cur_seq_len
    mov.l   #out_buf + 2, er0
    mov.l   er0, @cur_seq_ptr
    xor.l   er0, er0
    mov.l   er0, @(out_buf + 2)
    mov.b   #0x20, r0l
    mov.b   r0l, @0xff2345:32       /* panel_current_screen_tag = 0x20 (operating) */
    xor.b   r0l, r0l
    mov.b   r0l, @0xff296e:32
    mov.b   #CFG_RX_AUX168, r0l
    mov.b   r0l, @0xff2a03:32       /* 0x20 payload[168] */
    mov.b   #CFG_RX_AUX169, r0l
    mov.b   r0l, @0xff2a04:32       /* 0x20 payload[169] */
    mov.b   #CFG_VOLT180, r0l
    mov.b   r0l, @0xff2a0f:32       /* 0x20 payload[180] */
    mov.b   #CFG_VOLT181, r0l
    mov.b   r0l, @0xff2a10:32       /* 0x20 payload[181] */
    mov.l   er7, @saved_sp
    jsr     @0x002496:24
    jsr     @check_sp:24
    mov.b   @cur_seq_len, r0l
    mov.b   r0l, @(out_buf + 1)

    /* Framebuffer metrics for RX (zero stock artwork emitted). */
    mov.l   #0x00ff2582, er1        /* Page 0 [140..160) voltmeter box */
    mov.w   #20, r2
    jsr     @count_nonzero:24
    mov.b   r0l, @(out_buf + 11)

    mov.l   #0x00ff24f6, er1        /* Page 0 [0..140) */
    mov.w   #140, r2
    jsr     @count_nonzero:24
    mov.b   r0l, @(out_buf + 12)

    mov.l   #0x00ff2776, er1        /* Page 4 [0..160) dual-tx-meter area */
    mov.w   #160, r2
    jsr     @count_nonzero:24
    mov.b   r0l, @(out_buf + 13)

    /* ---------------------------------------------------------------------
     * Scenario 2: TX operating screen (tag 0x20, MAIN TX aux + MAIN volt BCD).
     * --------------------------------------------------------------------- */
    jsr     @clear_framebuffer:24
    xor.b   r0l, r0l
    mov.b   r0l, @cur_seq_len
    mov.l   #out_buf + 7, er0
    mov.l   er0, @cur_seq_ptr
    xor.l   er0, er0
    mov.l   er0, @(out_buf + 7)
    mov.b   #0x20, r0l
    mov.b   r0l, @0xff2345:32
    mov.b   #CFG_TX_AUX168, r0l
    mov.b   r0l, @0xff2a03:32
    mov.b   #CFG_TX_AUX169, r0l
    mov.b   r0l, @0xff2a04:32
    mov.b   #CFG_VOLT180, r0l
    mov.b   r0l, @0xff2a0f:32
    mov.b   #CFG_VOLT181, r0l
    mov.b   r0l, @0xff2a10:32
    mov.l   er7, @saved_sp
    jsr     @0x002496:24
    jsr     @check_sp:24
    mov.b   @cur_seq_len, r0l
    mov.b   r0l, @(out_buf + 6)

    /* Framebuffer metrics for TX (proves Page 0 + Page 4 coexist cleanly). */
    mov.l   #0x00ff2582, er1        /* Page 0 [140..160) voltmeter box */
    mov.w   #20, r2
    jsr     @count_nonzero:24
    mov.b   r0l, @(out_buf + 14)

    mov.l   #0x00ff24f6, er1        /* Page 0 [0..140) */
    mov.w   #140, r2
    jsr     @count_nonzero:24
    mov.b   r0l, @(out_buf + 15)

    mov.l   #0x00ff2776, er1        /* Page 4 [0..160) dual-tx-meter area */
    mov.w   #160, r2
    jsr     @count_nonzero:24
    mov.b   r0l, @(out_buf + 16)

    /* ---------------------------------------------------------------------
     * Scenario 3: Non-operating screen (tag 0x40) -> lcd_flush guard check.
     * --------------------------------------------------------------------- */
    jsr     @clear_framebuffer:24
    xor.b   r0l, r0l
    mov.b   r0l, @cur_seq_len
    mov.l   #nonop_seq, er0
    mov.l   er0, @cur_seq_ptr
    xor.l   er0, er0
    mov.l   er0, @nonop_seq
    mov.b   #0x40, r0l              /* non-operating screen tag */
    mov.b   r0l, @0xff2345:32
    mov.b   #CFG_VOLT180, r0l
    mov.b   r0l, @0xff2a0f:32
    mov.b   #CFG_VOLT181, r0l
    mov.b   r0l, @0xff2a10:32
    mov.l   er7, @saved_sp
    jsr     @0x005a72:24
    jsr     @check_sp:24

    mov.l   #0x00ff2582, er1
    mov.w   #20, r2
    jsr     @count_nonzero:24
    mov.b   r0l, @(out_buf + 17)

    /* Verify non-operating flush ran watchdog (3) then flush_cont (4). */
    xor.b   r0l, r0l
    mov.b   @cur_seq_len, r1l
    cmp.b   #2, r1l
    bne     .nonop_done
    mov.b   @(nonop_seq + 0), r1l
    cmp.b   #3, r1l
    bne     .nonop_done
    mov.b   @(nonop_seq + 1), r1l
    cmp.b   #4, r1l
    bne     .nonop_done
    mov.b   #1, r0l
.nonop_done:
    mov.b   r0l, @(out_buf + 18)

    mov.b   @all_sp_ok, r0l
    mov.b   r0l, @(out_buf + 0)

    mov.l   #1, er0
    mov.l   #out_buf, er1
    mov.l   #24, er2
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
nonop_seq:   .long 0
all_sp_ok:   .byte 0
cur_seq_len: .byte 0
    .balign 4
out_buf:     .space 24
done_marker: .ascii "PSIMPDONE!\n"
