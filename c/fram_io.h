/* Original behavioral C model of MAIN 01-10 SPI FRAM byte and block I/O.
 *
 * Models the six routines in 0x003762-0x003987 (550 bytes):
 *   - fram_read_byte      (0x003762)
 *   - fram_read_block     (0x00379c)
 *   - fram_write_byte     (0x0037e2)
 *   - fram_write_block    (0x00387c)
 *   - fram_spi_write_byte (0x00391c)
 *   - fram_spi_read_byte  (0x003954)
 */
#ifndef FT891_FRAM_IO_H
#define FT891_FRAM_IO_H

#include <stdint.h>

enum fram_io_op {
    FRAM_OP_READ_BYTE = 0,
    FRAM_OP_READ_BLOCK = 1,
    FRAM_OP_WRITE_BYTE = 2,
    FRAM_OP_WRITE_BLOCK = 3,
    FRAM_OP_SPI_WRITE_BYTE = 4,
    FRAM_OP_SPI_READ_BYTE = 5
};

enum fram_spi_event_kind {
    FRAM_EV_TX_BYTE = 1,
    FRAM_EV_RX_BYTE = 2,
    FRAM_EV_CS_HIGH_DELAY = 3
};

#define FRAM_IO_MAX_LEN 16
#define FRAM_IO_MAX_EVENTS 28

/* Port F data register (io_pfdr @ 0xffff5e) bit assignments. */
#define FRAM_PF_CS_BIT   0x01u /* Active-low chip select (/CS) */
#define FRAM_PF_MOSI_BIT 0x02u /* Master out, slave in (MOSI) */
#define FRAM_PF_WP_BIT   0x04u /* Active-low write protect (/WP) */
#define FRAM_PF_SCK_BIT  0x08u /* SPI clock (SCK, idle high) */

/* Interrupt enable register low byte (io_ier+1 @ 0xffff35). */
#define FRAM_IER_IRQ2_BIT 0x04u

/* SPI FRAM opcodes and status register values. */
#define FRAM_CMD_WRSR 0x01u
#define FRAM_CMD_WRITE 0x02u
#define FRAM_CMD_READ 0x03u
#define FRAM_CMD_WRDI 0x04u
#define FRAM_CMD_WREN 0x06u
#define FRAM_SR_UNPROTECT 0x02u /* WEL=1, BP1=0, BP0=0 */
#define FRAM_SR_PROTECT   0x0Eu /* WEL=1, BP1=1, BP0=1 */

struct fram_spi_event {
    uint8_t kind;
    uint8_t byte_val;
    uint8_t pfdr;
    uint8_t ier;
};

struct fram_io_input {
    uint8_t op;
    uint8_t count;
    uint16_t addr;
    uint8_t ier_init;
    uint8_t pfdr_init;
    uint8_t r0h_init;
    uint8_t data[FRAM_IO_MAX_LEN];
};

struct fram_io_result {
    uint8_t ret_r0l;
    uint8_t final_ier;
    uint8_t final_pfdr;
    uint8_t wdog_count;
    uint16_t final_r1;
    uint16_t final_r2;
    uint16_t er3_delta;
    uint8_t saved_regs_ok;
    uint8_t event_count;
    uint8_t dst_buf[FRAM_IO_MAX_LEN];
    struct fram_spi_event events[FRAM_IO_MAX_EVENTS];
};

void fram_io_step(const struct fram_io_input *in, struct fram_io_result *out);

#endif
