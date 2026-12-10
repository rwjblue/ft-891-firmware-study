/* Original behavioral C model of MAIN 01-10 downstream key/soft-key/CLAR dispatch.
 *
 * Models 2,150 bytes of stock MAIN 01-10 code:
 *   - function_grid_cursor_to_func_id (0x0042e0-0x00433d, 94 B)
 *   - [A]/[B]/[C] press handlers      (0x004fb4-0x00515b, 424 B)
 *   - [A]/[B]/[C] release/hold/grid   (0x005586-0x00570b, 390 B, incl. 0x00569e & 0x0056ca)
 *   - [CLAR] press handler            (0x005c40-0x005db1, 370 B)
 *   - shared no-op rts                (0x00d012-0x00d013, 2 B)
 *   - all 6 x 32-key jump tables      (0x00d23c-0x00d583, 840 B)
 *   - inline_switch_dispatch          (0x02a6aa-0x02a6c7, 30 B)
 */
#ifndef FT891_KEY_SOFTKEY_H
#define FT891_KEY_SOFTKEY_H

#include <stdint.h>

enum key_softkey_op {
    KS_OP_GRID_CURSOR = 0,
    KS_OP_GRID_BOUNDS = 1,
    KS_OP_KEY_PRESS = 2,
    KS_OP_KEY_SHORT_RELEASE = 3,
    KS_OP_KEY_LONG_HOLD = 4,
    KS_OP_KEY_REPEAT_HOLD = 5,
    KS_OP_KEY_MULTI_PRESS = 6,
    KS_OP_KEY_FINAL_RELEASE = 7
};

/* Stubbed external callee event IDs recorded in execution order. */
enum key_softkey_call_id {
    KS_CALL_FRAM_SAVE_152 = 1,      /* 0x002682 */
    KS_CALL_FRAM_SAVE_16C = 2,      /* 0x002728 */
    KS_CALL_FRAM_SAVE_16E = 3,      /* 0x002736 */
    KS_CALL_FRAM_SAVE_170 = 4,      /* 0x002744 */
    KS_CALL_VFO_SAVE_CLAR = 5,      /* 0x002a92 */
    KS_CALL_MEM_HAS_CH = 6,         /* 0x00309a (Z flag) */
    KS_CALL_VFO_LOAD_A = 7,         /* 0x003a52 */
    KS_CALL_VFO_STORE_WORK = 8,     /* 0x003aa6 */
    KS_CALL_VFO_MARK_DIRTY = 9,     /* 0x003b7e */
    KS_CALL_MEM_CLAR_PREP = 10,     /* 0x003d90 */
    KS_CALL_POPUP_MTR_CLOSE = 11,   /* 0x003fa0 */
    KS_CALL_POPUP_AUX_CLOSE = 12,   /* 0x004024 */
    KS_CALL_POPUP_CHK_A = 13,       /* 0x0040a4 (C flag) */
    KS_CALL_POPUP_CHK_B = 14,       /* 0x0040ea (C flag) */
    KS_CALL_POPUP_CHK_ABC = 15,     /* 0x0040f4 (C flag) */
    KS_CALL_FUNC_VALID_MODE = 16,   /* 0x004b4c (C flag) */
    KS_CALL_SCOPE_A_PRESS = 17,     /* 0x00515c */
    KS_CALL_SCOPE_B_PRESS = 18,     /* 0x0051a4 */
    KS_CALL_SCOPE_B_REL = 19,       /* 0x0051d2 */
    KS_CALL_SCOPE_B_HOLD = 20,      /* 0x0051e8 */
    KS_CALL_SCOPE_C_PRESS = 21,     /* 0x005202 */
    KS_CALL_CW_EDIT_A = 22,         /* 0x00525a */
    KS_CALL_CW_EDIT_B = 23,         /* 0x005292 */
    KS_CALL_CW_EDIT_C = 24,         /* 0x0052ee */
    KS_CALL_LIST_A = 25,            /* 0x00531e */
    KS_CALL_LIST_B = 26,            /* 0x00537c */
    KS_CALL_LIST_C = 27,            /* 0x0053c0 */
    KS_CALL_AUX1A_A = 28,           /* 0x005436 */
    KS_CALL_AUX1A_C = 29,           /* 0x005448 */
    KS_CALL_QMB_A = 30,             /* 0x0054c0 */
    KS_CALL_QMB_B = 31,             /* 0x0054e4 */
    KS_CALL_QMB_C = 32,             /* 0x0054e6 */
    KS_CALL_QMB_C_REL = 33,         /* 0x0054ec */
    KS_CALL_QMB_C_HOLD = 34,        /* 0x0054fa */
    KS_CALL_FUNC_PRESS = 35,        /* 0x00570c (arg r0l) */
    KS_CALL_FUNC_SHORT_REL = 36,    /* 0x0057be (arg r0l) */
    KS_CALL_FUNC_LONG_HOLD = 37,    /* 0x005870 (arg r0l) */
    KS_CALL_FUNC_REPEAT = 38,       /* 0x005922 (arg r0l) */
    KS_CALL_FUNC_MULTI = 39,        /* 0x0059d4 (arg r0l) */
    KS_CALL_FUNC_FINAL_REL = 40,    /* 0x005a86 (arg r0l) */
    KS_CALL_MEM_CLAR_CHK = 41,      /* 0x006e5a (C flag) */
    KS_CALL_SOFTKEY_FOCUS_CLAR = 42,/* 0x00bb36 (arg r0l) */
    KS_CALL_SOFTKEY_SEL_SLOT = 43,  /* 0x00bbb8 (arg r0l) */
    KS_CALL_SOFTKEY_CYCLE = 44,     /* 0x00bc1c */
    KS_CALL_TOAST_CLEAR = 45,       /* 0x00bcdc */
    KS_CALL_ALIGN_CLAR = 46,        /* 0x00d62e (C flag) */
    KS_CALL_MENU_CLAR_CANCEL = 47,  /* 0x011fca */
    KS_CALL_BEEP_CLICK = 48,        /* 0x01e7f4 */
    KS_CALL_BEEP_CONFIRM = 49,      /* 0x01e83a */
    KS_CALL_BEEP_ERROR = 50,        /* 0x01e86c */
    KS_CALL_SCAN_STOP = 51,         /* 0x029ee6 */
    KS_CALL_UI_IDLE_TICK = 52,      /* 0x02b0e4 */
    KS_CALL_TX_ACTIVE_CHK = 53      /* 0x02eebe (Z flag: Z=0 means TX/busy) */
};

/* Stub return-condition flags in input.stub_cond_flags. */
#define KS_COND_POPUP_ABC_C   0x01u /* 0x0040f4 carry */
#define KS_COND_FUNC_VALID_C  0x02u /* 0x004b4c carry */
#define KS_COND_POPUP_A_C     0x04u /* 0x0040a4 carry */
#define KS_COND_POPUP_B_C     0x08u /* 0x0040ea carry */
#define KS_COND_TX_BUSY_NZ    0x10u /* 0x02eebe non-zero (Z=0) */
#define KS_COND_MEM_HAS_CH_NZ 0x20u /* 0x00309a non-zero (Z=0 -> has channel) */
#define KS_COND_MEM_CLAR_C    0x40u /* 0x006e5a carry */
#define KS_COND_ALIGN_CLAR_C  0x80u /* 0x00d62e carry */

#define KS_MAX_CALLS 20

struct key_softkey_input {
    uint8_t op;
    uint8_t active_key_code;          /* 0xff2409 */
    uint8_t key_event_flags;          /* 0xff200f */
    uint8_t flags_201a;               /* 0xff201a */
    uint8_t radio_mode_flags;         /* 0xff2023 */
    uint8_t cw_edit_and_list_flags;   /* 0xff2024 */
    uint8_t flags_2026;               /* 0xff2026 */
    uint8_t tuner_active_flags;       /* 0xff202b */
    uint8_t panel_popup_screen_flags; /* 0xff2031 */
    uint8_t panel_list_screen_flags;  /* 0xff2032 */
    uint8_t panel_special_mode_flags; /* 0xff2045 */
    uint8_t flags_2054;               /* 0xff2054 */
    uint8_t clarifier_flags;          /* 0xff2072 */
    uint8_t active_function_id;       /* 0xff241c */
    uint8_t softkey_pressed_slot;     /* 0xff2427 */
    uint8_t vfo_memory_mode_flags;    /* 0xff8cd0 */
    uint8_t softkey_and_scope_flags;  /* 0xff8ced */
    uint8_t soft_key_a;               /* 0xff8cee */
    uint8_t soft_key_b;               /* 0xff8cef */
    uint8_t soft_key_c;               /* 0xff8cf0 */
    uint8_t func_grid_page_index;     /* 0xff8cf1 */
    uint8_t page_cursors[6];          /* 0xff8cf2..0xff8cf7 */
    uint8_t stub_cond_flags;          /* KS_COND_* bits */
};

struct key_softkey_result {
    uint8_t ret_r0l;
    uint8_t ret_r0h;
    uint8_t key_event_flags;
    uint8_t panel_popup_screen_flags;
    uint8_t clarifier_flags;
    uint8_t active_function_id;
    uint8_t softkey_pressed_slot;
    uint8_t vfo_memory_mode_flags;
    uint8_t softkey_and_scope_flags;
    uint8_t soft_key_a;
    uint8_t soft_key_b;
    uint8_t soft_key_c;
    uint8_t last_arg_r0l;
    uint8_t saved_regs_ok;
    uint8_t call_count;
    uint8_t calls[KS_MAX_CALLS];
};

void key_softkey_step(const struct key_softkey_input *in,
                      struct key_softkey_result *out);

#endif
