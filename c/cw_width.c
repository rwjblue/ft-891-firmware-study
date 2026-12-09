#include "cw_width.h"

unsigned char cw_width_code(const struct cw_settings *s, unsigned char *status)
{
    if (!s->wdh) return s->nar ? 9 : 15;
    if (!s->nar) return s->normal & 31;
    *status |= 128;
    return s->narrow & 31;
}

int cw_width_request(const struct cw_settings *s, unsigned char *status,
                     unsigned char *last_queued, unsigned char force)
{
    unsigned char code = cw_width_code(s, status);
    if (!force && code == *last_queued) return 0;
    *last_queued = code;
    return 1;
}

unsigned short cw_width_hz(unsigned char code)
{
    static const unsigned short hz[] = {
        50, 100, 150, 200, 250, 300, 350, 400, 450, 500,
        800, 1200, 1400, 1700, 2000, 2400, 3000
    };
    return code < sizeof hz / sizeof *hz ? hz[code] : 0;
}
