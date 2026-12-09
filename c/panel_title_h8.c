/* PANEL 01-01: the startup-only part of the shared logo draw. */
#include "panel_splash.h"

typedef unsigned char Byte;
extern volatile Byte panel_tag, panel_frame[];
extern const unsigned short panel_columns[];
extern const Byte title_glyphs[5 * 5];

void panel_title_source(void) __attribute__((section(".caption"), OS_Task));
void panel_title_source(void)
{
    /* Both the zero tag and the complete name/voltage request must keep
     * the incoming carry and half-carry. Stock only consumes R6L. */
    register Byte flags __asm__("r6");
    __asm__ volatile("stc ccr,%X0" : "=r"(flags));
    if (!panel_tag) {
        const unsigned left = (SPLASH_WIDTH - (5 * 5 + 4)) / 2;
        const Byte *src = title_glyphs;
        volatile Byte *dst = panel_frame + 4 * SPLASH_WIDTH + left;
        do {
            Byte column = *src++;
            dst[SPLASH_WIDTH] = column & 1; /* final row on page 5 */
            *dst++ = column & 0xfc;         /* two blank rows above */
            if (column & 2) ++dst;          /* next glyph, one clear column */
        } while (src != title_glyphs + sizeof title_glyphs);
    }
    register const unsigned short *asset __asm__("r1") = panel_columns;
    __asm__ volatile("ldc %X0,ccr\n\trts" : : "r"(flags), "r"(asset) : "cc");
}
