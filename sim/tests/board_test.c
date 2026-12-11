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

#include "ft891_board.h"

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
    CHECK(f.data[FT891_FRAM_ADDR_POWER_STATE] == 0xffu);
    ft891_fram_seed_power_on(&f);
    CHECK(f.data[FT891_FRAM_ADDR_POWER_STATE] == FT891_FRAM_POWER_ON_MAGIC);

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
    CHECK(b->dsp.state.link_ready == 1u);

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

int main(void)
{
    test_fram_spi();
    test_dsp_mock();
    test_synthetic_dual_mcu_board();
    test_tx_adc_select_and_masked_timer_latch();
    test_critical_section_loop_cannot_starve_timer_irq();
    puts("FT-891 virtual board: FRAM, DSP mock, and dual-MCU integration tests passed");
    return 0;
}
