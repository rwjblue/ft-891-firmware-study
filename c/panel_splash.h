#ifndef FT891_PANEL_SPLASH_H
#define FT891_PANEL_SPLASH_H

enum { SPLASH_WIDTH = 160, SPLASH_PAGES = 6, SPLASH_FB = SPLASH_WIDTH * SPLASH_PAGES,
       SPLASH_COLS = 92, SPLASH_ART = 2 * SPLASH_COLS };

/* All buffers belong to the caller. Asset pairs are lower page, upper page.
 * The watchdog service is supplied by the target or the test fixture. */
void panel_splash_watchdog(void);
void panel_splash_clear(volatile unsigned char fb[SPLASH_FB], volatile unsigned char *state);
void panel_splash_draw(volatile unsigned char fb[SPLASH_FB], volatile unsigned char *state,
                       const unsigned char art[SPLASH_ART], int callsign);

#endif
