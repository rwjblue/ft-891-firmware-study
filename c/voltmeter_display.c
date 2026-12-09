/* Alternative implementation of the 891flash voltmeter display contract.
 * The release supplies the font as read-only data; no upstream code is
 * linked into this translation unit. One cell is three columns and a gap. */
extern const unsigned char font[12][3];
enum { CELL = 4, DOT = 10, VOLTS = 11 };

static void paint(volatile unsigned char *out, int symbol)
{
    const unsigned char *bitmap = font[symbol];
    for (int column = 0; column < CELL - 1; ++column)
        out[column] = bitmap[column];
    out[sizeof font[0]] = 0;
}

static unsigned char digit(unsigned char nibble)
{
    return nibble < 10 ? nibble : 0;
}

static inline void draw(volatile unsigned char *line, unsigned char tens,
                        unsigned char packed)
{
    unsigned char integral = packed >> 4;
    unsigned char fraction = packed & 15;
    tens = digit(tens);
    integral = digit(integral);
    fraction = digit(fraction);

    if (tens == 0) {
        for (unsigned int column = 0; column != CELL; ++column) line[column] = 0;
    } else {
        paint(line, tens);
    }
    paint(line + CELL, integral);
    paint(line + 2 * CELL, DOT);
    paint(line + 3 * CELL, fraction);
    paint(line + 4 * CELL, VOLTS);
}

static inline void on_flush(volatile unsigned char *page,
                            const volatile unsigned char *tag,
                            const volatile unsigned char *bcd)
{
    if (*tag != 0x20) return;
    unsigned char tens = bcd[0] & 15;
    unsigned char packed = bcd[1];
    draw(page + 140, tens, packed);
}

void volt_overlay(void)
{
    on_flush((volatile unsigned char *)0xff24f6UL,
             (const volatile unsigned char *)0xff2345UL,
             (const volatile unsigned char *)0xff2a0fUL);
}
