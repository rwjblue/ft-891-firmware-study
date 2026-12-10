; Differential H8SX runner for MAIN 01-10 key_dispatch_hook (0x00ce82).
;
; Reads _vectors: 4-byte big-endian count followed by count x 12-byte inputs
; [11 RAM bytes, 1 hook_flags byte]. For each vector, seeds the exact MAIN RAM
; locations, calls stock key_dispatch_hook at 0x00ce82, verifies SP balance,
; and writes a 24-byte result [11 RAM bytes, 1 event_count, 12 event IDs] to
; stdout via GNU sim's write(1, buf, n) trap (jsr @0xc7:24).
; Exits with status 37 after emitting "KDISP-DONE\n".
    .h8300sx
    .section .fixture,"ax"
    .global _start
    .global _rec_debounce, _rec_edge_scan, _rec_cw_spot_stop
    .global _rec_clear_temp_toast, _rec_cw_beacon_stop, _rec_press
    .global _rec_long_hold, _rec_repeat_hold, _rec_multi_press
    .global _rec_short_release, _rec_final_release, _rec_atas_stop
    .global _rec_apo_reset, _rec_txw_clear

_start:
    mov.l   #0x80000, er7
    mov.l   #_vectors, er4
    mov.l   @er4+, er5          ; er5 = vector count

.Lloop:
    mov.l   er5, er5
    beq     .Ldone:16

    ; Load 11 RAM bytes + 1 hook_flags byte from vector at @er4+
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_dial_motion_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_boot_link_ready_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_key_event_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_rx_audio_mute_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_tx_band_and_1750_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_quick_dial_rounding_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_cw_beacon_and_ui_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_key_dispatch_state:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_active_key_code:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_key_scan_code:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_key_hold_timer:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_cur_hook_flags:24

    ; Zero event_count and 12-byte event trace buffer in _out_rec+11..23
    sub.b   r0l, r0l
    mov.b   r0l, @_out_rec+11:24
    mov.l   #_out_rec+12, er1
    sub.l   er0, er0
    mov.l   er0, @er1+
    mov.l   er0, @er1+
    mov.l   er0, @er1+

    ; Save er4, er5, and SP across the stock call
    mov.l   er4, @_saved_er4:24
    mov.l   er5, @_saved_er5:24
    mov.l   er7, @_saved_sp:24

    ; Poison caller-clobbered registers before invoking stock key_dispatch_hook
    mov.l   #0xa5a5a5a5, er0
    mov.l   #0x5a5a5a5a, er1
    mov.l   #0x3c3c3c3c, er2
    mov.l   #0xc3c3c3c3, er3
    jsr     @0x00ce82:24

    ; Verify stack pointer returned balanced
    mov.l   @_saved_sp:24, er0
    cmp.l   er0, er7
    bne     .Lbad_sp:16

    mov.l   @_saved_er4:24, er4
    mov.l   @_saved_er5:24, er5

    ; Snapshot resulting 11 RAM bytes into _out_rec+0..10
    mov.b   @_ram_dial_motion_flags:32, r0l
    mov.b   r0l, @_out_rec+0:24
    mov.b   @_ram_boot_link_ready_flags:32, r0l
    mov.b   r0l, @_out_rec+1:24
    mov.b   @_ram_key_event_flags:32, r0l
    mov.b   r0l, @_out_rec+2:24
    mov.b   @_ram_rx_audio_mute_flags:32, r0l
    mov.b   r0l, @_out_rec+3:24
    mov.b   @_ram_tx_band_and_1750_flags:32, r0l
    mov.b   r0l, @_out_rec+4:24
    mov.b   @_ram_quick_dial_rounding_flags:32, r0l
    mov.b   r0l, @_out_rec+5:24
    mov.b   @_ram_cw_beacon_and_ui_flags:32, r0l
    mov.b   r0l, @_out_rec+6:24
    mov.b   @_ram_key_dispatch_state:32, r0l
    mov.b   r0l, @_out_rec+7:24
    mov.b   @_ram_active_key_code:32, r0l
    mov.b   r0l, @_out_rec+8:24
    mov.b   @_ram_key_scan_code:32, r0l
    mov.b   r0l, @_out_rec+9:24
    mov.b   @_ram_key_hold_timer:32, r0l
    mov.b   r0l, @_out_rec+10:24

    ; Emit 24-byte result record to stdout
    mov.l   #1, er0
    mov.l   #_out_rec, er1
    mov.l   #24, er2
    jsr     @0xc7:24

    dec.l   #1, er5
    bra     .Lloop:16

.Ldone:
    mov.l   #1, er0
    mov.l   #_done_marker, er1
    mov.l   #11, er2
    jsr     @0xc7:24
    mov.b   #37, r0h
    xor.b   r0l, r0l
    mov.w   #0xdead, r1
    mov.w   #0xbeef, r2
    sleep

.Lbad_sp:
    mov.b   #91, r0h
    xor.b   r0l, r0l
    mov.w   #0xdead, r1
    mov.w   #0xbeef, r2
    sleep

; --- Event recording helper: r0l = event ID ---
; Clobbers er0..er3 intentionally on return (matching H8SX caller-saved ABI)
; to prove stock key_dispatch_hook does not depend on callee register preservation.
_record_event:
    mov.b   @_out_rec+11:24, r1l
    cmp.b   #12, r1l
    bhs     .Lrec_inc:8
    extu.w  r1
    extu.l  er1
    add.l   #_out_rec+12, er1
    mov.b   r0l, @er1
.Lrec_inc:
    mov.b   @_out_rec+11:24, r1l
    inc.b   r1l
    mov.b   r1l, @_out_rec+11:24
    mov.l   #0xdead0000, er0
    mov.l   #0xdead0001, er1
    mov.l   #0xdead0002, er2
    mov.l   #0xdead0003, er3
    rts

    .macro rec_plain name, id
\name:
    mov.b   #\id, r0l
    bra     _record_event:16
    .endm

    rec_plain _rec_debounce, 1
    rec_plain _rec_edge_scan, 2
    rec_plain _rec_cw_spot_stop, 3
    rec_plain _rec_clear_temp_toast, 4
    rec_plain _rec_cw_beacon_stop, 5
    rec_plain _rec_long_hold, 7
    rec_plain _rec_repeat_hold, 8
    rec_plain _rec_final_release, 11
    rec_plain _rec_atas_stop, 12
    rec_plain _rec_apo_reset, 13
    rec_plain _rec_txw_clear, 14

_rec_press:
    mov.b   #6, r0l
    jsr     @_record_event:24
    mov.b   @_cur_hook_flags:24, r0l
    btst    #1, r0l             ; KEY_HOOK_SUPPRESS_ON_PRESS
    beq     .Lpress_ret:8
    bset    #0, @_ram_key_event_flags:32
.Lpress_ret:
    rts

_rec_multi_press:
    mov.b   #9, r0l
    jsr     @_record_event:24
    mov.b   @_cur_hook_flags:24, r0l
    btst    #2, r0l             ; KEY_HOOK_SUPPRESS_ON_MULTI_PRESS
    beq     .Lmp_ret:8
    bset    #0, @_ram_key_event_flags:32
.Lmp_ret:
    rts

_rec_short_release:
    mov.b   #10, r0l
    jsr     @_record_event:24
    mov.b   @_cur_hook_flags:24, r0l
    btst    #0, r0l             ; KEY_HOOK_SUPPRESS_ON_SHORT_RELEASE
    beq     .Lsr_ret:8
    bset    #0, @_ram_key_event_flags:32
.Lsr_ret:
    rts

    .section .fixture.data,"aw"
    .align 4
_saved_er4:
    .space 4
_saved_er5:
    .space 4
_saved_sp:
    .space 4
_cur_hook_flags:
    .space 1
    .align 4
_out_rec:
    .space 24
_done_marker:
    .ascii "KDISP-DONE\n"
