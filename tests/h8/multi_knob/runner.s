; Differential H8SX runner for MAIN 01-10 multi_knob_handler (0x00b902) +
; multi_knob_adjust_dispatch (0x00bd20..0x00c14f).
;
; Reads _vectors: 4-byte big-endian count followed by count x 34-byte inputs
; [33 RAM bytes, 1 pred_flags byte]. Emits count x 48-byte outputs
; [33 RAM bytes, 1 observed_steps, 1 event_count, 13 event IDs] via jsr @0xc7:24,
; followed by "MKNOB-DONE\n" and exit status 37.
    .h8300sx
    .section .fixture,"ax"
    .global _start
    .global _rec_apo_reset, _rec_popup_aux_close, _rec_step_0_to_2
    .global _rec_factory_timer, _rec_menu_scroll, _rec_menu_edit
    .global _rec_align_scroll, _rec_align_adjust, _rec_cw_text_step
    .global _rec_mem_banner_clear, _rec_mem_list_step, _rec_mem_temp_rearm
    .global _rec_qmb_list_step, _rec_toast_clear, _rec_fram_172
    .global _rec_fram_174, _rec_fram_176, _rec_vfo_load_a
    .global _rec_key_up_step, _rec_key_down_step, _rec_vfo_store_working
    .global _rec_mode_is_home_or_mt, _rec_mode_is_vfo_plain, _rec_mode_is_mem_only
    .global _rec_clar_step, _rec_vfo_clear_home_mt, _rec_vfo_save_mode_apply
    .global _rec_mem_chan_step, _rec_vfo_opp_tx, _rec_vfo_enter_mt
    .global _rec_vfo_exit_home, _rec_get_active_mem, _rec_vfo_enter_mt_if_mem
    .global _rec_vfo_mark_refresh, _rec_vfo_opp_single
    .global _rec_adj_02, _rec_adj_03, _rec_adj_08, _rec_adj_09, _rec_adj_0a
    .global _rec_adj_0b, _rec_adj_0c, _rec_adj_0e, _rec_adj_0f, _rec_adj_11
    .global _rec_adj_1e, _rec_adj_20, _rec_adj_21, _rec_adj_24, _rec_adj_25
    .global _rec_adj_26, _rec_adj_27, _rec_adj_2c

_start:
    mov.l   #0x80000, er7
    mov.l   #_vectors, er4
    mov.l   @er4+, er5

.Lloop:
    mov.l   er5, er5
    beq     .Ldone:16

    ; Load 33 RAM bytes + 1 pred_flags byte
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_wait_display_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_band_step_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_vfo_temp_and_tx_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_quick_dial_rounding_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_radio_mode_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_cw_edit_and_list_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_tuner_active_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_panel_popup_screen_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_panel_list_screen_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_panel_refresh_req_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_clarifier_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_cat_multi_knob_steps:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_multi_knob_prev_raw:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_panel_enc2_raw:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_softkey_temp_func_id:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_softkey_focused_func_id:32
    mov.b   @er4+, r0h
    mov.b   @er4+, r0l
    mov.w   r0, @_ram_softkey_focus_timer:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_panel_meter_agc_popup_type:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_panel_toast_feature_id:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_vfo_memory_mode_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_proc_eq_and_split_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_softkey_and_scope_flags:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_soft_key_a:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_soft_key_b:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_soft_key_c:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_func_grid_page_index:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_func_grid_page_cursors+0:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_func_grid_page_cursors+1:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_func_grid_page_cursors+2:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_func_grid_page_cursors+3:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_func_grid_page_cursors+4:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_ram_func_grid_page_cursors+5:32
    mov.b   @er4+, r0l
    mov.b   r0l, @_cur_pred_flags:24

    ; Clear observed_steps, event_count, and 13 event bytes (_out_rec+33..47)
    sub.b   r0l, r0l
    mov.b   r0l, @_out_rec+33:24
    mov.b   r0l, @_out_rec+34:24
    mov.l   #_out_rec+35, er1
    mov.b   #13, r2l
.Lclr:
    mov.b   r0l, @er1
    inc.l   #1, er1
    dec.b   r2l
    bne     .Lclr:8

    mov.l   er4, @_saved_er4:24
    mov.l   er5, @_saved_er5:24
    mov.l   er7, @_saved_sp:24

    mov.l   #0xa5a5a5a5, er0
    mov.l   #0x5a5a5a5a, er1
    mov.l   #0x3c3c3c3c, er2
    mov.l   #0xc3c3c3c3, er3
    jsr     @0x00b902:24

    mov.l   @_saved_sp:24, er0
    cmp.l   er0, er7
    bne     .Lbad_sp:16

    mov.l   @_saved_er4:24, er4
    mov.l   @_saved_er5:24, er5

    ; Snapshot 33 output RAM bytes
    mov.b   @_ram_wait_display_flags:32, r0l
    mov.b   r0l, @_out_rec+0:24
    mov.b   @_ram_band_step_flags:32, r0l
    mov.b   r0l, @_out_rec+1:24
    mov.b   @_ram_vfo_temp_and_tx_flags:32, r0l
    mov.b   r0l, @_out_rec+2:24
    mov.b   @_ram_quick_dial_rounding_flags:32, r0l
    mov.b   r0l, @_out_rec+3:24
    mov.b   @_ram_radio_mode_flags:32, r0l
    mov.b   r0l, @_out_rec+4:24
    mov.b   @_ram_cw_edit_and_list_flags:32, r0l
    mov.b   r0l, @_out_rec+5:24
    mov.b   @_ram_tuner_active_flags:32, r0l
    mov.b   r0l, @_out_rec+6:24
    mov.b   @_ram_panel_popup_screen_flags:32, r0l
    mov.b   r0l, @_out_rec+7:24
    mov.b   @_ram_panel_list_screen_flags:32, r0l
    mov.b   r0l, @_out_rec+8:24
    mov.b   @_ram_panel_refresh_req_flags:32, r0l
    mov.b   r0l, @_out_rec+9:24
    mov.b   @_ram_clarifier_flags:32, r0l
    mov.b   r0l, @_out_rec+10:24
    mov.b   @_ram_cat_multi_knob_steps:32, r0l
    mov.b   r0l, @_out_rec+11:24
    mov.b   @_ram_multi_knob_prev_raw:32, r0l
    mov.b   r0l, @_out_rec+12:24
    mov.b   @_ram_panel_enc2_raw:32, r0l
    mov.b   r0l, @_out_rec+13:24
    mov.b   @_ram_softkey_temp_func_id:32, r0l
    mov.b   r0l, @_out_rec+14:24
    mov.b   @_ram_softkey_focused_func_id:32, r0l
    mov.b   r0l, @_out_rec+15:24
    mov.w   @_ram_softkey_focus_timer:32, r0
    mov.b   r0h, @_out_rec+16:24
    mov.b   r0l, @_out_rec+17:24
    mov.b   @_ram_panel_meter_agc_popup_type:32, r0l
    mov.b   r0l, @_out_rec+18:24
    mov.b   @_ram_panel_toast_feature_id:32, r0l
    mov.b   r0l, @_out_rec+19:24
    mov.b   @_ram_vfo_memory_mode_flags:32, r0l
    mov.b   r0l, @_out_rec+20:24
    mov.b   @_ram_proc_eq_and_split_flags:32, r0l
    mov.b   r0l, @_out_rec+21:24
    mov.b   @_ram_softkey_and_scope_flags:32, r0l
    mov.b   r0l, @_out_rec+22:24
    mov.b   @_ram_soft_key_a:32, r0l
    mov.b   r0l, @_out_rec+23:24
    mov.b   @_ram_soft_key_b:32, r0l
    mov.b   r0l, @_out_rec+24:24
    mov.b   @_ram_soft_key_c:32, r0l
    mov.b   r0l, @_out_rec+25:24
    mov.b   @_ram_func_grid_page_index:32, r0l
    mov.b   r0l, @_out_rec+26:24
    mov.b   @_ram_func_grid_page_cursors+0:32, r0l
    mov.b   r0l, @_out_rec+27:24
    mov.b   @_ram_func_grid_page_cursors+1:32, r0l
    mov.b   r0l, @_out_rec+28:24
    mov.b   @_ram_func_grid_page_cursors+2:32, r0l
    mov.b   r0l, @_out_rec+29:24
    mov.b   @_ram_func_grid_page_cursors+3:32, r0l
    mov.b   r0l, @_out_rec+30:24
    mov.b   @_ram_func_grid_page_cursors+4:32, r0l
    mov.b   r0l, @_out_rec+31:24
    mov.b   @_ram_func_grid_page_cursors+5:32, r0l
    mov.b   r0l, @_out_rec+32:24

    mov.l   #1, er0
    mov.l   #_out_rec, er1
    mov.l   #48, er2
    jsr     @0xc7:24

    dec.l   #1, er5
    bra     .Lloop:16

.Ldone:
    mov.l   #1, er0
    mov.l   #_done_marker, er1
    mov.l   #11, er2
    jsr     @0xc7:24
    mov.b   #37, r0h
    xor.b   r0l, r0l
    mov.w   #0xdead, r1
    mov.w   #0xbeef, r2
    sleep

.Lbad_sp:
    mov.b   #91, r0h
    xor.b   r0l, r0l
    mov.w   #0xdead, r1
    mov.w   #0xbeef, r2
    sleep

; --- Event recording helper: r0l = event ID ---
_record_event:
    mov.b   @_out_rec+34:24, r1l
    cmp.b   #13, r1l
    bhs     .Lrec_inc:8
    extu.w  r1
    extu.l  er1
    add.l   #_out_rec+35, er1
    mov.b   r0l, @er1
.Lrec_inc:
    mov.b   @_out_rec+34:24, r1l
    inc.b   r1l
    mov.b   r1l, @_out_rec+34:24
    mov.l   #0xdead0000, er0
    mov.l   #0xdead0001, er1
    mov.l   #0xdead0002, er2
    mov.l   #0xdead0003, er3
    rts

; apo_timer_reset also snapshots cat_multi_knob_steps right after delta math
_rec_apo_reset:
    mov.b   @_ram_cat_multi_knob_steps:32, r0l
    mov.b   r0l, @_out_rec+33:24
    mov.b   #1, r0l
    bra     _record_event:16

    .macro rec_plain name, id
\name:
    mov.b   #\id, r0l
    bra     _record_event:16
    .endm

    rec_plain _rec_popup_aux_close, 2
    rec_plain _rec_step_0_to_2, 3
    rec_plain _rec_factory_timer, 4
    rec_plain _rec_menu_scroll, 5
    rec_plain _rec_menu_edit, 6
    rec_plain _rec_align_scroll, 7
    rec_plain _rec_align_adjust, 8
    rec_plain _rec_cw_text_step, 9
    rec_plain _rec_mem_banner_clear, 10
    rec_plain _rec_mem_list_step, 11
    rec_plain _rec_mem_temp_rearm, 12
    rec_plain _rec_qmb_list_step, 13
    rec_plain _rec_toast_clear, 14
    rec_plain _rec_fram_172, 15
    rec_plain _rec_fram_174, 16
    rec_plain _rec_fram_176, 17
    rec_plain _rec_vfo_load_a, 18
    rec_plain _rec_key_up_step, 19
    rec_plain _rec_key_down_step, 20
    rec_plain _rec_vfo_store_working, 21
    rec_plain _rec_clar_step, 25
    rec_plain _rec_vfo_clear_home_mt, 26
    rec_plain _rec_vfo_save_mode_apply, 27
    rec_plain _rec_mem_chan_step, 28
    rec_plain _rec_vfo_opp_tx, 29
    rec_plain _rec_vfo_enter_mt, 30
    rec_plain _rec_vfo_exit_home, 31
    rec_plain _rec_vfo_enter_mt_if_mem, 33
    rec_plain _rec_vfo_mark_refresh, 34
    rec_plain _rec_vfo_opp_single, 35

    ; Carry-flag returning predicates
    .macro rec_pred name, id, bit
\name:
    mov.b   #\id, r0l
    jsr     @_record_event:24
    mov.b   @_cur_pred_flags:24, r0l
    btst    #\bit, r0l
    beq     .Lpred_c0_\@:8
    orc     #0x01, ccr
    rts
.Lpred_c0_\@:
    andc    #0xfe, ccr
    rts
    .endm

    rec_pred _rec_mode_is_home_or_mt, 22, 0
    rec_pred _rec_mode_is_vfo_plain, 23, 1
    rec_pred _rec_mode_is_mem_only, 24, 2
    rec_pred _rec_get_active_mem, 32, 3

    ; 18 active adjustable parameter handler recorders (0x80 + func_id)
    rec_plain _rec_adj_02, 0x82
    rec_plain _rec_adj_03, 0x83
    rec_plain _rec_adj_08, 0x88
    rec_plain _rec_adj_09, 0x89
    rec_plain _rec_adj_0a, 0x8a
    rec_plain _rec_adj_0b, 0x8b
    rec_plain _rec_adj_0c, 0x8c
    rec_plain _rec_adj_0e, 0x8e
    rec_plain _rec_adj_0f, 0x8f
    rec_plain _rec_adj_11, 0x91
    rec_plain _rec_adj_1e, 0x9e
    rec_plain _rec_adj_20, 0xa0
    rec_plain _rec_adj_21, 0xa1
    rec_plain _rec_adj_24, 0xa4
    rec_plain _rec_adj_25, 0xa5
    rec_plain _rec_adj_26, 0xa6
    rec_plain _rec_adj_27, 0xa7
    rec_plain _rec_adj_2c, 0xac

    .section .fixture.data,"aw"
    .align 4
_saved_er4:
    .space 4
_saved_er5:
    .space 4
_saved_sp:
    .space 4
_cur_pred_flags:
    .space 1
    .align 4
_out_rec:
    .space 48
_done_marker:
    .ascii "MKNOB-DONE\n"
