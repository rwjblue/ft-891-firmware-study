/* Differential H8SX runner for MAIN 01-10 SPI FRAM I/O (0x003762-0x003987).
 *
 * Executes the real 550-byte stock FRAM + bit-banged SPI driver against a
 * wire-level SPI Mode 3 monitor hooked at fram_spi_short_delay (0x02a862).
 */
    .h8300sx

    .section .stub_watchdog,"ax"
    /* watchdog_service (0x02c888): must preserve r1, r2, er3, er4-er6. */
    mov.b   @wdog_count, r0l
    inc.b   r0l
    mov.b   r0l, @wdog_count
    mov.l   #0xdeadbeef, er0
    rts

    .section .stub_delay,"ax"
    /* fram_spi_short_delay (0x02a862): preserves all registers and monitors
     * Port F (PF0=/CS, PF1=MOSI, PF2=/WP, PF3=SCK) + drives PF4=MISO. */
    mov.l   er0, @-er7
    mov.l   er1, @-er7
    mov.l   er2, @-er7
    mov.l   er3, @-er7

    mov.b   @_io_pfdr:32, r0l
    btst    #0, r0l
    beq     .delay_cs_low

    /* /CS is high: inter-transaction delay. Log CS_HIGH_DELAY and reset SPI state. */
    mov.b   #3, r0h
    xor.b   r1l, r1l
    jsr     @log_spi_event:24
    xor.b   r0l, r0l
    mov.b   r0l, @spi_bit_cnt
    mov.b   r0l, @spi_shift
    mov.b   r0l, @spi_tx_cnt
    mov.b   r0l, @spi_is_read
    mov.b   r0l, @spi_in_rx
    mov.b   r0l, @spi_rx_idx
    bra     .delay_done:16

.delay_cs_low:
    /* Only clock on SCK == 0 (PF3 == 0). */
    btst    #3, r0l
    bne     .delay_done:16

    mov.b   @spi_in_rx, r1h
    bne     .delay_rx_bit:16

    /* TX bit: sample MOSI (PF1) into spi_shift (MSB-first). */
    mov.b   @spi_shift, r1l
    shll.b  r1l
    btst    #1, r0l
    beq     .delay_mosi_zero
    or.b    #1, r1l
.delay_mosi_zero:
    mov.b   r1l, @spi_shift
    mov.b   @spi_bit_cnt, r1h
    inc.b   r1h
    mov.b   r1h, @spi_bit_cnt
    cmp.b   #8, r1h
    bne     .delay_done:16

    /* Completed one TX byte in r1l. */
    xor.b   r1h, r1h
    mov.b   r1h, @spi_bit_cnt
    mov.b   r1h, @spi_shift
    mov.b   #1, r0h
    jsr     @log_spi_event:24

    /* Track READ (0x03) + 2 address bytes -> switch to RX data phase. */
    mov.b   @spi_tx_cnt, r2l
    bne     .delay_tx_not_first
    cmp.b   #3, r1l
    bne     .delay_tx_not_first
    mov.b   #1, r2h
    mov.b   r2h, @spi_is_read
.delay_tx_not_first:
    inc.b   r2l
    mov.b   r2l, @spi_tx_cnt
    mov.b   @spi_is_read, r2h
    beq     .delay_done:16
    cmp.b   #3, r2l
    bne     .delay_done:16
    mov.b   #1, r2h
    mov.b   r2h, @spi_in_rx
    xor.b   r2h, r2h
    mov.b   r2h, @spi_rx_idx
    bra     .delay_done:16

.delay_rx_bit:
    /* RX bit: drive next MSB onto io_portf bit 4 (MISO). */
    mov.b   @spi_bit_cnt, r1h
    bne     .delay_rx_have_byte
    xor.l   er2, er2
    mov.b   @spi_rx_idx, r2l
    add.l   #rx_buf, er2
    mov.b   @er2, r1l
    mov.b   r1l, @spi_shift
    mov.b   r1l, @spi_rx_orig
.delay_rx_have_byte:
    mov.b   @spi_shift, r1l
    shll.b  r1l
    bcs     .delay_miso_one
    bclr    #4, @_io_portf:32
    bra     .delay_miso_set
.delay_miso_one:
    bset    #4, @_io_portf:32
.delay_miso_set:
    mov.b   r1l, @spi_shift
    mov.b   @spi_bit_cnt, r1h
    inc.b   r1h
    mov.b   r1h, @spi_bit_cnt
    cmp.b   #8, r1h
    bne     .delay_done:16

    /* Completed one RX byte. */
    xor.b   r1h, r1h
    mov.b   r1h, @spi_bit_cnt
    mov.b   @spi_rx_orig, r1l
    mov.b   #2, r0h
    jsr     @log_spi_event:24
    mov.b   @spi_rx_idx, r2l
    inc.b   r2l
    mov.b   r2l, @spi_rx_idx

.delay_done:
    mov.l   @er7+, er3
    mov.l   @er7+, er2
    mov.l   @er7+, er1
    mov.l   @er7+, er0
    rts

    .section .fixture,"ax"
    .global _start

/* Log 4-byte SPI event: r0h=kind, r1l=byte_val, r0l=pfdr (reads @_io_ier_lo).
 * Clobbers er2, er3 only; preserves r0, r1. */
log_spi_event:
    mov.b   @ev_count, r2l
    cmp.b   #28, r2l
    bcc     .log_full
    xor.l   er3, er3
    mov.b   r2l, r3l
    inc.b   r2l
    mov.b   r2l, @ev_count
    shll.l  er3
    shll.l  er3
    add.l   #out_events, er3
    mov.b   r0h, @er3
    inc.l   #1, er3
    mov.b   r1l, @er3
    inc.l   #1, er3
    mov.b   r0l, @er3
    inc.l   #1, er3
    mov.b   @_io_ier_lo:32, r2h
    mov.b   r2h, @er3
.log_full:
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

    /* Clear per-vector state and pre-fill dst_buf with 0xA5 canary. */
    xor.b   r0l, r0l
    mov.b   r0l, @wdog_count
    mov.b   r0l, @ev_count
    mov.b   r0l, @spi_bit_cnt
    mov.b   r0l, @spi_shift
    mov.b   r0l, @spi_tx_cnt
    mov.b   r0l, @spi_is_read
    mov.b   r0l, @spi_in_rx
    mov.b   r0l, @spi_rx_idx
    mov.b   r0l, @_io_portf:32

    mov.l   #out_events, er1
    mov.w   #112, r2
.clr_ev:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.w   #1, r2
    bne     .clr_ev

    mov.l   #dst_buf, er1
    mov.b   #0xa5, r0l
    mov.b   #16, r2l
.fill_dst:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .fill_dst

    /* Copy 16-byte vector payload into src_buf and rx_buf. */
    mov.l   @cur_vec_ptr, er0
    add.l   #8, er0
    mov.l   #src_buf, er1
    mov.l   #rx_buf, er2
    mov.b   #16, r3l
.copy_data:
    mov.b   @er0+, r3h
    mov.b   r3h, @er1
    inc.l   #1, er1
    mov.b   r3h, @er2
    inc.l   #1, er2
    dec.b   r3l
    bne     .copy_data

    /* Initialize I/O registers and input registers from vector header using er3 as base. */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(4:16, er3), r1l
    mov.b   r1l, @_io_ier_lo:32
    mov.b   @(5:16, er3), r1l
    mov.b   r1l, @_io_pfdr:32

    /* Load op, count, addr, r0h_init, r0l_init, and sentinel er4-er6. */
    mov.b   @(0:16, er3), r1l
    mov.b   r1l, @cur_op
    xor.l   er1, er1
    mov.w   @(2:16, er3), r1
    xor.l   er2, er2
    mov.b   @(1:16, er3), r2l
    mov.b   @(6:16, er3), r0h
    mov.b   @(8:16, er3), r0l

    mov.l   #0x11223344, er4
    mov.l   #0x55667788, er5
    mov.l   #0x99aabbcc, er6
    mov.l   er7, @saved_sp

    mov.b   @cur_op, r3l
    cmp.b   #0, r3l
    beq     .do_read_byte
    cmp.b   #1, r3l
    beq     .do_read_block
    cmp.b   #2, r3l
    beq     .do_write_byte
    cmp.b   #3, r3l
    beq     .do_write_block
    cmp.b   #4, r3l
    beq     .do_spi_write
    bra     .do_spi_read

.do_read_byte:
    mov.l   #dst_buf, er3
    mov.l   er3, @base_er3
    jsr     @0x003762:24
    bra     .after_call

.do_read_block:
    mov.l   #dst_buf, er3
    mov.l   er3, @base_er3
    jsr     @0x00379c:24
    bra     .after_call

.do_write_byte:
    mov.l   #src_buf, er3
    mov.l   er3, @base_er3
    jsr     @0x0037e2:24
    bra     .after_call

.do_write_block:
    mov.l   #src_buf, er3
    mov.l   er3, @base_er3
    jsr     @0x00387c:24
    bra     .after_call

.do_spi_write:
    mov.l   #src_buf, er3
    mov.l   er3, @base_er3
    bclr    #0, @_io_pfdr:32
    jsr     @0x00391c:24
    bra     .after_call

.do_spi_read:
    mov.l   #dst_buf, er3
    mov.l   er3, @base_er3
    mov.b   #1, r0l
    mov.b   r0l, @spi_in_rx
    bclr    #0, @_io_pfdr:32
    jsr     @0x003954:24

.after_call:
    /* Pack 140-byte output record into out_rec. */
    mov.b   r0l, @out_rec
    mov.b   @_io_ier_lo:32, r0l
    mov.b   r0l, @(out_rec + 1)
    mov.b   @_io_pfdr:32, r0l
    mov.b   r0l, @(out_rec + 2)
    mov.b   @wdog_count, r0l
    mov.b   r0l, @(out_rec + 3)
    mov.w   r1, @(out_rec + 4)
    mov.w   r2, @(out_rec + 6)
    mov.l   @base_er3, er0
    sub.l   er0, er3
    mov.w   r3, @(out_rec + 8)

    /* Verify er4, er5, er6, and er7 survived untouched. */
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
    mov.b   r0l, @(out_rec + 10)
    mov.b   @ev_count, r0l
    mov.b   r0l, @(out_rec + 11)

    /* Copy dst_buf (16 B) to out_rec + 12. */
    mov.l   #dst_buf, er0
    mov.l   #out_rec + 12, er1
    mov.b   #16, r2l
.copy_dst_out:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_dst_out

    /* Copy out_events (112 B) to out_rec + 28. */
    mov.l   #out_events, er0
    mov.l   #out_rec + 28, er1
    mov.w   #112, r2
.copy_ev_out:
    mov.b   @er0+, r3l
    mov.b   r3l, @er1
    inc.l   #1, er1
    dec.w   #1, r2
    bne     .copy_ev_out

    /* Emit 140-byte record to stdout via GNU sim write(1, out_rec, 140). */
    mov.l   #1, er0
    mov.l   #out_rec, er1
    mov.l   #140, er2
    jsr     @0xc7:24

    /* Advance vector pointer and decrement remaining count. */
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

    /* Exit status 37 via GNU H8 simulator magic convention. */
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
base_er3:       .long 0
cur_op:         .byte 0
wdog_count:     .byte 0
ev_count:       .byte 0
spi_bit_cnt:    .byte 0
spi_shift:      .byte 0
spi_tx_cnt:     .byte 0
spi_is_read:    .byte 0
spi_in_rx:      .byte 0
spi_rx_idx:     .byte 0
spi_rx_orig:    .byte 0
    .balign 4
src_buf:        .space 16
rx_buf:         .space 16
dst_buf:        .space 16
out_events:     .space 112
out_rec:        .space 140
done_marker:    .ascii "FRAM-DONE!\n"

    .section .input,"a"
input_vectors:
    .incbin "vectors.local"
