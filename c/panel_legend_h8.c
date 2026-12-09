/* The second logo caller also draws a name and voltage. The original
 * measured stage stops just before the last font call. The combined build
 * shares both voltage draws, then rejoins the same stock hold selection. */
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

#ifdef PANEL_SPLASH_CALLSIGN
extern const struct FontCall voltage_record;
static void voltage_pair(Byte x) __attribute__((section(".volts"), OS_Task, used, noinline));
static void voltage_pair(Byte x)
{
    /* The resident descriptor loader consumes ER5. Preserve its value for
     * the font call; the loader leaves ER3 alone and supplies ER1/ER2. */
    __asm__ volatile("mov.l er5,er3\n\tmov.l %0,er5\n\tjsr @_load_text\n\tmov.l er3,er5"
                     : : "i"(&voltage_record) : "r1", "r2", "r3", "cc", "memory");
    panel_geometry[X] = x;
    __asm__ volatile("jmp @_panel_font" : : : "memory");
}

void panel_legend(void) __attribute__((section(".legend"), OS_Task));
#else
void panel_legend(void) __attribute__((section(".legend")));
#endif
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
    DisplayByte *line = g + LINE;
#ifndef PANEL_SPLASH_CALLSIGN
    line = base(line);
#endif
    Byte tens = g[BCD] & 15u, digits = g[BCD + 1];
    line[0] = tens ? '0' + tens : 0;
    line[TENTH - LINE] = '0' + (digits & 15u);
    line[1] = '0' + (digits >> 4);
#ifdef PANEL_SPLASH_CALLSIGN
    /* With two characters, the resident font returns ER1 pointing at the
     * second character (not one beyond it) and ER2 at the same page. */
    register Byte x0 __asm__("r0") = 133;
    register DisplayByte *last __asm__("r1"), *page __asm__("r2");
    __asm__ volatile("jsr @_voltage_pair" : "+r"(x0), "=r"(last), "=r"(page)
                     : : "r3", "r4", "r5", "r6", "cc", "memory");
    page[145] = 0x20;
    last[-1] = last[TENTH - LINE - 1];
    last[0] = 'V';
    x0 = 147;
    __asm__ volatile("jsr @_voltage_pair" : "+r"(x0)
                     : : "r1", "r2", "r3", "r4", "r5", "r6", "cc", "memory");
    __asm__ volatile("jmp @_panel_legend_finish" : : : "memory");
    __builtin_unreachable();
#else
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
#endif
}
