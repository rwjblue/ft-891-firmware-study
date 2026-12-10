/* Original cross-board C99 behavioral model of the FT-891 TX/RX meter pipeline.
 *
 * MAIN 01-10 (394 B stock slice):
 *   - meter_update_task              (0x02b37e, 146 B)
 *   - meter_select_alignment_display (0x02b410, 46 B)
 *   - meter_select_tx_display        (0x02b458, 90 B + shared case tail to 0x02b4e9)
 *   - meter_get_po_bar / meter_get_id_cat + inline_switch_dispatch (0x02a6aa)
 *
 * PANEL 01-01 (906 B stock slices):
 *   - draw_meter_and_scale / draw_meter_bar_and_peak (0x004ee2-0x005061, 384 B)
 *   - tick_meter_decay / meter_peak_hold_update / tick_meter_peak_hold /
 *     meter_peak_timer_reload / meter_state_reset / meter_peak_reset
 *     (0x007f28-0x008131, 522 B)
 */
#ifndef FT891_TX_METERS_H
#define FT891_TX_METERS_H

#include <stdint.h>

/* ---------------- MAIN 01-10 meter update & TX selection ---------------- */

enum main_meter_op {
    MM_OP_UPDATE_TASK = 0,
    MM_OP_SELECT_TX_DISPLAY = 1,
    MM_OP_SELECT_ALIGN_DISPLAY = 2
};

enum main_meter_call_id {
    MM_CALL_UPDATE_VDD = 1,      /* 0x02ba78 */
    MM_CALL_UPDATE_ID = 2,       /* 0x02b852 */
    MM_CALL_UPDATE_ALC = 3,      /* 0x02b8ac */
    MM_CALL_UPDATE_RX_SMTR = 4,  /* 0x02b4ea */
    MM_CALL_TX_RX_STATE = 5,     /* 0x02ee96 (Z flag: Z=1 -> active TX) */
    MM_CALL_UPDATE_SWR = 6,      /* 0x02b904 */
    MM_CALL_ALC_SCALED = 7,      /* 0x02b8e2 (returns r1l) */
    MM_CALL_CALC_COMP = 8,       /* 0x02b79a (returns r0l) */
    MM_CALL_COMP_DISPLAY = 9,    /* 0x02b806 (returns r1l) */
    MM_CALL_ID_SCALED = 10       /* 0x02b88a (returns r1l) */
};

#define MM_MAX_CALLS 10

struct main_meter_input {
    uint8_t op;
    uint8_t dial_motion_flags;      /* 0xff200d (bit 0 = 10-tick gate) */
    uint8_t wait_display_flags;     /* 0xff2011 (bit 7 = TX display active) */
    uint8_t swr_display_flags;      /* 0xff2013 (bits 4..3 cleared on tick) */
    uint8_t radio_mode_flags;       /* 0xff2023 (bit 7 = alignment mode) */
    uint8_t wait_tuner_flags;       /* 0xff2027 (bit 7 = tuner SWR override) */
    uint8_t atas_active_and_tx;     /* 0xff2054 (bit 5 = ATAS SWR override) */
    uint8_t io_phdr;                /* 0xfffba4 (bit 2 = hardware TX key) */
    uint8_t tx_meter_select;        /* 0xff8d1f (low nibble 0..5) */
    uint8_t align_meter_select;     /* 0xff2e9d (0..5) */
    uint8_t panel_meter_value;      /* 0xff2444 (initial value) */
    uint8_t tx_rx_state_nz;         /* 0 -> Z=1 (TX ok), 1 -> Z=0 (not TX) */
    uint8_t rx_smeter_ret;
    uint8_t tx_meter_po_bar;        /* 0xff2402 */
    uint8_t tx_meter_po_cat;        /* 0xff893f */
    uint8_t tx_meter_alc;           /* 0xff2447 */
    uint8_t alc_scaled_ret;
    uint8_t tx_meter_swr_bar;       /* 0xff2448 */
    uint8_t tx_meter_swr_cat;       /* 0xff893d */
    uint8_t comp_bar_ret;
    uint8_t comp_cat_ret;
    uint8_t tx_meter_id;            /* 0xff244a */
    uint8_t id_scaled_ret;
    uint8_t vdd_decivolts;          /* 0xff2449 */
    uint8_t vdd_meter_scaled;       /* 0xff893e */
};

struct main_meter_result {
    uint8_t ret_r0l;
    uint8_t ret_r1l;
    uint8_t panel_meter_value;
    uint8_t swr_display_flags;
    uint8_t saved_regs_ok;
    uint8_t call_count;
    uint8_t calls[MM_MAX_CALLS];
};

void main_meter_step(const struct main_meter_input *in,
                     struct main_meter_result *out);

/* ---------------- PANEL 01-01 meter rendering, decay & peak hold ---------------- */

enum panel_meter_op {
    PM_OP_DRAW_METER_AND_SCALE = 0,
    PM_OP_TICK_DECAY = 1,
    PM_OP_TICK_PEAK_HOLD = 2,
    PM_OP_STATE_RESET = 3,
    PM_OP_PEAK_RESET = 4
};

enum panel_meter_call_id {
    PM_CALL_LOAD_SPRITE = 1,     /* 0x005084 */
    PM_CALL_BLIT_SPRITE_7PX = 2, /* 0x0058e2 */
    PM_CALL_DRAW_OVERLAYS = 3,   /* 0x0034c6 */
    PM_CALL_LCD_FLUSH = 4        /* 0x005a72 */
};

#define PM_SCALE_COLS 118
#define PM_BAR_OFFSET 20
#define PM_BAR_COLS 98
#define PM_MAX_CALLS 6

struct panel_meter_input {
    uint8_t op;
    uint8_t op_meter_mode;           /* 0xff2967 */
    uint8_t op_meter_value;          /* 0xff2968 */
    uint8_t panel_boot_flags;        /* 0xff2d57 */
    uint8_t scheduler_tick_flags;    /* 0xff2d56 */
    uint8_t display_state;           /* 0xff2d59 */
    uint8_t meter_and_bcd_flags;     /* 0xff2d5d */
    uint8_t meter_tx_scale_cached;   /* 0xff2d4b */
    uint8_t meter_peak_value;        /* 0xff2d4c */
    uint8_t meter_peak_subtimer;     /* 0xff2d47 */
    uint8_t meter_peak_timer;        /* 0xff2d48 */
    uint8_t meter_peak_duration_cfg; /* 0xff2d49 */
    uint8_t meter_target_cols;       /* 0xff2d50 */
    uint8_t meter_current_cols;      /* 0xff2d51 */
    uint8_t meter_decay_timer;       /* 0xff2d52 */
    uint8_t fb_seed_byte;            /* initial byte filling both 118-byte pages */
};

struct panel_meter_result {
    uint8_t render_bit_offset;
    uint8_t display_state;
    uint8_t meter_and_bcd_flags;
    uint8_t meter_tx_scale_cached;
    uint8_t meter_peak_value;
    uint8_t meter_peak_subtimer;
    uint8_t meter_peak_timer;
    uint8_t meter_peak_duration_cfg;
    uint8_t meter_target_cols;
    uint8_t meter_current_cols;
    uint8_t meter_decay_timer;
    uint8_t badge_idx;
    uint8_t saved_regs_ok;
    uint8_t call_count;
    uint8_t calls[PM_MAX_CALLS];
    /* Framebuffer slices: page 2 (0xff264b..0xff26c0) and page 3 (0xff26eb..0xff2760). */
    uint8_t fb_page2[PM_SCALE_COLS];
    uint8_t fb_page3[PM_SCALE_COLS];
};

/* Deterministic synthetic 118-word scale pattern (no vendor artwork). */
uint16_t panel_meter_synth_scale_word(uint8_t scale_idx, uint8_t col);

/* Exact PANEL 01-01 value-to-column scaling: round(val * 98 / 256). */
uint8_t panel_meter_scale_cols(uint8_t raw_val);

void panel_meter_step(const struct panel_meter_input *in,
                      struct panel_meter_result *out);

#endif
