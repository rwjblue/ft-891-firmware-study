/*
 * Virtual DSP 02-05 control-plane responder on MAIN SCI2.
 *
 * Logs and ACKs three-byte [op, lo, hi] commands, applies the DSP write mask
 * and answers one-byte polls. Models an available link, not the stock boot
 * countdown or initial register defaults.
 *
 * Clean-room MIT freestanding C99 implementation (no libc runtime dependencies).
 */
#ifndef FT891_SIM_DSP_MOCK_H
#define FT891_SIM_DSP_MOCK_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define FT891_DSP_TX_QUEUE_SIZE 64u
#define FT891_DSP_LOG_SIZE      64u

struct ft891_dsp_cmd_entry {
    uint8_t op;
    uint8_t lo;
    uint8_t hi;
    uint8_t _pad;
    uint16_t arg;
    uint16_t _pad2;
};

struct ft891_dsp_state {
    uint8_t version_major;   /* default 0x02 (DSP 02-05) */
    uint8_t version_minor;   /* default 0x05 */
    uint8_t link_ready;      /* set to 1 once MAIN polls 0xf0 */
    uint8_t tx_active;       /* 0x10: 0 = RX, 1 = TX */

    uint8_t rx_mode;         /* 0x31 */
    uint8_t tx_mode;         /* 0x51 */
    uint8_t agc_enable;      /* 0x3c */
    uint8_t agc_mode;        /* ABI retained; DSP 02-05 ignores 0x3f */

    uint16_t agc_delay;      /* 0x40 */
    uint16_t agc_atten;      /* 0x3d */
    uint16_t band_gain;      /* 0x3e */
    uint16_t width_code[7];  /* 0x32..0x38: LSB, USB, CW, RTTY, DATA, AM, FM */

    uint16_t manual_notch;   /* 0x3b */
    uint16_t rx_if_shift;    /* 0x41 (signed 10 Hz units) */
    uint16_t tx_if_shift;    /* 0x59 */
    uint16_t cw_pitch_10hz;  /* 0x42 (30..105 => 300..1050 Hz) */

    uint16_t dnr_level;      /* 0x45 (0..15) */
    uint16_t auto_notch;     /* 0x46 (0/1) */
    uint16_t contour_freq;   /* 0x4a */
    uint16_t contour_level;  /* 0x4b */
    uint16_t contour_width;  /* 0x4c */

    uint16_t tx_passband;    /* 0x55 */
    uint16_t tx_proc_level;  /* 0x56 */
    uint16_t cw_wave_shape;  /* 0x5a */
    uint16_t tx_tone;        /* 0x5b */
    uint16_t tx_eq[9];       /* 0x5c..0x64 */

    uint16_t rx_hcut_freq;   /* 0x65 */
    uint16_t rx_hcut_slope;  /* 0x66 */
    uint16_t rx_lcut_freq;   /* 0x67 */
    uint16_t rx_lcut_slope;  /* 0x68 */

    uint16_t apf;            /* 0x69 */
    uint16_t scope_gain;     /* 0x70 */
    uint16_t nb_cfg;         /* 0x71 */
    uint16_t nb_level;       /* 0x72 */

    /* Last accepted command words by opcode; ignored writes appear only in log. */
    uint16_t regs[128];

    /* Virtual sensor inputs returned on MAIN polls (0xa1, 0xa2, 0xa5). */
    uint8_t smeter_raw;      /* 0xa1 byte 0 (0..255) */
    uint8_t tx_comp_raw;     /* 0xa5 byte 0 (0..255) */
    uint16_t zerobeat_status;/* 0xa2 status, also writable via 0x22 */

    /* Telemetry counters */
    uint32_t cmd_count;      /* All complete commands, including ignored writes */
    uint32_t poll_count;
};

struct ft891_dsp_mock {
    struct ft891_dsp_state state;
    uint8_t rx_buf[3];
    uint8_t rx_pos;
    uint8_t tx_q[FT891_DSP_TX_QUEUE_SIZE];
    uint8_t tx_head;
    uint8_t tx_tail;
    uint8_t tx_count;

    struct ft891_dsp_cmd_entry log[FT891_DSP_LOG_SIZE];
    uint32_t log_head;
    uint32_t log_total;

    /* RX IF decision model. No stock defaults inferred from zeroed registers. */
    uint8_t width_seen;       /* Bit n: accepted width opcode 0x32+n */
    uint8_t mode_seen;
    uint8_t filter_mode;
    uint8_t filter_op;        /* 0 until the active width is known */
    uint16_t filter_code;
    uint32_t filter_rebuilds;
};

void ft891_dsp_init(struct ft891_dsp_mock *d);
void ft891_dsp_rx_byte(struct ft891_dsp_mock *d, uint8_t b);
int ft891_dsp_pop_tx(struct ft891_dsp_mock *d, uint8_t *out);

#ifdef __cplusplus
}
#endif

#endif /* FT891_SIM_DSP_MOCK_H */
