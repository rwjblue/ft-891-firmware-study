#include "panel_splash.h"
#include <stdio.h>
#include <string.h>

static unsigned char mem[SPLASH_FB + 2], art[SPLASH_ART], state;
static unsigned int kicks;
static unsigned char expected_input, expected_first;
static int order_error;
void panel_splash_watchdog(void)
{
    ++kicks;
    if (state != expected_input || mem[1] != expected_first) order_error = 1;
}

/* Pixel-space specification, independent of the renderer's column masks. */
static const char *const letters[5][7] = {
    { "#...#", "##..#", "##..#", "#.#.#", "#..##", "#..##", "#...#" },
    { "..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###." },
    { "####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#" },
    { "#...#", "#...#", "#...#", "#.#.#", "#.#.#", "#.#.#", ".#.#." },
    { "..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.." },
};
static int pixel(unsigned int x, unsigned int y, int custom)
{
    if (x >= 34 && x < 126 && y >= 16 && y < 32) {
        unsigned int half = y < 24 ? 1 : 0;
        return (art[2 * (x - 34) + half] >> (y % 8)) & 1;
    }
    if (custom && y >= 34 && y < 41 && x >= 65 && x < 94) {
        unsigned int i = x - 65;
        return i % 6 < 5 && letters[i / 6][y - 34][i % 6] == '#';
    }
    return 0;
}

static int check(int custom, unsigned char incoming)
{
    state = incoming;
    expected_input = incoming;
    expected_first = mem[1];
    kicks = 0;
    panel_splash_draw(mem + 1, &state, art, custom);
    if (order_error || kicks != 1 || state != (incoming & 0xfe) || mem[0] != 0x81 || mem[961] != 0x42) return 1;
    for (unsigned int y = 0; y < 48; ++y) {
        for (unsigned int x = 0; x < 160; ++x) {
            if (((mem[1 + 160 * (y / 8) + x] >> (y % 8)) & 1) != pixel(x, y, custom)) return 2;
        }
    }
    return 0;
}

int main(void)
{
    mem[0] = 0x81; mem[961] = 0x42;
    for (unsigned int tag = 0; tag < 256; ++tag) {
        for (unsigned int x = 0; x < SPLASH_ART; ++x) art[x] = (unsigned char)(x * 37 + tag);
        memset(mem + 1, (int)tag, SPLASH_FB);
        if (check(0, (unsigned char)tag) || check(1, (unsigned char)tag) || check(0, (unsigned char)tag)) return 1;
    }
    puts("PANEL splash: 768 complete synthetic frames passed (baseline, callsign, redraw)");
    return 0;
}
