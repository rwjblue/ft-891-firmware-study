#include <stdio.h>
#include <string.h>

/* Exercise the file-local rendering core against host memory, not the
 * target entry point's memory-mapped addresses. H8 tests call that entry. */
#include "../c/voltmeter_display.c"

/* Deliberately not the release artwork: each cell identifies the symbol
 * selected and the column within it. */
#define SAMPLE(n) {3 * (n) + 1, 3 * (n) + 2, 3 * (n) + 3}
const unsigned char font[12][3] = {
    SAMPLE(0), SAMPLE(1), SAMPLE(2), SAMPLE(3), SAMPLE(4), SAMPLE(5),
    SAMPLE(6), SAMPLE(7), SAMPLE(8), SAMPLE(9), SAMPLE(10), SAMPLE(11)
};

int main(void)
{
    unsigned char page[960], expected[960], bcd[2] = {1, 0x38};
    memset(page, 0xa5, sizeof page);
    memset(expected, 0xa5, sizeof expected);
    for (unsigned int tag = 0; tag < 256; ++tag) {
        unsigned char screen = (unsigned char)tag;
        if (screen == 0x20) continue;
        on_flush(page, &screen, bcd);
        if (memcmp(page, expected, sizeof page)) return 1;
    }

    unsigned char screen = 0x20;
    for (unsigned int sample = 0; sample < 65536; ++sample) {
        bcd[0] = (unsigned char)(sample >> 8);
        bcd[1] = (unsigned char)sample;
        const unsigned int ids[] = {
            (sample >> 8) % 16, (sample >> 4) % 16, 10, sample % 16, 11
        };
        for (unsigned int i = 0; i < 5; ++i) {
            unsigned char *cell = &expected[140 + i * 4];
            memset(cell, 0, 4);
            if (i == 0 && (ids[i] == 0 || ids[i] > 9)) continue;
            unsigned int glyph_id = i == 2 || i == 4 || ids[i] <= 9 ? ids[i] : 0;
            memcpy(cell, font[glyph_id], 3);
        }
        on_flush(page, &screen, bcd);
        if (memcmp(page, expected, sizeof page)) {
            fprintf(stderr, "display mismatch for %04x\n", sample);
            return 2;
        }
    }
    puts("Voltmeter display: all 65,536 input byte pairs and 255 inactive screens passed");
    return 0;
}
