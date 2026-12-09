; Test terminal at the original startup caller's post-draw PC. This follows
; application RAM initialization and the real pre-draw LCD flush. No stack
; pointer or display tag is injected at this boundary.
    .section .fixture,"ax"
after_draw:
    stc.w ccr,@0x78120:32
    mov.l er0,@0x78100:32
    mov.l er1,@0x78104:32
    mov.l er2,@0x78108:32
    mov.l er3,@0x7810c:32
    mov.l er4,@0x78110:32
    mov.l er5,@0x78114:32
    mov.l er6,@0x78118:32
    mov.l er7,@0x7811c:32
    .macro snapshot source,size
    mov.l #1,er0
    mov.l #\source,er1
    mov.l #\size,er2
    jsr @0xc7:24
    .endm
    snapshot 0x78100,34
    snapshot 0x7e000,8
    snapshot 0x80000,8
    snapshot 0xff2002,0x9fde
    snapshot return_marker,9
    mov.w #0x2500,r0
    mov.w #0xdead,r1
    mov.w #0xbeef,r2
    sleep
return_marker: .ascii "RETURN-OK"
    .section .low_guard,"aw"
    .byte 0,1,2,3,4,5,6,7
    .section .high_guard,"aw"
    .byte 8,9,10,11,12,13,14,15
