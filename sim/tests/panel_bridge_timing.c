/* Test-only wire clock for verify_panel_bridge.py. Boot normally, then run
 * MAIN alone: the board's normal slice pump queues input and immediately
 * frees TDR. Neither behavior can test a polled receiver for overrun. */
#include "ft891_board.h"

static struct ft891_board board, ready;

enum { TDRE = 0x80, RDRF = 0x40, ORER = 0x20, TEND = 4, BIT = 16 };

static int polled(const struct ft891_sci *s)
{
    return s->smr == 8 && s->brr == 0x23 && s->scr == 0x30 &&
           s->scmr == 0xf2 && (s->ssr & 0xf8) == TDRE;
}

int bridge_boot(const uint8_t *main_image, const uint8_t *peer, size_t peer_len)
{
    ft891_board_init(&board);
    ft891_board_load_main_flash(&board, main_image, FT891_FLASH_SIZE);
    ft891_board_load_panel_flash(&board, peer, peer_len);
    ft891_board_reset(&board);
    if (ft891_board_step_ms(&board, 7000)) return -1;
    if (!(board.main_mcu.ram[0xff204c - FT891_RAM_BASE] & 2)) return -2;
    if (!polled(&board.main_sci4)) return -3;
    if (!polled(&board.main_sci5)) return -4;
    ready = board; /* restore to the same address: CPU bus contexts point here */
    return 0;
}

/* One tick = 1/16 nominal bit. period is the spacing of completed incoming
 * characters. lead varies when TDRE returns relative to the end of the
 * outgoing frame. No timer interrupts, clock jitter or USB model. */
int bridge_burst(const uint8_t *frame, unsigned len, unsigned period,
                 unsigned lead, int from_host, int one_stop_tx,
                 unsigned *overrun, unsigned *error_path)
{
    struct h8sx_cpu *cpu = &board.main_mcu.cpu;
    struct ft891_sci *in = from_host ? &board.main_sci4 : &board.main_sci5;
    struct ft891_sci *out = from_host ? &board.main_sci5 : &board.main_sci4;
    /* Counterfactual shifter only; never change the image or its registers. */
    unsigned tx_ticks = (one_stop_tx ? 10 : 11) * BIT;
    unsigned sent = 0, end = 0;
    board = ready;
    *overrun = *error_path = 0;
    for (unsigned t = 0; t < (len + 6) * 11 * BIT; ++t) {
        if (t % period == 0 && t / period < len && !*overrun) {
            if (in->ssr & RDRF) {
                in->ssr |= ORER; /* RDR still holds the prior character */
                *overrun = t / period + 1;
            } else {
                in->rdr = frame[t / period];
                in->ssr |= RDRF;
            }
        }
        if (out->tx_busy && t + lead >= end) {
            /* Transfer TDR to the shifter. Drain the simulator's trace FIFO
             * here so its 512-byte capacity never limits a long read. */
            if (out->tx_count != 1 || sent >= len || out->tdr != frame[sent]) return -1;
            ++sent;
            out->tx_head = out->tx_tail;
            out->tx_count = out->tx_busy = 0;
            out->ssr |= TDRE;
            end = (t > end ? t : end) + tx_ticks;
        }
        if (t >= end && !out->tx_busy) out->ssr |= TEND;
        /* Same nominal instruction budget as RadioSim (~11.06 M/s). */
        for (unsigned i = 0; i < 36; ++i) {
            if (cpu->pc == 0x263e8) *error_path = 1;
            if (h8sx_step(cpu) != H8SX_OK) return -2;
        }
    }
    return (int)sent;
}
