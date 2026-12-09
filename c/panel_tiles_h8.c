/* Typed, read-only data for the two PANEL logo presentations. No vendor art. */
#include "panel_letters.h"
#include "panel_splash.h"

typedef unsigned char Byte;
extern volatile Byte panel_frame[], panel_geometry[];
extern const Byte wide_glyph_bank[];

struct __attribute__((packed)) FontCall {
    Byte x, shift;
    volatile Byte *page, *text;
    Byte count;
};
typedef char text_record_must_be_eleven_bytes[(sizeof(struct FontCall) == 11) ? 1 : -1];

/* Both draws use this text buffer; the second selects its own x coordinate. */
const struct FontCall voltage_record __attribute__((section(".voltage"))) =
    { 133, 0, panel_frame + 5 * SPLASH_WIDTH, panel_geometry + 11, 2 };

/* Five individual glyphs, not a replacement splash bitmap. The upper six
 * pixels align with the first page, the seventh pixel is in bit 0; bit 1
 * marks the last column of a cell. The writer supplies the four gaps. */
#define INK(c) ((((c) << 2) & 0xfc) | ((c) >> 6))
#define CELL(a,b,c,d,e) INK(a), INK(b), INK(c), INK(d), (INK(e) | 2)
const Byte title_glyphs[25] __attribute__((section(".ink"))) = { PANEL_N1RWJ(CELL) };

/* The indicator's existing descriptor still reads 41 blank columns: an
 * immutable view inside six mapped, seven-column blank glyphs. Its visible
 * phase, the font itself and the power-on bitmap are never replaced. */
const Byte *const off_columns __attribute__((section(".blank_view"))) = wide_glyph_bank + 98 * 7;
