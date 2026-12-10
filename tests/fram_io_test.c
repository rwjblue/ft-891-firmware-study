/* Host unit tests for c/fram_io.c (no firmware required). */
#include "fram_io.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_read_byte_protocol_and_wrap(void)
{
    struct fram_io_input in;
    struct fram_io_result out;

    memset(&in, 0, sizeof(in));
    in.op = FRAM_OP_READ_BYTE;
    in.count = 1;
    in.addr = 0xFFFFu;
    in.ier_init = 0xA4u;
    in.pfdr_init = 0xF9u;
    in.data[0] = 0x5Au;

    fram_io_step(&in, &out);

    assert(out.ret_r0l == 0x5Au);
    assert(out.wdog_count == 0u);
    assert(out.final_r1 == 0x0000u);
    assert(out.final_r2 == 1u);
    assert(out.er3_delta == 0u);
    assert(out.final_ier == 0xA4u);
    assert((out.final_pfdr & 0xF1u) == 0xF1u);
    assert(out.event_count == 4u);
    assert(out.events[0].kind == FRAM_EV_TX_BYTE && out.events[0].byte_val == 0x03u);
    assert(out.events[1].kind == FRAM_EV_TX_BYTE && out.events[1].byte_val == 0xFFu);
    assert(out.events[2].kind == FRAM_EV_TX_BYTE && out.events[2].byte_val == 0xFFu);
    assert(out.events[3].kind == FRAM_EV_RX_BYTE && out.events[3].byte_val == 0x5Au);
    assert((out.events[0].ier & FRAM_IER_IRQ2_BIT) == 0u);
}

static void test_write_block_protection_sequence(void)
{
    struct fram_io_input in;
    struct fram_io_result out;

    memset(&in, 0, sizeof(in));
    in.op = FRAM_OP_WRITE_BLOCK;
    in.count = 3;
    in.addr = 0x5800u;
    in.ier_init = 0x04u;
    in.pfdr_init = 0x09u;
    in.data[0] = 0x46u;
    in.data[1] = 0x11u;
    in.data[2] = 0x22u;

    fram_io_step(&in, &out);

    assert(out.wdog_count == 1u);
    assert(out.final_r1 == 0x5803u);
    assert(out.final_r2 == 0u);
    assert(out.er3_delta == 3u);
    assert(out.final_ier == 0x04u);
    assert((out.final_pfdr & FRAM_PF_CS_BIT) == FRAM_PF_CS_BIT);
    assert((out.final_pfdr & FRAM_PF_WP_BIT) == 0u);
    /* 3 unprotect + 1 delay + 3 header + 3 payload + 1 delay + 3 reprotect = 14 */
    assert(out.event_count == 14u);
    assert(out.events[0].byte_val == FRAM_CMD_WREN);
    assert((out.events[0].pfdr & FRAM_PF_WP_BIT) == 0u);
    assert(out.events[1].byte_val == FRAM_CMD_WRSR);
    assert((out.events[1].pfdr & FRAM_PF_WP_BIT) == FRAM_PF_WP_BIT);
    assert(out.events[2].byte_val == FRAM_SR_UNPROTECT);
    assert(out.events[3].kind == FRAM_EV_CS_HIGH_DELAY);
    assert(out.events[4].byte_val == FRAM_CMD_WRITE);
    assert(out.events[5].byte_val == 0x58u);
    assert(out.events[6].byte_val == 0x00u);
    assert(out.events[7].byte_val == 0x46u);
    assert(out.events[8].byte_val == 0x11u);
    assert(out.events[9].byte_val == 0x22u);
    assert(out.events[10].kind == FRAM_EV_CS_HIGH_DELAY);
    assert(out.events[11].byte_val == FRAM_CMD_WRSR);
    assert(out.events[12].byte_val == FRAM_SR_PROTECT);
    assert((out.events[12].pfdr & FRAM_PF_WP_BIT) == FRAM_PF_WP_BIT);
    assert(out.events[13].byte_val == FRAM_CMD_WRDI);
    assert((out.events[13].pfdr & FRAM_PF_WP_BIT) == 0u);
}

static void test_read_block_bounds_and_canary(void)
{
    struct fram_io_input in;
    struct fram_io_result out;

    memset(&in, 0, sizeof(in));
    in.op = FRAM_OP_READ_BLOCK;
    in.count = 4;
    in.addr = 0x5804u;
    in.ier_init = 0x00u; /* verifies unconditional IRQ2 enable on exit */
    in.pfdr_init = 0x09u;
    in.data[0] = 0x4Du;
    in.data[1] = 0x01u;
    in.data[2] = 0x02u;
    in.data[3] = 0xFFu;

    fram_io_step(&in, &out);

    assert(out.wdog_count == 1u);
    assert(out.final_ier == FRAM_IER_IRQ2_BIT);
    assert(out.ret_r0l == 0xFFu);
    assert(out.final_r1 == 0x5808u);
    assert(out.final_r2 == 0u);
    assert(out.er3_delta == 4u);
    assert(out.dst_buf[0] == 0x4Du && out.dst_buf[3] == 0xFFu);
    assert(out.dst_buf[4] == 0xA5u && out.dst_buf[15] == 0xA5u);
}

static void test_raw_spi_all_256_bytes(void)
{
    unsigned v;
    for (v = 0; v < 256; ++v) {
        struct fram_io_input in;
        struct fram_io_result out;
        memset(&in, 0, sizeof(in));
        in.pfdr_init = 0x09u;
        in.data[0] = (uint8_t)v;

        in.op = FRAM_OP_SPI_WRITE_BYTE;
        fram_io_step(&in, &out);
        assert(out.event_count == 1u);
        assert(out.events[0].kind == FRAM_EV_TX_BYTE);
        assert(out.events[0].byte_val == (uint8_t)v);

        in.op = FRAM_OP_SPI_READ_BYTE;
        fram_io_step(&in, &out);
        assert(out.event_count == 1u);
        assert(out.events[0].kind == FRAM_EV_RX_BYTE);
        assert(out.ret_r0l == (uint8_t)v);
    }
}

int main(void)
{
    test_read_byte_protocol_and_wrap();
    test_write_block_protection_sequence();
    test_read_block_bounds_and_canary();
    test_raw_spi_all_256_bytes();
    puts("FRAM I/O model: host behavioral self-tests passed");
    return 0;
}
