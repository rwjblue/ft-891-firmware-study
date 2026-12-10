; Stock MAIN 01-10 MULTI knob code slices and callee/switch-arm trampolines.
; main.bin is supplied only in a temporary directory from the user's verified
; decoded AH065_M_V0110.bin image.
    .h8300sx

    .section .multi_knob_handler,"ax"
    .incbin "main.bin",0xb902,0xb9f0-0xb902

    .section .softkey_get_temp,"ax"
    .incbin "main.bin",0xbae4,0xbaec-0xbae4

    .section .inline_switch,"ax"
    .incbin "main.bin",0x2a6aa,0x2a6c8-0x2a6aa

    ; Stock multi_knob_adjust_dispatch routing preamble, F-LIST cursor wrap,
    ; lookup tables (0x00bec6, 0x00bede), 45-way switch (0x00c094), and the
    ; stock idle no-op rts at 0x00c14e, followed by 4-byte recorder trampolines
    ; at each of the 18 active adjustable switch-arm entry addresses.
    .section .multi_knob_adjust,"ax"
    .incbin "main.bin",0xbd20,0xc150-0xbd20

    .macro adj_arm addr, target
    .org (\addr - 0xbd20)
    jmp @\target:24
    .endm

    adj_arm 0x0c150, _rec_adj_02
    adj_arm 0x0c178, _rec_adj_03
    adj_arm 0x0c1ac, _rec_adj_08
    adj_arm 0x0c1e2, _rec_adj_09
    adj_arm 0x0c260, _rec_adj_0a
    adj_arm 0x0c366, _rec_adj_0b
    adj_arm 0x0c40a, _rec_adj_0c
    adj_arm 0x0c450, _rec_adj_0e
    adj_arm 0x0c490, _rec_adj_0f
    adj_arm 0x0c4ca, _rec_adj_11
    adj_arm 0x0c578, _rec_adj_1e
    adj_arm 0x0c5bc, _rec_adj_20
    adj_arm 0x0c5e2, _rec_adj_21
    adj_arm 0x0c606, _rec_adj_24
    adj_arm 0x0c6cc, _rec_adj_25
    adj_arm 0x0c6fc, _rec_adj_26
    adj_arm 0x0c72c, _rec_adj_27
    adj_arm 0x0c7de, _rec_adj_2c

    .macro stub_entry sec, target
    .section \sec,"ax"
    jmp @\target:24
    .endm

    stub_entry .stub_apo_reset, _rec_apo_reset
    stub_entry .stub_popup_aux_close, _rec_popup_aux_close
    stub_entry .stub_step_0_to_2, _rec_step_0_to_2
    stub_entry .stub_factory_timer, _rec_factory_timer
    stub_entry .stub_menu_scroll, _rec_menu_scroll
    stub_entry .stub_menu_edit, _rec_menu_edit
    stub_entry .stub_align_scroll, _rec_align_scroll
    stub_entry .stub_align_adjust, _rec_align_adjust
    stub_entry .stub_cw_text_step, _rec_cw_text_step
    stub_entry .stub_mem_banner_clear, _rec_mem_banner_clear
    stub_entry .stub_mem_list_step, _rec_mem_list_step
    stub_entry .stub_mem_temp_rearm, _rec_mem_temp_rearm
    stub_entry .stub_qmb_list_step, _rec_qmb_list_step
    stub_entry .stub_toast_clear, _rec_toast_clear
    stub_entry .stub_fram_172, _rec_fram_172
    stub_entry .stub_fram_174, _rec_fram_174
    stub_entry .stub_fram_176, _rec_fram_176
    stub_entry .stub_vfo_load_a, _rec_vfo_load_a
    stub_entry .stub_key_up_step, _rec_key_up_step
    stub_entry .stub_key_down_step, _rec_key_down_step
    stub_entry .stub_vfo_store_working, _rec_vfo_store_working
    stub_entry .stub_mode_is_home_or_mt, _rec_mode_is_home_or_mt
    stub_entry .stub_mode_is_vfo_plain, _rec_mode_is_vfo_plain
    stub_entry .stub_mode_is_mem_only, _rec_mode_is_mem_only
    stub_entry .stub_clar_step, _rec_clar_step
    stub_entry .stub_vfo_clear_home_mt, _rec_vfo_clear_home_mt
    stub_entry .stub_vfo_save_mode_apply, _rec_vfo_save_mode_apply
    stub_entry .stub_mem_chan_step, _rec_mem_chan_step
    stub_entry .stub_vfo_opp_tx, _rec_vfo_opp_tx
    stub_entry .stub_vfo_enter_mt, _rec_vfo_enter_mt
    stub_entry .stub_vfo_exit_home, _rec_vfo_exit_home
    stub_entry .stub_get_active_mem, _rec_get_active_mem
    stub_entry .stub_vfo_enter_mt_if_mem, _rec_vfo_enter_mt_if_mem
    stub_entry .stub_vfo_mark_refresh, _rec_vfo_mark_refresh
    stub_entry .stub_vfo_opp_single, _rec_vfo_opp_single

    .section .input,"a"
    .global _vectors
_vectors:
    .incbin "vectors.bin"
