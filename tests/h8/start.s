; GNU H8 simulator test entry, not a reset vector or radio startup.
	.h8300sx
	.section .text
	.global _start
_start:
	mov.l #0x80000, er7
	jsr @_main
; GNU sim's H8 sleep/exit convention (gdb sim/testsuite/h8300/testutils.inc).
	mov.b r0l, r0h
	xor.b r0l, r0l	; wait status: exit byte in bits 8..15, no signal
	mov.w #0xdead, r1
	mov.w #0xbeef, r2
	sleep
