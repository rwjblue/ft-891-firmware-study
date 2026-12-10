/* Original C99 behavioral model of MAIN 01-10 SPI FRAM I/O (0x003762-0x003987). */
#include "fram_io.h"

#include <string.h>

static void log_event(struct fram_io_result *out, uint8_t kind, uint8_t val,
                      uint8_t pfdr, uint8_t ier)
{
    if (out->event_count < FRAM_IO_MAX_EVENTS) {
        struct fram_spi_event *ev = &out->events[out->event_count++];
        ev->kind = kind;
        ev->byte_val = val;
        ev->pfdr = pfdr;
        ev->ier = ier;
    }
}

static void spi_tx_byte(struct fram_io_result *out, uint8_t *pfdr, uint8_t ier,
                        uint8_t byte_val)
{
    /* Each bit sets/clears MOSI (PF1), drops SCK (PF3=0) where the wire-level
     * monitor samples MOSI, then raises SCK (PF3=1). On the last bit (bit 0),
     * PF1 holds (byte_val & 1) and SCK is 0 at the sampling point. */
    uint8_t pf_sample = (uint8_t)(*pfdr & ~(FRAM_PF_MOSI_BIT | FRAM_PF_SCK_BIT));
    if (byte_val & 0x01u) {
        pf_sample |= FRAM_PF_MOSI_BIT;
    }
    log_event(out, FRAM_EV_TX_BYTE, byte_val, pf_sample, ier);

    /* After bit 0, SCK returns high (PF3=1) while MOSI stays at bit 0. */
    *pfdr = (uint8_t)(pf_sample | FRAM_PF_SCK_BIT);
}

static uint8_t spi_rx_byte(struct fram_io_result *out, uint8_t *pfdr,
                           uint8_t ier, uint8_t rx_val)
{
    /* fram_spi_read_byte leaves MOSI unchanged, clears SCK=0 (sampling point),
     * shifts in MISO, then raises SCK=1. */
    uint8_t pf_sample = (uint8_t)(*pfdr & ~FRAM_PF_SCK_BIT);
    log_event(out, FRAM_EV_RX_BYTE, rx_val, pf_sample, ier);
    *pfdr = (uint8_t)(pf_sample | FRAM_PF_SCK_BIT);
    return rx_val;
}

static void spi_cs_high_delay(struct fram_io_result *out, uint8_t pfdr,
                              uint8_t ier)
{
    log_event(out, FRAM_EV_CS_HIGH_DELAY, 0u, pfdr, ier);
}

void fram_io_step(const struct fram_io_input *in, struct fram_io_result *out)
{
    uint8_t ier = in->ier_init;
    uint8_t pfdr = in->pfdr_init;
    uint16_t r1 = in->addr;
    uint16_t r2 = in->count;
    uint16_t er3_delta = 0u;
    uint8_t ret_r0l = 0u;
    uint8_t count = in->count;
    uint8_t i;

    memset(out, 0, sizeof(*out));
    memset(out->dst_buf, 0xA5, sizeof(out->dst_buf));
    out->saved_regs_ok = 1u;

    if (count == 0u || count > FRAM_IO_MAX_LEN) {
        count = 1u;
    }

    switch (in->op) {
    case FRAM_OP_READ_BYTE:
        ier = (uint8_t)(ier & ~FRAM_IER_IRQ2_BIT);
        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_READ);
        spi_tx_byte(out, &pfdr, ier, (uint8_t)(r1 >> 8));
        spi_tx_byte(out, &pfdr, ier, (uint8_t)(r1 & 0xFFu));
        ret_r0l = spi_rx_byte(out, &pfdr, ier, in->data[0]);
        r1 = (uint16_t)(r1 + 1u);
        pfdr = (uint8_t)(pfdr | FRAM_PF_CS_BIT);
        ier = (uint8_t)(ier | FRAM_IER_IRQ2_BIT);
        break;

    case FRAM_OP_READ_BLOCK:
        out->wdog_count = 1u;
        ier = (uint8_t)(ier & ~FRAM_IER_IRQ2_BIT);
        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_READ);
        spi_tx_byte(out, &pfdr, ier, (uint8_t)(r1 >> 8));
        spi_tx_byte(out, &pfdr, ier, (uint8_t)(r1 & 0xFFu));
        for (i = 0u; i < count; ++i) {
            ret_r0l = spi_rx_byte(out, &pfdr, ier, in->data[i]);
            r1 = (uint16_t)(r1 + 1u);
            out->dst_buf[i] = ret_r0l;
            er3_delta++;
            r2 = (uint16_t)(r2 - 1u);
        }
        pfdr = (uint8_t)(pfdr | FRAM_PF_CS_BIT);
        ier = (uint8_t)(ier | FRAM_IER_IRQ2_BIT);
        break;

    case FRAM_OP_WRITE_BYTE:
        ier = (uint8_t)(ier & ~FRAM_IER_IRQ2_BIT);
        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WREN);
        pfdr = (uint8_t)(pfdr | FRAM_PF_WP_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WRSR);
        spi_tx_byte(out, &pfdr, ier, FRAM_SR_UNPROTECT);
        pfdr = (uint8_t)(pfdr | FRAM_PF_CS_BIT);
        spi_cs_high_delay(out, pfdr, ier);

        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WRITE);
        spi_tx_byte(out, &pfdr, ier, (uint8_t)(r1 >> 8));
        spi_tx_byte(out, &pfdr, ier, (uint8_t)(r1 & 0xFFu));
        spi_tx_byte(out, &pfdr, ier, in->data[0]);
        r1 = (uint16_t)(r1 + 1u);
        pfdr = (uint8_t)(pfdr | FRAM_PF_CS_BIT);
        spi_cs_high_delay(out, pfdr, ier);

        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WRSR);
        spi_tx_byte(out, &pfdr, ier, FRAM_SR_PROTECT);
        pfdr = (uint8_t)(pfdr & ~FRAM_PF_WP_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WRDI);
        pfdr = (uint8_t)(pfdr | FRAM_PF_CS_BIT);
        ier = (uint8_t)(ier | FRAM_IER_IRQ2_BIT);
        /* fram_spi_write_byte shifts r0l left 8 times, leaving r0l == 0. */
        ret_r0l = 0u;
        break;

    case FRAM_OP_WRITE_BLOCK:
        out->wdog_count = 1u;
        ier = (uint8_t)(ier & ~FRAM_IER_IRQ2_BIT);
        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WREN);
        pfdr = (uint8_t)(pfdr | FRAM_PF_WP_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WRSR);
        spi_tx_byte(out, &pfdr, ier, FRAM_SR_UNPROTECT);
        pfdr = (uint8_t)(pfdr | FRAM_PF_CS_BIT);
        spi_cs_high_delay(out, pfdr, ier);

        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WRITE);
        spi_tx_byte(out, &pfdr, ier, (uint8_t)(r1 >> 8));
        spi_tx_byte(out, &pfdr, ier, (uint8_t)(r1 & 0xFFu));
        for (i = 0u; i < count; ++i) {
            spi_tx_byte(out, &pfdr, ier, in->data[i]);
            er3_delta++;
            r1 = (uint16_t)(r1 + 1u);
            r2 = (uint16_t)(r2 - 1u);
        }
        pfdr = (uint8_t)(pfdr | FRAM_PF_CS_BIT);
        spi_cs_high_delay(out, pfdr, ier);

        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WRSR);
        spi_tx_byte(out, &pfdr, ier, FRAM_SR_PROTECT);
        pfdr = (uint8_t)(pfdr & ~FRAM_PF_WP_BIT);
        spi_tx_byte(out, &pfdr, ier, FRAM_CMD_WRDI);
        pfdr = (uint8_t)(pfdr | FRAM_PF_CS_BIT);
        ier = (uint8_t)(ier | FRAM_IER_IRQ2_BIT);
        ret_r0l = 0u;
        break;

    case FRAM_OP_SPI_WRITE_BYTE:
        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        spi_tx_byte(out, &pfdr, ier, in->data[0]);
        ret_r0l = 0u;
        break;

    case FRAM_OP_SPI_READ_BYTE:
        pfdr = (uint8_t)(pfdr & ~FRAM_PF_CS_BIT);
        ret_r0l = spi_rx_byte(out, &pfdr, ier, in->data[0]);
        break;

    default:
        break;
    }

    out->ret_r0l = ret_r0l;
    out->final_ier = ier;
    out->final_pfdr = pfdr;
    out->final_r1 = r1;
    out->final_r2 = r2;
    out->er3_delta = er3_delta;
}
