/* Run MAIN 01-10's GPIO update through the inline PTT switch and return.
 * The Python driver supplies a digest-checked stock image on stdin. */
#include "h8sx.h"

#include <stdio.h>
#include <stdlib.h>

enum {
    UPDATE = 0x280dc, TABLE = 0x28342, RETURN_PC = 0x60000, STACK = 0xffc000,
    MODE = 0xff2070, CACHE = 0xff2014, TIMER = 0xff23d3,
    PD = 0xffff5c, PH = 0xfffba4, PM = 0xffee51,
    /* VFO input bits at 0xff2074 (rf_attenuator_flags) and 0xff2076 (preamp_and_tag_flags):
     *   bit 0 of 0xff2074: ATT ON (RA01) vs ATT OFF (RA00)
     *   bit 1 of 0xff2076: AMP1 ON / IPO OFF (PA01) vs AMP1 OFF / IPO ON (PA00) */
    OPT_ATT = 0x01, OPT_AMP_ON = 0x02,
    /* Port D (0xffff5c) output masks: */
    PD_CTCSS_LPF = 0x04, PD_LAMP = 0x08, AM = 0x10, FM = 0x20,
    PD_ATT = 0x40, PD_AMP1 = 0x80, PD_ATT_IPO_MASK = PD_ATT | PD_AMP1
};

/* Stock MAIN 01-10 collapses the four operator (ATT, IPO) states onto three
 * (PD6=ATT, PD7=AMP1) outputs and never holds (0, 0) steady:
 *   ATT=0, AMP=1 (normal RX / AMP1 ON) -> PD6=0, PD7=1 (0x80)
 *   ATT=0, AMP=0 (IPO-only)            -> PD6=1, PD7=1 (0xc0)
 *   ATT=1, AMP=1 (ATT-only)            -> PD6=1, PD7=1 (0xc0)
 *   ATT=1, AMP=0 (ATT + IPO)           -> PD6=1, PD7=0 (0x40) */
static unsigned att_ipo_port_d(unsigned att_on, unsigned amp_on)
{
    if (!att_on && amp_on) return PD_AMP1;          /* normal RX: (0, 1) */
    if (att_on && !amp_on) return PD_ATT;           /* ATT + IPO: (1, 0) */
    return PD_ATT | PD_AMP1;                        /* IPO-only or ATT-only: (1, 1) */
}
static uint8_t image[RETURN_PC];

struct trial {
    uint8_t stack[64], mode, controls, menu, options, cache, timer, pd, ph, pm;
    uint8_t writes[8];
    unsigned nd, nh, nm, nc, nt, modes, reads, index;
    int substitute;
};

static void unexpected(uint32_t addr)
{
    fprintf(stderr, "Unexpected GPIO access at %#x\n", addr);
    exit(1);
}

static uint8_t read8(void *ctx, uint32_t addr)
{
    struct trial *t = ctx;
    if (addr >= TABLE && addr < TABLE + 12) {
        t->reads++;
        t->index = addr - TABLE;
        if (t->substitute >= 0) return (uint8_t)t->substitute;
    }
    if (addr < sizeof(image)) return image[addr];
    if (addr >= STACK - sizeof(t->stack) && addr < STACK) return t->stack[STACK - addr - 1];
    switch (addr) {
    case PD: return t->pd;
    case PH: return t->ph;
    case PM: return t->pm;
    case CACHE: return t->cache;
    case MODE: t->modes++; return t->mode;
    case MODE + 4: return t->options;
    case MODE + 6: return t->options;
    case 0xff204e: return t->options;
    case 0xff2052: return t->options;
    case 0xff8e09: return t->options;
    case 0xff8d9e: return t->menu;
    case 0xff8d9f: return (uint8_t)~t->menu;
    case 0xff2055: return (t->controls & 1) ? 0xff : 0x7f;
    case 0xff2054: return (t->controls & 2) ? 0xff : 0xef;
    case 0xff2019: return (t->controls & 4) ? 0xff : 0xfd;
    case 0xff2011: return (t->controls & 8) ? 0xff : 0xbf;
    case 0xff2027: return (t->controls & 16) ? 0xff : 0x7f;
    default: unexpected(addr); return 0;
    }
}

static void write8(void *ctx, uint32_t addr, uint8_t value)
{
    struct trial *t = ctx;
    if (addr >= STACK - sizeof(t->stack) && addr < STACK) t->stack[STACK - addr - 1] = value;
    else if (addr == PD && t->nd < sizeof(t->writes)) t->pd = t->writes[t->nd++] = value;
    else if (addr == CACHE) { t->nc++; t->cache = value; }
    else if (addr == TIMER) { t->nt++; t->timer = value; }
    else if (addr == PH) { t->nh++; t->ph = value; }
    else if (addr == PM) { t->nm++; t->pm = value; }
    else unexpected(addr);
}

static unsigned ptt_bits(unsigned mode, uint8_t menu)
{
    /* The final switch uses the original ID, not the effective table index. */
    if (mode == 2 || mode == 3) return !(menu & 8) ? 0 : (menu & 4) ? 1 : 2;
    unsigned shift = mode == 5 ? 2 : mode < 6 ? 0 : mode < 8 ? 4 : 6;
    unsigned pair = (menu >> shift) & 3;
    return pair & 2 ? 1 : pair ? 2 : 0;
}

static int check(unsigned mode, unsigned controls, unsigned seed, unsigned opt, int substitute)
{
    struct trial t = {0};
    struct h8sx_cpu cpu;
    struct h8sx_bus bus = {.ctx = &t, .read8 = read8, .write8 = write8};
    unsigned effective = mode;
    if ((controls & 7) || ((controls & 24) == 24 && mode != 3)) effective = 2;
    unsigned select = effective == 5 ? FM : effective == 4 ? AM : 0;
    if (substitute >= 0) select = (substitute & 128) ? FM : (substitute & 64) ? AM : 0;
    t.substitute = substitute;
    t.mode = mode | (opt & 0xf0);
    t.controls = controls;
    t.menu = opt;
    /* Sweep the other inputs in a different order than the menu byte. */
    t.options = (uint8_t)(opt * 13u + 0x75u);
    t.cache = 0xa0 | seed;
    t.ph = 0x55;
    t.pm = 0xa1;
    t.pd = (seed << 4) | (opt & 0xcf);
    unsigned port = t.pd;
    h8sx_init(&cpu, bus);
    for (unsigned i = 0; i < 7; i++) cpu.er[i] = seed & 1 ? 0xa5a5a5a5u : 0;
    cpu.pc = UPDATE;
    cpu.er[7] = STACK - 4;
    h8sx_write32(&cpu, cpu.er[7], RETURN_PC);
    unsigned switches = 0, helpers = 0;
    for (unsigned i = 0; cpu.pc != RETURN_PC && i < 512; i++) {
        unsigned pc = cpu.pc;
        if (!(pc >= UPDATE && pc < TABLE) && !(pc >= 0x26952 && pc < 0x26996) &&
            !(pc >= 0x2a6aa && pc < 0x2a6c8)) return 0;
        if (pc == 0x2695c || pc == 0x2a6aa) {
            if ((cpu.er[0] & 255) != mode) return 0;
            if (pc == 0x2695c) helpers++;
            else switches++;
        }
        if (h8sx_step(&cpu) != H8SX_OK) {
            fprintf(stderr, "Unexpected H8 step at %#x\n", pc);
            return 0;
        }
    }
    unsigned options = t.options;
    unsigned att_on = (options & OPT_ATT) != 0;
    unsigned amp_on = (options & OPT_AMP_ON) != 0;
    unsigned front = att_ipo_port_d(att_on, amp_on);
    /* Cache in synth_change_flags (0xff2014) stores bit 1 = PD6 (ATT), bit 0 = PD7 (AMP1). */
    unsigned cache = ((front & PD_ATT) >> 5) | ((front & PD_AMP1) >> 7);
    unsigned changed = cache != seed;
    unsigned target = front | select | ((options & 7) == 3 ? PD_LAMP : 0) |
        ((options & 16) ? PD_CTCSS_LPF : 0) |
        ptt_bits(mode, (mode == 4 || mode == 5) ? t.menu : (uint8_t)~t.menu);
    /* Port D bits are written one at a time in order 6, 7, 5, 4, 3, 2, 1, 0.
     * In particular, ATT+IPO (0x40) -> normal RX / AMP1 (0x80) clears PD6 first,
     * briefly emitting (PD6=0, PD7=0) = 0x00 at write 0 before setting PD7 at write 1. */
    unsigned initial_att_ipo = port & PD_ATT_IPO_MASK;
    static const unsigned order[] = {6, 7, 5, 4, 3, 2, 1, 0};
    for (unsigned i = 0; i < 8; i++) {
        unsigned mask = 1u << order[i];
        port = (port & ~mask) | (target & mask);
        if (t.writes[i] != port) {
            fprintf(stderr, "Port D write %u: got %02x, expected %02x\n", i, t.writes[i], port);
            return 0;
        }
    }
    if (initial_att_ipo == PD_ATT && front == PD_AMP1 && (t.writes[0] & PD_ATT_IPO_MASK) != 0) {
        fprintf(stderr, "Expected transient (PD6=0,PD7=0) on ATT+IPO -> AMP1, got %02x\n",
                t.writes[0] & PD_ATT_IPO_MASK);
        return 0;
    }
    return cpu.pc == RETURN_PC && cpu.er[7] == STACK && helpers == 1 && switches == 1 &&
        t.modes == 2 && t.reads == 1 && t.index == effective && t.nd == 8 && t.pd == target &&
        t.nh == 1 && t.ph == (0x55 | (options & 0x80)) && t.nc == 2 * changed &&
        t.cache == (0xa0 | cache) && t.nm == changed && t.pm == (0xa1 | (changed << 2)) &&
        t.nt == changed && t.timer == 14 * changed;
}

int main(void)
{
    if (fread(image, 1, sizeof(image), stdin) != sizeof(image) || fgetc(stdin) != EOF) return 1;
    unsigned count = 0;
    for (unsigned mode = 0; mode < 10; mode++) {
        for (unsigned controls = 0; controls < 32; controls++) {
            for (unsigned seed = 0; seed < 4; seed++) {
                for (unsigned opt = 0; opt < 256; opt++) {
                    if (!check(mode, controls, seed, opt, -1)) {
                        fprintf(stderr, "GPIO mismatch: mode=%u flags=%u seed=%u options=%u\n",
                                mode, controls, seed, opt);
                        return 1;
                    }
                    count++;
                }
            }
        }
    }
    /* Change only the supplied GPIO table read for AM and FM. */
    for (unsigned mode = 4; mode <= 5; mode++) {
        for (int pair = 0; pair < 4; pair++) {
            if (!check(mode, 0, 1, 0x96, (pair << 6) | 63)) return 1;
        }
    }
    printf("MAIN 01-10 0x280dc: %u GPIO trials and eight table controls passed\n", count);
    return 0;
}
