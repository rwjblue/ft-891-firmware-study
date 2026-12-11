/* Original cross-board C99 behavioral model of MAIN 01-10 -> PANEL 01-01
 * command 0x20 operating-screen framing, diff-suppression, ring-buffer pop,
 * and draw_operating_screen orchestration.
 *
 * MAIN 01-10 (212 B):
 *   - 0x02226c..0x022301 (150 B): panel_tx_send_operating, panel_tx_checksum_sum
 *   - 0x02a806..0x02a843 (62 B):  memcmp_and_copy_short
 *
 * PANEL 01-01 (1,246 B):
 *   - 0x002496..0x0024e3 (78 B):  draw_operating_screen
 *   - 0x007e3a..0x007e45 (12 B):  memcpy_bytes
 *   - 0x008e30..0x0092b3 (1,156 B): link_rx_dispatch (0x20 + ring-wrap paths)
 */
#ifndef FT891_PANEL_FRAME20_H
#define FT891_PANEL_FRAME20_H

#include <stdint.h>

#define PF20_FRAME_BYTES   183u /* 0x20 opcode + 182 payload bytes */
#define PF20_WIRE_BYTES    184u /* 183 frame bytes + 1 modular checksum byte */
#define PF20_PAYLOAD_BYTES 182u
#define PF20_RING_SIZE     400u /* 0xff200a..0xff2199 on PANEL */

/* Verified unused stock padding offsets inside the 182-byte 0x20 payload: */
#define PF20_OFF_DUAL_METER_0 168u /* MAIN 0xff253c -> PANEL 0xff2a03 */
#define PF20_OFF_DUAL_METER_1 169u /* MAIN 0xff253d -> PANEL 0xff2a04 */
#define PF20_OFF_VOLTMETER_0  180u /* MAIN 0xff2548 -> PANEL 0xff2a0f */
#define PF20_OFF_VOLTMETER_1  181u /* MAIN 0xff2549 -> PANEL 0xff2a10 */

enum pf20_main_call_id {
    PF20_MCALL_STAGE_OPERATING = 1 /* 0x0225a2 */
};

enum pf20_panel_call_id {
    PF20_PCALL_SEND_ACK_NAK = 1,   /* 0x009346 */
    PF20_PCALL_LCD_CLEAR = 2,      /* 0x005b88 */
    PF20_PCALL_DRAW_4B9C = 3,      /* 0x004b9c */
    PF20_PCALL_DRAW_4D84 = 4,      /* 0x004d84 */
    PF20_PCALL_DRAW_4DF6 = 5,      /* 0x004df6 */
    PF20_PCALL_DRAW_4820 = 6,      /* 0x004820 */
    PF20_PCALL_DRAW_49C8 = 7,      /* 0x0049c8 */
    PF20_PCALL_DRAW_4AA4 = 8,      /* 0x004aa4 (payload[19] bit 0 == 0) */
    PF20_PCALL_DRAW_4A0E = 9,      /* 0x004a0e (payload[19] bit 0 == 1) */
    PF20_PCALL_DRAW_METER = 10,    /* 0x004ee2 */
    PF20_PCALL_DRAW_SUB = 11,      /* 0x004e18 (dual-tx-meter hook 0x0024c6) */
    PF20_PCALL_DRAW_24E4 = 12,     /* 0x0024e4 */
    PF20_PCALL_DRAW_27B0 = 13,     /* 0x0027b0 */
    PF20_PCALL_DRAW_OVERLAYS = 14, /* 0x0034c6 */
    PF20_PCALL_LCD_FLUSH = 15      /* 0x005a72 (voltmeter hook 0x0024d6) */
};

#define PF20_PANEL_MAX_CALLS 16

struct pf20_main_input {
    uint8_t pace_timer;       /* 0xff2404 */
    uint8_t pace_force_flags; /* 0xff2011 (bit 7 overrides nonzero pace_timer) */
    uint8_t trigger_flags;    /* 0xff2030 (bit 0 forces send even if unchanged) */
    uint8_t tx_flags;         /* 0xff202f (bit 6 set on send) */
    uint8_t sci5_scr;         /* 0xfff602 (bit 7 TIE set on send) */
    uint8_t same_as_prev;     /* 1 = prev shadow starts equal to new frame */
    uint8_t diff_offset;      /* if same_as_prev==0, payload offset [0..181] mutated */
    uint8_t seed;             /* deterministic payload seed */
    uint8_t aux168;           /* payload[168] (MAIN 0xff253c) */
    uint8_t aux169;           /* payload[169] (MAIN 0xff253d) */
    uint8_t aux180;           /* payload[180] (MAIN 0xff2548) */
    uint8_t aux181;           /* payload[181] (MAIN 0xff2549) */
};

struct pf20_main_result {
    uint8_t tx_started;       /* 1 if SCI5 TX armed */
    uint8_t checksum;         /* wire byte [183] (0xff2adb) */
    uint16_t tx_len;          /* 0xff2486 (184 if sent) */
    uint8_t tx_retries;       /* 0xff248a (3 if sent) */
    uint8_t trigger_flags;    /* 0xff2030 after call */
    uint8_t tx_flags;         /* 0xff202f after call */
    uint8_t sci5_scr;         /* 0xfff602 after call */
    uint8_t shadow_aux168;    /* 0xff2a24 + 1 + 168 */
    uint8_t shadow_aux169;    /* 0xff2a24 + 1 + 169 */
    uint8_t shadow_aux180;    /* 0xff2a24 + 1 + 180 */
    uint8_t shadow_aux181;    /* 0xff2a24 + 1 + 181 */
    uint8_t saved_regs_ok;
    uint8_t stage_called;
};

struct pf20_panel_input {
    uint8_t ring_empty;       /* 1 = read_ptr == write_ptr */
    uint8_t splash_hold;      /* 0xff2d5c (bit 0 suppresses render) */
    uint16_t startup_timer;   /* 0xff2d1e (nonzero skips draw_operating_screen) */
    uint16_t ring_start_off;  /* start offset in 400-byte ring [0..399] */
    uint8_t payload19;        /* payload[19] -> 0xff296e (bit 0 selects 4aa4 vs 4a0e) */
    uint8_t seed;             /* deterministic payload seed */
    uint8_t aux168;           /* payload[168] -> PANEL 0xff2a03 */
    uint8_t aux169;           /* payload[169] -> PANEL 0xff2a04 */
    uint8_t aux180;           /* payload[180] -> PANEL 0xff2a0f */
    uint8_t aux181;           /* payload[181] -> PANEL 0xff2a10 */
};

struct pf20_panel_result {
    uint16_t next_ring_off;   /* updated rx_ring_read_ptr offset [0..399] */
    uint8_t screen_id;        /* 0xff28c1 (1 if draw_operating_screen ran) */
    uint8_t status_flags;     /* 0xff2d57 (bit 3 cleared on pop, bit 1 set on draw) */
    uint8_t payload_ok;       /* 1 if all 182 B at 0xff295b..0xff2a10 match wire */
    uint8_t rx_aux168;        /* PANEL 0xff2a03 */
    uint8_t rx_aux169;        /* PANEL 0xff2a04 */
    uint8_t rx_aux180;        /* PANEL 0xff2a0f */
    uint8_t rx_aux181;        /* PANEL 0xff2a10 */
    uint8_t saved_regs_ok;
    uint8_t call_count;
    uint8_t calls[PF20_PANEL_MAX_CALLS];
};

void pf20_build_payload(uint8_t seed,
                        uint8_t payload19,
                        uint8_t aux168,
                        uint8_t aux169,
                        uint8_t aux180,
                        uint8_t aux181,
                        uint8_t out_payload[PF20_PAYLOAD_BYTES]);

void pf20_main_step(const struct pf20_main_input *in,
                    struct pf20_main_result *out);

void pf20_panel_step(const struct pf20_panel_input *in,
                     struct pf20_panel_result *out);

uint16_t pf20_expected_cmd_length(uint8_t cmd_id);

#endif
