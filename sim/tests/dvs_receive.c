/* MAIN 01-10: deliver synthetic DSP notifications through the stock RXI2 vector.
 * The driver verifies the MAIN digest. No SCI timing or DSP mock. */
#include "h8sx.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
    END = 0x60000, TOP = 0xffc000, RX = 0x2031e, DISPATCH = 0x203de, HANDLER = 0x2046c,
    DVS = 0xff2041, LINK = 0xff202c, CHANNEL = 0xff242f, EXPECT = 0xff2d43,
    TIMER = 0xff2e82, FIRST = 0xff2e83, SECOND = 0xff2e84,
    SSR = 0xffff64, RDR = 0xffff65, SYNTH = 0xff2012, BOOT = 0xff200e,
    MAJOR = 0xff2004, MINOR = 0xff2005, A2 = 0xff2d46, METER = 0xff2d49
};
static uint8_t image[END];

struct fixture {
    uint8_t stack[64];
    uint8_t data, status, link, expect, timer, first, second, flags, channel;
    uint8_t synth, major, minor, a2[2], meter;
    unsigned writes, dispatch, handler, store_a2, rdr_reads, ssr_reads;
    struct { unsigned addr; uint8_t value; } trace[16];
};

static uint8_t *storage(struct fixture *f, uint32_t addr)
{
    if (addr >= TOP - sizeof(f->stack) && addr < TOP)
        return &f->stack[addr - (TOP - sizeof(f->stack))];
    switch (addr) {
    case SSR: return &f->status;
    case LINK: return &f->link;
    case EXPECT: return &f->expect;
    case TIMER: return &f->timer;
    case FIRST: return &f->first;
    case SECOND: return &f->second;
    case DVS: return &f->flags;
    case SYNTH: return &f->synth;
    case MAJOR: return &f->major;
    case MINOR: return &f->minor;
    case A2: case A2 + 1: return &f->a2[addr - A2];
    case METER: return &f->meter;
    default: fprintf(stderr, "unexpected RXI2 address %x\n", addr); exit(1);
    }
}

static uint8_t read8(void *ctx, uint32_t addr)
{
    struct fixture *f = ctx;
    if (addr < END) return image[addr];
    if (addr == CHANNEL) return f->channel;
    if (addr == BOOT) return 0; /* not ready for RX level updates */
    if (addr == RDR) {
        f->rdr_reads++;
        return f->data;
    }
    if (addr == SSR) {
        if (f->rdr_reads != 1) exit(1);
        f->ssr_reads++;
    }
    return *storage(f, addr);
}

static void write8(void *ctx, uint32_t addr, uint8_t value)
{
    struct fixture *f = ctx;
    if (addr < TOP - sizeof(f->stack) || addr >= TOP) {
        if (f->writes >= 16) exit(1);
        f->trace[f->writes].addr = addr;
        f->trace[f->writes++].value = value;
    }
    *storage(f, addr) = value;
}

static int receive(struct h8sx_cpu *cpu, struct fixture *f, uint8_t b)
{
    uint32_t before[8];
    memcpy(before, cpu->er, sizeof(before));
    f->data = b;
    f->status = 0xff;
    f->rdr_reads = f->ssr_reads = f->writes = 0;
    /* Inject one byte per interrupt, using the image vector and stock RTE. */
    if (!h8sx_irq(cpu, 153, 4) || cpu->pc != RX) return 0;
    for (int step = 0; cpu->pc != END && step < 192; step++) {
        unsigned pc = cpu->pc;
        if (!(pc >= RX && pc < 0x204ea) && !(pc >= 0x1f358 && pc < 0x1f360)) return 0;
        f->store_a2 += pc == 0x1f358;
        f->dispatch += pc == DISPATCH;
        f->handler += pc == HANDLER;
        if (h8sx_step(cpu) != H8SX_OK) return 0;
    }
    return cpu->pc == END && cpu->ccr == 1 && !memcmp(before, cpu->er, sizeof(before)) &&
           f->rdr_reads == 1 && f->ssr_reads == 1 && f->status == 0xbf;
}

static int match(const struct fixture *f, unsigned i, unsigned addr, uint8_t value)
{
    return i < f->writes && f->trace[i].addr == addr && f->trace[i].value == value;
}

static void start(struct h8sx_cpu *cpu, struct fixture *f, unsigned seed)
{
    struct h8sx_bus bus = {.ctx = f, .read8 = read8, .write8 = write8};
    h8sx_init(cpu, bus);
    cpu->pc = END;
    cpu->er[7] = TOP;
    cpu->ccr = 1;
    for (unsigned i = 0; i < 7; i++) cpu->er[i] = seed;
}

/* Only the highest priority enabled family gets a comparison. Check both
 * writes on a 0x30 match and count even stores that leave flags unchanged. */
static int check_status(const struct fixture *f, unsigned *pos, unsigned flags,
                        unsigned channel, unsigned status)
{
    unsigned set = 0;
    if (status == 0x3f) return f->flags == flags;
    if (flags & 0x10) {
        if (status == (channel | 0x30)) {
            flags &= ~0x10u;
            if (!match(f, (*pos)++, DVS, flags)) return 0;
            set = 8;
        }
    } else if (flags & 0x40) {
        if (status == (channel | 0x10)) set = 4;
    } else if (flags & 0x20) {
        if (status == (channel | 0x40)) set = 2;
        else if (status == (channel | 0x20)) set = 1;
    }
    flags |= set;
    return (!set || match(f, (*pos)++, DVS, flags)) && f->flags == flags;
}

static int trial(unsigned flags, unsigned channel, unsigned prefix, unsigned status,
                 unsigned mode, unsigned seed)
{
    struct fixture f = {.link = 0xa0, .flags = flags, .channel = channel, .expect = mode};
    struct h8sx_cpu cpu;
    start(&cpu, &f, seed);
    if (!receive(&cpu, &f, prefix) || f.handler || f.dispatch || f.flags != flags ||
        f.writes != 4 || !match(&f, 0, SSR, 0xbf) || !match(&f, 1, FIRST, prefix) ||
        !match(&f, 2, LINK, 0xb0) || !match(&f, 3, TIMER, 5) || f.expect != mode) return 0;
    if (!receive(&cpu, &f, status) || f.dispatch != 1 || !match(&f, 0, SSR, 0xbf) ||
        !match(&f, 1, SECOND, status) || !match(&f, 2, LINK, 0xa0)) return 0;

    unsigned pos = 3, handler = 0;
    switch (mode) {
    case 1: break; /* boot bit 3 supplied clear */
    case 3:
        if (!match(&f, pos++, A2, status) || !match(&f, pos++, A2 + 1, prefix)) return 0;
        break;
    case 5:
        if (!match(&f, pos++, METER, prefix)) return 0;
        break;
    case 6:
        if (!match(&f, pos++, LINK, 0xa0) || !match(&f, pos++, SYNTH, 0x20) ||
            !match(&f, pos++, MINOR, prefix) || !match(&f, pos++, MAJOR, status)) return 0;
        break;
    default:
        handler = prefix == 0xc7;
        if (handler && !check_status(&f, &pos, flags, channel, status)) return 0;
        break;
    }
    return f.handler == handler && f.store_a2 == (mode == 3) &&
           (handler || f.flags == flags) && f.timer == 5 &&
           match(&f, pos++, EXPECT, 0) && match(&f, pos++, LINK, 0xa0) &&
           match(&f, pos++, LINK, 0x80) && pos == f.writes;
}

/* With bit 3 set the single-byte ACK can precede, interrupt, or follow
 * a notification. Do not reset RAM between interrupts. */
static int ack_trial(unsigned after, unsigned seed)
{
    static const uint8_t on_ack[] = {0xa0, 0xb0, 0x80};
    struct fixture f = {.link = 0xa8, .flags = 0xa0, .channel = 2};
    struct h8sx_cpu cpu;
    start(&cpu, &f, seed);
    if (after && (!receive(&cpu, &f, 0xc7) || f.link != 0xb8 || f.dispatch)) return 0;
    if (after == 2 && (!receive(&cpu, &f, 0x22) || f.link != 0x88 || f.flags != 0xa1))
        return 0;
    if (!receive(&cpu, &f, 6) || f.link != 0x80 || f.writes != 5 ||
        !match(&f, 0, SSR, 0xbf) || !match(&f, 1, LINK, on_ack[after]) ||
        !match(&f, 2, EXPECT, 0) || !match(&f, 3, LINK, after == 2 ? 0x80 : 0xa0) ||
        !match(&f, 4, LINK, 0x80)) return 0;
    if (!after && !receive(&cpu, &f, 0xc7)) return 0;
    if (after < 2 && !receive(&cpu, &f, 0x22)) return 0;
    if (after == 1)
        return !f.dispatch && !f.handler && f.flags == 0xa0 && f.first == 0x22 && f.link == 0x90;
    return f.dispatch == 1 && f.handler == 1 && f.flags == 0xa1 && f.link == 0x80;
}

int main(void)
{
    if (fread(image, 1, sizeof(image), stdin) != sizeof(image) || getchar() != EOF) return 1;
    unsigned pairs = 0, controls = 0;
    for (unsigned i = 0; i < 2; i++) {
        unsigned seed = i ? 0xa5a5a5a5u : 0;
        for (unsigned ch = 0; ch < 6; ch++) {
            unsigned channel = ch == 5 ? 15 : ch; /* include the 0x3f exception */
            for (unsigned s = 0; s < 256; s++) {
                for (unsigned flags = 0; flags < 256; flags++) {
                    if (!trial(flags, channel, 0xc7, s, 0, seed)) {
                        fprintf(stderr, "RXI2: seed %u channel %u status %02x flags %02x\n",
                                i, channel, s, flags);
                        return 1;
                    }
                    pairs++;
                }
            }
        }
        for (unsigned x = 0; x < 256; x++) {
            if (!trial(0xa0, 2, x, 0x22, 0, seed) || !trial(0xa0, 2, 0xc7, 0x22, x, seed)) {
                fprintf(stderr, "RXI2 prefix or mode: seed %u byte %02x\n", i, x);
                return 1;
            }
            controls += 2;
        }
        for (unsigned n = 0; n < 3; n++) {
            if (!ack_trial(n, seed)) {
                fprintf(stderr, "RXI2 ACK: seed %u after %u bytes\n", i, n);
                return 1;
            }
            controls++;
        }
    }
    printf("MAIN 01-10 RXI2: %u DVS pairs and %u controls passed\n", pairs, controls);
    return 0;
}
