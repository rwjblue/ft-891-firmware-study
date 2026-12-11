/* Original behavioral C model of MAIN 01-10 VFO A/B swap and FRAM persistence.
 *
 * Models 974 bytes of stock MAIN 01-10 code across 8 cooperating routines:
 *   - vfo_flush_mode_and_freq_a      (0x002992, 18 B)
 *   - vfo_flush_mode_and_freq_b      (0x0029a4, 16 B)
 *   - vfo_save_mode_and_freq_to_fram (0x0029b4, 142 B)
 *   - vfo_save_active_to_fram        (0x002b72, 186 B)
 *   - vfo_flush_to_fram              (0x002c2c, 240 B)
 *   - vfo_calc_band_fram_addr        (0x002e40, 160 B)
 *   - vfo_swap_records_raw           (0x003ae0, 32 B)
 *   - vfo_swap_a_b                   (0x007046, 180 B)
 */
#ifndef FT891_VFO_SWAP_H
#define FT891_VFO_SWAP_H

#include <stdint.h>

enum vfo_swap_op {
    VS_OP_CALC_BAND_FRAM_ADDR = 0,
    VS_OP_SWAP_RECORDS_RAW = 1,
    VS_OP_SAVE_ACTIVE_TO_FRAM = 2,
    VS_OP_FLUSH_TO_FRAM = 3,
    VS_OP_SWAP_A_B = 4
};

enum vfo_swap_call_id {
    VS_CALL_FRAM_SAVE_VFO_MODE = 1,   /* 0x00266e */
    VS_CALL_FRAM_SAVE_QMB_MT_MF = 2,  /* 0x002a50 */
    VS_CALL_FRAM_SAVE_MT_MF = 3,      /* 0x002a56 */
    VS_CALL_VFO_UPDATE_BAND = 4,      /* 0x002d1c */
    VS_CALL_VFO_RESOLVE_BAND = 5,     /* 0x002d28 (C flag) */
    VS_CALL_FRAM_SAVE_MT_REC = 6,     /* 0x002ee0 */
    VS_CALL_FRAM_SAVE_HOME_REC = 7,   /* 0x002f12 */
    VS_CALL_FRAM_ADDR_HOME = 8,       /* 0x002f1c (r4) */
    VS_CALL_FRAM_SAVE_MEM_MARK = 9,   /* 0x002f28 */
    VS_CALL_FRAM_ADDR_MEM = 10,       /* 0x002f54 (r4) */
    VS_CALL_FRAM_SAVE_QMB_MT_REC = 11,/* 0x002f66 */
    VS_CALL_FRAM_SAVE_MEM_CH = 12,    /* 0x00312e */
    VS_CALL_VFO_APPLY = 13,           /* 0x003156 */
    VS_CALL_VFO_RESET_FILTERS = 14,   /* 0x003220 */
    VS_CALL_VFO_LOAD_BAND_QMB = 15,   /* 0x00357c */
    VS_CALL_FRAM_WRITE_BYTE = 16,     /* 0x0037e2 (r0l=byte, r1=addr) */
    VS_CALL_VFO_LOAD_RX = 17,         /* 0x003a52 */
    VS_CALL_VFO_LOAD_OPP = 18,        /* 0x003a5e */
    VS_CALL_VFO_LOAD_A = 19,          /* 0x003a74 */
    VS_CALL_VFO_LOAD_B = 20,          /* 0x003a84 */
    VS_CALL_VFO_STORE_WORK = 21,      /* 0x003aa6 */
    VS_CALL_VFO_MARK_DIRTY = 22,      /* 0x003b7e */
    VS_CALL_VFO_MARK_REFRESH = 23,    /* 0x003b90 */
    VS_CALL_TUNER_SYNC = 24,          /* 0x008816 */
    VS_CALL_SCAN_STOP = 25,           /* 0x029ee6 */
    VS_CALL_MEM_RESTORE_TEMP = 26,    /* 0x02b0e4 */
    VS_CALL_BAND_STEP_READY = 27      /* 0x02eeb4 (Z flag: Z=1 -> ready) */
};

#define VS_COND_RESOLVE_BAND_C 0x01u /* 0x002d28 carry */
#define VS_COND_STEP_BLOCKED   0x02u /* 0x02eeb4 Z=0 (blocked) */

#define VS_RECORD_SIZE 90
#define VS_MAX_CALLS 24

/* Fixed FRAM base addresses in stock MAIN 01-10. */
#define VS_FRAM_VFO_A_BASE  0x089Eu
#define VS_FRAM_VFO_B_BASE  0x1654u
#define VS_FRAM_QMB_BASE    0x24C5u
#define VS_FRAM_QMB_MT_BASE 0x2687u
#define VS_FRAM_MT_BASE     0x26E1u

struct vfo_swap_input {
    uint8_t op;
    uint8_t dial_motion_flags;         /* 0xff200d (bits 7..4 dirty) */
    uint8_t vfo_synth_flags;           /* 0xff2012 (bit 3 = VFO-B select) */
    uint8_t vfo_temp_and_tx_flags;     /* 0xff201a (bit 0) */
    uint8_t quick_dial_rounding_flags; /* 0xff201c (bit 6) */
    uint8_t cw_edit_and_list_flags;    /* 0xff2024 (bit 7) */
    uint8_t scan_status_flags;         /* 0xff2026 (bit 7) */
    uint8_t panel_list_screen_flags;   /* 0xff2032 (bit 7) */
    uint8_t atas_active_and_tx_flags;  /* 0xff2054 (bit 5) */
    uint8_t vfo_memory_mode_flags;     /* 0xff8cd0 (bits 6..1) */
    uint8_t vfo_home_and_mt_flags;     /* 0xff8cd1 (bits 7..5) */
    uint8_t proc_eq_and_split_flags;   /* 0xff8cd3 (bit 7 = split) */
    uint8_t vfo_band_indices;          /* 0xff8cda (lo=A band, hi=B band) */
    uint8_t field_offset;              /* r1l for vfo_save_active_to_fram */
    uint8_t data_byte;                 /* r0l for vfo_save_active_to_fram */
    uint8_t cond_flags;                /* VS_COND_* */
    uint16_t home_fram_addr;           /* returned by fram_addr_home_record */
    uint16_t mem_fram_addr;            /* returned by fram_addr_memory_channel */
    uint8_t vfo_a_seed;                /* deterministic seed for 90-byte vfo_a_record */
    uint8_t vfo_b_seed;                /* deterministic seed for 90-byte vfo_b_record */
};

struct vfo_swap_result {
    uint16_t ret_r4;                   /* FRAM base addr from vfo_calc_band_fram_addr */
    uint16_t fram_write_addr;          /* last addr passed to fram_write_byte */
    uint8_t fram_write_byte;           /* last data byte passed to fram_write_byte */
    uint8_t dial_motion_flags;
    uint8_t vfo_synth_flags;
    uint8_t vfo_home_and_mt_flags;
    uint8_t records_swapped;           /* 1 if all 90 B of A/B swapped, 0 if unchanged, 2 if corrupt */
    uint8_t saved_regs_ok;
    uint8_t call_count;
    uint8_t calls[VS_MAX_CALLS];
};

void vfo_swap_step(const struct vfo_swap_input *in,
                   struct vfo_swap_result *out);

#endif
