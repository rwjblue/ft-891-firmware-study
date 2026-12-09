/* Exercise the fixed, linked display entry in simulator RAM; no radio I/O. */
typedef volatile unsigned char cell;
#define FB ((cell *)0xff24f6UL)
#define TAG (*(cell *)0xff2345UL)
#define TENS (*(cell *)0xff2a0fUL)
#define LOW (*(cell *)0xff2a10UL)
extern void volt_hook(void);
static volatile unsigned char step;

/* The published display entry calls the watchdog service, then jumps back
 * to the LCD flush. These stubs observe only the visit and its order. */
void __attribute__((section(".fixture_watchdog"))) watchdog_probe(void)
{
    step = step == 0 ? 1 : 255;
}
void __attribute__((section(".fixture_resume"))) resume_probe(void)
{
    step = step == 1 ? 2 : 255;
}
static int flushed(void)
{
    step = 0;
    volt_hook();
    return step == 2;
}

static unsigned char pattern(unsigned int i) { return (unsigned char)(0xa5 ^ i); }

static int outside_ok(void)
{
    for (unsigned int i = 0; i < 960; ++i)
        if ((i < 140 || i >= 160) && FB[i] != pattern(i)) return 0;
    return 1;
}

static int glyph(unsigned int x, unsigned char a, unsigned char b, unsigned char c)
{
    return FB[x] == a && FB[x+1] == b && FB[x+2] == c && FB[x+3] == 0;
}

int main(void)
{
    for (unsigned int i = 0; i < 960; ++i) FB[i] = pattern(i);
    TENS = 1; LOW = 0x38;
    for (unsigned int tag = 0; tag < 256; ++tag) {
        if (tag == 0x20) continue;
        TAG = tag;
        if (!flushed()) return 28;
        for (unsigned int i = 0; i < 960; ++i)
            if (FB[i] != pattern(i)) return 21;
    }
    TAG = 0x20;
    if (!flushed()) return 28;  /* 13.8V */
    if (!glyph(140, 18, 31, 16) || !glyph(144, 21, 21, 31)
        || !glyph(148, 0, 24, 0) || !glyph(152, 31, 21, 31)
        || !glyph(156, 15, 16, 15) || !outside_ok()) return 22;
    TENS = 0; LOW = 0x97;
    if (!flushed()) return 28;  /* 9.7V: the old tens digit must disappear */
    if (!glyph(140, 0, 0, 0) || !glyph(144, 23, 21, 31)
        || !glyph(148, 0, 24, 0) || !glyph(152, 1, 1, 31)
        || !glyph(156, 15, 16, 15) || !outside_ok()) return 23;
    for (unsigned int bad = 10; bad < 16; ++bad) {
        TENS = bad; LOW = 0x38;
        if (!flushed()) return 28;
        if (!glyph(140, 0, 0, 0) || !glyph(144, 21, 21, 31)) return 24;
        TENS = 1; LOW = (bad << 4) | 8;
        if (!flushed()) return 28;
        if (!glyph(144, 31, 17, 31) || !glyph(152, 31, 21, 31)) return 25;
        LOW = 0x30 | bad;
        if (!flushed()) return 28;
        if (!glyph(144, 21, 21, 31) || !glyph(152, 31, 17, 31)) return 26;
    }
    return outside_ok() ? 0 : 27;
}
