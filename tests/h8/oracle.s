; Test fixture for GNU sim only: bind five bytes of synthetic RAM to the
; locations read by the isolated MAIN selector. No board startup/peripherals.
	.h8300sx
	.global _fixture_wdh, _fixture_nar, _fixture_normal, _fixture_narrow, _fixture_status
	.set _fixture_wdh, 0xff2085
	.set _fixture_nar, 0xff2075
	.set _fixture_normal, 0xff208b
	.set _fixture_narrow, 0xff208a
	.set _fixture_status, 0xff204b
	.section .text
	.global _fixture_select
_fixture_select:
	jsr @selector
	mov.b r1l,r0l
	rts
selector:
; Supplied only from the matching private image in a temporary directory.
	.incbin "selector.local"
; Isolate the decision *after* selection. The fixture observes the two exits:
; no request, or the request code immediately before transport. Its return
; value is an observation, not the stock C ABI or evidence of DSP delivery.
	.global _fixture_request, _fixture_force, _fixture_last
	.set _fixture_force, 0xff202d
	.set _fixture_last, 0xff2d4c
_fixture_request:
	mov.b r0l,r1l
	bra decision
no_request:
	mov.w #0,r0
	rts
; Keep the stock PC-relative branch to the no-request exit at its distance.
	.space 40 - (. - no_request)
decision:
	.incbin "request.local"
	rts
	.section .rodata
	.align 1
	.global _fixture_hz
_fixture_hz:
	.incbin "widths.local"
