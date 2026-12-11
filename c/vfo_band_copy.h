/* Original behavioral C model of MAIN 01-10 VFO record loaders/copiers,
 * A->B / B->A copy commands, and band selection + band-stack cycling.
 *
 * Models 964 bytes of stock MAIN 01-10 code across 14 routines:
 *   - 0x003a52..0x003adf (142 B): vfo_load_rx, vfo_load_opposite,
 *     vfo_load_a, vfo_load_b, vfo_copy_record_a_to_b, vfo_copy_record_b_to_a
 *   - 0x007100..0x007257 (344 B): vfo_copy_a_to_b, vfo_copy_a_to_b_commit,
 *     vfo_refresh_after_copy_a_to_b, vfo_copy_b_to_a,
 *     vfo_copy_b_to_a_commit, vfo_refresh_after_copy_b_to_a
 *   - 0x00b004..0x00b1e1 (478 B): vfo_select_band, vfo_band_limit_noop_check
 */
#ifndef FT891_VFO_BAND_COPY_H
#define FT891_VFO_BAND_COPY_H

#include <stdint.h>

enum vbc_op {
    VBC_OP_LOAD_RX = 0,
    VBC_OP_LOAD_OPP = 1,
    VBC_OP_LOAD_A = 2,
    VBC_OP_LOAD_B = 3,
    VBC_OP_COPY_RAW_A_TO_B = 4,
    VBC_OP_COPY_RAW_B_TO_A = 5,
    VBC_OP_COPY_A_TO_B = 6,
    VBC_OP_COPY_B_TO_A = 7,
    VBC_OP_SELECT_BAND = 8
};

enum vbc_call_id {
    VBC_CALL_FRAM_SAVE_15A = 1,       /* 0x0026b2 (vfo_band_indices) */
    VBC_CALL_FRAM_SAVE_15C = 2,       /* 0x0026be (band_stack_a[0..1]) */
    VBC_CALL_FRAM_SAVE_15E = 3,       /* 0x0026ca (band_stack_a[2..3]) */
    VBC_CALL_FRAM_SAVE_160 = 4,       /* 0x0026d6 (band_stack_b[0..1]) */
    VBC_CALL_FRAM_SAVE_162 = 5,       /* 0x0026e2 (band_stack_b[2..3]) */
    VBC_CALL_VFO_FLUSH = 6,           /* 0x002c2c */
    VBC_CALL_VFO_UPDATE_BAND = 7,     /* 0x002d1c */
    VBC_CALL_VFO_APPLY = 8,           /* 0x003156 */
    VBC_CALL_VFO_RESET_FILTERS = 9,   /* 0x003220 */
    VBC_CALL_VFO_LOAD_BAND_QMB = 10,  /* 0x00357c */
    VBC_CALL_VFO_MARK_FRAM_DIRTY = 11,/* 0x003988 */
    VBC_CALL_VFO_MARK_DIRTY = 12,     /* 0x003b7e */
    VBC_CALL_VFO_APPLY_REFRESH = 13,  /* 0x003b8c */
    VBC_CALL_VFO_MARK_REFRESH = 14,   /* 0x003b90 */
    VBC_CALL_VFO_IS_PLAIN = 15,       /* 0x003b9e (C flag) */
    VBC_CALL_VFO_ENTER_HOME = 16,     /* 0x003da6 */
    VBC_CALL_VFO_MARK_B_BAND = 17,    /* 0x003dda */
    VBC_CALL_VFO_ENTER_MT = 18,       /* 0x003e04 */
    VBC_CALL_GET_ACTIVE_MEM = 19,     /* 0x006e5a (C flag) */
    VBC_CALL_VFO_EXIT_HOME = 20,      /* 0x0073e2 */
    VBC_CALL_TUNER_SYNC = 21,         /* 0x008816 */
    VBC_CALL_BEEP_CLICK = 22,         /* 0x01e7f4 */
    VBC_CALL_BEEP_ERROR = 23,         /* 0x01e86c */
    VBC_CALL_SCAN_STOP = 24,          /* 0x029ee6 */
    VBC_CALL_MEM_RESTORE_TEMP = 25,   /* 0x02b0e4 */
    VBC_CALL_BAND_STEP_READY = 26     /* 0x02eeb4 (Z flag: Z=1 ready) */
};

#define VBC_COND_STEP_BLOCKED  0x01u /* 0x02eeb4 Z=0 */
#define VBC_COND_IS_PLAIN_C    0x02u /* 0x003b9e C=1 */
#define VBC_COND_GET_MEM_C     0x04u /* 0x006e5a C=1 */

#define VBC_RECORD_SIZE 90
#define VBC_MAX_CALLS   16

struct vbc_input {
    uint8_t op;
    uint8_t key_event_flags;           /* 0xff200f */
    uint8_t vfo_synth_flags;           /* 0xff2012 (bit 3 = VFO-B) */
    uint8_t vfo_temp_and_tx_flags;     /* 0xff201a (bit 0) */
    uint8_t quick_dial_rounding_flags; /* 0xff201c (bit 6) */
    uint8_t scan_status_flags;         /* 0xff2026 (bit 7) */
    uint8_t atas_active_and_tx_flags;  /* 0xff2054 (bit 5) */
    uint8_t vfo_memory_mode_flags;     /* 0xff8cd0 (bits 6..1) */
    uint8_t proc_eq_and_split_flags;   /* 0xff8cd3 (bit 7 = split) */
    uint8_t vfo_band_indices;          /* 0xff8cda (lo=A, hi=B) */
    uint8_t target_band;               /* r0h for vfo_select_band */
    uint8_t cond_flags;                /* VBC_COND_* */
    uint8_t band_stack[8];             /* 0xff8cdc..0xff8ce3 (A[0..3], B[0..3]) */
    uint8_t seed_a;                    /* deterministic 90-byte seed for VFO-A */
    uint8_t seed_b;                    /* deterministic 90-byte seed for VFO-B */
};

struct vbc_result {
    uint8_t key_event_flags;
    uint8_t vfo_synth_flags;
    uint8_t vfo_memory_mode_flags;
    uint8_t vfo_band_indices;
    uint8_t band_stack[8];
    uint8_t work_matches;  /* 0=unchanged(0xEE), 1=matches A, 2=matches B, 3=other */
    uint8_t copy_state;    /* 0=A/B unchanged, 1=B copied from A, 2=A copied from B, 3=other */
    uint8_t saved_regs_ok;
    uint8_t call_count;
    uint8_t calls[VBC_MAX_CALLS];
};

void vfo_band_copy_step(const struct vbc_input *in, struct vbc_result *out);

#endif
