#ifndef FT891_MULTI_KNOB_H
#define FT891_MULTI_KNOB_H

#include <stddef.h>

/*
 * Behavioral C model of MAIN 01-10's MULTI rotary-encoder routing engine:
 *   - multi_knob_handler (0x00b902..0x00b9ef)
 *   - softkey_get_temp_func_id (0x00bae4..0x00baeb)
 *   - multi_knob_adjust_dispatch routing + F-LIST cursor wrap + 45-way switch
 *     (0x00bd20..0x00c14f, including 0x00be0a, 0x00bec6, 0x00bede, 0x00bf8c)
 *
 * Original model verified differentially against stock AH065_M_V0110.bin in
 * GNU H8 simulator (h8300-elf-run).
 */

/* Exact bitmask of the 18 F-LIST function IDs (0..44) that have active
 * parameter handlers in multi_knob_adjust_dispatch (0x00c094). All other 27
 * IDs in 0..44 (plus >= 45) jump directly to 0x00c14e (rts) as idle no-ops. */
#define MULTI_KNOB_ADJUSTABLE_MASK \
    ((1ULL << 2) | (1ULL << 3) | (1ULL << 8) | (1ULL << 9) | (1ULL << 10) | \
     (1ULL << 11) | (1ULL << 12) | (1ULL << 14) | (1ULL << 15) | (1ULL << 17) | \
     (1ULL << 30) | (1ULL << 32) | (1ULL << 33) | (1ULL << 36) | (1ULL << 37) | \
     (1ULL << 38) | (1ULL << 39) | (1ULL << 44))

/* Simulated Carry-flag predicate results (returned by mode_is_* / get_active_memory_channel) */
#define MULTI_PRED_HOME_OR_MT     0x01u /* mode_is_home_or_mt (0x003d0c) */
#define MULTI_PRED_VFO_PLAIN      0x02u /* mode_is_vfo_plain (0x003c36) */
#define MULTI_PRED_MEMORY_ONLY    0x04u /* mode_is_memory_only (0x003bea) */
#define MULTI_PRED_ACTIVE_MEM_CH  0x08u /* get_active_memory_channel (0x006e5a) */

/* Ordered callee / dispatch event IDs.
 * IDs 1..38 record external stock callees; IDs 128..172 (0x80 + func_id)
 * record dispatch into one of the 18 active adjustable handlers at 0x00c094. */
enum multi_knob_event {
    MK_EV_APO_RESET = 1,            /* apo_timer_reset (0x02afd8) */
    MK_EV_POPUP_AUX_CLOSE = 2,      /* panel_popup_aux_close (0x004024) */
    MK_EV_STEP_0_TO_2 = 3,          /* multi_knob_step_0_to_2 (0x00ba52) */
    MK_EV_FACTORY_TIMER = 4,        /* factory_reset_popup_timer_arm (0x004164) */
    MK_EV_MENU_SCROLL = 5,          /* menu_scroll_item (0x00fdcc) */
    MK_EV_MENU_EDIT = 6,            /* menu_edit_step (0x00fe20) */
    MK_EV_ALIGN_SCROLL = 7,         /* alignment_item_scroll (0x00d584) */
    MK_EV_ALIGN_ADJUST = 8,         /* alignment_value_adjust_thunk (0x00d5ea) */
    MK_EV_CW_TEXT_STEP = 9,         /* cw_text_edit_step_direction_dispatch (0x0083ba) */
    MK_EV_MEM_BANNER_CLEAR = 10,    /* memory_write_banner_clear_if_active (0x0064de) */
    MK_EV_MEM_LIST_STEP = 11,       /* mem_list_or_group_step_dispatch (0x00855a) */
    MK_EV_MEM_TEMP_REARM = 12,      /* memory_temp_channel_rearm_10s (0x02b114) */
    MK_EV_QMB_LIST_STEP = 13,       /* qmb_list_step_cursor (0x008702) */
    MK_EV_TOAST_CLEAR = 14,         /* toast_overlay_clear (0x00bcdc) */
    MK_EV_FRAM_SAVE_172 = 15,       /* fram_save_setting_172 (0x002752) */
    MK_EV_FRAM_SAVE_174 = 16,       /* fram_save_setting_174 (0x002760) */
    MK_EV_FRAM_SAVE_176 = 17,       /* fram_save_setting_176 (0x00276e) */
    MK_EV_VFO_LOAD_A = 18,          /* vfo_load_a (0x003a74) */
    MK_EV_KEY_UP_STEP = 19,         /* key_up_step_vfo_or_mem (0x007368) */
    MK_EV_KEY_DOWN_STEP = 20,       /* key_down_step_vfo_or_mem (0x007564) */
    MK_EV_VFO_STORE_WORKING = 21,   /* vfo_store_working (0x003aa6) */
    MK_EV_MODE_IS_HOME_OR_MT = 22,  /* mode_is_home_or_mt (0x003d0c) */
    MK_EV_MODE_IS_VFO_PLAIN = 23,   /* mode_is_vfo_plain (0x003c36) */
    MK_EV_MODE_IS_MEM_ONLY = 24,    /* mode_is_memory_only (0x003bea) */
    MK_EV_CLAR_STEP = 25,           /* clarifier_step_by_knob (0x0273fe) */
    MK_EV_CLEAR_HOME_MT = 26,       /* vfo_clear_home_and_mt_flags (0x003dc0) */
    MK_EV_SAVE_MODE_APPLY = 27,     /* vfo_save_mode_and_apply (0x003b88) */
    MK_EV_MEM_CHAN_STEP = 28,       /* memory_channel_step (0x00b9f0) */
    MK_EV_VFO_OPP_TX = 29,          /* vfo_opposite_step_tx_context (0x0273b6) */
    MK_EV_VFO_ENTER_MT = 30,        /* vfo_enter_memory_tune_mode (0x003e04) */
    MK_EV_VFO_EXIT_HOME = 31,       /* vfo_exit_home_to_vfo (0x0073e2) */
    MK_EV_GET_ACTIVE_MEM = 32,      /* get_active_memory_channel (0x006e5a) */
    MK_EV_VFO_ENTER_MT_IF_MEM = 33, /* vfo_enter_mt_if_memory (0x00b6ca) */
    MK_EV_VFO_MARK_REFRESH = 34,    /* vfo_mark_full_refresh (0x003b90) */
    MK_EV_VFO_OPP_SINGLE = 35,      /* vfo_opposite_step_single (0x027342) */
    MK_EV_ADJUST_BASE = 0x80        /* 0x80 + func_id for 18 active handlers */
};

struct multi_knob_state {
    unsigned char wait_display_flags;         /* 0xff2011 */
    unsigned char band_step_flags;            /* 0xff2016 */
    unsigned char vfo_temp_and_tx_flags;      /* 0xff201a */
    unsigned char quick_dial_rounding_flags;  /* 0xff201c */
    unsigned char radio_mode_flags;           /* 0xff2023 */
    unsigned char cw_edit_and_list_flags;     /* 0xff2024 */
    unsigned char tuner_active_flags;         /* 0xff202b */
    unsigned char panel_popup_screen_flags;   /* 0xff2031 */
    unsigned char panel_list_screen_flags;    /* 0xff2032 */
    unsigned char panel_refresh_req_flags;    /* 0xff204d */
    unsigned char clarifier_flags;            /* 0xff2072 */
    unsigned char cat_multi_knob_steps;       /* 0xff2420 */
    unsigned char multi_knob_prev_raw;        /* 0xff2421 */
    unsigned char panel_enc2_raw;             /* 0xff2422 */
    unsigned char softkey_temp_func_id;       /* 0xff2426 */
    unsigned char softkey_focused_func_id;    /* 0xff2428 */
    unsigned short softkey_focus_timer;       /* 0xff247a (big-endian) */
    unsigned char panel_meter_agc_popup_type; /* 0xff2c2c */
    unsigned char panel_toast_feature_id;     /* 0xff2c2d */
    unsigned char vfo_memory_mode_flags;      /* 0xff8cd0 */
    unsigned char proc_eq_and_split_flags;    /* 0xff8cd3 */
    unsigned char softkey_and_scope_flags;    /* 0xff8ced */
    unsigned char soft_key_a;                 /* 0xff8cee */
    unsigned char soft_key_b;                 /* 0xff8cef */
    unsigned char soft_key_c;                 /* 0xff8cf0 */
    unsigned char func_grid_page_index;       /* 0xff8cf1 */
    unsigned char func_grid_page_cursors[6];  /* 0xff8cf2..0xff8cf7 */
};

/* Returns 1 if func_id has an active parameter handler in 0x00c094, 0 if idle no-op. */
int multi_knob_is_adjustable_func(unsigned char func_id);

/*
 * Execute one pass of multi_knob_handler (0x00b902), including
 * multi_knob_clear_temp_toast (0x00be0a) and multi_knob_adjust_dispatch
 * (0x00bd20..0x00c14f). Records observed cat_multi_knob_steps inside
 * *observed_steps (the magnitude visible during dispatch before 0x00b990
 * zeroes it) and returns the number of callee/dispatch events emitted.
 */
size_t multi_knob_step(struct multi_knob_state *state,
                       unsigned char pred_flags,
                       unsigned char *observed_steps,
                       unsigned char *events,
                       size_t max_events);

#endif
