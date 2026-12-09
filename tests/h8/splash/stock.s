; Read-only slices of the selected private decode: stock or finished baseline.
; A CPU fixture, not a complete image. No renderer object is linked here.
    .h8300sx
    .section .startup,"ax"
    .incbin "panel.bin",0x11be,0x1212-0x11be
    .section .render,"ax"
    .incbin "panel.bin",0x1a00,0x5a72-0x1a00
    .section .render_tables,"ax"
    .incbin "panel.bin",0x5b88,0x7c72-0x5b88
    .section .copy_helper,"ax"
    .incbin "panel.bin",0x7e22,0x7e46-0x7e22
    .section .other_caller,"ax"
    .incbin "panel.bin",0x8f92,0x8f9e-0x8f92  ; include its request assignment
    jmp @_finish
    .section .operating,"ax"
    .incbin "panel.bin",0x90da,0x9102-0x90da
    .section .art_tables,"a"
    .incbin "panel.bin",0x96a0,0xc630-0x96a0
    .section .main_loop,"ax"
    .incbin "panel.bin",0x7c72,12
    jmp @_finish

; Both decoded-image fixtures use these test-only service stand-ins. Any
; rebuilt display routines must already be in the selected input bytes.
    .section .watchdog,"ax"
    jmp @_observe_watch
    .section .lcd,"ax"
    jmp @_observe_flush
    .section .tick,"ax"
    jsr @_observe_tick
    bset #7,@0xff2d56:32  ; synthetic ready tick
    bset #6,@0xff2d57:32  ; external readiness after the hold
    rts
    .section .service,"ax"
    rts
    .section .transport,"ax"
    jmp @0x90da:24        ; start at the identified stock message handler
    .section .keys,"ax"
    rts
    .section .message_tag,"a"
    .byte 0x20
