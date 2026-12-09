; Complete stock message presentation, including the draw after the logo.
; Only the watchdog and physical LCD transfers are observations here.
    .h8300sx
    .section .watchdog,"ax"
    jmp @_observe_watch
    .section .lcd,"ax"
    jmp @_observe_flush
    .section .fixture,"ax"
    .global _scenario
_scenario:
    jsr @0x8f92:24
    .ifdef POLL_INDICATOR
    mov.b #200,r0l
    mov.b r0l,@0x78110:32
next_poll:
    jsr @0x7ef8:24            ; real stock show/hide dispatcher
    mov.b @0x78110:32,r0l
    dec.b r0l
    mov.b r0l,@0x78110:32
    bne next_poll
    .endif
    jmp @_finish
    .section .seed,"aw"
    .incbin "frame.bin"
    .section .state,"aw"
    .byte 255
    .section .request_ram,"aw"
    .incbin "legend-input.bin"
