; Probe the resident two-page sprite operation with *test* geometry and an
; out-of-image tile source. Not an application entry or a radio link object.
    .h8300sx
    .section .fixture,"ax"
    .global _test_resident_sprite
_test_resident_sprite:
    jsr @0x5b88:24             ; original clear
    mov.b #0,r0l
    mov.b r0l,@0xff28ba:32     ; no extra horizontal offset
    mov.b r0l,@0xff28bd:32     ; no vertical shift for the logo
    mov.b #92,r0l
    mov.b r0l,@0xff28bf:32
    mov.l #0x9ae8,er1          ; unchanged two-page source
    mov.l #0xff24f6+354,er2    ; upper page begins at (34,16)
    jsr @0x5976:24
    mov.b @_test_with_tiles:32,r0l
    beq done
    mov.b @_test_tile_shift:32,r0l
    mov.b r0l,@0xff28bd:32
    mov.b #29,r0l
    mov.b r0l,@0xff28bf:32
    mov.l #_test_tiles,er1
    mov.l #0xff24f6+705,er2    ; (65,32) before the two-row shift
    jsr @0x5976:24
done:
    rts
