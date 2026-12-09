; Observer for a private CPU fixture, never a radio startup object.
; The simulator implements jsr @0xc7 as write(fd, bytes, n). Capture stdout
; locally: the framebuffer may contain private artwork. No host file opens.
    .h8300sx
    .section .fixture,"ax"
    .global _start, _finish, _observe_watch, _observe_flush, _observe_tick
    .global _observe_end, _observe_control
_start:
    mov.l #0x80000,er7
    .ifdef ALT_ABI
    mov.l #0x817392af,er0
    mov.l #0xab7813cc,er1
    mov.l #0x31bc7051,er2
    mov.l #0x983fcf0b,er3
    mov.l #0x52ab2991,er4
    mov.l #0xe0273d61,er5
    mov.l #0xac1e513b,er6
    ldc #0xa1,ccr
    .else
    mov.l #0x11111111,er0
    mov.l #0x22222222,er1
    mov.l #0x33333333,er2
    mov.l #0x44444444,er3
    mov.l #0x55555555,er4
    mov.l #0x66666666,er5
    mov.l #0x77777777,er6
    ldc #0x84,ccr
    .endif
    jsr @_observe_control
    jsr @_observe_control
    jmp @_scenario

    .macro emit src,count
    mov.l #1,er0
    mov.l #\src,er1
    mov.l #\count,er2
    jsr @0xc7:24
    .endm
    .macro event name,id
\name:
    stc.w ccr,@0x78020:32
    mov.l er0,@0x78000:32
    mov.b #\id,r0l
    mov.b r0l,@0x78022:32
    bra capture:16
    .endm
    event _observe_control,1
    event _observe_watch,2
    event _observe_flush,3
    event _observe_tick,4
    event _observe_end,5
capture:
    mov.l er1,@0x78004:32
    mov.l er2,@0x78008:32
    mov.l er3,@0x7800c:32
    mov.l er4,@0x78010:32
    mov.l er5,@0x78014:32
    mov.l er6,@0x78018:32
    mov.l er7,@0x7801c:32
    emit 0x78000,35
    emit 0xff24f5,962
    emit 0xff2d59,1
    .ifdef LEGEND_RAM
    emit 0xff2002,0x9fde       ; entire stock application RAM clear interval
    .endif
    mov.l @0x78000:32,er0
    mov.l @0x78004:32,er1
    mov.l @0x78008:32,er2
    ldc.w @0x78020:32,ccr
    rts
_finish:
    jsr @_observe_end
    emit pass_marker,12
    mov.w #0x2500,r0   ; deliberate exit 37, not an always-zero success
    mov.w #0xdead,r1
    mov.w #0xbeef,r2
    sleep
pass_marker:
    .ascii "SPLASH-DONE\n"
