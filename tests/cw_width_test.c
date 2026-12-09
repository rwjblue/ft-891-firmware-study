#include "cw_width.h"

/* No libc; the same self-test can run on the host or in an H8 CPU simulator.
 * Enumerate independent normal/narrow codes, high bits on the saved fields,
 * all flag branches, and a mix of preexisting status bits. */
int main(void)
{
    static const unsigned char initial[] = {0, 128, 85, 170, 255};
    for (unsigned int flags = 0; flags < 4; ++flags) {
        for (unsigned int n = 0; n < 32; ++n) {
            for (unsigned int w = 0; w < 32; ++w) {
                const struct cw_settings s = {flags & 1, flags & 2, 224 | w, 160 | n};
                unsigned char expected[] = {15, w, 9, n};
                for (unsigned int i = 0; i < sizeof initial; ++i) {
                    unsigned char status = initial[i];
                    if (cw_width_code(&s, &status) != expected[flags]) return 1;
                    if (status != (flags == 3 ? (initial[i] | 128) : initial[i])) return 2;
                }
            }
        }
    }
    /* A narrow selection sets but a later disabled/normal selection doesn't
     * clear the marker. The saved fields survive both calls. */
    struct cw_settings seq = {1, 1, 11, 4};
    unsigned char latch = 0x25;
    if (cw_width_code(&seq, &latch) != 4 || latch != 0xa5) return 6;
    seq.wdh = seq.nar = 0;
    if (cw_width_code(&seq, &latch) != 15 || latch != 0xa5) return 7;
    if (seq.normal != 11 || seq.narrow != 4) return 8;
    /* Replay the MAIN-only return cases: normal, narrow, unchanged and forced.
     * Selection (including its status side effect) happens before cache check. */
    seq.wdh = 1;
    unsigned char last = 0xff;
    if (!cw_width_request(&seq, &latch, &last, 0) || last != 11) return 9;
    if (cw_width_request(&seq, &latch, &last, 0) || last != 11) return 10;
    if (!cw_width_request(&seq, &latch, &last, 1) || last != 11) return 11;
    seq.nar = 1; last = 4; latch = 0x25;
    if (cw_width_request(&seq, &latch, &last, 0) || latch != 0xa5) return 12;
    seq.wdh = 0;
    if (!cw_width_request(&seq, &latch, &last, 0) || last != 9) return 13;
    if (cw_width_hz(4) != 250 || cw_width_hz(11) != 1200) return 3;
    if (cw_width_hz(9) != 500 || cw_width_hz(15) != 2400) return 4;
    if (cw_width_hz(16) != 3000 || cw_width_hz(17) || cw_width_hz(255)) return 5;
    return 0;
}
