; Read-only display request experiment. Stop AT the renderer entry, before
; drawing. None of these sections go into either application link.
    .h8300sx
    .section .fixture,"ax"
    .global _start
_start:
    mov.l #0x80000,er7
    mov.b #SEED,r0l
    mov.b r0l,@0xff28c1:32
    mov.b #0x80,r0l            ; dirty seed: the ready-handler gate starts set
    mov.b r0l,@0xff2d57:32
    mov.w #COUNT,r0
    mov.w r0,@0xff2d1e:32
    mov.b @0xff28c1:32,r0l
    mov.b r0l,@initial:32
    .if CASE == 0
    jmp @0x113a:24             ; stock call to application RAM initialization
    .elseif CASE == 1
    jmp @0x8f92:24             ; include the message caller's own assignment
    .elseif CASE == 2
    jsr @0x7e8c:24             ; isolated delayed display action control
    mov.b #3,r0l              ; returned without dispatching the action
    bra collect
    .else
    jmp @0x8f9a:24             ; negative: too late to see the assignment
    .endif

; The CPU simulator has no real elapsed time. Drive only the raw clock
; sample, not the ready bits, request byte, or conditional countdown.
clock_advance:
    stc.w ccr,@-er7
    mov.l er0,@-er7
    mov.b @0xff2d1c:32,r0l
    add.b #STEP,r0l
    mov.b r0l,@0xff2d1c:32
    mov.w @visits:32,r0
    inc.w #1,r0
    mov.w r0,@visits:32
    mov.l @er7+,er0
    ldc.w @er7+,ccr
    rts
at_draw:
    mov.b #1,r0l
    bra collect
at_action:
    mov.b #2,r0l
collect:
    mov.b r0l,@boundary:32
    mov.l er7,@stack:32
    mov.b @0xff28c1:32,r0l
    mov.b r0l,@observed:32
    mov.b @0xff2d57:32,r0l
    mov.b r0l,@ready:32
    mov.w @0xff2d1e:32,r0
    mov.w r0,@countdown:32
    mov.l #1,er0
    mov.l #record,er1
    mov.l #18,er2
    jsr @0xc7:24
    mov.w #0x2500,r0
    mov.w #0xdead,r1
    mov.w #0xbeef,r2
    sleep

    .section .request_record,"aw"
record:     .ascii "SREQ"
boundary:   .byte 0
initial:    .byte 0
observed:   .byte 0
ready:      .byte 0
countdown:  .word 0
visits:     .word 0
stack:      .long 0
            .ascii "OK"

    .section .draw_boundary,"ax"
    jmp @at_draw
    .section .action_boundary,"ax"
    jmp @at_action
    .section .time_wait,"ax"
    jmp @clock_advance
    .section .watchdog,"ax"
    jmp @clock_advance
    .section .adc,"ax"
    rts                       ; no physical converter to signal completion
