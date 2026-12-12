/* Exercise the mock's receiver, not a second copy of its opcode ranges. */
#include "dsp_mock.h"
#include <stdio.h>

int main(void)
{
    struct ft891_dsp_mock dsp;
    unsigned op;
    for (op = 0; op < 128; ++op) {
        uint8_t ack;
        ft891_dsp_init(&dsp);
        ft891_dsp_rx_byte(&dsp, (uint8_t)op);
        ft891_dsp_rx_byte(&dsp, 0x5a);
        ft891_dsp_rx_byte(&dsp, 0xa5);
        if (!ft891_dsp_pop_tx(&dsp, &ack) || ack != 0x06 ||
            (dsp.state.regs[op] != 0 && dsp.state.regs[op] != 0xa55a)) {
            return 1;
        }
        putchar(dsp.state.regs[op] == 0xa55a);
    }
    return 0;
}
