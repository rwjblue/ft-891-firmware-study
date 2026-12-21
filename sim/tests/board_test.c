/*
 * Offline host unit tests for the dual-MCU FT-891 virtual board:
 *   - 32 KiB Port F SPI Mode 3 FRAM (sim/core/fram.c)
 *   - Virtual DSP 02-05 SCI2 responder (sim/core/dsp_mock.c)
 *   - Dual-MCU H8SX/1653 board: TPU 1 ms ticks, SCI5 <-> SCI4 cross-board link,
 *     SCI2 <-> DSP, SCI4 <-> CAT, instant ADC, keys/encoders/LEDs, and LCD FB.
 *
 * Uses only synthetic test programs (zero Yaesu firmware required).
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "ft891_api.h"
#include "ft891_board.h"
#include "ft891_dsp_board.h"

#define CHECK(cond) do { \
    if (!(cond)) { \
        fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond); \
        exit(1); \
    } \
} while (0)

/* Helper: bit-bang one byte over Mode 3 SPI (matches MAIN fram_spi_write_byte) */
static void spi_tx(struct ft891_fram *f, uint8_t wp, uint8_t b)
{
    int i;
    for (i = 7; i >= 0; --i) {
        uint8_t mosi = (uint8_t)((b >> i) & 1u);
        (void)ft891_fram_update_pins(f, 0u, 0u, mosi, wp);
        (void)ft891_fram_update_pins(f, 0u, 1u, mosi, wp);
    }
}

static uint8_t spi_rx(struct ft891_fram *f, uint8_t wp)
{
    uint8_t v = 0u;
    int i;
    for (i = 7; i >= 0; --i) {
        uint8_t bit = ft891_fram_update_pins(f, 0u, 0u, 0u, wp);
        v = (uint8_t)((v << 1) | (bit & 1u));
        (void)ft891_fram_update_pins(f, 0u, 1u, 0u, wp);
    }
    return v;
}

static void test_fram_spi(void)
{
    struct ft891_fram f;
    uint8_t buf[16];
    uint8_t out[16];
    size_t i;

    ft891_fram_init(&f);
    CHECK(f.data[0] == 0xffu);
    CHECK(f.data[FT891_FRAM_ADDR_ALIGN_SIG_HI] == 0xffu);
    CHECK(f.data[FT891_FRAM_ADDR_ALIGN_SIG_LO] == 0xffu);
    CHECK(f.data[FT891_FRAM_ADDR_POWER_STATE] == 0xffu);
    CHECK(f.data[FT891_FRAM_ADDR_CAL_TX_READY] == 0xffu);
    ft891_fram_seed_power_on(&f);
    CHECK(f.data[FT891_FRAM_ADDR_POWER_STATE] == FT891_FRAM_POWER_ON_MAGIC);
    CHECK(f.data[FT891_FRAM_ADDR_ALIGN_SIG_HI] == FT891_FRAM_ALIGN_SIG_HI);
    CHECK(f.data[FT891_FRAM_ADDR_ALIGN_SIG_LO] == FT891_FRAM_ALIGN_SIG_LO);
    CHECK(f.data[FT891_FRAM_ADDR_CAL_TX_READY] == 0x00u);

    /* Explicit non-erased alignment markers and S-meter curves must not be overwritten. */
    CHECK(f.data[FT891_FRAM_ADDR_CAL_RX_SMETER] == 254u);
    CHECK(f.data[FT891_FRAM_ADDR_CAL_RX_SMETER + 10u] == 4u);
    CHECK(f.data[FT891_FRAM_ADDR_CAL_FM_SMETER] == 0x08u);
    CHECK(f.data[FT891_FRAM_ADDR_CAL_FM_SMETER_OUT + 2u] == 0xffu);

    f.data[FT891_FRAM_ADDR_ALIGN_SIG_HI] = 0x00u;
    f.data[FT891_FRAM_ADDR_ALIGN_SIG_LO] = 0x00u;
    f.data[FT891_FRAM_ADDR_CAL_TX_READY] = 0x01u;
    f.data[FT891_FRAM_ADDR_CAL_RX_SMETER] = 200u;
    f.data[FT891_FRAM_ADDR_CAL_FM_SMETER] = 0x12u;
    ft891_fram_seed_power_on(&f);
    CHECK(f.data[FT891_FRAM_ADDR_ALIGN_SIG_HI] == 0x00u);
    CHECK(f.data[FT891_FRAM_ADDR_ALIGN_SIG_LO] == 0x00u);
    CHECK(f.data[FT891_FRAM_ADDR_CAL_TX_READY] == 0x01u);
    CHECK(f.data[FT891_FRAM_ADDR_CAL_RX_SMETER] == 200u);
    CHECK(f.data[FT891_FRAM_ADDR_CAL_FM_SMETER] == 0x12u);

    /* Exact 3-phase MAIN fram_write_block sequence (back-to-back WREN+WRSR) */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 0u);
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 0u);
    spi_tx(&f, 0u, 0x06u); /* WREN */
    spi_tx(&f, 1u, 0x01u); /* WRSR (WP=1, no /CS toggle) */
    spi_tx(&f, 1u, 0x02u); /* unprotect */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u);

    /* Phase 2: WRITE 4 bytes at 0x1234 */
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u);
    spi_tx(&f, 1u, 0x02u);
    spi_tx(&f, 1u, 0x12u);
    spi_tx(&f, 1u, 0x34u);
    spi_tx(&f, 1u, 0xdeu);
    spi_tx(&f, 1u, 0xadu);
    spi_tx(&f, 1u, 0xbeu);
    spi_tx(&f, 1u, 0xefu);
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u);

    /* Phase 3: WRSR protect + WRDI */
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u);
    spi_tx(&f, 1u, 0x01u);
    spi_tx(&f, 1u, 0x0eu);
    spi_tx(&f, 0u, 0x04u); /* WRDI */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 0u);

    CHECK(f.write_count == 4u);

    /* Read back 4 bytes sequentially from 0x1234 */
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 0u);
    spi_tx(&f, 0u, 0x03u);
    spi_tx(&f, 0u, 0x12u);
    spi_tx(&f, 0u, 0x34u);
    CHECK(spi_rx(&f, 0u) == 0xdeu);
    CHECK(spi_rx(&f, 0u) == 0xadu);
    CHECK(spi_rx(&f, 0u) == 0xbeu);
    CHECK(spi_rx(&f, 0u) == 0xefu);
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 0u);
    CHECK(f.read_count == 4u);

    /* Write while WEL=0 must be ignored */
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 0u);
    spi_tx(&f, 0u, 0x02u);
    spi_tx(&f, 0u, 0x12u);
    spi_tx(&f, 0u, 0x34u);
    spi_tx(&f, 0u, 0x00u);
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 0u);
    CHECK(f.data[0x1234u] == 0xdeu);

    /* Load / save round-trip */
    for (i = 0; i < sizeof(buf); ++i) buf[i] = (uint8_t)(0x40u + i);
    ft891_fram_load(&f, buf, sizeof(buf));
    memset(out, 0, sizeof(out));
    ft891_fram_save(&f, out, sizeof(out));
    CHECK(memcmp(buf, out, sizeof(buf)) == 0);
}

static void test_dsp_mock(void)
{
    struct ft891_dsp_mock d;
    uint8_t b0 = 0, b1 = 0;

    ft891_dsp_init(&d);
    CHECK(d.state.link_ready == 0u);

    /* 0xf0 version query -> [0x05, 0x02] (DSP 02-05) */
    ft891_dsp_rx_byte(&d, 0xf0u);
    CHECK(d.state.link_ready == 1u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x05u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x02u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 0);

    /* 0x31 RX mode = 2 (CW-L) -> ACK 0x06 */
    ft891_dsp_rx_byte(&d, 0x31u);
    ft891_dsp_rx_byte(&d, 0x02u);
    ft891_dsp_rx_byte(&d, 0x00u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x06u);
    CHECK(d.state.rx_mode == 2u);

    /* 0x34 CW filter width = 0x0009, 0x42 CW pitch = 70 (700 Hz), 0x10 TX=1 */
    ft891_dsp_rx_byte(&d, 0x34u); ft891_dsp_rx_byte(&d, 0x09u); ft891_dsp_rx_byte(&d, 0x00u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x06u);
    CHECK(d.state.width_code[2] == 9u);

    ft891_dsp_rx_byte(&d, 0x42u); ft891_dsp_rx_byte(&d, 70u); ft891_dsp_rx_byte(&d, 0x00u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x06u);
    CHECK(d.state.cw_pitch_10hz == 70u);

    ft891_dsp_rx_byte(&d, 0x10u); ft891_dsp_rx_byte(&d, 1u); ft891_dsp_rx_byte(&d, 0x00u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x06u);
    CHECK(d.state.tx_active == 1u);
    CHECK(d.state.cmd_count == 4u);
    CHECK(d.log_total == 4u);

    /* 0xa1 S-meter, 0xa2 zero-beat, 0xa5 TX COMP polls */
    d.state.smeter_raw = 0x77u;
    d.state.zerobeat_status = 0x1234u;
    d.state.tx_comp_raw = 0x55u;

    ft891_dsp_rx_byte(&d, 0xa1u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x77u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x00u);

    ft891_dsp_rx_byte(&d, 0xa2u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x34u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x12u);

    ft891_dsp_rx_byte(&d, 0xa5u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x55u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x00u);
    CHECK(d.state.poll_count == 4u);
}

static void dsp_write(struct ft891_dsp_mock *d, uint8_t op, uint16_t value)
{
    uint8_t ack;
    ft891_dsp_rx_byte(d, op);
    ft891_dsp_rx_byte(d, (uint8_t)value);
    ft891_dsp_rx_byte(d, (uint8_t)(value >> 8));
    CHECK(ft891_dsp_pop_tx(d, &ack) == 1 && ack == 0x06u);
}

static void test_rx_filter(void)
{
    struct ft891_dsp_mock d;
    unsigned i;
    /* Group by input register, including the three sideband pairs. */
    static const struct { uint8_t op, mode, last; } cases[] = {
        {0x32, 1, 20}, {0x33, 0, 20}, {0x34, 2, 16}, {0x34, 7, 16},
        {0x35, 3, 16}, {0x35, 8, 16}, {0x36, 4, 16}, {0x36, 9, 16},
        {0x37, 5, 3}, {0x38, 6, 2}
    };
    for (i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
        uint8_t op = cases[i].op;
        ft891_dsp_init(&d);
        dsp_write(&d, 0x31, cases[i].mode);
        CHECK(!d.filter_op && !d.filter_rebuilds);
        dsp_write(&d, op, 0);
        CHECK(d.filter_op == op && !d.filter_code && d.filter_rebuilds == 1);
        dsp_write(&d, op, cases[i].last);
        dsp_write(&d, op, cases[i].last);
        dsp_write(&d, 0x31, cases[i].mode);
        CHECK(d.filter_code == cases[i].last && d.filter_rebuilds == 2);
        dsp_write(&d, op, (uint16_t)(cases[i].last + 1));
        CHECK(!d.filter_op && d.filter_rebuilds == 2);
    }

    ft891_dsp_init(&d);
    dsp_write(&d, 0x33, 11); /* width before mode: do not assume USB */
    dsp_write(&d, 0x34, 11);
    CHECK(!d.filter_op && !d.filter_rebuilds);
    dsp_write(&d, 0x31, 2);
    dsp_write(&d, 0x32, 7); /* inactive width */
    dsp_write(&d, 0x51, 1); /* TX mode */
    CHECK(d.filter_rebuilds == 1 && d.filter_op == 0x34);
    dsp_write(&d, 0x31, 7); /* shared CW source, different mode */
    dsp_write(&d, 0x31, 0); /* same numerical code in USB */
    dsp_write(&d, 0x31, 7); /* return without a new CW width */
    CHECK(d.filter_rebuilds == 4 && d.filter_op == 0x34 && d.filter_code == 11);
    dsp_write(&d, 0x31, 0x107); /* do not alias the low byte */
    CHECK(!d.filter_op && d.filter_rebuilds == 4);
    dsp_write(&d, 0x34, 999);
    dsp_write(&d, 0x31, 7);
    CHECK(!d.filter_op && d.filter_rebuilds == 4 && d.state.regs[0x34] == 999);
    dsp_write(&d, 0x34, 4);
    CHECK(d.filter_rebuilds == 5 && d.filter_code == 4);
}

static void test_dsp_write_mask(void)
{
    /* DSP 02-05: slots set by dsp_cmd_table_init (0x1180ef84), in order. */
    static const uint8_t writable[] = {
        0x10, 0x21, 0x22, 0x25,
        0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x3b, 0x3c, 0x3d, 0x3e,
        0x40, 0x41, 0x42, 0x43, 0x44, 0x45, 0x46, 0x47, 0x4a, 0x4b, 0x4c,
        0x51, 0x52, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x5b, 0x5c, 0x5d, 0x5e, 0x5f,
        0x60, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x70, 0x71, 0x72
    };
    struct ft891_dsp_mock d;
    size_t next = 0;
    unsigned op;
    uint8_t b;

    ft891_dsp_init(&d);
    ft891_dsp_rx_byte(&d, 0xf0u);
    CHECK(ft891_dsp_pop_tx(&d, &b) == 1 && b == 0x05u);
    CHECK(ft891_dsp_pop_tx(&d, &b) == 1 && b == 0x02u);
    d.state.smeter_raw = 0x37u;
    d.state.tx_comp_raw = 0x42u;
    for (op = 0; op < 128u; ++op) {
        const struct ft891_dsp_cmd_entry *entry = &d.log[op % FT891_DSP_LOG_SIZE];
        uint16_t expected = 0x1234u;
        d.state.regs[op] = expected;
        if (next < sizeof(writable) && writable[next] == op) {
            expected = 0xcafeu;
            ++next;
        }

        /* High-bit payload bytes are not polls. Every complete frame is logged and ACKed. */
        ft891_dsp_rx_byte(&d, (uint8_t)op);
        ft891_dsp_rx_byte(&d, 0xfeu);
        CHECK(ft891_dsp_pop_tx(&d, &b) == 0);
        ft891_dsp_rx_byte(&d, 0xcau);
        CHECK(ft891_dsp_pop_tx(&d, &b) == 1 && b == 0x06u);
        CHECK(ft891_dsp_pop_tx(&d, &b) == 0);
        CHECK(entry->op == op && entry->lo == 0xfeu && entry->hi == 0xcau);
        CHECK(entry->arg == 0xcafeu);
        CHECK(d.state.regs[op] == expected);

        /* 0xa1/0xa5 refresh meters; 0xa2 reads slot 0x22. 0xf0 is not scope readback. */
        if (op == 0x21u) {
            expected = 0x37u;
        } else if (op == 0x25u) {
            expected = 0x42u;
        } else if (op == 0x70u) {
            expected = 0x0205u;
        }
        ft891_dsp_rx_byte(&d, (uint8_t)(op | 0x80u));
        CHECK(ft891_dsp_pop_tx(&d, &b) == 1 && b == (uint8_t)expected);
        CHECK(ft891_dsp_pop_tx(&d, &b) == 1 && b == (uint8_t)(expected >> 8));
        CHECK(ft891_dsp_pop_tx(&d, &b) == 0);
    }
    CHECK(next == 53u);
    CHECK(d.state.agc_mode == 0u); /* 0x3f ACKed, not applied */
    CHECK(d.state.agc_atten == 0xcafeu);
    CHECK(d.state.scope_gain == 0xcafeu);
    CHECK(d.state.cmd_count == 128u && d.log_total == 128u && d.log_head == 0u);
    CHECK(d.state.poll_count == 129u);
}

static void put_be32(uint8_t *buf, uint32_t off, uint32_t v)
{
    buf[off + 0u] = (uint8_t)(v >> 24);
    buf[off + 1u] = (uint8_t)(v >> 16);
    buf[off + 2u] = (uint8_t)(v >> 8);
    buf[off + 3u] = (uint8_t)(v);
}

/*
 * Synthetic dual-MCU integration test:
 * - MAIN (0x0400): sets SP=0xffbf00, INTC Mode 2, IPRF=0x50, enables TPU0 TGI0A
 *   (vec 88 -> 0x0500 increments RAM[0xff2100]), sends 0xf0 to DSP on SCI2,
 *   sends 0x5a to PANEL on SCI5, starts ADC conversion and copies ADDRE (VDD)
 *   to RAM[0xff2101], then polls SCI4 (CAT) and echoes any byte +1, and polls
 *   SCI5 RX and stores first byte from PANEL at RAM[0xff2102], and sleeps.
 * - PANEL (0x0400): sets SP=0xffbf00, INTC Mode 2, IPRG=0x03, enables TPU3 TGI3A
 *   (vec 101 -> 0x0500 increments RAM[0xff2100]), enables SCI4 RX/TX, reads
 *   key port 0xfffba3 into RAM[0xff2101] and encoder 1 low byte into RAM[0xff2102],
 *   writes 0xaa into LCD FB 0xff24f6, sets LEDs 0xfffba6 = 0x40, polls SCI4 RX
 *   and echoes byte ^ 0xff back to MAIN!
 */
static void test_synthetic_dual_mcu_board(void)
{
    struct ft891_board *b = (struct ft891_board *)calloc(1, sizeof(*b));
    uint8_t main_rom[0x1000];
    uint8_t panel_rom[0x1000];
    uint8_t cat_in[2] = { 'A', 'B' };
    uint8_t cat_out[8];
    size_t n;

    CHECK(b != NULL);
    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));

    /* Vector tables */
    put_be32(main_rom, 0u, 0x000400u);        /* MAIN reset */
    put_be32(main_rom, 88u * 4u, 0x000500u);  /* MAIN TGI0A */
    put_be32(panel_rom, 0u, 0x000400u);       /* PANEL reset */
    put_be32(panel_rom, 101u * 4u, 0x000500u);/* PANEL TGI3A */

    /* MAIN reset program at 0x0400 */
    {
        static const uint8_t mcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,             /* mov.l #0xffbf00, er7 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32, /* io_intcr = 0x20 (Mode 2) */
            0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfd, 0x4b, /* io_iprf = 0x50 (TPU0 prio 5) */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xc4, /* io_tier_0 = 1 */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xbc, /* io_tstr = 1 */
            /* Enable SCI2 (DSP), SCI4 (CAT), SCI5 (PANEL) TX+RX (polled: SCR=0x30) */
            0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xff, 0x62, /* io_scr_2 = 0x30 */
            0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xfe, 0x92, /* io_scr_4 = 0x30 */
            0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xf6, 0x02, /* io_scr_5 = 0x30 */
            /* Send 0xf0 to DSP on SCI2: TDR2=0xf0, SSR2=0 */
            0x01, 0x7d, 0x48, 0xf0, 0x00, 0xff, 0xff, 0x63,
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xff, 0x64,
            /* Send 0x5a to PANEL on SCI5: TDR5=0x5a, SSR5=0 */
            0x01, 0x7d, 0x48, 0x5a, 0x00, 0xff, 0xf6, 0x03,
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x04,
            /* Trigger ADC AN4 conversion (ADCSR = 0x24) and read ADDRE high byte (0xffff98) */
            0x01, 0x7d, 0x48, 0x24, 0x00, 0xff, 0xff, 0xa0,
            0x6a, 0x28, 0x00, 0xff, 0xff, 0x98,             /* mov.b @0xffff98:32, r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x01,             /* mov.b r0l, @0xff2101:32 */
            /* Lower EXR to 0 to allow interrupts */
            0x01, 0x41, 0x07, 0x00,                         /* ldc #0, exr */
            /* Poll loop (at +0x7e): check SCI5 RDRF -> store to 0xff2102; check SCI4 RDRF -> echo +1 */
            /* loop_top (+0x7e): */
            0x6a, 0x28, 0x00, 0xff, 0xf6, 0x04,             /* mov.b @io_ssr_5:32, r0l */
            0x73, 0x68,                                     /* btst #6, r0l (RDRF) */
            0x47, 0x14,                                     /* beq skip_sci5 (+20) */
            0x6a, 0x28, 0x00, 0xff, 0xf6, 0x05,             /* mov.b @io_rdr_5:32, r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x02,             /* mov.b r0l, @0xff2102:32 */
            0x01, 0x7d, 0x48, 0x80, 0x00, 0xff, 0xf6, 0x04, /* io_ssr_5 = 0x80 (clear RDRF) */
            /* skip_sci5: */
            0x6a, 0x28, 0x00, 0xff, 0xfe, 0x94,             /* mov.b @io_ssr_4:32, r0l */
            0x73, 0x68,                                     /* btst #6, r0l */
            0x47, 0x1e,                                     /* beq skip_cat (+30) */
            0x6a, 0x28, 0x00, 0xff, 0xfe, 0x95,             /* mov.b @io_rdr_4:32, r0l */
            0x01, 0x7d, 0x48, 0x80, 0x00, 0xff, 0xfe, 0x94, /* clear RDRF */
            0x0a, 0x08,                                     /* inc.b r0l */
            0x6a, 0xa8, 0x00, 0xff, 0xfe, 0x93,             /* mov.b r0l, @io_tdr_4:32 */
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xfe, 0x94, /* clear TDRE -> tx */
            /* skip_cat: */
            0x01, 0x80,                                     /* sleep (wakes on 1 ms TPU0) */
            0x5a, 0x00, 0x04, 0x76                          /* jmp @0x000476 */
        };
        /* MAIN TGI0A ISR at 0x0500: increment byte at 0xff2100 and rte */
        static const uint8_t misr[] = {
            0x01, 0x00, 0x6d, 0xf0,                         /* mov.l er0, @-sp */
            0x6a, 0x28, 0x00, 0xff, 0x21, 0x00,             /* mov.b @0xff2100:32, r0l */
            0x0a, 0x08,                                     /* inc.b r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x00,             /* mov.b r0l, @0xff2100:32 */
            0x01, 0x00, 0x6d, 0x70,                         /* mov.l @sp+, er0 */
            0x56, 0x70                                      /* rte */
        };
        memcpy(main_rom + 0x0400u, mcode, sizeof(mcode));
        memcpy(main_rom + 0x0500u, misr, sizeof(misr));
    }

    /* PANEL reset program at 0x0400 */
    {
        static const uint8_t pcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,             /* mov.l #0xffbf00, er7 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32, /* io_intcr = 0x20 (Mode 2) */
            0x01, 0x7d, 0x48, 0x03, 0x00, 0xff, 0xfd, 0x4c, /* io_iprg = 0x03 (TPU3 prio 3) */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xf4, /* io_tier_3 = 1 */
            0x01, 0x7d, 0x48, 0x08, 0x00, 0xff, 0xff, 0xbc, /* io_tstr = 0x08 (TPU3) */
            0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xfe, 0x92, /* io_scr_4 = 0x30 */
            0x01, 0x7d, 0x48, 0xaa, 0x00, 0xff, 0x24, 0xf6, /* LCD FB[0] = 0xaa */
            0x01, 0x7d, 0x48, 0x40, 0x00, 0xff, 0xfb, 0xa6, /* PANEL LEDs = 0x40 */
            0x01, 0x41, 0x07, 0x00,                         /* ldc #0, exr */
            /* loop_top (+0x4a): sample keys + enc1, echo SCI4 ^ 0xff */
            0x6a, 0x28, 0x00, 0xff, 0xfb, 0xa3,             /* mov.b @0xfffba3:32, r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x01,             /* mov.b r0l, @0xff2101:32 */
            0x6a, 0x28, 0x00, 0xff, 0xff, 0xd7,             /* mov.b @enc1_lo:32, r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x02,             /* mov.b r0l, @0xff2102:32 */
            0x6a, 0x28, 0x00, 0xff, 0xfe, 0x94,             /* mov.b @io_ssr_4:32, r0l */
            0x73, 0x68,                                     /* btst #6, r0l */
            0x47, 0x1e,                                     /* beq skip_p4 (+30) */
            0x6a, 0x28, 0x00, 0xff, 0xfe, 0x95,             /* mov.b @io_rdr_4:32, r0l */
            0x01, 0x7d, 0x48, 0x80, 0x00, 0xff, 0xfe, 0x94, /* clear RDRF */
            0x17, 0x08,                                     /* not.b r0l */
            0x6a, 0xa8, 0x00, 0xff, 0xfe, 0x93,             /* mov.b r0l, @io_tdr_4:32 */
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xfe, 0x94, /* clear TDRE -> tx */
            /* skip_p4: */
            0x01, 0x80,                                     /* sleep */
            0x5a, 0x00, 0x04, 0x42                          /* jmp @0x000442 */
        };
        static const uint8_t pisr[] = {
            0x01, 0x00, 0x6d, 0xf0,
            0x6a, 0x28, 0x00, 0xff, 0x21, 0x00,
            0x0a, 0x08,
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x00,
            0x01, 0x00, 0x6d, 0x70,
            0x56, 0x70
        };
        memcpy(panel_rom + 0x0400u, pcode, sizeof(pcode));
        memcpy(panel_rom + 0x0500u, pisr, sizeof(pisr));
    }

    ft891_board_init(b);
    ft891_board_load_main_flash(b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(b);

    ft891_board_set_key(b, FT891_KEY_F, 1);
    ft891_board_turn_main_dial(b, 7);
    ft891_board_set_meters(b, 0x33u, 0x99u, 0x80u, 0x10u, 0x20u, 0x30u, 0x40u);
    CHECK(ft891_board_cat_write(b, cat_in, 2u) == 2u);

    CHECK(ft891_board_step_ms(b, 10u) == 0);
    CHECK(b->sim_ms == 10u);

    /* Both 1 ms timers fired */
    CHECK(ft891_board_read_main_ram(b, 0xff2100u) >= 8u);
    CHECK(ft891_board_read_panel_ram(b, 0xff2100u) >= 8u);

    /* ADC VDD sample read cleanly */
    CHECK(ft891_board_read_main_ram(b, 0xff2101u) == 0x99u);

    /* DSP 0xf0 received and marked link_ready */
    CHECK(b->dsp_mock.state.link_ready == 1u);

    /* Cross-board SCI5 <-> SCI4 round-trip: MAIN sent 0x5a, PANEL echoed ~0x5a = 0xa5 */
    CHECK(ft891_board_read_main_ram(b, 0xff2102u) == 0xa5u);

    /* PANEL sampled active-low [F] key (bit 1 low => 0xfd), encoder 1 (+7), LCD FB, LEDs */
    CHECK(ft891_board_read_panel_ram(b, 0xff2101u) == 0xfdu);
    CHECK(ft891_board_read_panel_ram(b, 0xff2102u) == 7u);
    CHECK(ft891_board_lcd_framebuffer(b)[0] == 0xaau);
    CHECK(b->lcd_write_count >= 1u);
    CHECK(ft891_board_panel_leds(b) == 0x40u);

    /* CAT round-trip: MAIN echoed 'A'+1='B', 'B'+1='C' */
    n = ft891_board_cat_read(b, cat_out, sizeof(cat_out));
    CHECK(n == 2u && cat_out[0] == 'B' && cat_out[1] == 'C');

    free(b);
}

/*
 * Regression tests for:
 *  1) wait_display_flags (0xff2011) bit 7 selecting adc_fwd_power on AN2 (0xffff94)
 *  2) Latched TPU0 1 ms IRQ surviving an EXR=7 masked millisecond boundary and
 *     firing immediately once EXR is lowered to 0 within the same millisecond.
 */
static void test_tx_adc_select_and_masked_timer_latch(void)
{
    struct ft891_board *b = (struct ft891_board *)calloc(1, sizeof(*b));
    uint8_t main_rom[0x1000];
    uint8_t panel_rom[0x1000];

    CHECK(b != NULL);
    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));

    put_be32(main_rom, 0u, 0x000400u);
    put_be32(main_rom, 88u * 4u, 0x000500u);
    put_be32(panel_rom, 0u, 0x000400u);

    {
        /* MAIN:
         * - Sample AN2 with wait_display_flags (0xff2011) = 0x00 -> store to 0xff2110
         * - Set wait_display_flags (0xff2011) = 0x80, sample AN2 -> store to 0xff2111
         * - Enable TPU0 prio 5 while EXR=7, then lower EXR=0 and sleep so the
         *   latched tick at ms=1 wakes the CPU and runs ISR at 0x0500!
         */
        static const uint8_t mcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,             /* mov.l #0xffbf00, er7 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32, /* io_intcr = 0x20 (Mode 2) */
            0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfd, 0x4b, /* io_iprf = 0x50 (TPU0 prio 5) */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xc4, /* io_tier_0 = 1 */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xbc, /* io_tstr = 1 */
            /* RX sample of AN2 (io_addrc high byte = 0xffff94) */
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0x20, 0x11, /* wait_display_flags = 0x00 */
            0x01, 0x7d, 0x48, 0x22, 0x00, 0xff, 0xff, 0xa0, /* ADCSR = ADST|AN2 */
            0x6a, 0x28, 0x00, 0xff, 0xff, 0x94,             /* mov.b @0xffff94:32, r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x10,             /* -> 0xff2110 */
            /* TX sample of AN2 (wait_display_flags bit 7 set) */
            0x01, 0x7d, 0x48, 0x80, 0x00, 0xff, 0x20, 0x11, /* wait_display_flags = 0x80 */
            0x01, 0x7d, 0x48, 0x22, 0x00, 0xff, 0xff, 0xa0, /* ADCSR = ADST|AN2 */
            0x6a, 0x28, 0x00, 0xff, 0xff, 0x94,             /* mov.b @0xffff94:32, r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x11,             /* -> 0xff2111 */
            /* Unmask EXR (was 7 at ms boundary!) and sleep: latched TPU0 must wake us */
            0x01, 0x41, 0x07, 0x00,                         /* ldc #0, exr */
            0x01, 0x80,                                     /* sleep */
            0x01, 0x80                                      /* sleep */
        };
        static const uint8_t misr[] = {
            0x01, 0x7d, 0x48, 0x55, 0x00, 0xff, 0x21, 0x12, /* RAM[0xff2112] = 0x55 */
            0x56, 0x70                                      /* rte */
        };
        static const uint8_t pcode[] = { 0x01, 0x80 };      /* sleep */
        memcpy(main_rom + 0x0400u, mcode, sizeof(mcode));
        memcpy(main_rom + 0x0500u, misr, sizeof(misr));
        memcpy(panel_rom + 0x0400u, pcode, sizeof(pcode));
    }

    ft891_board_init(b);
    ft891_board_load_main_flash(b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(b);
    ft891_board_set_meters(b, 0x33u, 0x8au, 0x88u, 0x10u, 0x20u, 0x30u, 0x40u);

    /* Step 1 ms: sets up TPU0 while EXR=7, then step 1 more ms where ms=1 boundary
     * latches TPU0 while EXR is still 7 during the first slice, then EXR drops to 0. */
    b->main_insns_per_slice = 2u; /* force EXR=7 across the first several slices */
    CHECK(ft891_board_step_ms(b, 2u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2110u) == 0x33u); /* RX AN2 = fm_smeter */
    CHECK(ft891_board_read_main_ram(b, 0xff2111u) == 0x88u); /* TX AN2 = fwd_power */
    CHECK(ft891_board_read_main_ram(b, 0xff2112u) == 0x55u); /* latched TPU0 fired! */

    free(b);
}

/*
 * Regression test for stroboscopic IRQ starvation: a tight 4-instruction
 * polling loop with a 1-instruction `ldc #0x7f, exr; ...; ldc #0x78, exr`
 * critical section and a slice length divisible by 4 (e.g., 2000) must still
 * deliver TPU3 1 ms ticks instead of phase-locking on the masked instruction.
 */
static void test_critical_section_loop_cannot_starve_timer_irq(void)
{
    struct ft891_board *b = (struct ft891_board *)calloc(1, sizeof(*b));
    uint8_t main_rom[0x1000];
    uint8_t panel_rom[0x1000];

    CHECK(b != NULL);
    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));

    put_be32(main_rom, 0u, 0x000400u);
    put_be32(panel_rom, 0u, 0x000400u);
    put_be32(panel_rom, 101u * 4u, 0x000500u);

    {
        static const uint8_t mcode[] = { 0x01, 0x80 }; /* sleep */
        /* 7 setup insns, then 4-insn loop where insn 1 runs with EXR=7 */
        static const uint8_t pcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,             /* mov.l #0xffbf00, er7 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32, /* io_intcr = 0x20 (Mode 2) */
            0x01, 0x7d, 0x48, 0x03, 0x00, 0xff, 0xfd, 0x4c, /* io_iprg = 0x03 (TPU3 prio 3) */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xf4, /* io_tier_3 = 1 */
            0x01, 0x7d, 0x48, 0x08, 0x00, 0xff, 0xff, 0xbc, /* io_tstr = 0x08 (TPU3) */
            0x01, 0x41, 0x07, 0x00,                         /* ldc #0, exr */
            0x00, 0x00,                                     /* nop (align phase) */
            /* loop at 0x042c (4 instructions): */
            0x01, 0x41, 0x07, 0x7f,                         /* ldc #0x7f, exr */
            0x00, 0x00,                                     /* nop (masked!) */
            0x01, 0x41, 0x07, 0x78,                         /* ldc #0x78, exr */
            0x40, 0xf4                                      /* bra -12 (0x042c) */
        };
        static const uint8_t pisr[] = {
            0x01, 0x00, 0x6d, 0xf0,                         /* mov.l er0, @-sp */
            0x6a, 0x28, 0x00, 0xff, 0x21, 0x20,             /* mov.b @0xff2120:32, r0l */
            0x0a, 0x08,                                     /* inc.b r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x20,             /* mov.b r0l, @0xff2120:32 */
            0x01, 0x00, 0x6d, 0x70,                         /* mov.l @sp+, er0 */
            0x56, 0x70                                      /* rte */
        };
        memcpy(main_rom + 0x0400u, mcode, sizeof(mcode));
        memcpy(panel_rom + 0x0400u, pcode, sizeof(pcode));
        memcpy(panel_rom + 0x0500u, pisr, sizeof(pisr));
    }

    ft891_board_init(b);
    ft891_board_load_main_flash(b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(b);

    /* Force slice length divisible by 4 to stress phase-locking on the masked insn */
    b->panel_insns_per_slice = 2000u;
    CHECK(ft891_board_step_ms(b, 5u) == 0);
    CHECK(ft891_board_read_panel_ram(b, 0xff2120u) >= 4u);

    free(b);
}

/*
 * Offline unit test for Phase 4 peripherals:
 *  1) H8SX WDT 16-bit password writes (0xa526 enable, 0x5a00 kick), max_gap_ms,
 *     and H8SX_FAULT_WDT when timeout_ms > 0 expires.
 *  2) Active-low CW paddle DOT (bit 3), DASH (bit 2), and TX-REQ (bit 6) on
 *     MAIN IO_PORT2 (0xffff41).
 *  3) PANEL enc3 (0xfffb26) and AF gain pot (PANEL AN0 / 0xffff90).
 *  4) Virtual FC-50 external tuner on MAIN IO_PORTI bit 2 and SCI6 (0xfff610):
 *     0xff wake + 0xf0 3-byte command -> immediate 0xa0 (WAIT) followed after
 *     wait_ms by 0xa1 (ready/done).
 */
static void test_wdt_cw_enc3_and_fc50(void)
{
    struct ft891_board *b = (struct ft891_board *)calloc(1, sizeof(*b));
    uint8_t main_rom[0x1000];
    uint8_t panel_rom[0x1000];

    CHECK(b != NULL);
    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));

    put_be32(main_rom, 0u, 0x000400u);
    put_be32(main_rom, 88u * 4u, 0x000500u);
    put_be32(panel_rom, 0u, 0x000400u);
    put_be32(panel_rom, 101u * 4u, 0x000500u);

    /* MAIN:
     *  - Setup TPU0 1ms IRQ, SCI6 polled TX/RX (SCR=0x30)
     *  - Arm WDT (0xa526) and perform 1 initial kick (0x5a00)
     *  - Send FC-50 wake (0xff) + 3-byte tune frame (0xf0, 0x12, 0x34) on SCI6
     *  - Loop: copy IO_PORT2 -> 0xff2130, IO_PORTI -> 0xff2131; if SCI6 RDRF,
     *    append received byte to 0xff2140+[0xff2132] and increment count;
     *    if RAM[0xff2133] == 0, kick WDT (0x5a00); sleep.
     */
    {
        static const uint8_t mcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,             /* mov.l #0xffbf00, er7 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32, /* io_intcr = 0x20 */
            0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfd, 0x4b, /* io_iprf = 0x50 */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xc4, /* io_tier_0 = 1 */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xbc, /* io_tstr = 1 */
            /* Arm WDT: TCSR = 0x26 (TME=1), TCNT = 0x00 (kick #1) */
            0x79, 0x00, 0xa5, 0x26,                         /* mov.w #0xa526, r0 */
            0x6b, 0xa0, 0x00, 0xff, 0xff, 0xa4,             /* mov.w r0, @0xffffa4:32 */
            0x79, 0x00, 0x5a, 0x00,                         /* mov.w #0x5a00, r0 */
            0x6b, 0xa0, 0x00, 0xff, 0xff, 0xa4,             /* mov.w r0, @0xffffa4:32 */
            /* Enable SCI6 TX+RX (polled: SCR6 = 0x30) */
            0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xf6, 0x12,
            /* Send 0xff, 0xf0, 0x12, 0x34 on SCI6 */
            0x01, 0x7d, 0x48, 0xff, 0x00, 0xff, 0xf6, 0x13,
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x14,
            0x01, 0x7d, 0x48, 0xf0, 0x00, 0xff, 0xf6, 0x13,
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x14,
            0x01, 0x7d, 0x48, 0x12, 0x00, 0xff, 0xf6, 0x13,
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x14,
            0x01, 0x7d, 0x48, 0x34, 0x00, 0xff, 0xf6, 0x13,
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x14,
            0x01, 0x41, 0x07, 0x00,                         /* ldc #0, exr */
            /* loop_top at 0x0400 + 6 + 4*8 + 20 + 9*8 + 4 = 0x0486 */
            0x6a, 0x28, 0x00, 0xff, 0xff, 0x41,             /* mov.b @io_port2:32, r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x30,             /* -> 0xff2130 */
            0x6a, 0x28, 0x00, 0xff, 0xfb, 0xa1,             /* mov.b @io_porti:32, r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x31,             /* -> 0xff2131 */
            /* Poll SCI6 RDRF */
            0x6a, 0x28, 0x00, 0xff, 0xf6, 0x14,             /* mov.b @io_ssr_6:32, r0l */
            0x73, 0x68,                                     /* btst #6, r0l */
            0x47, 0x20,                                     /* beq skip_rx (+32) */
            0x6a, 0x28, 0x00, 0xff, 0xf6, 0x15,             /* mov.b @io_rdr_6:32, r0l */
            0x01, 0x7d, 0x48, 0x80, 0x00, 0xff, 0xf6, 0x14, /* clear RDRF */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x34,             /* last_rx -> 0xff2134 */
            0x6a, 0x28, 0x00, 0xff, 0x21, 0x32,             /* rx_count */
            0x0a, 0x08,                                     /* inc.b r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x32,             /* store rx_count */
            /* skip_rx: check kick_inhibit flag at 0xff2133 */
            0x6a, 0x28, 0x00, 0xff, 0x21, 0x33,             /* mov.b @0xff2133:32, r0l */
            0x46, 0x0a,                                     /* bne skip_kick (+10) */
            0x79, 0x00, 0x5a, 0x00,                         /* mov.w #0x5a00, r0 */
            0x6b, 0xa0, 0x00, 0xff, 0xff, 0xa4,             /* kick WDT */
            /* skip_kick: */
            0x01, 0x80,                                     /* sleep */
            0x5a, 0x00, 0x04, 0x86                          /* jmp @0x0486 */
        };
        static const uint8_t misr[] = { 0x56, 0x70 }; /* rte */
        memcpy(main_rom + 0x0400u, mcode, sizeof(mcode));
        memcpy(main_rom + 0x0500u, misr, sizeof(misr));
    }

    /* PANEL: setup TPU3 1ms IRQ, arm+kick WDT once, sample enc3 + AN0 each tick */
    {
        static const uint8_t pcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32,
            0x01, 0x7d, 0x48, 0x03, 0x00, 0xff, 0xfd, 0x4c,
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xf4,
            0x01, 0x7d, 0x48, 0x08, 0x00, 0xff, 0xff, 0xbc,
            0x79, 0x00, 0xa5, 0x26,
            0x6b, 0xa0, 0x00, 0xff, 0xff, 0xa4,
            0x01, 0x41, 0x07, 0x00,
            /* loop_top at 0x0400 + 6 + 4*8 + 10 + 4 = 0x0434 */
            0x79, 0x00, 0x5a, 0x00,
            0x6b, 0xa0, 0x00, 0xff, 0xff, 0xa4,             /* kick PANEL WDT */
            0x6a, 0x28, 0x00, 0xff, 0xfb, 0x27,             /* enc3 low byte */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x30,             /* -> 0xff2130 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0xa0, /* ADCSR = ADST|AN0 */
            0x6a, 0x28, 0x00, 0xff, 0xff, 0x90,             /* ADDRA high byte (AN0) */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x31,             /* -> 0xff2131 */
            0x01, 0x80,
            0x5a, 0x00, 0x04, 0x34
        };
        static const uint8_t pisr[] = { 0x56, 0x70 };
        memcpy(panel_rom + 0x0400u, pcode, sizeof(pcode));
        memcpy(panel_rom + 0x0500u, pisr, sizeof(pisr));
    }

    ft891_board_init(b);
    ft891_board_load_main_flash(b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(b, panel_rom, sizeof(panel_rom));
    ft891_board_set_fc50(b, 1, 10u);
    ft891_board_set_wdt_timeout(b, 5u, 5u);
    ft891_board_reset(b);

    /* Step 3 ms: both WDTs kicked every ms, FC-50 emitted power-on 0xa1
     * announcement on SCI6 RE=1, then received 0xf0 and sent 0xa0 (WAIT).
     */
    CHECK(ft891_board_step_ms(b, 3u) == 0);
    CHECK(b->main_mcu.wdt.kick_count >= 3u);
    CHECK(b->panel_mcu.wdt.kick_count >= 3u);
    CHECK(b->main_mcu.wdt.max_gap_ms <= 1u);
    CHECK(b->main_mcu.wdt.overflow_count == 0u);
    CHECK(ft891_board_read_main_ram(b, 0xff2131u) == 0xf9u); /* IO_PORTI bit 2 = 0 (FC-50) */
    CHECK(b->fc50.announced == 1u);
    CHECK(b->fc50.cmd_count == 1u);
    CHECK(b->fc50.wait_active == 1u);
    CHECK(ft891_board_read_main_ram(b, 0xff2132u) == 2u);
    CHECK(ft891_board_read_main_ram(b, 0xff2134u) == 0xa0u);

    /* CW key inputs on IO_PORT2: dot (bit 3), dash (bit 2), tx_req (bit 6) */
    ft891_board_set_cw_key(b, 1, 0, 0);
    CHECK(ft891_board_step_ms(b, 2u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2130u) == (uint8_t)~0x08u);

    ft891_board_set_cw_key(b, 0, 1, 1);
    CHECK(ft891_board_step_ms(b, 2u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2130u) == (uint8_t)~(0x04u | 0x40u));

    /* PANEL enc3 and AF gain pot */
    ft891_board_turn_enc3(b, 7);
    ft891_board_set_af_pot(b, 0xc3u);
    CHECK(ft891_board_step_ms(b, 2u) == 0);
    CHECK(ft891_board_read_panel_ram(b, 0xff2130u) == 7u);
    CHECK(ft891_board_read_panel_ram(b, 0xff2131u) == 0xc3u);

    /* Step past FC-50 wait_ms (10 ms total from command) -> 0xa1 ready/done */
    CHECK(ft891_board_step_ms(b, 6u) == 0);
    CHECK(b->fc50.wait_active == 0u);
    CHECK(ft891_board_read_main_ram(b, 0xff2132u) == 3u);
    CHECK(ft891_board_read_main_ram(b, 0xff2134u) == 0xa1u);

    /* Sidetone / key-beep frequency decoding from MAIN RAM + IO_TSTR.CST3 + IO_TIER_3 */
    CHECK(ft891_board_sidetone_hz(b) == 0u);
    b->main_mcu.io[0x0ff4u] = 0x01u;
    b->main_mcu.ram[0xff2462u - FT891_RAM_BASE] = 0x14u; /* 5320 = 0x14c8 -> 880 Hz key beep */
    b->main_mcu.ram[0xff2463u - FT891_RAM_BASE] = 0xc8u;
    b->main_mcu.ram[0xff2471u - FT891_RAM_BASE] = 0x00u; /* attack/sustain */
    CHECK(ft891_board_sidetone_hz(b) == 0u); /* CST3 (TSTR bit 3) still 0 */
    b->main_mcu.io[0x0fbcu] |= 0x08u; /* CST3 = 1 */
    CHECK(ft891_board_sidetone_hz(b) == 880u);
    b->main_mcu.ram[0xff2462u - FT891_RAM_BASE] = 0x10u; /* 4232 = 0x1088 -> 700 Hz CW sidetone */
    b->main_mcu.ram[0xff2463u - FT891_RAM_BASE] = 0x88u;
    CHECK(ft891_board_sidetone_hz(b) == 700u);
    b->main_mcu.ram[0xff2471u - FT891_RAM_BASE] = 0x02u; /* decay/off */
    CHECK(ft891_board_sidetone_hz(b) == 0u);
    b->main_mcu.io[0x0fbcu] &= (uint8_t)~0x08u;
    b->main_mcu.io[0x0ff4u] = 0x00u;

    /* Synthetic HF RF spectrum scope on MAIN AN3 (ADDRD @ 0xffff96) when scope_sweep_state != 0 */
    CHECK(b->rf_scope_enabled == 1u);
    b->main_mcu.ram[0xff8a57u - FT891_RAM_BASE] = 0x01u; /* scope_sweep_state active */
    put_be32(b->main_mcu.ram, 0xff8a3cu - FT891_RAM_BASE, 14074000u); /* 20m FT8 peak */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x23u); /* ADST | AN3 */
    CHECK(b->main_mcu.io[0x0f96u] > 0x70u);
    put_be32(b->main_mcu.ram, 0xff8a3cu - FT891_RAM_BASE, 14115000u); /* quiet gap away from beacons */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x23u);
    CHECK(b->main_mcu.io[0x0f96u] < 0x30u);
    ft891_board_set_rf_scope(b, 0);
    CHECK(b->rf_scope_enabled == 0u);
    put_be32(b->main_mcu.ram, 0xff8a3cu - FT891_RAM_BASE, 14074000u);
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x23u);
    CHECK(b->main_mcu.io[0x0f96u] == b->adc_id_current);
    b->main_mcu.ram[0xff8a57u - FT891_RAM_BASE] = 0x00u;

    /* Detach FC-50 -> IO_PORTI bit 2 returns high (0xfd) */
    ft891_board_set_fc50(b, 0, 0u);
    CHECK(ft891_board_step_ms(b, 2u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2131u) == 0xfdu);

    /* Inhibit MAIN WDT kicks and verify H8SX_FAULT_WDT fires at timeout_ms = 5 */
    b->main_mcu.ram[0xff2133u - FT891_RAM_BASE] = 1u;
    CHECK(ft891_board_step_ms(b, 10u) != 0);
    CHECK(b->main_mcu.cpu.status == H8SX_FAULT_WDT);
    CHECK(b->main_mcu.wdt.overflow_count == 1u);
    CHECK(b->main_mcu.wdt.max_gap_ms >= 5u);

    free(b);
}

static void test_sci6_send_frame(struct ft891_board *b, uint8_t b0, uint8_t b1, uint8_t b2)
{
    uint8_t bytes[3];
    unsigned i;
    bytes[0] = b0;
    bytes[1] = b1;
    bytes[2] = b2;
    for (i = 0u; i < 3u; ++i) {
        b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xfff613u, bytes[i]); /* TDR_6 */
        b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xfff614u, 0x00u);    /* clear TDRE */
    }
}

static void test_virtual_atas_and_fc50_load(void)
{
    struct ft891_board *b = calloc(1u, sizeof(*b));
    uint8_t rom[0x0500];
    int32_t pos_40m;
    int32_t pos_20m;
    int32_t pos_6m;
    uint8_t swr_40m_off;
    uint8_t swr_20m_off;
    int32_t pos_before_stop;
    int32_t pos_after_coast;
    uint8_t rev_high;
    uint8_t rev_matched;
    CHECK(b != NULL);

    memset(rom, 0xff, sizeof(rom));
    put_be32(rom, 0x0000u, 0x00000400u);
    rom[0x0400u] = 0x40u; /* bra . (idle loop) */
    rom[0x0401u] = 0xfeu;

    ft891_board_init(b);
    ft891_board_load_main_flash(b, rom, sizeof(rom));
    ft891_board_load_panel_flash(b, rom, sizeof(rom));
    ft891_board_reset(b);

    /* 1. ATAS resonance curve is strictly monotonic from 40 m -> 20 m -> 6 m */
    pos_40m = ft891_atas_resonant_pos_um(7100000u);
    pos_20m = ft891_atas_resonant_pos_um(14200000u);
    pos_6m = ft891_atas_resonant_pos_um(50100000u);
    CHECK(pos_40m > pos_20m);
    CHECK(pos_20m > pos_6m);
    CHECK(ft891_atas_compute_swr10(pos_40m, 7100000u, 12u) == 12u);
    CHECK(ft891_atas_compute_swr10(pos_20m, 14200000u, 15u) == 15u);

    /* Sharp 40 m valley vs. broad 20 m valley at identical 1.5 mm offset */
    swr_40m_off = ft891_atas_compute_swr10(pos_40m + 1500, 7100000u, 12u);
    swr_20m_off = ft891_atas_compute_swr10(pos_20m + 1500, 14200000u, 12u);
    CHECK(swr_40m_off > 50u);
    CHECK(swr_20m_off < 20u);

    /* 2. ATAS motor drive gated on bias-T flag (0xff2054 bit 0), DAC ch10 (0xff245f) */
    ft891_board_set_atas(b, 1, pos_40m - 5000, 12u, 45u, 0);
    put_be32(b->main_mcu.ram, 0xff23a6u - FT891_RAM_BASE, 7100000u); /* synth_tx_effective_hz */
    b->main_mcu.ram[0xff245fu - FT891_RAM_BASE] = 0xffu; /* early boot 0xff cache fill with bit 0 = 0 */
    b->main_mcu.ram[0xff2054u - FT891_RAM_BASE] = 0x00u;
    CHECK(ft891_board_step_ms(b, 20u) == 0);
    CHECK(b->atas.pos_um == pos_40m - 5000);
    CHECK(b->atas.motor_dir == FT891_ATAS_MOTOR_STOP);
    CHECK(b->atas.move_ms == 0u);

    /* Enable bias-T + UP (0xff): whip extends and accelerates */
    b->main_mcu.ram[0xff2054u - FT891_RAM_BASE] = 0x01u;
    CHECK(ft891_board_step_ms(b, 100u) == 0);
    CHECK(b->atas.motor_dir == FT891_ATAS_MOTOR_UP);
    CHECK(b->atas.pos_um > pos_40m - 5000);
    CHECK(b->atas.move_ms == 100u);

    /* Write 0x60 idle stop voltage: motor brakes with 45 ms coast inertia */
    pos_before_stop = b->atas.pos_um;
    b->main_mcu.ram[0xff245fu - FT891_RAM_BASE] = 0x60u;
    CHECK(ft891_board_step_ms(b, 60u) == 0);
    pos_after_coast = b->atas.pos_um;
    CHECK(b->atas.motor_dir == FT891_ATAS_MOTOR_STOP);
    CHECK(pos_after_coast > pos_before_stop); /* coasted past brake command */
    CHECK(ft891_board_step_ms(b, 20u) == 0);
    CHECK(b->atas.pos_um == pos_after_coast); /* now fully stopped */

    /* DOWN (0x51): whip retracts */
    b->main_mcu.ram[0xff245fu - FT891_RAM_BASE] = 0x51u;
    CHECK(ft891_board_step_ms(b, 100u) == 0);
    CHECK(b->atas.motor_dir == FT891_ATAS_MOTOR_DOWN);
    CHECK(b->atas.pos_um < pos_after_coast);
    b->main_mcu.ram[0xff245fu - FT891_RAM_BASE] = 0x00u;
    b->main_mcu.ram[0xff2054u - FT891_RAM_BASE] = 0x00u;
    CHECK(ft891_board_step_ms(b, 60u) == 0);

    /* 3. IO_PORTA (0xffff49) bit 7 overcurrent fault flag */
    CHECK((b->main_mcu.cpu.bus.read8(b->main_mcu.cpu.bus.ctx, 0xffff49u) & 0x80u) == 0u);
    ft891_board_set_atas(b, 1, -1, 12u, 45u, 1);
    CHECK((b->main_mcu.cpu.bus.read8(b->main_mcu.cpu.bus.ctx, 0xffff49u) & 0x80u) == 0x80u);
    ft891_board_set_atas(b, 1, pos_40m, 12u, 45u, 0);
    CHECK((b->main_mcu.cpu.bus.read8(b->main_mcu.cpu.bus.ctx, 0xffff49u) & 0x80u) == 0u);

    /* 4. TX ADC dynamic SWR feedback from ATAS (inverts rev_pwr_cal scale) */
    b->main_mcu.ram[0xff23afu - FT891_RAM_BASE] = 0u;    /* synth_tx_pwr_band_group = 0 */
    b->main_mcu.ram[0xff8c77u - FT891_RAM_BASE] = 0x80u; /* unity calibration scale (128/128) */
    b->main_mcu.ram[0xff2011u - FT891_RAM_BASE] = 0x80u; /* wait_display_flags TX active */
    b->adc_fwd_power = 0x80u;
    /* At exact resonance (1.2:1): rev ~ 128*(2/22) ~= 12 on AN1 (ADDRB @ 0xffff92) */
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x21u); /* ADST | AN1 */
    rev_matched = b->main_mcu.io[0x0f92u]; /* ADDRB high byte */
    CHECK(rev_matched >= 10u && rev_matched <= 14u);
    /* Far off resonance (9.9:1): rev ~ 128*(89/109) ~= 105 */
    ft891_board_set_atas(b, 1, pos_20m, 12u, 45u, 0);
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x21u);
    rev_high = b->main_mcu.io[0x0f92u];
    CHECK(rev_high > 95u);
    b->adc_fwd_power = 7;
    h8sx_write8(&b->main_mcu.cpu, 0xffffa0, 0x21);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff94) == 7);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff92) < 7);
    b->adc_fwd_power = 128;

    /* Non-unity reflected-power calibration inversion across all 3 band-group branches:
     * meter_update_rev_power computes tx_rev_power_cal = (scale * raw) / 128. */
    ft891_board_set_atas(b, 1, pos_40m, 20u, 45u, 0); /* 2.0:1 -> target r_cal = 128*(1/3) = 43 */
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    b->main_mcu.ram[0xff8c77u - FT891_RAM_BASE] = 0x60u; /* grp == 0 scale = 96/128 */
    b->main_mcu.ram[0xff8c7bu - FT891_RAM_BASE] = 0xa0u; /* grp 1..3 scale = 160/128 */
    b->main_mcu.ram[0xff8c7fu - FT891_RAM_BASE] = 0xffu; /* grp > 3  scale = 255/128 (erased/high) */
    b->main_mcu.ram[0xff23afu - FT891_RAM_BASE] = 0u;
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x21u);
    CHECK((((uint32_t)b->main_mcu.io[0x0f92u] * 0x60u) / 128u) >= 41u
          && (((uint32_t)b->main_mcu.io[0x0f92u] * 0x60u) / 128u) <= 44u);
    b->main_mcu.ram[0xff23afu - FT891_RAM_BASE] = 2u;
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x21u);
    CHECK((((uint32_t)b->main_mcu.io[0x0f92u] * 0xa0u) / 128u) >= 41u
          && (((uint32_t)b->main_mcu.io[0x0f92u] * 0xa0u) / 128u) <= 44u);
    b->main_mcu.ram[0xff23afu - FT891_RAM_BASE] = 4u;
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x21u);
    CHECK((((uint32_t)b->main_mcu.io[0x0f92u] * 0xffu) / 128u) >= 41u
          && (((uint32_t)b->main_mcu.io[0x0f92u] * 0xffu) / 128u) <= 44u);
    b->main_mcu.ram[0xff23afu - FT891_RAM_BASE] = 0u;
    b->main_mcu.ram[0xff8c77u - FT891_RAM_BASE] = 0x80u;

    /* Detach ATAS and test enhanced FC-50 relay tune, SWR interpolation, and memory */
    ft891_board_set_atas(b, 0, -1, 12u, 45u, 0);
    ft891_board_set_fc50(b, 1, 20u);
    ft891_board_set_fc50_load(b, 32u, 11u, 100u);

    /* Enable MAIN SCI6 (0xfff610) TE|RE and send 0xF1 bypass -> exposes raw 3.2:1 SWR */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xfff612u, 0x30u); /* SCR_6 TE|RE */
    test_sci6_send_frame(b, 0xf1u, 0x00u, 0x00u);
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    CHECK(b->fc50.bypassed == 1u);
    CHECK(b->fc50.swr10 == 32u);
    CHECK(b->fc50.matched == 0u);
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x21u);
    rev_high = b->main_mcu.io[0x0f92u]; /* 128*(22/42) ~= 67 */
    CHECK(rev_high >= 64u && rev_high <= 70u);

    /* Send 0xF2 full relay tune for freq key 0x0707 -> interpolates SWR and stores memory */
    test_sci6_send_frame(b, 0xf2u, 0x07u, 0x07u);
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    CHECK(b->fc50.wait_active == 1u);
    CHECK(b->fc50.tuning == 1u);
    CHECK(ft891_board_step_ms(b, 50u) == 0);
    CHECK(b->fc50.swr10 < 32u && b->fc50.swr10 > 11u);
    CHECK(ft891_board_step_ms(b, 60u) == 0);
    CHECK(b->fc50.wait_active == 0u);
    CHECK(b->fc50.tuning == 0u);
    CHECK(b->fc50.matched == 1u);
    CHECK(b->fc50.swr10 == 11u);
    CHECK(b->fc50.mem_count == 1u);
    CHECK(b->fc50.tune_count == 1u);
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x21u);
    rev_matched = b->main_mcu.io[0x0f92u]; /* 128*(1/21) ~= 6 */
    CHECK(rev_matched >= 4u && rev_matched <= 8u);

    /* 0xF0 to untuned freq 0x1407 -> unmatched; 0xF0 back to 0x0707 -> recalled as matched */
    test_sci6_send_frame(b, 0xf0u, 0x14u, 0x07u);
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    CHECK(b->fc50.matched == 0u);
    CHECK(b->fc50.swr10 == 32u);
    CHECK(ft891_board_step_ms(b, 25u) == 0);
    test_sci6_send_frame(b, 0xf0u, 0x07u, 0x07u);
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    CHECK(b->fc50.matched == 1u);
    CHECK(b->fc50.swr10 == 11u);

    /* Setting antenna_swr10 = 0 restores manual adc_rev_power passthrough */
    ft891_board_set_fc50_load(b, 0u, 11u, 100u);
    b->adc_rev_power = 0x3au;
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffffa0u, 0x21u);
    CHECK(b->main_mcu.io[0x0f92u] == 0x3au);

    free(b);
}

static void write_pair(struct ft891_fram *f, uint16_t addr, uint8_t wp)
{
    ft891_fram_update_pins(f, 0, 1, 0, wp);
    spi_tx(f, wp, 2);
    spi_tx(f, wp, (uint8_t)(addr >> 8));
    spi_tx(f, wp, (uint8_t)addr);
    spi_tx(f, wp, 1);
    spi_tx(f, wp, 2);
    ft891_fram_update_pins(f, 1, 1, 0, wp);
}

static void test_protection(void)
{
    struct ft891_fram f;
    ft891_fram_init(&f);
    ft891_fram_update_pins(&f, 0, 1, 0, 0);
    spi_tx(&f, 0, 6);
    spi_tx(&f, 0, 1);
    spi_tx(&f, 0, 2); /* /WP low: cannot unlock */
    ft891_fram_update_pins(&f, 1, 1, 0, 0);
    CHECK(f.status_reg == 14);
    write_pair(&f, 0, 1);
    CHECK(!f.write_count && f.status_reg == 12);
    for (unsigned bp = 1; bp <= 2; bp++) {
        unsigned boundary = bp == 1 ? 0x6000 : 0x4000;
        f.status_reg = (uint8_t)(2 | (bp << 2));
        write_pair(&f, boundary - 1, 1);
        CHECK(f.data[boundary - 1] == 1 && f.data[boundary] == 0xff);
        write_pair(&f, 0, 1); /* no WREN */
        CHECK(f.data[0] == 0xff);
    }
    f.status_reg = 2;
    write_pair(&f, 0, 0);
    CHECK(f.data[0] == 0xff && f.status_reg == 0);
}

static void test_memory_and_watchdog(void)
{
    struct ft891_board *b = calloc(1, sizeof(*b));
    CHECK(b);
    ft891_board_init(b);
    for (unsigned i = 0; i < 2; i++) {
        struct ft891_mcu *m = i ? &b->panel_mcu : &b->main_mcu;
        put_be32(m->flash, 0, 0x100);
        m->flash[0x100] = 1;
        m->flash[0x101] = 0x80; /* sleep */
    }
    ft891_board_reset(b);
    for (unsigned i = 0; i < 2; i++) {
        struct ft891_mcu *m = i ? &b->panel_mcu : &b->main_mcu;
        h8sx_write8(&m->cpu, 0xff0000, 1);
        h8sx_write8(&m->cpu, 0xff1fff, 1);
        h8sx_write8(&m->cpu, 0x100, 0);
        h8sx_write8(&m->cpu, 0xff2000, 2);
        h8sx_write8(&m->cpu, 0xffbfff, 3);
        CHECK(m->invalid_writes == 3 && m->flash[0x100] == 1);
        CHECK(m->ram[0] == 2 && m->ram[40959] == 3);
    }
    struct h8sx_cpu *cpu = &b->main_mcu.cpu;
    h8sx_write16(cpu, 0xffffa4, 0xa526);
    CHECK(ft891_board_step_ms(b, 379) == 0);
    CHECK(h8sx_read8(cpu, 0xffffa5) == 255);
    CHECK(ft891_board_step_ms(b, 1) != 0 && cpu->status == H8SX_FAULT_WDT);
    ft891_board_reset(b);
    h8sx_write16(cpu, 0xffffa4, 0xa527);
    h8sx_write16(cpu, 0xffffa4, 0x5aff);
    CHECK(ft891_board_step_ms(b, 5) == 0);
    CHECK(ft891_board_step_ms(b, 1) != 0 && cpu->status == H8SX_FAULT_WDT);

    /* Both 0.74 ms and 23 us watchdogs can be serviced within one slice. */
    static const uint8_t reload[] = {0x79, 0, 0x5a, 0, 0x6b, 0xa0, 0, 0xff, 0xff, 0xa4, 0x40, 0xf8};
    memcpy(b->main_mcu.flash + 0x100, reload, sizeof(reload));
    for (unsigned cks = 0; cks < 2; ++cks) {
        ft891_board_reset(b);
        h8sx_write16(cpu, 0xffffa4, 0xa520 | cks);
        CHECK(ft891_board_step_ms(b, 2) == 0 && b->main_mcu.wdt.kick_count > 1000);
    }

    /* A late reload faults inside the store. The following sleep must not
     * overwrite that status, even when the entire ms runs in a single slice. */
    memset(b->main_mcu.flash + 0x100, 0, 16400);
    uint8_t *late = b->main_mcu.flash + 0x100 + 16400;
    memcpy(late, reload, 10);
    late[10] = 1;
    late[11] = 0x80;
    ft891_board_reset(b);
    b->slices_per_ms = 1;
    b->main_insns_per_slice = 16 * FT891_SLICE_INSNS;
    h8sx_write16(cpu, 0xffffa4, 0xa521);
    CHECK(ft891_board_step_ms(b, 1) != 0 && cpu->status == H8SX_FAULT_WDT);
    CHECK(!cpu->sleeping && b->main_mcu.wdt.overflow_count == 1);
    free(b);
}

static void test_sci5_tx_burst_cannot_starve_sci4_rx(void)
{
    struct ft891_board *b = calloc(1, sizeof(*b));
    uint8_t main_rom[0x1000];
    uint8_t panel_rom[0x0200];
    CHECK(b);
    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));

    put_be32(main_rom, 0u * 4u, 0x0400u);   /* Reset */
    put_be32(main_rom, 221u * 4u, 0x0500u); /* TXI5 */
    put_be32(main_rom, 161u * 4u, 0x0540u); /* RXI4 */
    put_be32(panel_rom, 0u * 4u, 0x0100u);
    panel_rom[0x0100u] = 0x01u;
    panel_rom[0x0101u] = 0x80u; /* sleep */

    {
        static const uint8_t mcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,             /* mov.l #0x00ffbf00, er7 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32, /* INTCR = INTM=2 */
            0x01, 0x7d, 0x48, 0x03, 0x00, 0xff, 0xfd, 0x61, /* IPR_SCI5 = 3 */
            0x01, 0x7d, 0x48, 0x30, 0x00, 0xff, 0xfd, 0x57, /* IPR_SCI4 = 3 */
            0x01, 0x7d, 0x48, 0xa0, 0x00, 0xff, 0xf6, 0x02, /* SCR_5 = TIE|TE */
            0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfe, 0x92, /* SCR_4 = RIE|RE */
            0x01, 0x41, 0x07, 0x00,                         /* ldc #0, exr */
            /* loop at 0x0432 */
            0x01, 0x80,                                     /* sleep */
            0x5a, 0x00, 0x04, 0x32                          /* jmp @0x0432 */
        };
        /* TXI5 ISR > IRQ_UNMASK_RETRY_STEPS (8) instructions, continuously
         * refilling TDR5 like a 184-byte PANEL operating-payload burst. */
        static const uint8_t txi5[] = {
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00,                         /* 10 x nop */
            0x01, 0x7d, 0x48, 0x55, 0x00, 0xff, 0xf6, 0x03, /* TDR_5 = 0x55 */
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xf6, 0x04, /* SSR_5 = 0 (clear TDRE) */
            0x56, 0x70                                      /* rte */
        };
        static const uint8_t rxi4[] = {
            0x6a, 0x28, 0x00, 0xff, 0xfe, 0x95,             /* mov.b @RDR_4:32, r0l */
            0x01, 0x7d, 0x48, 0x00, 0x00, 0xff, 0xfe, 0x94, /* SSR_4 = 0 (clear RDRF) */
            0x6a, 0x28, 0x00, 0xff, 0x20, 0x00,             /* mov.b @0xff2000:32, r0l */
            0x0a, 0x08,                                     /* inc.b r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x20, 0x00,             /* mov.b r0l, @0xff2000:32 */
            0x56, 0x70                                      /* rte */
        };
        memcpy(main_rom + 0x0400u, mcode, sizeof(mcode));
        memcpy(main_rom + 0x0500u, txi5, sizeof(txi5));
        memcpy(main_rom + 0x0540u, rxi4, sizeof(rxi4));
    }

    ft891_board_init(b);
    ft891_board_load_main_flash(b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(b);

    CHECK(ft891_board_cat_write(b, (const uint8_t *)"AC;", 3u) == 3u);
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2000u) == 3u);
    CHECK(b->main_sci5.tx_total >= 10u);

    /* Rotation also holds when slices_per_ms == 1. */
    b->slices_per_ms = 1u;
    b->main_insns_per_slice = 16u * FT891_SLICE_INSNS;
    CHECK(ft891_board_cat_write(b, (const uint8_t *)"ID;", 3u) == 3u);
    CHECK(ft891_board_step_ms(b, 12u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2000u) == 6u);

    free(b);
}

static void test_sci2_send_frame(struct ft891_board *b, uint8_t b0, uint8_t b1, uint8_t b2)
{
    uint8_t bytes[3];
    unsigned i;
    bytes[0] = b0;
    bytes[1] = b1;
    bytes[2] = b2;
    for (i = 0u; i < 3u; ++i) {
        b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff63u, bytes[i]); /* TDR_2 */
        b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff64u, 0x00u);    /* clear TDRE */
    }
}

static void test_dsp_mock_dvs_playback(void)
{
    struct ft891_dsp_mock d;
    uint8_t b0 = 0u, b1 = 0u;
    unsigned ch;
    unsigned i;

    /* 1. Default always-on mode: CH1 & CH2 start populated, CH3..CH5 empty. */
    ft891_dsp_init(&d);
    CHECK(d.dvs_enabled == 1u);
    CHECK(d.dvs_duration_ms[0] == FT891_DSP_DVS_DEFAULT_CH0_MS);
    CHECK(d.dvs_duration_ms[1] == FT891_DSP_DVS_DEFAULT_CH1_MS);
    CHECK(d.dvs_empty_mask == 0x1cu);
    dsp_write(&d, 0x47u, 0x2064u); /* play ch 0 (default populated) */
    CHECK(d.dvs_active == 1u && d.dvs_mode == FT891_DSP_DVS_MODE_PLAYING);
    CHECK(d.dvs_active_ch == 0u && d.dvs_remaining_ms == FT891_DSP_DVS_DEFAULT_CH0_MS);
    dsp_write(&d, 0x47u, 0x0000u); /* stop */
    CHECK(d.dvs_active == 0u && d.dvs_mode == FT891_DSP_DVS_MODE_IDLE);
    dsp_write(&d, 0x47u, 0x2264u); /* play ch 2 (default empty -> [0xC7, 0x42]) */
    CHECK(d.dvs_active == 1u && d.dvs_mode == FT891_DSP_DVS_MODE_ERROR);
    for (i = 0u; i < FT891_DSP_DVS_DEFAULT_ERROR_DELAY_MS; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x42u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 0);

    /* 2. Opt-in playback: 0x47 play -> delayed [0xC7, ch | 0x20] for all ch 0..4. */
    ft891_dsp_set_dvs_playback(&d, 50u, 0u);
    CHECK(d.dvs_enabled == 1u);
    for (ch = 0u; ch < FT891_DSP_DVS_CHANNELS; ++ch) {
        dsp_write(&d, 0x47u, (uint16_t)(((0x20u | ch) << 8) | 0x64u));
        CHECK(d.dvs_active == 1u && d.dvs_active_ch == ch && d.dvs_remaining_ms == 50u);
        for (i = 0u; i < 49u; ++i) {
            ft891_dsp_tick_ms(&d);
            CHECK(ft891_dsp_try_emit_async(&d) == 0);
        }
        ft891_dsp_tick_ms(&d);
        CHECK(d.dvs_active == 0u && d.dvs_pending_valid == 1u);
        CHECK(ft891_dsp_try_emit_async(&d) == 1);
        CHECK(d.dvs_pending_valid == 0u);
        CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
        CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == (uint8_t)(ch | 0x20u));
        CHECK(ft891_dsp_pop_tx(&d, &b0) == 0);
    }

    /* 3. Empty/error slot mask: ch 2 emits [0xC7, 0x42] after error delay; ch 1 plays normally. */
    ft891_dsp_set_dvs_playback(&d, 40u, (uint8_t)(1u << 2));
    dsp_write(&d, 0x47u, 0x2264u);
    for (i = 0u; i < FT891_DSP_DVS_DEFAULT_ERROR_DELAY_MS - 1u; ++i) {
        ft891_dsp_tick_ms(&d);
        CHECK(ft891_dsp_try_emit_async(&d) == 0);
    }
    ft891_dsp_tick_ms(&d);
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x42u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 0);

    dsp_write(&d, 0x47u, 0x2164u);
    for (i = 0u; i < 40u; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x21u);

    /* 4. Per-channel duration override. */
    ft891_dsp_set_dvs_channel(&d, 3u, 15u, 0);
    dsp_write(&d, 0x47u, 0x2364u);
    for (i = 0u; i < 14u; ++i) {
        ft891_dsp_tick_ms(&d);
        CHECK(ft891_dsp_try_emit_async(&d) == 0);
    }
    ft891_dsp_tick_ms(&d);
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x23u);

    /* 5. 0x47 stop (both 0x0000 and ch<<8) cancels active countdown AND pending EOF. */
    dsp_write(&d, 0x47u, 0x2064u);
    for (i = 0u; i < 10u; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(d.dvs_active == 1u);
    dsp_write(&d, 0x47u, 0x0000u); /* stop 0x0000 */
    CHECK(d.dvs_active == 0u && d.dvs_pending_valid == 0u);
    for (i = 0u; i < 60u; ++i) {
        ft891_dsp_tick_ms(&d);
        CHECK(ft891_dsp_try_emit_async(&d) == 0);
    }

    dsp_write(&d, 0x47u, 0x2164u);
    for (i = 0u; i < 40u; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(d.dvs_pending_valid == 1u);
    dsp_write(&d, 0x47u, 0x0100u); /* stop ch<<8 before idle emit */
    CHECK(d.dvs_pending_valid == 0u);
    CHECK(ft891_dsp_try_emit_async(&d) == 0);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 0);

    /* 6. SCI2 non-collision: defer [0xC7, status] while tx_q or partial rx_buf is active. */
    dsp_write(&d, 0x47u, 0x2064u);
    for (i = 0u; i < 40u; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(d.dvs_pending_valid == 1u);
    /* Queue a 1-byte poll reply first: async 0xC7 must wait until tx_q is empty. */
    ft891_dsp_rx_byte(&d, 0xa1u);
    CHECK(d.tx_count == 2u);
    CHECK(ft891_dsp_try_emit_async(&d) == 0);
    CHECK(d.dvs_pending_valid == 1u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == d.state.smeter_raw);
    CHECK(ft891_dsp_try_emit_async(&d) == 0); /* still 1 poll reply byte queued */
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x00u);

    /* Partial 3-byte command in flight: async 0xC7 must wait until command + ACK finish. */
    ft891_dsp_rx_byte(&d, 0x10u);
    CHECK(ft891_dsp_try_emit_async(&d) == 0);
    ft891_dsp_rx_byte(&d, 0x01u);
    CHECK(ft891_dsp_try_emit_async(&d) == 0);
    ft891_dsp_rx_byte(&d, 0x00u);
    CHECK(d.tx_count == 1u);
    CHECK(ft891_dsp_try_emit_async(&d) == 0);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0x06u);

    /* Now completely idle: [0xC7, 0x20] emits cleanly. */
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x20u);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 0);

    /* 7. Reset runtime preserves DVS config while clearing active countdown. */
    dsp_write(&d, 0x47u, 0x2064u);
    CHECK(d.dvs_active == 1u);
    ft891_dsp_reset_runtime(&d);
    CHECK(d.dvs_enabled == 1u && d.dvs_duration_ms[0] == 40u && d.dvs_empty_mask == (1u << 2));
    CHECK(d.dvs_active == 0u && d.dvs_pending_valid == 0u);

    /* 8. Erase (0x30|ch, 0x3f00), record (0x10|ch) + stop + 20 s cap + non-erased error. */
    /* Record onto populated ch 0 without erasing first -> error [0xC7, 0x40]. */
    dsp_write(&d, 0x47u, 0x1000u);
    CHECK(d.dvs_active == 1u && d.dvs_mode == FT891_DSP_DVS_MODE_ERROR);
    for (i = 0u; i < FT891_DSP_DVS_DEFAULT_ERROR_DELAY_MS; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x40u);

    /* Erase ch 0 (0x3000) -> marks empty and emits [0xC7, 0x30] after erase delay. */
    dsp_write(&d, 0x47u, 0x3000u);
    CHECK(d.dvs_active == 1u && d.dvs_mode == FT891_DSP_DVS_MODE_ERASING);
    CHECK((d.dvs_empty_mask & 0x01u) != 0u && d.dvs_duration_ms[0] == 0u);
    for (i = 0u; i < FT891_DSP_DVS_DEFAULT_ERASE_DELAY_MS - 1u; ++i) {
        ft891_dsp_tick_ms(&d);
        CHECK(ft891_dsp_try_emit_async(&d) == 0);
    }
    ft891_dsp_tick_ms(&d);
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x30u);

    /* Record ch 0 for 75 ms, stop with 0x0000 -> saves 75 ms, clears empty, emits [0xC7, 0x10]. */
    dsp_write(&d, 0x47u, 0x1000u);
    CHECK(d.dvs_active == 1u && d.dvs_mode == FT891_DSP_DVS_MODE_RECORDING);
    for (i = 0u; i < 75u; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    dsp_write(&d, 0x47u, 0x0000u);
    CHECK(d.dvs_active == 0u && d.dvs_mode == FT891_DSP_DVS_MODE_IDLE);
    CHECK(d.dvs_duration_ms[0] == 75u && (d.dvs_empty_mask & 0x01u) == 0u);
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x10u);

    /* Subsequent playback of ch 0 runs for the recorded 75 ms. */
    dsp_write(&d, 0x47u, 0x2064u);
    CHECK(d.dvs_active == 1u && d.dvs_mode == FT891_DSP_DVS_MODE_PLAYING && d.dvs_remaining_ms == 75u);
    for (i = 0u; i < 75u; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x20u);

    /* Erase-all (0x3f00) marks all 5 slots empty and emits [0xC7, 0x3f]. */
    dsp_write(&d, 0x47u, 0x3f00u);
    CHECK(d.dvs_empty_mask == 0x1fu);
    for (i = 0u; i < FT891_DSP_DVS_DEFAULT_ERASE_DELAY_MS; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x3fu);

    /* Recording up to the 20 s cap auto-commits 20000 ms and emits [0xC7, 0x14]. */
    dsp_write(&d, 0x47u, 0x1400u);
    CHECK(d.dvs_active == 1u && d.dvs_mode == FT891_DSP_DVS_MODE_RECORDING);
    for (i = 0u; i < FT891_DSP_DVS_MAX_RECORD_MS; ++i) {
        ft891_dsp_tick_ms(&d);
    }
    CHECK(d.dvs_active == 0u && d.dvs_duration_ms[4] == FT891_DSP_DVS_MAX_RECORD_MS);
    CHECK((d.dvs_empty_mask & (1u << 4)) == 0u);
    CHECK(ft891_dsp_try_emit_async(&d) == 1);
    CHECK(ft891_dsp_pop_tx(&d, &b0) == 1 && b0 == 0xc7u);
    CHECK(ft891_dsp_pop_tx(&d, &b1) == 1 && b1 == 0x14u);

    /* Setting duration_ms=0 marks all channels empty (always-on DVS). */
    ft891_dsp_set_dvs_playback(&d, 0u, 0u);
    CHECK(d.dvs_enabled == 1u && d.dvs_empty_mask == 0x1fu);

    /* 9. Board-level SCI2 gating + snapshot/restore round-trip. */
    {
        struct ft891_board *b = (struct ft891_board *)calloc(1u, sizeof(*b));
        uint8_t rom[0x0500];
        uint8_t *snap;
        size_t snap_sz = sizeof(*b);
        CHECK(b != NULL);
        snap = (uint8_t *)malloc(snap_sz);
        CHECK(snap != NULL);

        memset(rom, 0xff, sizeof(rom));
        put_be32(rom, 0x0000u, 0x00000400u);
        rom[0x0400u] = 0x01u; /* sleep */
        rom[0x0401u] = 0x80u;

        ft891_board_init(b);
        ft891_board_load_main_flash(b, rom, sizeof(rom));
        ft891_board_load_panel_flash(b, rom, sizeof(rom));
        ft891_board_set_dvs_playback(b, 20u, 0u);
        ft891_board_reset(b);
        CHECK(b->dsp_mock.dvs_enabled == 1u && b->dsp_mock.dvs_duration_ms[0] == 20u);

        /* Enable SCI2 TE|RE and send 0x47 play ch 1. */
        b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff62u, 0x30u); /* SCR_2 */
        test_sci2_send_frame(b, 0x47u, 0x64u, 0x21u);
        CHECK(ft891_board_step_ms(b, 5u) == 0);
        /* Drain the 0x06 ACK from RDR2 and clear RDRF. */
        CHECK((b->main_sci2.ssr & 0x40u) != 0u && b->main_sci2.rdr == 0x06u);
        b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff64u, 0x80u); /* clear RDRF */
        CHECK(b->dsp_mock.dvs_active == 1u && b->dsp_mock.dvs_remaining_ms == 15u);

        /* Snapshot mid-playback (15 ms remaining). */
        memcpy(snap, b, snap_sz);

        /* Simulate MAIN expecting a poll reply (0xff2d43 = 1): [0xC7, 0x21] must wait! */
        b->main_mcu.ram[0xff2d43u - FT891_RAM_BASE] = 1u;
        CHECK(ft891_board_step_ms(b, 20u) == 0);
        CHECK(b->dsp_mock.dvs_pending_valid == 1u);
        CHECK((b->main_sci2.ssr & 0x40u) == 0u); /* nothing delivered while poll expected */

        /* Clear expect_mode -> next ms delivers [0xC7, 0x21]. */
        b->main_mcu.ram[0xff2d43u - FT891_RAM_BASE] = 0u;
        CHECK(ft891_board_step_ms(b, 1u) == 0);
        CHECK(b->dsp_mock.dvs_pending_valid == 0u);
        CHECK((b->main_sci2.ssr & 0x40u) != 0u && b->main_sci2.rdr == 0xc7u);
        CHECK(b->main_sci2.rx_count == 1u && b->main_sci2.rx_fifo[b->main_sci2.rx_head] == 0x21u);

        /* Restore mid-playback snapshot and verify remaining 15 ms delivers [0xC7, 0x21]. */
        memcpy(b, snap, snap_sz);
        ft891_board_rewire_bus(b);
        CHECK(b->dsp_mock.dvs_active == 1u && b->dsp_mock.dvs_remaining_ms == 15u);
        CHECK(ft891_board_step_ms(b, 14u) == 0);
        CHECK((b->main_sci2.ssr & 0x40u) == 0u);
        CHECK(ft891_board_step_ms(b, 2u) == 0);
        CHECK((b->main_sci2.ssr & 0x40u) != 0u && b->main_sci2.rdr == 0xc7u);
        CHECK(b->main_sci2.rx_count == 1u && b->main_sci2.rx_fifo[b->main_sci2.rx_head] == 0x21u);

        free(snap);
        free(b);
    }
}

static void test_fast_bus_equivalence(void)
{
    static struct ft891_board fast_b;
    static struct ft891_board slow_b;
    static struct ft891_board restored_b;
    static uint8_t main_rom[FT891_FLASH_SIZE];
    static uint8_t panel_rom[FT891_FLASH_SIZE];

    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));

    /* Vector 0: reset PC = 0x000100; put sentinel bytes at flash end (0x5ffff). */
    main_rom[0] = 0x00; main_rom[1] = 0x00; main_rom[2] = 0x01; main_rom[3] = 0x00;
    panel_rom[0] = 0x00; panel_rom[1] = 0x00; panel_rom[2] = 0x01; panel_rom[3] = 0x00;
    main_rom[FT891_FLASH_SIZE - 2u] = 0xde;
    main_rom[FT891_FLASH_SIZE - 1u] = 0xad;
    panel_rom[FT891_FLASH_SIZE - 2u] = 0xbe;
    panel_rom[FT891_FLASH_SIZE - 1u] = 0xef;

    /* Shared small H8SX program: init SP, exercise flash reads, 8/16/32-bit RAM
     * reads/writes, LCD boundary-straddling writes, and rejected flash writes. */
    static const uint8_t prog[] = {
        /* 0x100: MOV.L #0x00ffbf00, ER7 */
        0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,
        /* 0x106: MOV.L #0x00ff24f5, ER0 (1 byte before LCD FB start 0xff24f6) */
        0x7a, 0x00, 0x00, 0xff, 0x24, 0xf5,
        /* 0x10c: MOV.W #0x1234, R1 */
        0x79, 0x01, 0x12, 0x34,
        /* 0x110: MOV.W R1, @ER0 (straddles 0xff24f5..0xff24f6 -> 1 LCD byte write) */
        0x69, 0x81,
        /* 0x112: MOV.L #0x00ff28b5, ER0 (last byte of LCD FB + 1 byte past) */
        0x7a, 0x00, 0x00, 0xff, 0x28, 0xb5,
        /* 0x118: MOV.W #0x5678, R2 */
        0x79, 0x02, 0x56, 0x78,
        /* 0x11c: MOV.W R2, @ER0 (straddles 0xff28b5..0xff28b6 -> 1 LCD byte write) */
        0x69, 0x82,
        /* 0x11e: MOV.L #0x00ff3000, ER0 (normal RAM) */
        0x7a, 0x00, 0x00, 0xff, 0x30, 0x00,
        /* 0x124: MOV.L #0x11223344, ER3 */
        0x7a, 0x03, 0x11, 0x22, 0x33, 0x44,
        /* 0x12a: MOV.L ER3, @ER0 */
        0x01, 0x00, 0x69, 0x83,
        /* 0x12e: MOV.L @ER0, ER4 */
        0x01, 0x00, 0x69, 0x04,
        /* 0x132: MOV.L #0x00000100, ER5 (flash address -> rejected write) */
        0x7a, 0x05, 0x00, 0x00, 0x01, 0x00,
        /* 0x138: MOV.W R1, @ER5 (2 rejected byte writes) */
        0x69, 0xd1,
        /* 0x13a: MOV.L #0x0005ffff, ER6 (straddles end of flash) */
        0x7a, 0x06, 0x00, 0x05, 0xff, 0xff,
        /* 0x140: MOV.W @ER6, R5 (high byte = flash[0x5ffff], low byte = 0xff) */
        0x69, 0x65,
        /* 0x142: BRA . (tight loop) */
        0x40, 0xfe,
    };
    memcpy(main_rom + 0x100u, prog, sizeof(prog));
    memcpy(panel_rom + 0x100u, prog, sizeof(prog));

    ft891_board_init(&fast_b);
    ft891_board_load_main_flash(&fast_b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(&fast_b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(&fast_b);

    ft891_board_init(&slow_b);
    ft891_board_load_main_flash(&slow_b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(&slow_b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(&slow_b);
    /* Disable fast pointers on slow_b to exercise pure callback fallback. */
    slow_b.main_mcu.cpu.bus.fast_flash = NULL;
    slow_b.main_mcu.cpu.bus.fast_flash_size = 0u;
    slow_b.main_mcu.cpu.bus.fast_ram = NULL;
    slow_b.main_mcu.cpu.bus.fast_ram_size = 0u;
    slow_b.panel_mcu.cpu.bus.fast_flash = NULL;
    slow_b.panel_mcu.cpu.bus.fast_flash_size = 0u;
    slow_b.panel_mcu.cpu.bus.fast_ram = NULL;
    slow_b.panel_mcu.cpu.bus.fast_ram_size = 0u;

    CHECK(ft891_board_step_ms(&fast_b, 2u) == 0);
    CHECK(ft891_board_step_ms(&slow_b, 2u) == 0);

    /* Both boards must match bit-for-bit on registers, RAM, counters, and LCD writes. */
    CHECK(fast_b.lcd_write_count == 2u);
    CHECK(fast_b.lcd_write_count == slow_b.lcd_write_count);
    CHECK(fast_b.main_mcu.invalid_writes == 2u);
    CHECK(fast_b.panel_mcu.invalid_writes == 2u);
    CHECK(fast_b.main_mcu.invalid_writes == slow_b.main_mcu.invalid_writes);
    CHECK(fast_b.panel_mcu.invalid_writes == slow_b.panel_mcu.invalid_writes);
    CHECK(fast_b.main_mcu.cpu.er[4] == 0x11223344u);
    CHECK((fast_b.main_mcu.cpu.er[5] & 0xffffu) == 0xadffu);
    CHECK((fast_b.panel_mcu.cpu.er[5] & 0xffffu) == 0xefffu);
    CHECK(memcmp(fast_b.main_mcu.cpu.er, slow_b.main_mcu.cpu.er, sizeof(fast_b.main_mcu.cpu.er)) == 0);
    CHECK(memcmp(fast_b.panel_mcu.cpu.er, slow_b.panel_mcu.cpu.er, sizeof(fast_b.panel_mcu.cpu.er)) == 0);
    CHECK(fast_b.main_mcu.cpu.pc == slow_b.main_mcu.cpu.pc);
    CHECK(fast_b.panel_mcu.cpu.pc == slow_b.panel_mcu.cpu.pc);
    CHECK(fast_b.main_mcu.cpu.insns == slow_b.main_mcu.cpu.insns);
    CHECK(fast_b.panel_mcu.cpu.insns == slow_b.panel_mcu.cpu.insns);
    CHECK(memcmp(fast_b.main_mcu.ram, slow_b.main_mcu.ram, sizeof(fast_b.main_mcu.ram)) == 0);
    CHECK(memcmp(fast_b.panel_mcu.ram, slow_b.panel_mcu.ram, sizeof(fast_b.panel_mcu.ram)) == 0);

    /* Verify ft891_board_rewire_bus points fast_flash/fast_ram at the restored board. */
    restored_b = fast_b;
    ft891_board_rewire_bus(&restored_b);
    CHECK(restored_b.main_mcu.cpu.bus.fast_flash == restored_b.main_mcu.flash);
    CHECK(restored_b.main_mcu.cpu.bus.fast_ram == restored_b.main_mcu.ram);
    CHECK(restored_b.panel_mcu.cpu.bus.fast_flash == restored_b.panel_mcu.flash);
    CHECK(restored_b.panel_mcu.cpu.bus.fast_ram == restored_b.panel_mcu.ram);
    CHECK(restored_b.panel_mcu.cpu.bus.fast_ram_watch_lo == FT891_LCD_FB_ADDR);
    CHECK(restored_b.panel_mcu.cpu.bus.fast_ram_watch_hi == FT891_LCD_FB_ADDR + FT891_LCD_FB_SIZE);
    CHECK(ft891_board_step_ms(&restored_b, 1u) == 0);
}

struct fram_obs_log {
    struct ft891_fram_event evs[32];
    size_t count;
};

static void record_fram_ev(void *ctx, const struct ft891_fram_event *ev)
{
    struct fram_obs_log *log = (struct fram_obs_log *)ctx;
    if (log->count < 32u) {
        log->evs[log->count++] = *ev;
    }
}

static void fram_bitbang_byte(struct ft891_fram *f, uint8_t val, uint8_t wp)
{
    int bit;
    for (bit = 7; bit >= 0; --bit) {
        uint8_t mosi = (uint8_t)((val >> bit) & 1u);
        (void)ft891_fram_update_pins(f, 0u, 0u, mosi, wp);
        (void)ft891_fram_update_pins(f, 0u, 1u, mosi, wp);
    }
}

static void test_fram_observer_and_ambiguous_transactions(void)
{
    struct ft891_fram f;
    struct fram_obs_log log;
    struct ft891_fram_observer obs;

    ft891_fram_init(&f);
    memset(&log, 0, sizeof(log));
    obs.on_event = record_fram_ev;
    obs.ctx = &log;
    f.observer = &obs;

    /* 1) Blocked write under default BP=11 + WEL=0: decoded attempt, committed=0 */
    f.obs_pc = 0x041000u;
    f.obs_insn = 10u;
    f.obs_irq_depth = 0u;
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u); /* CS fall */
    fram_bitbang_byte(&f, 0x02u, 1u); /* WRITE */
    fram_bitbang_byte(&f, 0x02u, 1u); /* addr hi */
    fram_bitbang_byte(&f, 0x00u, 1u); /* addr lo = 0x0200 */
    f.obs_pc = 0x041020u;
    fram_bitbang_byte(&f, 0x5au, 1u); /* data */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u); /* CS rise */
    CHECK(f.write_count == 0u);
    CHECK(f.data[0x0200u] == 0xffu);
    CHECK(log.count == 1u);
    CHECK(log.evs[0].kind == FT891_FRAM_EV_WRITE);
    CHECK(log.evs[0].fram_addr == 0x0200u && log.evs[0].value == 0x5au && log.evs[0].old_value == 0xffu);
    CHECK(log.evs[0].initiator_pc == 0x041000u && log.evs[0].pc == 0x041020u);
    CHECK((log.evs[0].flags & FT891_FRAM_FLAG_COMMITTED) == 0u);
    CHECK((log.evs[0].flags & FT891_FRAM_FLAG_BP_BLOCKED) != 0u);

    /* 2) Unlock (WREN + WRSR 0x00), then commit WRITE at 0x0200 */
    f.obs_pc = 0x042000u;
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u);
    fram_bitbang_byte(&f, 0x06u, 1u); /* WREN */
    fram_bitbang_byte(&f, 0x01u, 1u); /* WRSR */
    fram_bitbang_byte(&f, 0x00u, 1u); /* BP=00 */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u);
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u);
    fram_bitbang_byte(&f, 0x02u, 1u); /* WRITE */
    fram_bitbang_byte(&f, 0x02u, 1u);
    fram_bitbang_byte(&f, 0x00u, 1u);
    fram_bitbang_byte(&f, 0x5au, 1u);
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u);
    CHECK(f.write_count == 1u && f.data[0x0200u] == 0x5au);
    CHECK(log.count == 4u);
    CHECK(log.evs[1].kind == FT891_FRAM_EV_WREN);
    CHECK(log.evs[2].kind == FT891_FRAM_EV_WRSR && (log.evs[2].flags & FT891_FRAM_FLAG_COMMITTED));
    CHECK(log.evs[3].kind == FT891_FRAM_EV_WRITE && (log.evs[3].flags & FT891_FRAM_FLAG_COMMITTED));

    /* 3) Partial aborted transaction (CS raised mid-address) -> FT891_FRAM_EV_INCOMPLETE */
    f.obs_pc = 0x043000u;
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u);
    fram_bitbang_byte(&f, 0x02u, 1u);
    fram_bitbang_byte(&f, 0x03u, 1u); /* missing addr_lo + data */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u);
    CHECK(log.count == 5u);
    CHECK(log.evs[4].kind == FT891_FRAM_EV_INCOMPLETE);
    CHECK((log.evs[4].flags & FT891_FRAM_FLAG_PARTIAL) != 0u);
    CHECK(log.evs[4].initiator_pc == 0x043000u);

    /* 4) Ambiguous transaction (IRQ depth changes mid-transaction) -> AMBIGUOUS + INCOMPLETE */
    f.obs_pc = 0x044000u;
    f.obs_irq_depth = 0u;
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u);
    fram_bitbang_byte(&f, 0x03u, 1u); /* READ */
    f.obs_irq_depth = 1u; /* ISR interleaves bit-bang */
    fram_bitbang_byte(&f, 0x02u, 1u);
    fram_bitbang_byte(&f, 0x00u, 1u);
    fram_bitbang_byte(&f, 0x00u, 1u); /* clock out byte */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u);
    CHECK(log.count == 7u);
    CHECK(log.evs[5].kind == FT891_FRAM_EV_READ);
    CHECK((log.evs[5].flags & FT891_FRAM_FLAG_AMBIGUOUS) != 0u);
    CHECK(log.evs[6].kind == FT891_FRAM_EV_INCOMPLETE);
    CHECK((log.evs[6].flags & FT891_FRAM_FLAG_AMBIGUOUS) != 0u);

    /* 5) Aborted RDSR (CS raised before clocking status byte) -> FT891_FRAM_EV_INCOMPLETE */
    f.obs_pc = 0x045000u;
    f.obs_irq_depth = 0u;
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u);
    fram_bitbang_byte(&f, 0x05u, 1u); /* RDSR without data byte */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u);
    CHECK(log.count == 8u);
    CHECK(log.evs[7].kind == FT891_FRAM_EV_INCOMPLETE);
    CHECK((log.evs[7].flags & FT891_FRAM_FLAG_PARTIAL) != 0u);
    CHECK(log.evs[7].value == 0x05u && log.evs[7].initiator_pc == 0x045000u);

    /* 6) Back-to-back WREN + WRSR + aborted READ under one CS -> READ still flagged INCOMPLETE */
    f.obs_pc = 0x046000u;
    f.obs_irq_depth = 0u;
    (void)ft891_fram_update_pins(&f, 0u, 1u, 0u, 1u);
    fram_bitbang_byte(&f, 0x06u, 1u); /* WREN */
    fram_bitbang_byte(&f, 0x01u, 1u); /* WRSR */
    fram_bitbang_byte(&f, 0x00u, 1u); /* BP=00 */
    fram_bitbang_byte(&f, 0x03u, 1u); /* READ */
    fram_bitbang_byte(&f, 0x02u, 1u); /* addr hi */
    fram_bitbang_byte(&f, 0x00u, 1u); /* addr lo, then CS rise before data byte */
    (void)ft891_fram_update_pins(&f, 1u, 1u, 0u, 1u);
    CHECK(log.count == 11u);
    CHECK(log.evs[8].kind == FT891_FRAM_EV_WREN);
    CHECK(log.evs[9].kind == FT891_FRAM_EV_WRSR);
    CHECK(log.evs[10].kind == FT891_FRAM_EV_INCOMPLETE);
    CHECK((log.evs[10].flags & FT891_FRAM_FLAG_PARTIAL) != 0u);
    CHECK(log.evs[10].value == 0x03u && log.evs[10].initiator_pc == 0x046000u);
}

static void test_sckcr_clock_scaling(void)
{
    struct ft891_board *b = (struct ft891_board *)calloc(1u, sizeof(*b));
    uint8_t main_rom[0x1000];
    uint8_t panel_rom[0x1000];
    uint64_t m_insns_stock, p_insns_stock, m_insns_half, p_insns_half;
    uint64_t m_insns_qtr;
    uint8_t ticks_stock, ticks_half, ticks_clamped, ticks_fast;
    CHECK(b != NULL);
    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));

    put_be32(main_rom, 0u, 0x000400u);       /* MAIN reset */
    put_be32(main_rom, 88u * 4u, 0x000500u); /* MAIN TGI0A */
    put_be32(panel_rom, 0u, 0x000400u);      /* PANEL reset */

    {
        /* MAIN: enable Mode 2 INTC + TPU0 TGI0A (prio 5), lower EXR=0, busy-spin */
        static const uint8_t mcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,             /* mov.l #0xffbf00, er7 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32, /* io_intcr = 0x20 */
            0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfd, 0x4b, /* io_iprf = 0x50 */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xc4, /* io_tier_0 = 1 */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xbc, /* io_tstr = 1 */
            0x01, 0x41, 0x07, 0x00,                         /* ldc #0, exr */
            0x40, 0xfe                                      /* bra . (busy spin) */
        };
        /* MAIN TGI0A ISR: increment RAM[0xff2100] and rte */
        static const uint8_t misr[] = {
            0x01, 0x00, 0x6d, 0xf0,             /* push er0 */
            0x6a, 0x28, 0x00, 0xff, 0x21, 0x00, /* mov.b @0xff2100:32, r0l */
            0x0a, 0x08,                         /* inc.b r0l */
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x00, /* mov.b r0l, @0xff2100:32 */
            0x01, 0x00, 0x6d, 0x70,             /* pop er0 */
            0x56, 0x70                          /* rte */
        };
        /* PANEL: busy-spin loop */
        static const uint8_t pcode[] = {
            0x40, 0xfe /* bra . */
        };
        memcpy(main_rom + 0x0400u, mcode, sizeof(mcode));
        memcpy(main_rom + 0x0500u, misr, sizeof(misr));
        memcpy(panel_rom + 0x0400u, pcode, sizeof(pcode));
    }

    ft891_board_init(b);
    ft891_board_load_main_flash(b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(b);

    /* Reset default matches FT-891 operating clock SCKCR = 0x0010 (I=x4, P=x2, B=x4). */
    CHECK(h8sx_read16(&b->main_mcu.cpu, 0xfffdc4u) == 0x0010u);
    CHECK(h8sx_read16(&b->panel_mcu.cpu, 0xfffdc4u) == 0x0010u);
    CHECK(ft891_mcu_eff_ick(&b->main_mcu) == 0u);
    CHECK(ft891_mcu_eff_pck(&b->main_mcu) == 1u);
    CHECK(ft891_mcu_eff_bck(&b->main_mcu) == 0u);

    /* Reserved bits mask on write and invalid codes (>4) clamp to 4 (x1/4). */
    h8sx_write16(&b->main_mcu.cpu, 0xfffdc4u, 0xff99u);
    CHECK(h8sx_read16(&b->main_mcu.cpu, 0xfffdc4u) == 0x0711u);
    CHECK(ft891_mcu_eff_ick(&b->main_mcu) == 4u);
    CHECK(ft891_mcu_eff_pck(&b->main_mcu) == 4u);
    CHECK(ft891_mcu_eff_bck(&b->main_mcu) == 4u);

    /* Restore stock 0x0010 and warm up 1 ms so MAIN enters its busy-spin loop. */
    h8sx_write16(&b->main_mcu.cpu, 0xfffdc4u, 0x0010u);
    CHECK(ft891_board_step_ms(b, 1u) == 0);

    /* 1) Stock SCKCR = 0x0010 over 20 ms */
    b->main_mcu.ram[0xff2100u - FT891_RAM_BASE] = 0u;
    m_insns_stock = b->main_mcu.cpu.insns;
    p_insns_stock = b->panel_mcu.cpu.insns;
    CHECK(ft891_board_step_ms(b, 20u) == 0);
    m_insns_stock = b->main_mcu.cpu.insns - m_insns_stock;
    p_insns_stock = b->panel_mcu.cpu.insns - p_insns_stock;
    ticks_stock = ft891_board_read_main_ram(b, 0xff2100u);
    CHECK(ticks_stock == 20u);
    CHECK(m_insns_stock == 20u * 16u * FT891_SLICE_INSNS);
    CHECK(p_insns_stock == 20u * 16u * FT891_SLICE_INSNS);

    /* 2) Half-speed CPU SCKCR = 0x0112 (ICK=1 x2, PCK=1 x2, BCK=2 x1):
     *    MAIN executes half the insns/ms while TPU0 1 ms ticks stay at 20 and
     *    PANEL (still at 0x0010) stays at full speed. */
    h8sx_write16(&b->main_mcu.cpu, 0xfffdc4u, 0x0112u);
    CHECK(ft891_mcu_eff_ick(&b->main_mcu) == 1u);
    CHECK(ft891_mcu_eff_pck(&b->main_mcu) == 1u);
    CHECK(ft891_mcu_eff_bck(&b->main_mcu) == 2u);
    b->main_mcu.ram[0xff2100u - FT891_RAM_BASE] = 0u;
    m_insns_half = b->main_mcu.cpu.insns;
    p_insns_half = b->panel_mcu.cpu.insns;
    CHECK(ft891_board_step_ms(b, 20u) == 0);
    m_insns_half = b->main_mcu.cpu.insns - m_insns_half;
    p_insns_half = b->panel_mcu.cpu.insns - p_insns_half;
    ticks_half = ft891_board_read_main_ram(b, 0xff2100u);
    CHECK(ticks_half == 20u);
    CHECK(m_insns_half == 20u * 16u * (FT891_SLICE_INSNS >> 1));
    CHECK(p_insns_half == p_insns_stock);

    /* 3) Illegal SCKCR = 0x0210 (ICK=2 x1 < PCK=1 x2, BCK=0 x4):
     *    hardware clamps eff_pck and eff_bck to 2 (x1), quartering CPU insns
     *    and halving Pphi-clocked TPU0 ticks (10 ticks over 20 ms). */
    h8sx_write16(&b->main_mcu.cpu, 0xfffdc4u, 0x0210u);
    CHECK(ft891_mcu_eff_ick(&b->main_mcu) == 2u);
    CHECK(ft891_mcu_eff_pck(&b->main_mcu) == 2u);
    CHECK(ft891_mcu_eff_bck(&b->main_mcu) == 2u);
    b->main_mcu.ram[0xff2100u - FT891_RAM_BASE] = 0u;
    m_insns_qtr = b->main_mcu.cpu.insns;
    CHECK(ft891_board_step_ms(b, 20u) == 0);
    m_insns_qtr = b->main_mcu.cpu.insns - m_insns_qtr;
    ticks_clamped = ft891_board_read_main_ram(b, 0xff2100u);
    CHECK(ticks_clamped == 10u);
    CHECK(m_insns_qtr == 20u * 16u * (FT891_SLICE_INSNS >> 2));

    /* 4) Fast Pphi SCKCR = 0x0000 (ICK=0 x4, PCK=0 x4): TPU0 ticks double (40/20 ms),
     *    including when configured with slices_per_ms = 1. */
    h8sx_write16(&b->main_mcu.cpu, 0xfffdc4u, 0x0000u);
    CHECK(ft891_mcu_eff_pck(&b->main_mcu) == 0u);
    b->main_mcu.ram[0xff2100u - FT891_RAM_BASE] = 0u;
    CHECK(ft891_board_step_ms(b, 20u) == 0);
    ticks_fast = ft891_board_read_main_ram(b, 0xff2100u);
    CHECK(ticks_fast == 40u);

    b->slices_per_ms = 1u;
    b->main_insns_per_slice = 16u * FT891_SLICE_INSNS;
    b->panel_insns_per_slice = 16u * FT891_SLICE_INSNS;
    b->main_mcu.ram[0xff2100u - FT891_RAM_BASE] = 0u;
    CHECK(ft891_board_step_ms(b, 20u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2100u) == 40u);
    b->slices_per_ms = 16u;
    b->main_insns_per_slice = FT891_SLICE_INSNS;
    b->panel_insns_per_slice = FT891_SLICE_INSNS;

    /* 5) WDT Pphi scaling: at 0x0112 (PCK=1 unchanged) WDT 0xa526 still faults at 380 ms;
     *    at clamped 0x0210 (eff_pck=2, half Pphi) it runs half speed and faults at 759 ms. */
    ft891_board_reset(b);
    h8sx_write16(&b->main_mcu.cpu, 0xfffdc4u, 0x0112u);
    h8sx_write16(&b->main_mcu.cpu, 0xffffa4u, 0xa526u);
    CHECK(ft891_board_step_ms(b, 379u) == 0);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffffa5u) == 255u);
    CHECK(ft891_board_step_ms(b, 1u) != 0 && b->main_mcu.cpu.status == H8SX_FAULT_WDT);

    ft891_board_reset(b);
    h8sx_write16(&b->main_mcu.cpu, 0xfffdc4u, 0x0210u);
    h8sx_write16(&b->main_mcu.cpu, 0xffffa4u, 0xa526u);
    CHECK(ft891_board_step_ms(b, 758u) == 0);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffffa5u) == 255u);
    CHECK(ft891_board_step_ms(b, 1u) != 0 && b->main_mcu.cpu.status == H8SX_FAULT_WDT);

    free(b);
}

static void test_mstpcr_module_stop_gating(void)
{
    struct ft891_board *b = (struct ft891_board *)calloc(1u, sizeof(*b));
    uint8_t main_rom[0x1000];
    uint8_t panel_rom[0x1000];
    uint8_t cat_msg[3] = { 'I', 'D', ';' };
    uint8_t ticks_before;
    CHECK(b != NULL);
    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));

    put_be32(main_rom, 0u, 0x000400u);
    put_be32(main_rom, 88u * 4u, 0x000500u);
    put_be32(panel_rom, 0u, 0x000400u);
    {
        static const uint8_t mcode[] = {
            0x7a, 0x07, 0x00, 0xff, 0xbf, 0x00,             /* mov.l #0xffbf00, er7 */
            0x01, 0x7d, 0x48, 0x20, 0x00, 0xff, 0xff, 0x32, /* io_intcr = 0x20 */
            0x01, 0x7d, 0x48, 0x50, 0x00, 0xff, 0xfd, 0x4b, /* io_iprf = 0x50 */
            0x01, 0x7d, 0x48, 0x01, 0x00, 0xff, 0xff, 0xc4, /* io_tier_0 = 1 */
            0x01, 0x7d, 0x48, 0x09, 0x00, 0xff, 0xff, 0xbc, /* io_tstr = 0x09 (TPU0 + TPU3) */
            0x01, 0x41, 0x07, 0x00,                         /* ldc #0, exr */
            0x01, 0x80,                                     /* sleep */
            0x40, 0xfc                                      /* bra sleep */
        };
        static const uint8_t misr[] = {
            0x01, 0x00, 0x6d, 0xf0,
            0x6a, 0x28, 0x00, 0xff, 0x21, 0x00,
            0x0a, 0x08,
            0x6a, 0xa8, 0x00, 0xff, 0x21, 0x00,
            0x01, 0x00, 0x6d, 0x70,
            0x56, 0x70
        };
        static const uint8_t pcode[] = { 0x01, 0x80, 0x40, 0xfc };
        memcpy(main_rom + 0x0400u, mcode, sizeof(mcode));
        memcpy(main_rom + 0x0500u, misr, sizeof(misr));
        memcpy(panel_rom + 0x0400u, pcode, sizeof(pcode));
    }

    ft891_board_init(b);
    ft891_board_load_main_flash(b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(b);
    CHECK(ft891_board_step_ms(b, 5u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2100u) >= 4u);

    /* 1) SCI6 (MSTPC14 = 0xfffdcc bit 6): stopped blocks reads/writes & FC-50 traffic. */
    ft891_board_set_fc50(b, 1, 0u);
    h8sx_write8(&b->main_mcu.cpu, 0xfffdccu, 0x40u); /* MSTPC14 = 1 */
    h8sx_write8(&b->main_mcu.cpu, 0xfff612u, 0x30u); /* SCR_6 ignored */
    h8sx_write8(&b->main_mcu.cpu, 0xfff613u, 0xf1u); /* TDR_6 ignored */
    h8sx_write8(&b->main_mcu.cpu, 0xfff614u, 0x00u); /* SSR_6 ignored */
    h8sx_write8(&b->main_mcu.cpu, 0xfff618u, 0x55u); /* SEMR_6 ignored */
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfff612u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfff614u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfff618u) == 0u);
    CHECK(b->main_sci6.scr == 0u);
    CHECK(ft891_board_step_ms(b, 3u) == 0);
    CHECK(b->fc50.announced == 0u);
    CHECK(b->fc50.cmd_count == 0u);

    /* Un-stop SCI6 -> config succeeds, FC-50 announces 0xa1 and accepts 0xf1 bypass. */
    h8sx_write8(&b->main_mcu.cpu, 0xfffdccu, 0x00u);
    h8sx_write8(&b->main_mcu.cpu, 0xfff612u, 0x30u); /* SCR_6 TE|RE */
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfff612u) == 0x30u);
    CHECK(ft891_board_step_ms(b, 2u) == 0);
    CHECK(b->fc50.announced == 1u);
    CHECK((h8sx_read8(&b->main_mcu.cpu, 0xfff614u) & 0x40u) != 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfff615u) == 0xa1u);
    h8sx_write8(&b->main_mcu.cpu, 0xfff614u, 0x80u); /* clear RDRF */
    test_sci6_send_frame(b, 0xf1u, 0x00u, 0x00u);
    CHECK(ft891_board_step_ms(b, 2u) == 0);
    CHECK(b->fc50.cmd_count == 1u && b->fc50.bypassed == 1u);

    /* 2) SCI4 (MSTPB12 = 0xfffdca bit 4), SCI2 (MSTPB10 = bit 2), SCI5 (MSTPC15 = 0xfffdcc bit 7). */
    h8sx_write8(&b->main_mcu.cpu, 0xfffdcau, 0x14u); /* stop SCI4 + SCI2 */
    h8sx_write8(&b->main_mcu.cpu, 0xfffe92u, 0x30u); /* SCR_4 ignored */
    h8sx_write8(&b->main_mcu.cpu, 0xffff62u, 0x30u); /* SCR_2 ignored */
    h8sx_write8(&b->main_mcu.cpu, 0xfffe84u, 0xaau); /* SEMR_2 ignored */
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfffe92u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff62u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfffe84u) == 0u);
    CHECK(ft891_board_cat_write(b, cat_msg, sizeof(cat_msg)) == sizeof(cat_msg));
    CHECK(b->main_sci4.rx_count == 0u); /* dropped while SCI4 stopped */
    h8sx_write8(&b->main_mcu.cpu, 0xfffdcau, 0x00u);
    h8sx_write8(&b->main_mcu.cpu, 0xfffe92u, 0x30u);
    CHECK(ft891_board_cat_write(b, cat_msg, sizeof(cat_msg)) == sizeof(cat_msg));
    CHECK(b->main_sci4.rx_count == sizeof(cat_msg));

    h8sx_write8(&b->main_mcu.cpu, 0xfffdccu, 0x80u); /* stop SCI5 */
    h8sx_write8(&b->main_mcu.cpu, 0xfff602u, 0x30u);
    h8sx_write8(&b->main_mcu.cpu, 0xfff608u, 0x11u);
    h8sx_write8(&b->main_mcu.cpu, 0xfff60cu, 0x22u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfff602u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfff608u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfff60cu) == 0u);
    h8sx_write8(&b->main_mcu.cpu, 0xfffdccu, 0x00u);

    /* 3) TPU (MSTPA0 = 0xfffdc9 bit 0): stops 1 ms ticks, sidetone, TPU reads/writes,
     *    and PANEL TPU1/TPU2 encoder counters (leaving PANEL enc3 at 0xfffb26 unaffected). */
    h8sx_write8(&b->main_mcu.cpu, 0xfffff4u, 0x01u); /* TIER_3 = 1 */
    b->main_mcu.ram[0xff2462u - FT891_RAM_BASE] = 0x14u;
    b->main_mcu.ram[0xff2463u - FT891_RAM_BASE] = 0xc8u; /* 880 Hz */
    b->main_mcu.ram[0xff2471u - FT891_RAM_BASE] = 0x00u;
    CHECK(ft891_board_sidetone_hz(b) == 880u);

    h8sx_write8(&b->main_mcu.cpu, 0xfffdc9u, 0x01u); /* MSTPA0 = 1 */
    CHECK(ft891_board_sidetone_hz(b) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffffbcu) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffffc4u) == 0u);
    h8sx_write8(&b->main_mcu.cpu, 0xffffc4u, 0x00u); /* ignored while stopped */
    ticks_before = ft891_board_read_main_ram(b, 0xff2100u);
    CHECK(ft891_board_step_ms(b, 5u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2100u) == ticks_before);

    h8sx_write8(&b->main_mcu.cpu, 0xfffdc9u, 0x00u); /* MSTPA0 = 0 -> resumes */
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffffc4u) == 0x01u);
    CHECK(ft891_board_sidetone_hz(b) == 880u);
    CHECK(ft891_board_step_ms(b, 5u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2100u) == (uint8_t)(ticks_before + 5u));

    ft891_board_turn_main_dial(b, 12);
    ft891_board_turn_multi(b, 3);
    ft891_board_turn_enc3(b, 5);
    h8sx_write8(&b->panel_mcu.cpu, 0xfffdc9u, 0x01u); /* PANEL MSTPA0 = 1 */
    CHECK(h8sx_read16(&b->panel_mcu.cpu, 0xffffd6u) == 0u);
    CHECK(h8sx_read16(&b->panel_mcu.cpu, 0xffffe6u) == 0u);
    h8sx_write16(&b->panel_mcu.cpu, 0xffffd6u, 0x1234u); /* ignored */
    ft891_board_turn_main_dial(b, 5);                  /* ignored while TPU stopped */
    ft891_board_turn_multi(b, 1);                      /* ignored while TPU stopped */
    ft891_board_turn_enc3(b, 2);                       /* enc3 is not gated by MSTPA0 */
    CHECK(b->enc1_count == 12u);
    CHECK(b->enc2_count == (uint16_t)(0u - 12u));
    CHECK(h8sx_read16(&b->panel_mcu.cpu, 0xfffb26u) == 7u); /* enc3 unaffected */
    h8sx_write8(&b->panel_mcu.cpu, 0xfffdc9u, 0x00u);
    CHECK(h8sx_read16(&b->panel_mcu.cpu, 0xffffd6u) == 12u);
    CHECK(h8sx_read16(&b->panel_mcu.cpu, 0xffffe6u) == (uint16_t)(0u - 12u));

    /* 4) ADC (MSTPA3 = 0xfffdc9 bit 3) & DAC (MSTPA5 = 0xfffdc9 bit 5). */
    b->adc_vdd = 0x8au;
    h8sx_write8(&b->main_mcu.cpu, 0xffffa0u, 0x24u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff98u) == 0x8au);
    h8sx_write8(&b->main_mcu.cpu, 0xffff68u, 0x55u); /* DADR0 */
    h8sx_write8(&b->main_mcu.cpu, 0xffff69u, 0x7fu); /* DADR1 */
    h8sx_write8(&b->main_mcu.cpu, 0xffff6au, 0xc0u); /* DACR01 */

    h8sx_write8(&b->main_mcu.cpu, 0xfffdc9u, 0x28u); /* MSTPA5 | MSTPA3 */
    b->adc_vdd = 0x42u;
    h8sx_write8(&b->main_mcu.cpu, 0xffffa0u, 0x24u); /* ignored */
    h8sx_write8(&b->main_mcu.cpu, 0xffff68u, 0x11u); /* ignored */
    h8sx_write8(&b->main_mcu.cpu, 0xffff69u, 0x22u); /* ignored */
    h8sx_write8(&b->main_mcu.cpu, 0xffff6au, 0x00u); /* ignored */
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff98u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffffa0u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff68u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff69u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff6au) == 0u);

    h8sx_write8(&b->main_mcu.cpu, 0xfffdc9u, 0x00u); /* un-stop ADC & DAC */
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff98u) == 0x8au); /* old conversion untouched */
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff68u) == 0x55u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff69u) == 0x7fu);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff6au) == 0xc0u);
    h8sx_write8(&b->main_mcu.cpu, 0xffffa0u, 0x24u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffff98u) == 0x42u); /* new conversion works */

    /* 5) TMR0..7 (MSTPA8, MSTPA9, MSTPC13, MSTPC12) in both io[] and io_ext[],
     *    leaving adjacent CRC (0xffea4c) and MAIN TPU0 ticks unaffected. */
    h8sx_write8(&b->main_mcu.cpu, 0xffffb4u, 0x11u); /* TCORA_0 */
    h8sx_write8(&b->main_mcu.cpu, 0xfffec4u, 0x22u); /* TCORA_2 */
    h8sx_write8(&b->main_mcu.cpu, 0xffea44u, 0x33u); /* TCORA_4 (io_ext) */
    h8sx_write8(&b->main_mcu.cpu, 0xffea4cu, 0x77u); /* CRCCR (adjacent to TMR4/5) */
    h8sx_write8(&b->main_mcu.cpu, 0xffea54u, 0x44u); /* TCORA_6 (io_ext) */

    h8sx_write8(&b->main_mcu.cpu, 0xfffdc8u, 0x03u); /* MSTPA9 | MSTPA8 (TMR0..3) */
    h8sx_write8(&b->main_mcu.cpu, 0xfffdccu, 0x30u); /* MSTPC13 | MSTPC12 (TMR4..7) */
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffffb4u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfffec4u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffea44u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffea54u) == 0u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffea4cu) == 0x77u); /* CRC ungated */
    h8sx_write8(&b->main_mcu.cpu, 0xffffb4u, 0xaau);
    h8sx_write8(&b->main_mcu.cpu, 0xfffec4u, 0xbbu);
    h8sx_write8(&b->main_mcu.cpu, 0xffea44u, 0xccu);
    h8sx_write8(&b->main_mcu.cpu, 0xffea54u, 0xddu);
    ticks_before = ft891_board_read_main_ram(b, 0xff2100u);
    CHECK(ft891_board_step_ms(b, 4u) == 0);
    CHECK(ft891_board_read_main_ram(b, 0xff2100u) == (uint8_t)(ticks_before + 4u));

    h8sx_write8(&b->main_mcu.cpu, 0xfffdc8u, 0x00u);
    h8sx_write8(&b->main_mcu.cpu, 0xfffdccu, 0x00u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffffb4u) == 0x11u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xfffec4u) == 0x22u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffea44u) == 0x33u);
    CHECK(h8sx_read8(&b->main_mcu.cpu, 0xffea54u) == 0x44u);

    free(b);
}

static void put_le32(uint8_t *buf, size_t off, uint32_t v)
{
    buf[off + 0u] = (uint8_t)(v & 0xffu);
    buf[off + 1u] = (uint8_t)((v >> 8) & 0xffu);
    buf[off + 2u] = (uint8_t)((v >> 16) & 0xffu);
    buf[off + 3u] = (uint8_t)((v >> 24) & 0xffu);
}

static uint32_t dsp_enc_nop(unsigned count)
{
    return (((count - 1u) & 0xfu) << 13);
}

static uint32_t dsp_enc_mvk_s(int16_t imm16, unsigned dst, unsigned side)
{
    return ((dst & 31u) << 23) | (((uint32_t)(uint16_t)imm16) << 7) | 0x28u | ((side & 1u) << 1);
}

static uint32_t dsp_enc_mvkh_s(uint16_t hi16, unsigned dst, unsigned side)
{
    return ((dst & 31u) << 23) | ((uint32_t)hi16 << 7) | 0x68u | ((side & 1u) << 1);
}

static uint32_t dsp_enc_ldw_d(unsigned base, unsigned ucst5, unsigned dst, unsigned y, unsigned s)
{
    return ((dst & 31u) << 23) | ((base & 31u) << 18) | ((ucst5 & 31u) << 13)
         | (1u << 9) | ((y & 1u) << 7) | 0x64u | ((s & 1u) << 1);
}

static uint32_t dsp_enc_stw_d(unsigned src, unsigned base, unsigned ucst5, unsigned y, unsigned s)
{
    return ((src & 31u) << 23) | ((base & 31u) << 18) | ((ucst5 & 31u) << 13)
         | (1u << 9) | ((y & 1u) << 7) | 0x74u | ((s & 1u) << 1);
}

/*
 * Build a minimal synthetic C674x DSP L2 image at entry 0x11800400:
 *   - Polls UART0 RBR (0x01c42000) in a tight loop until a non-zero byte arrives
 *   - On byte reception (e.g. MAIN 0xf0 handshake), stores received byte to L2 0x11801000,
 *     writes version reply [0x05, 0x02] to UART0 THR (0x01c42000), and loops.
 */
static void build_synthetic_dsp_uart_image(uint8_t *l2, size_t l2_size)
{
    uint32_t off = 0x400u;
    memset(l2, 0, l2_size);
    /* B0 = 0x01c42000 (UART0 base) */
    put_le32(l2, off, dsp_enc_mvk_s(0x2000, 0u, 1u)); off += 4u;
    put_le32(l2, off, dsp_enc_mvkh_s(0x01c4u, 0u, 1u)); off += 4u;
    /* B4 = 0x11800428 (poll loop address: 0x400 + 10*4 = 0x428) */
    put_le32(l2, off, dsp_enc_mvk_s(0x0428, 4u, 1u)); off += 4u;
    put_le32(l2, off, dsp_enc_mvkh_s(0x1180u, 4u, 1u)); off += 4u;
    /* B5 = 0x11801000 (L2 scratch marker address) */
    put_le32(l2, off, dsp_enc_mvk_s(0x1000, 5u, 1u)); off += 4u;
    put_le32(l2, off, dsp_enc_mvkh_s(0x1180u, 5u, 1u)); off += 4u;
    /* A3 = 0x05 (minor version), A4 = 0x02 (major version) */
    put_le32(l2, off, dsp_enc_mvk_s(0x0005, 3u, 0u)); off += 4u;
    put_le32(l2, off, dsp_enc_mvk_s(0x0002, 4u, 0u)); off += 4u;
    put_le32(l2, off, dsp_enc_nop(1u)); off += 4u;
    put_le32(l2, off, dsp_enc_nop(1u)); off += 4u;
    CHECK(off == 0x428u);
    /* poll_loop (0x11800428):
     *   LDW *+B0[0], A1
     *   NOP 4
     *   [!A1] B.S2 B4   (creg=4 (A1), z=1 -> 0x90000000 | 0x00100362)
     *   NOP 5
     *   STW A1, *+B5[0]
     *   STW A3, *+B0[0]
     *   STW A4, *+B0[0]
     *   B.S2 B4
     *   NOP 5
     */
    put_le32(l2, off, dsp_enc_ldw_d(0u, 0u, 1u, 1u, 0u)); off += 4u;
    put_le32(l2, off, dsp_enc_nop(4u)); off += 4u;
    put_le32(l2, off, (4u << 29) | (1u << 28) | 0x00100362u); off += 4u;
    put_le32(l2, off, dsp_enc_nop(5u)); off += 4u;
    put_le32(l2, off, dsp_enc_stw_d(1u, 5u, 0u, 1u, 0u)); off += 4u;
    put_le32(l2, off, dsp_enc_stw_d(3u, 0u, 0u, 1u, 0u)); off += 4u;
    put_le32(l2, off, dsp_enc_stw_d(4u, 0u, 0u, 1u, 0u)); off += 4u;
    put_le32(l2, off, 0x00100362u); off += 4u;
    put_le32(l2, off, dsp_enc_nop(5u)); off += 4u;
}

static void test_tri_mcu_dsp_attach_uart_clock_and_dvs_guard(void)
{
    struct ft891_board *b = (struct ft891_board *)calloc(1u, sizeof(*b));
    struct ft891_dsp_board *dsp = (struct ft891_dsp_board *)calloc(1u, sizeof(*dsp));
    uint8_t main_rom[0x1000];
    uint8_t panel_rom[0x1000];
    uint8_t dsp_l2[0x2000];
    uint8_t dat[128];
    CHECK(b != NULL && dsp != NULL);

    memset(main_rom, 0xff, sizeof(main_rom));
    memset(panel_rom, 0xff, sizeof(panel_rom));
    put_be32(main_rom, 0x0000u, 0x00000400u);
    put_be32(panel_rom, 0x0000u, 0x00000400u);
    /* MAIN: sleep forever (tests drive SCI2 and PI7 directly) */
    main_rom[0x0400u] = 0x01u;
    main_rom[0x0401u] = 0x80u;
    main_rom[0x0402u] = 0x5au;
    main_rom[0x0403u] = 0x00u;
    main_rom[0x0404u] = 0x04u;
    main_rom[0x0405u] = 0x00u;
    memcpy(panel_rom + 0x0400u, main_rom + 0x0400u, 6u);

    build_synthetic_dsp_uart_image(dsp_l2, sizeof(dsp_l2));

    /* 1. Dual-MCU mode (dsp == NULL) stays untouched */
    ft891_board_init(b);
    CHECK(b->dsp == NULL);
    ft891_board_load_main_flash(b, main_rom, sizeof(main_rom));
    ft891_board_load_panel_flash(b, panel_rom, sizeof(panel_rom));
    ft891_board_reset(b);
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff62u, 0x30u); /* SCR_2 TE|RE */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff63u, 0xf0u); /* TDR_2 = 0xf0 */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff64u, 0x00u); /* clear TDRE */
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    CHECK(b->dsp_mock.state.link_ready == 1u);

    /* 2. Attach real C6746 DSP and load synthetic L2 binary */
    ft891_dsp_board_init(dsp);
    ft891_board_attach_dsp(b, dsp);
    CHECK(b->dsp == dsp);
    CHECK(ft891_board_load_dsp_bin(b, dsp_l2, sizeof(dsp_l2), FT891_DSP_L2_BASE + 0x400u) == 1);
    ft891_board_reset(b);
    CHECK(b->dsp_mock.state.link_ready == 0u);
    CHECK(dsp->cpu.pc == FT891_DSP_L2_BASE + 0x400u);

    /* Step 10 ms at non-power-of-two slices_per_ms=7 and verify exact 368.64 MHz pacing */
    b->slices_per_ms = 7u;
    CHECK(ft891_board_step_ms(b, 10u) == 0);
    CHECK(b->sim_ms == 10u);
    CHECK(b->dsp_target_cycles == 10ULL * 368640ULL);
    CHECK(dsp->cpu.cycle >= 10ULL * 368640ULL);
    CHECK(dsp->cpu.cycle - (10ULL * 368640ULL) < 64ULL);

    /* 3. MAIN SCI2 -> real DSP UART0 -> MAIN SCI2 handshake */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff62u, 0x30u); /* SCR_2 TE|RE */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff63u, 0xf0u); /* TDR_2 = 0xf0 */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xffff64u, 0x00u); /* clear TDRE */
    CHECK(ft891_board_step_ms(b, 1u) == 0);
    CHECK(dsp->uart_rx_count == 1ULL);
    CHECK(dsp->uart_tx_count == 2ULL);
    CHECK(ft891_board_read_dsp_l2(b, FT891_DSP_L2_BASE + 0x1000u) == 0xf0u);
    /* MAIN SCI2 should have received [0x05, 0x02] from the real DSP */
    CHECK((b->main_sci2.ssr & 0x40u) != 0u && b->main_sci2.rdr == 0x05u);
    CHECK(b->main_sci2.rx_count == 1u && b->main_sci2.rx_fifo[b->main_sci2.rx_head] == 0x02u);
    CHECK(b->dsp_mock.state.link_ready == 1u);
    CHECK(b->dsp_mock.state.version_minor == 0x05u && b->dsp_mock.state.version_major == 0x02u);

    /* 4. PI7 (DRST, 0xfffba5 bit 7) falling/rising edge holds and resets DSP */
    b->main_mcu.io[0xfffba5u - FT891_IO_BASE] = 0x80u; /* start high */
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xfffba5u, 0x00u); /* assert DRST low */
    CHECK(b->dsp_in_reset == 1u);
    {
        uint64_t cyc_held = dsp->cpu.cycle;
        CHECK(ft891_board_step_ms(b, 2u) == 0);
        CHECK(dsp->cpu.cycle == cyc_held); /* held in reset, no DSP cycles advance */
    }
    b->main_mcu.cpu.bus.write8(b->main_mcu.cpu.bus.ctx, 0xfffba5u, 0x80u); /* release DRST high */
    CHECK(b->dsp_in_reset == 0u);
    CHECK(dsp->cpu.pc == FT891_DSP_L2_BASE + 0x400u);
    CHECK(dsp->cpu.cycle == 0ULL);

    /* 5. Freestanding TI boot-table (.dat) loader: valid + corrupt rejection */
    {
        uint32_t sum = 0u;
        size_t i;
        memset(dat, 0, sizeof(dat));
        put_le32(dat, 0u, 32u);                          /* file_length = 32 bytes */
        put_le32(dat, 8u, FT891_DSP_L2_BASE + 0x400u);   /* entry PC */
        put_le32(dat, 12u, 8u);                          /* section size = 8 bytes */
        put_le32(dat, 16u, FT891_DSP_L2_BASE + 0x400u);  /* section addr */
        put_le32(dat, 20u, dsp_enc_nop(1u));
        put_le32(dat, 24u, 0x0001e000u);                 /* IDLE */
        put_le32(dat, 28u, 0u);                          /* terminator */
        for (i = 8u; i < 32u; ++i) sum += (uint32_t)dat[i];
        put_le32(dat, 4u, sum);                          /* byte checksum over [8..32) */
        CHECK(ft891_board_load_dsp_dat(b, dat, 32u) == 1);
        CHECK(b->dsp_entry_pc == FT891_DSP_L2_BASE + 0x400u);
        CHECK(dsp->cpu.pc == FT891_DSP_L2_BASE + 0x400u);
        /* Corrupt .dat (bad checksum) must fail */
        dat[20u] ^= 0x01u;
        CHECK(ft891_board_load_dsp_dat(b, dat, 32u) == 0);
    }

    /* 6. DVS NOR / EMIFA fail-loudly guard trips ft891_board_step_ms == -1 in Tri-MCU mode */
    memset(dsp_l2, 0, sizeof(dsp_l2));
    {
        uint32_t off = 0x400u;
        /* B0 = 0x62000000 (EMIFA CS3 DVS NOR); A0 = 0x00aa; STW A0, *+B0[0] */
        put_le32(dsp_l2, off, dsp_enc_mvk_s(0x0000, 0u, 1u)); off += 4u;
        put_le32(dsp_l2, off, dsp_enc_mvkh_s(0x6200u, 0u, 1u)); off += 4u;
        put_le32(dsp_l2, off, dsp_enc_mvk_s(0x00aa, 0u, 0u)); off += 4u;
        put_le32(dsp_l2, off, dsp_enc_stw_d(0u, 0u, 0u, 1u, 0u)); off += 4u;
        put_le32(dsp_l2, off, 0x0001e000u); off += 4u;
    }
    CHECK(ft891_board_load_dsp_bin(b, dsp_l2, sizeof(dsp_l2), FT891_DSP_L2_BASE + 0x400u) == 1);
    ft891_board_reset(b);
    CHECK(ft891_board_step_ms(b, 1u) == -1);
    CHECK(dsp->dvs_guard_trip == FT891_DSP_GUARD_EMIFA_NOR);
    CHECK(dsp->emifa_writes == 1ULL);

    /* 7. Detach DSP returns board cleanly to dual-MCU mock mode */
    ft891_board_detach_dsp(b);
    CHECK(b->dsp == NULL);
    ft891_board_reset(b);
    CHECK(ft891_board_step_ms(b, 1u) == 0);

    free(dsp);
    free(b);
}

int main(void)
{
    test_fram_spi();
    test_protection();
    test_memory_and_watchdog();
    test_dsp_mock();
    test_dsp_write_mask();
    test_rx_filter();
    test_dsp_mock_dvs_playback();
    test_synthetic_dual_mcu_board();
    test_tx_adc_select_and_masked_timer_latch();
    test_critical_section_loop_cannot_starve_timer_irq();
    test_sci5_tx_burst_cannot_starve_sci4_rx();
    test_wdt_cw_enc3_and_fc50();
    test_virtual_atas_and_fc50_load();
    test_fast_bus_equivalence();
    test_fram_observer_and_ambiguous_transactions();
    test_sckcr_clock_scaling();
    test_mstpcr_module_stop_gating();
    test_tri_mcu_dsp_attach_uart_clock_and_dvs_guard();
    puts("FT-891 virtual board: FRAM, DSP mock, peripherals, ATAS/FC-50, SCKCR/MSTPCR, dual-MCU, and Tri-MCU integration tests passed");
    return 0;
}
