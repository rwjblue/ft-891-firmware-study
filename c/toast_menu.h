/* Original behavioral C model of MAIN 01-10 operating-screen toast overlay,
 * soft-key focus selection, and menu edit/save wrappers.
 *
 * Models 3,420 bytes of stock MAIN 01-10 code:
 *   - menu_save_if_dirty            (0x004e38, 28 B)
 *   - softkey_get_focused_func_id   (0x00ba8c, 96 B incl. softkey_get_temp_func_id)
 *   - menu_edit_step                (0x00fe20, 22 B)
 *   - panel_build_operating_payload tail (0x022f66-0x022fae, 74 B, incl. 0x022f6c hook)
 *   - panel_build_toast_overlay & formatters (0x0234c8-0x024039, 2,930 B)
 *   - inline_switch_dispatch + bin16_to_bcd + bin8_to_bcd + weight table (0x02a6aa-0x02a7bf, 278 B)
 */
#ifndef FT891_TOAST_MENU_H
#define FT891_TOAST_MENU_H

#include <stdint.h>

enum toast_menu_op {
    TM_OP_MENU_SAVE_IF_DIRTY = 0,
    TM_OP_MENU_EDIT_STEP = 1,
    TM_OP_SOFTKEY_GET_FOCUSED = 2,
    TM_OP_BUILD_TOAST_VIA_PAYLOAD_TAIL = 3
};

enum toast_menu_call_id {
    TM_CALL_FRAM_SAVE_156 = 1,
    TM_CALL_FRAM_SAVE_MENU = 2,
    TM_CALL_SCHED_RESET_TICKS = 3,
    TM_CALL_VFO_MARK_REFRESH = 4,
    TM_CALL_MENU_ITEM_INC = 5,
    TM_CALL_MENU_ITEM_DEC = 6,
    TM_CALL_VFO_LOAD_TX = 7,
    TM_CALL_VFO_LOAD_ACTIVE = 8,
    TM_CALL_MONI_LEVEL_GET = 9,
    TM_CALL_AGC_GET_STATE = 10,
    TM_CALL_WIDTH_DISPLAY_LOOKUP = 11,
    TM_CALL_GET_OP_MODE = 12,
    TM_CALL_GET_EFF_RX_MODE = 13,
    TM_CALL_STATUS_OVERLAY_BUILDER = 14,
    TM_CALL_OPERATING_TAIL_AUX = 15
};

#define TM_TOAST_LEN 28
#define TM_MAX_CALLS 10
#define TM_MAX_MEMCPY 2

/* Stock MAIN 01-10 ROM label table base addresses verified via memcpy_bytes. */
#define TM_ROM_METER_LABELS    0x00023974u
#define TM_ROM_AGC_LABELS      0x000239BEu
#define TM_ROM_TONE_DCS_LABELS 0x00023C2Au
#define TM_ROM_CTCSS_LABELS    0x00023C8Cu
#define TM_ROM_DCS_LABELS      0x00023E14u
#define TM_ROM_RPT_LABELS      0x00023F72u
#define TM_ROM_SCOPE_LABELS    0x00023FC4u
#define TM_ROM_BANNER_LABELS   0x0002403Au

struct toast_memcpy_rec {
    uint32_t src_addr;
    uint8_t dst_off;
    uint8_t len;
};

struct toast_menu_input {
    uint8_t op;
    uint8_t radio_mode_flags;         /* 0xff2023 */
    uint8_t band_step_flags;          /* 0xff2016 */
    uint8_t cw_edit_and_list_flags;   /* 0xff2024 */
    uint8_t panel_popup_screen_flags; /* 0xff2031 */
    uint8_t softkey_and_scope_flags;  /* 0xff8ced */
    uint8_t softkey_temp_func_id;     /* 0xff2426 */
    uint8_t softkey_focused_func_id;  /* 0xff2428 */
    uint8_t soft_key_a;               /* 0xff8cee */
    uint8_t soft_key_b;               /* 0xff8cef */
    uint8_t soft_key_c;               /* 0xff8cf0 */
    uint8_t status_overlay_flags;     /* 0xff249b */
    uint16_t softkey_focus_timer;     /* 0xff247a */
    uint8_t op_mode_id;               /* returned by get_operating_mode_id */
    uint8_t eff_rx_mode_id;           /* returned by get_effective_rx_mode_id */
    uint8_t moni_level;               /* returned by monitor_level_get_for_mode */
    uint8_t agc_state;                /* returned by agc_get_mode_state */
    uint16_t width_hz;                /* returned by width_display_lookup */
    uint8_t flag_byte;                /* seeded into all relevant mode/option flag bytes */
    uint8_t aux_u8;                   /* seeded into level/index/WPM/pitch/span/APF bytes */
    int16_t shift_hz;                 /* seeded into all 4 IF shift words */
    uint16_t freq_10hz;               /* seeded into all notch/contour 10-Hz words */
};

struct toast_menu_result {
    uint8_t ret_r0l;
    uint8_t status_overlay_flags;
    uint16_t er2_delta;
    uint8_t saved_regs_ok;
    uint8_t call_count;
    uint8_t calls[TM_MAX_CALLS];
    uint8_t memcpy_count;
    struct toast_memcpy_rec memcpys[TM_MAX_MEMCPY];
    uint8_t toast_buf[TM_TOAST_LEN];
};

void toast_menu_step(const struct toast_menu_input *in,
                     struct toast_menu_result *out);

#endif
