/* Private oracle and original C, side by side in synthetic H8 memory. */
#include "cw_width.h"

extern volatile unsigned char fixture_wdh, fixture_nar, fixture_normal,
                              fixture_narrow, fixture_status;
extern unsigned char fixture_select(void);
extern const unsigned short fixture_hz[17];
extern volatile unsigned char fixture_force, fixture_last;
extern unsigned char fixture_request(unsigned char code);

int main(void)
{
    static const unsigned char initial[] = {0, 128, 85, 170, 255};
    for (unsigned int flags = 0; flags < 4; ++flags) {
        for (unsigned int n = 0; n < 32; ++n) {
            for (unsigned int w = 0; w < 32; ++w) {
                const struct cw_settings s = {flags & 1, flags & 2, 224 | w, 160 | n};
                for (unsigned int i = 0; i < sizeof initial; ++i) {
                    unsigned char status = initial[i];
                    fixture_wdh = 0x55 | (s.wdh ? 2 : 0);
                    fixture_nar = 0x81 | (s.nar ? 32 : 0);
                    fixture_normal = s.normal;
                    fixture_narrow = s.narrow;
                    fixture_status = status;
                    unsigned char stock = fixture_select();
                    unsigned char model = cw_width_code(&s, &status);
                    if (stock != model) return 11;
                    if (fixture_status != status) return 12;
                    if (fixture_normal != s.normal || fixture_narrow != s.narrow) return 13;
                    if (fixture_wdh != (0x55 | (s.wdh ? 2 : 0))) return 14;
                    if (fixture_nar != (0x81 | (s.nar ? 32 : 0))) return 15;
                }
            }
        }
    }
    for (unsigned int code = 0; code < 32; ++code) {
        const struct cw_settings s = {1, 0, code, 0};
        for (unsigned int prev = 0; prev < 256; ++prev) {
            for (unsigned int force = 0; force < 2; ++force) {
                unsigned char last = prev, status = 0x55;
                fixture_force = 0x81 | (force ? 16 : 0);
                fixture_last = prev;
                unsigned char request = fixture_request(code);
                int submit = cw_width_request(&s, &status, &last, force);
                if (request != (submit ? 0x34 : 0)) return 17;
                if (last != fixture_last || status != 0x55) return 18;
            }
        }
    }
    for (unsigned int i = 0; i < 17; ++i)
        if (cw_width_hz(i) != fixture_hz[i]) return 16;
    return 0;
}
