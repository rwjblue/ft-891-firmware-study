/* The second PANEL logo caller also draws a registered name and voltage.
 * Reconstruct only its text preparation. The final font call, flush, hold
 * and message return are original ROM. This is not a callsign update. */
#include "panel_splash.h"

typedef unsigned char Byte;
typedef volatile Byte DisplayByte;
extern DisplayByte panel_geometry[], panel_name[], panel_frame[];
extern void panel_font(void), panel_legend_finish(void);

enum { X = 0, SHIFT = 3, LENGTH = 4, LINE = 11, TENTH = 16, BCD = 59 };

/* Use one register-relative base for neighboring display bytes rather than
 * materializing each absolute address. The empty constraint emits no code. */
static inline DisplayByte *base(DisplayByte *p)
{
    __asm__("" : "+r"(p));
    return p;
}

static inline void draw(DisplayByte *text, DisplayByte *page)
{
    /* This resident renderer takes ER1/ER2, and does NOT implement GCC's
     * callee-save convention. In particular it changes ER4, R5L and ER6. */
    register DisplayByte *src __asm__("r1") = text;
    register DisplayByte *dst __asm__("r2") = page;
    __asm__ volatile("jsr @_panel_font" : "+r"(src), "+r"(dst)
                     : : "r0", "r3", "r4", "r5", "r6", "memory", "cc");
}

void panel_legend(void) __attribute__((section(".legend")));
void panel_legend(void)
{
    Byte length = 10, x = 51;
    DisplayByte *end = panel_name + length;
    do {
        Byte c = *--end;
        if (c && c != ' ') break;
        x += 3; /* centered on a six-column pitch */
    } while (--length);
    if (length) {
        DisplayByte *g = base(panel_geometry);
        g[X] = x;
        g[SHIFT] = 5;
        g[LENGTH] = length;
        draw(panel_name, panel_frame + 4 * SPLASH_WIDTH);
    }

    DisplayByte *g = base(panel_geometry);
    DisplayByte *line = base(g + LINE);
    Byte tens = g[BCD] & 15u, digits = g[BCD + 1];
    line[0] = tens ? '0' + tens : 0;
    line[TENTH - LINE] = '0' + (digits & 15u);
    line[1] = '0' + (digits >> 4);
    g[X] = 133;
    g[SHIFT] = 0;
    g[LENGTH] = 2;
    draw(line, panel_frame + 5 * SPLASH_WIDTH);

    g = base(panel_geometry);
    panel_frame[5 * SPLASH_WIDTH + 145] = 0x20; /* decimal point */
    g[LINE] = g[TENTH];
    g[LINE + 1] = 'V';
    g[X] = 147;
    g[SHIFT] = 0;
    g[LENGTH] = 2; /* set again: the resident renderer consumes its parameters */
    panel_legend_finish();
}
