/* PANEL 01-01, original drawing entries only. This unit is built for H8SX,
 * not the host ABI. The private stock bitmap is a big-endian pair per column. */
#include "panel_splash.h"

typedef unsigned char Byte;
typedef unsigned short Column;
typedef char column_must_be_two_bytes[(sizeof(Column) == 2) ? 1 : -1];

extern const Column panel_columns[SPLASH_COLS];
extern volatile Byte panel_frame[SPLASH_FB], panel_state;

/* Section placement and all external data/service bindings are checked at link. */
void panel_fill(Byte value) __attribute__((section(".panel_fill")));
void panel_black(void) __attribute__((section(".panel_black")));
Column panel_logo(void) __attribute__((section(".panel_logo"), OS_Task));

/* The alternate stock entry enters this same loop with an all-ones byte.
 * Preserve the other lanes of the fill byte and 16-bit counter registers. */
void panel_fill(Byte value)
{
    register Byte pixel __asm__("r0") = value;
    register volatile Byte *dst __asm__("r1") = panel_frame;
    register unsigned short count __asm__("r2") = SPLASH_FB;
next_byte:
    *dst++ = pixel;
    /* This shared entry must retain the incoming carry, including for white
     * fill outside startup. GCC's word subtraction always clears it at exit. */
    __asm__ goto ("dec.w #1,%0\n\tbne %l[next_byte]"
                  : "+r"(count), "+r"(dst), "+r"(pixel) : : "cc" : next_byte);
}

void panel_black(void)
{
    panel_splash_watchdog();
    panel_state &= (Byte)~1u;
    panel_fill(0);
}

/* Stock does not push ER6: only its low byte changes. OS_Task suppresses the
 * GCC register-save convention here; the tested compiler also omits RTS.
 * The two inline assembly sites (six bytes) implement that return ABI. */
Column panel_logo(void)
{
    const unsigned left = (SPLASH_WIDTH - SPLASH_COLS) / 2;
    panel_black();

#ifdef PANEL_SPLASH_CALLSIGN
    /* The stock loop consumes its asset in ER1. A GCC pointer return in ER0
     * would destroy its live upper word. Both paths use an ordinary call
     * and return, never the caller's return address as a selector. */
    register const Column *src __asm__("r1");
    __asm__ volatile("jsr @_panel_title_source" : "=r"(src)
                     : : "r0", "r2", "r3", "r6", "memory", "cc");
#else
    register const Column *src __asm__("r1") = panel_columns;
#endif
    register volatile Byte *upper __asm__("r2") = panel_frame + 2 * SPLASH_WIDTH + left;
    register volatile Byte *lower __asm__("r3") = panel_frame + 3 * SPLASH_WIDTH + left;
    register Byte remaining __asm__("r6") = SPLASH_COLS;
    register Column pair __asm__("r0");
next_column:
    pair = *src++;
    *lower++ = (Byte)(pair >> 8);
    *upper++ = (Byte)pair;
    /* GCC's byte subtraction by one changes carry; DEC leaves it alone. */
    __asm__ goto ("dec.b %X0\n\tbne %l[next_column]"
                  : "+r"(remaining), "+r"(src), "+r"(upper), "+r"(lower), "+r"(pair)
                  : : "cc" : next_column);
    __asm__ volatile("rts" : : "r"(pair));
    return pair;
}
