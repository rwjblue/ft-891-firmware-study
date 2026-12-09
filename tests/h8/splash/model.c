/* Simulation-only entry. The linker places code and the test asset outside
 * the radio image; it does not replace a stock function or generate an update. */
#include "panel_splash.h"

extern volatile unsigned char framebuffer[SPLASH_FB], display_state;
extern const unsigned char test_asset[SPLASH_ART], with_callsign;

void run_model(void)
{
    panel_splash_draw(framebuffer, &display_state, test_asset, with_callsign);
}

/* Separate fixture entry: damage exactly one pixel after the real C returns.
 * The regular validator must reject the observation for the pixel mismatch. */
void run_wrong_pixel(void)
{
    run_model();
    framebuffer[5 * SPLASH_WIDTH + 65] ^= 1;
}
