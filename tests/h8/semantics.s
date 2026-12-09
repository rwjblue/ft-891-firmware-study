; Synthetic CPU gate, not radio code. Fail distinctly if addressing, Z or
; register saves differ from the behavior the C comparison relies on.
	.h8300sx
	.section .text
	.global _main
_main:
	mov.l #0xf12345,er1
	mov.l #0x002345,er2
	mov.b #0x52,r3l
	mov.b r3l,@er1
	mov.b #0x21,r3l
	mov.b r3l,@er2
	btst #1,@0xf12345:32
	beq bit_fail
	btst #5,@0xf12345:32
	bne bit_fail
	mov.b @er1,r3l
	cmp.b #0x52,r3l
	bne bit_fail
	mov.l er7,er5
	mov.l er7,er4
	subs #4,er4
	mov.l #0x13579bdf,er1
	mov.l er1,@-er7
	cmp.l er4,er7
	bne stack_pre
	mov.l @er7,er2
	cmp.l er1,er2
	bne stack_mem
	mov.l @er7+,er3
	cmp.l er1,er3
	bne stack_pop
	cmp.l er5,er7
	bne stack_post
	mov.w #0,r0
	rts
bit_fail:
	mov.w #31,r0
	rts
stack_pre:
	mov.w #32,r0
	bra stack_fail
stack_mem:
	mov.w #33,r0
	bra stack_fail
stack_pop:
	mov.w #34,r0
	bra stack_fail
stack_post:
	mov.w #35,r0
stack_fail:
	mov.l er5,er7
	rts
