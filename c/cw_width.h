/* Observable CW selector behavior, stock MAIN 01-10. Not the stock binary ABI. */
#ifndef FT891_CW_WIDTH_H
#define FT891_CW_WIDTH_H

struct cw_settings {
    unsigned char wdh, nar;           /* Boolean inputs */
    unsigned char normal, narrow;    /* Saved width fields; low five bits are code */
};

/* Preserve all status bits except the observed set-only narrow marker. */
unsigned char cw_width_code(const struct cw_settings *settings, unsigned char *status);

/* Model the CW request decision only. A true result means MAIN would submit
 * the code to its outbound queue; it does not mean the DSP accepted it. */
int cw_width_request(const struct cw_settings *settings, unsigned char *status,
                     unsigned char *last_queued, unsigned char force);

/* Return nominal Hz for the 17 documented codes, or zero for an unknown code.
 * Zero is this library's sentinel, not an inferred firmware behavior. */
unsigned short cw_width_hz(unsigned char code);
#endif
