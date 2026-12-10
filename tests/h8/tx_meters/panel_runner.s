/* Differential H8SX runner for PANEL 01-01 meter rendering, decay & peak hold. */
    .h8300sx

    .section .synth_scale_ptrs,"a"
    .long   synth_scales + 0 * 236
    .long   synth_scales + 1 * 236
    .long   synth_scales + 2 * 236
    .long   synth_scales + 3 * 236
    .long   synth_scales + 4 * 236
    .long   synth_scales + 5 * 236

    .section .synth_badge_ptrs,"a"
    .long   0
    .long   1
    .long   2
    .long   3
    .long   4
    .long   5
    .long   6
    .long   7

    .section .stub_load_sprite,"ax"
    jmp     @_load_sprite_body:24
    .section .fixture,"ax"
_load_sprite_body:
    mov.b   r5l, @out_badge_idx
    mov.b   #1, r0l
    jsr     @log_call:24
    rts

    .section .stub_blit_sprite,"ax"
    jmp     @_blit_sprite_body:24
    .section .fixture,"ax"
_blit_sprite_body:
    mov.b   #2, r0l
    jsr     @log_call:24
    rts

    .section .stub_draw_overlays,"ax"
    jmp     @_draw_overlays_body:24
    .section .fixture,"ax"
_draw_overlays_body:
    mov.b   #3, r0l
    jsr     @log_call:24
    rts

    .section .stub_lcd_flush,"ax"
    jmp     @_lcd_flush_body:24
    .section .fixture,"ax"
_lcd_flush_body:
    mov.b   #4, r0l
    jsr     @log_call:24
    rts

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
    mov.b   r0l, @out_badge_idx
    mov.b   r0l, @_ram_render_bit_offset:32
    mov.l   #call_log, er1
    mov.b   #6, r2l
.clr_calls:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .clr_calls

    /* Load 16-byte input vector into PANEL RAM. */
    mov.l   @cur_vec_ptr, er3
    mov.b   @(0:16, er3), r0l
    mov.b   r0l, @cur_op
    mov.b   @(1:16, er3), r0l
    mov.b   r0l, @_ram_op_meter_mode:32
    mov.b   @(2:16, er3), r0l
    mov.b   r0l, @_ram_op_meter_value:32
    mov.b   @(3:16, er3), r0l
    mov.b   r0l, @_ram_panel_boot_flags:32
    mov.b   @(4:16, er3), r0l
    mov.b   r0l, @_ram_scheduler_tick_flags:32
    mov.b   @(5:16, er3), r0l
    mov.b   r0l, @_ram_display_state:32
    mov.b   @(6:16, er3), r0l
    mov.b   r0l, @_ram_meter_and_bcd_flags:32
    mov.b   @(7:16, er3), r0l
    mov.b   r0l, @_ram_meter_tx_scale_cached:32
    mov.b   @(8:16, er3), r0l
    mov.b   r0l, @_ram_meter_peak_value:32
    mov.b   @(9:16, er3), r0l
    mov.b   r0l, @_ram_meter_peak_subtimer:32
    mov.b   @(10:16, er3), r0l
    mov.b   r0l, @_ram_meter_peak_timer:32
    mov.b   @(11:16, er3), r0l
    mov.b   r0l, @_ram_meter_peak_duration_cfg:32
    mov.b   @(12:16, er3), r0l
    mov.b   r0l, @_ram_meter_target_cols:32
    mov.b   @(13:16, er3), r0l
    mov.b   r0l, @_ram_meter_current_cols:32
    mov.b   @(14:16, er3), r0l
    mov.b   r0l, @_ram_meter_decay_timer:32
    mov.b   @(15:16, er3), r0l

    /* Fill both 118-byte framebuffer slices (page 2 & page 3) with fb_seed_byte. */
    mov.l   #_fb_page2, er1
    mov.l   #_fb_page3, er2
    mov.b   #118, r3l
.fill_fb:
    mov.b   r0l, @er1
    inc.l   #1, er1
    mov.b   r0l, @er2
    inc.l   #1, er2
    dec.b   r3l
    bne     .fill_fb

    mov.l   er7, @saved_sp

    mov.b   @cur_op, r0l
    cmp.b   #0, r0l
    beq     .do_draw_scale
    cmp.b   #1, r0l
    beq     .do_tick_decay
    cmp.b   #2, r0l
    beq     .do_tick_peak
    cmp.b   #3, r0l
    beq     .do_state_reset
    bra     .do_peak_reset

.do_draw_scale:
    jsr     @0x004ee2:24
    bra     .after_call

.do_tick_decay:
    jsr     @0x007f28:24
    bra     .after_call

.do_tick_peak:
    jsr     @0x008078:24
    bra     .after_call

.do_state_reset:
    jsr     @0x008114:24
    bra     .after_call

.do_peak_reset:
    jsr     @0x00811c:24

.after_call:
    /* Pack 256-byte output record: 20 B header/calls + 118 B page 2 + 118 B page 3. */
    mov.b   @_ram_render_bit_offset:32, r0l
    mov.b   r0l, @(out_rec + 0)
    mov.b   @_ram_display_state:32, r0l
    mov.b   r0l, @(out_rec + 1)
    mov.b   @_ram_meter_and_bcd_flags:32, r0l
    mov.b   r0l, @(out_rec + 2)
    mov.b   @_ram_meter_tx_scale_cached:32, r0l
    mov.b   r0l, @(out_rec + 3)
    mov.b   @_ram_meter_peak_value:32, r0l
    mov.b   r0l, @(out_rec + 4)
    mov.b   @_ram_meter_peak_subtimer:32, r0l
    mov.b   r0l, @(out_rec + 5)
    mov.b   @_ram_meter_peak_timer:32, r0l
    mov.b   r0l, @(out_rec + 6)
    mov.b   @_ram_meter_peak_duration_cfg:32, r0l
    mov.b   r0l, @(out_rec + 7)
    mov.b   @_ram_meter_target_cols:32, r0l
    mov.b   r0l, @(out_rec + 8)
    mov.b   @_ram_meter_current_cols:32, r0l
    mov.b   r0l, @(out_rec + 9)
    mov.b   @_ram_meter_decay_timer:32, r0l
    mov.b   r0l, @(out_rec + 10)
    mov.b   @out_badge_idx, r0l
    mov.b   r0l, @(out_rec + 11)

    mov.b   #1, r0l
    mov.l   @saved_sp, er1
    cmp.l   er1, er7
    beq     .sp_ok
    xor.b   r0l, r0l
.sp_ok:
    mov.b   r0l, @(out_rec + 12)
    mov.b   @call_count, r0l
    mov.b   r0l, @(out_rec + 13)

    mov.l   #call_log, er0
    mov.l   #out_rec + 14, er1
    mov.b   #6, r2l
.copy_calls_out:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_calls_out

    /* Copy 118 B page 2 (out_rec + 20) and 118 B page 3 (out_rec + 138). */
    mov.l   #_fb_page2, er0
    mov.l   #out_rec + 20, er1
    mov.b   #118, r2l
.copy_p2:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_p2

    mov.l   #_fb_page3, er0
    mov.l   #out_rec + 138, er1
    mov.b   #118, r2l
.copy_p3:
    mov.b   @er0+, r2h
    mov.b   r2h, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .copy_p3

    mov.l   #1, er0
    mov.l   #out_rec, er1
    mov.l   #256, er2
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
cur_op:         .byte 0
out_badge_idx:  .byte 0
call_count:     .byte 0
    .balign 4
call_log:       .space 6
    .balign 4
out_rec:        .space 256
done_marker:    .ascii "PMTR-DONE!\n"
    .balign 2
synth_scales:
    .incbin "synth_scales.local"

    .section .input,"a"
input_vectors:
    .incbin "vectors.local"
