; Stock MAIN 01-10 code slices and callee stub trampolines.
; main.bin is supplied only in a temporary directory from the user's verified
; decoded AH065_M_V0110.bin image.
    .h8300sx

    .section .key_dispatch,"ax"
    .incbin "main.bin",0xce82,0xd014-0xce82

    .section .inline_switch,"ax"
    .incbin "main.bin",0x2a6aa,0x2a6c8-0x2a6aa

    .macro stub_entry sec, target
    .section \sec,"ax"
    jmp @\target:24
    .endm

    stub_entry .stub_txw_clear, _rec_txw_clear
    stub_entry .stub_cw_spot_stop, _rec_cw_spot_stop
    stub_entry .stub_clear_temp_toast, _rec_clear_temp_toast
    stub_entry .stub_debounce, _rec_debounce
    stub_entry .stub_edge_scan, _rec_edge_scan
    stub_entry .stub_press, _rec_press
    stub_entry .stub_short_release, _rec_short_release
    stub_entry .stub_long_hold, _rec_long_hold
    stub_entry .stub_repeat_hold, _rec_repeat_hold
    stub_entry .stub_multi_press, _rec_multi_press
    stub_entry .stub_final_release, _rec_final_release
    stub_entry .stub_atas_stop, _rec_atas_stop
    stub_entry .stub_cw_beacon_stop, _rec_cw_beacon_stop
    stub_entry .stub_apo_reset, _rec_apo_reset

    .section .input,"a"
    .global _vectors
_vectors:
    .incbin "vectors.bin"
