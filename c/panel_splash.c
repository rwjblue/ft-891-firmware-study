#include "panel_splash.h"

/* Original 5x7 lettering: top pixel in bit 0. No stock artwork here. */
static const unsigned char lettering[5][5] = {
    { 0x7f, 0x06, 0x08, 0x30, 0x7f }, /* N */
    { 0x00, 0x42, 0x7f, 0x40, 0x00 }, /* 1 */
    { 0x7f, 0x09, 0x19, 0x29, 0x46 }, /* R */
    { 0x3f, 0x40, 0x38, 0x40, 0x3f }, /* W */
    { 0x20, 0x40, 0x41, 0x3f, 0x01 }, /* J */
};

void panel_splash_clear(volatile unsigned char fb[SPLASH_FB], volatile unsigned char *state)
{
    panel_splash_watchdog();
    *state &= (unsigned char)~1u;
    for (unsigned int i = 0; i < SPLASH_FB; ++i) fb[i] = 0;
}

void panel_splash_draw(volatile unsigned char fb[SPLASH_FB], volatile unsigned char *state,
                       const unsigned char art[SPLASH_ART], int callsign)
{
    panel_splash_clear(fb, state);
    const unsigned int left = (SPLASH_WIDTH - SPLASH_COLS) / 2;
    for (unsigned int x = 0; x < SPLASH_COLS; ++x) {
        fb[3 * SPLASH_WIDTH + left + x] = *art++;
        fb[2 * SPLASH_WIDTH + left + x] = *art++;
    }
    if (callsign) {
        /* 29 columns centered at x=65. Row 34 is bit 2 of page 4;
         * the last glyph row belongs to page 5, not to page 4. */
        for (unsigned int n = 0; n < 5; ++n) {
            for (unsigned int c = 0; c < 5; ++c) {
                unsigned int x = (SPLASH_WIDTH - 29) / 2 + 6 * n + c;
                unsigned char bits = lettering[n][c];
                fb[4 * SPLASH_WIDTH + x] = (unsigned char)(bits << 2);
                fb[5 * SPLASH_WIDTH + x] = bits >> 6;
            }
        }
    }
}
