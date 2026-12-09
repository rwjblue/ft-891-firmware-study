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
    jmp @_finish
    .section .seed,"aw"
    .incbin "frame.bin"
    .section .state,"aw"
    .byte 255
    .section .request_ram,"aw"
    .incbin "legend-input.bin"
