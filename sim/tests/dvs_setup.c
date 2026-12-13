/* MAIN 01-10: check the conditional DVS command during DSP link setup.
 * The driver verifies the MAIN digest before starting the isolated H8SX. */
#include "h8sx.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
    PUSH = 0x1f0ec, INIT = 0x1f158, ENABLE = 0x1f1fe, SCI = 0x1f214,
    DEFAULTS = 0x1f1f6, COPY = 0x2a7d6, DELAY = 0x2a844,
    START = 0x20254, PLAY = 0x20268, PREPARE = 0x2026e, ALL = 0x20274, STOP = 0x2027a,
    END = 0x60000, TOP = 0xffc000, UI = 0xff201d, LINK = 0xff202c, CHANNEL = 0xff242f,
    CACHE = 0xff2d3b, QUEUE = 0xff2d52, CAPACITY = 100, AFTER = QUEUE + 2 + 3 * CAPACITY,
    SMR = 0xffff60, SCR = 0xffff62
};

static uint8_t image[END];
struct fixture {
    uint8_t stack[64], queue[2 + 3 * CAPACITY], sci[7];
    uint8_t link, channel, ui;
    unsigned writes, pushes, all_calls, channel_reads, consumed;
    unsigned widths, delays, copy_iterations, enable_calls, sci_calls;
    int substitute;
    struct { unsigned addr; uint8_t value; } trace[48];
};

static uint8_t *storage(struct fixture *f, uint32_t addr)
{
    if (addr >= QUEUE && addr < AFTER) return &f->queue[addr - QUEUE];
    if (addr >= TOP - sizeof(f->stack) && addr < TOP)
        return &f->stack[addr - (TOP - sizeof(f->stack))];
    if (addr == UI) return &f->ui;
    if (addr == LINK) return &f->link;
    if (addr >= SMR && addr < SMR + 7) return &f->sci[addr - SMR];
    fprintf(stderr, "unexpected DVS setup access %x\n", addr);
    exit(1);
}

static uint8_t read8(void *ctx, uint32_t addr)
{
    struct fixture *f = ctx;
    if (addr < END) {
        if (addr >= DEFAULTS && addr < ENABLE) {
            if (addr != DEFAULTS + f->widths) exit(1);
            f->widths++;
            if (f->substitute) return 0x40 + addr - DEFAULTS;
        }
        return image[addr];
    }
    if (addr == CHANNEL) {
        f->channel_reads++;
        return f->channel;
    }
    /* The link test follows the first push. A second push must see the
     * request bit already consumed. */
    if (addr == LINK && f->pushes != 1) exit(1);
    return *storage(f, addr);
}

static void write8(void *ctx, uint32_t addr, uint8_t value)
{
    struct fixture *f = ctx;
    if ((addr < TOP - sizeof(f->stack) || addr >= TOP) && !(addr >= QUEUE && addr < AFTER)) {
        if (f->writes >= 48) exit(1);
        f->trace[f->writes].addr = addr;
        f->trace[f->writes++].value = value;
    }
    if (addr == LINK) {
        if (f->pushes != 1 || f->all_calls != 0) exit(1);
        f->consumed++;
    }
    /* Cache writes are checked in order, not read back by these routines. */
    if ((addr >= CACHE && addr < QUEUE) || (addr >= 0xff2e89 && addr <= 0xff2e98)) return;
    *storage(f, addr) = value;
}

static int run(struct fixture *f, unsigned entry, unsigned seed)
{
    struct h8sx_cpu cpu;
    struct h8sx_bus bus = {.ctx = f, .read8 = read8, .write8 = write8};
    h8sx_init(&cpu, bus);
    for (unsigned i = 0; i < 7; i++) cpu.er[i] = seed;
    cpu.pc = entry;
    cpu.er[7] = TOP - 4;
    h8sx_write32(&cpu, TOP - 4, END);
    for (unsigned n = 0; cpu.pc != END && n < 1600; n++) {
        unsigned pc = cpu.pc;
        if (!(pc >= PUSH && pc < 0x1f156) && !(pc >= START && pc < 0x20280) &&
            !(entry == INIT && ((pc >= INIT && pc < DEFAULTS) ||
              (pc >= ENABLE && pc < 0x1f252) || (pc >= 0x2a7c0 && pc < 0x2a7c4) ||
              (pc >= COPY && pc < 0x2a7e2) || (pc >= DELAY && pc < 0x2a856)))) return 0;
        f->enable_calls += pc == ENABLE;
        f->sci_calls += pc == SCI;
        f->delays += pc == DELAY;
        f->copy_iterations += pc == COPY;
        if (pc == PUSH && entry == INIT && !f->pushes && f->writes != 33) return 0;
        f->pushes += pc == PUSH;
        if (pc == ALL) {
            if (entry == INIT && (!f->consumed || (f->link & 1))) return 0;
            f->all_calls++;
        }
        if (h8sx_step(&cpu) != H8SX_OK) return 0;
    }
    return cpu.pc == END && cpu.er[7] == TOP;
}

static int setup_writes(const struct fixture *f, unsigned ui, unsigned link)
{
    static const unsigned io[] = {2, 0, 1, 2, 4, 6, 2, 2};
    static const uint8_t values[] = {0, 0, 0x11, 0x20, 0, 0xf2, 0x30, 0x70};
    static const unsigned cache[] = {
        0x2d4a, 0x2d4b, 0x2d4c, 0x2d4d, 0x2d4e, 0x2d4f, 0x2d50,
        0x2d3b, 0x2d3c, 0x2d3f, 0x2d48, 0x2d44, 0x2d41, 0x2e89, 0x2e8a,
        0x2e8b, 0x2e8c, 0x2e94, 0x2e95, 0x2e8e, 0x2e90, 0x201d, 0x2e96, 0x2e97, 0x2e98
    };
    if (f->writes != 33 + (link & 1) || f->widths != 7 || f->copy_iterations != 7 ||
        f->enable_calls != 1 || f->sci_calls != 1 || f->delays != 3 ||
        f->sci[SCR - SMR] != 0x70) return 0;
    for (unsigned i = 0; i < 8; i++) {
        if (f->trace[i].addr != SMR + io[i] || f->trace[i].value != values[i]) return 0;
    }
    for (unsigned i = 0; i < sizeof(cache) / sizeof(cache[0]); i++) {
        unsigned addr = 0xff0000 + cache[i];
        unsigned value = addr == UI ? ui | 0x40 : addr == 0xff2d44 ? 0xfe : 0xff;
        if (f->substitute && i < 7) value = 0x40 + i;
        if (f->trace[8 + i].addr != addr || f->trace[8 + i].value != value) return 0;
    }
    return !(link & 1) || (f->trace[33].addr == LINK && f->trace[33].value == (link & ~1u));
}

static void append(uint8_t *queue, unsigned opcode, unsigned word)
{
    unsigned tail = 2 + 3 * ((queue[0] + queue[1]) % CAPACITY);
    queue[tail] = opcode;
    queue[tail + 1] = (uint8_t)word;
    queue[tail + 2] = word >> 8;
    if (queue[0] == CAPACITY) queue[1] = (queue[1] + 1) % CAPACITY;
    else queue[0]++;
}

static int trial(unsigned entry, unsigned byte, unsigned seed, unsigned head, unsigned count)
{
    struct fixture f = {.channel = byte, .link = entry == INIT ? byte : byte ^ 0xff,
                        .ui = (uint8_t)seed};
    uint8_t expected[sizeof(f.queue)];
    f.queue[0] = count;
    f.queue[1] = head;
    for (unsigned i = 0; i < CAPACITY; i++) memset(&f.queue[2 + 3 * i], 0x80 + i, 3);
    memcpy(expected, f.queue, sizeof(expected));
    if (entry == INIT) {
        for (unsigned i = 0; i < 2; i++) {
            unsigned link = f.link, ui = f.ui, gate = link & 1;
            f.writes = f.pushes = f.all_calls = f.consumed = 0;
            f.widths = f.delays = f.copy_iterations = f.enable_calls = f.sci_calls = 0;
            /* Second setup uses the surviving link flags and queue. On one
             * seed only, distinguish copied defaults from literal 0xff. */
            f.substitute = i == 1 && seed != 0;
            append(expected, 0xf0, 0);
            if (gate) append(expected, 0x47, 0x3f00);
            if (!run(&f, INIT, seed) || f.channel_reads || f.pushes != 1 + gate ||
                f.all_calls != gate ||
                f.consumed != gate || f.link != (link & ~1u) || !setup_writes(&f, ui, link) ||
                memcmp(f.queue, expected, sizeof(expected))) return 0;
        }
        return 1;
    }
    unsigned word = byte << 8;
    switch (entry) {
    case START: word |= 0x1000; break;
    case PLAY: word |= 0x2064; break;
    case PREPARE: word |= 0x3000; break;
    case ALL: word = 0x3f00; break;
    case STOP: break;
    default: return 0;
    }
    append(expected, 0x47, word);
    return run(&f, entry, seed) && f.pushes == 1 && f.channel_reads == (entry != ALL) &&
           !f.writes && !memcmp(f.queue, expected, sizeof(expected));
}

int main(void)
{
    static const unsigned entries[] = {INIT, START, PLAY, PREPARE, ALL, STOP};
    static const unsigned counts[] = {0, 98, 99, 100};
    if (fread(image, 1, sizeof(image), stdin) != sizeof(image) || getchar() != EOF) return 1;
    unsigned trials = 0;
    for (unsigned i = 0; i < sizeof(entries) / sizeof(entries[0]); i++) {
        for (unsigned n = 0; n < 2; n++) {
            for (unsigned k = 0; k < 2; k++) {
                for (unsigned j = 0; j < sizeof(counts) / sizeof(counts[0]); j++) {
                    unsigned count = counts[j];
                    for (unsigned b = 0; b < 256; b++) {
                        if (!trial(entries[i], b, n ? 0xa5a5a5a5 : 0, k ? 99 : 0, count)) {
                            fprintf(stderr, "DVS setup: entry %x seed %u head %u count %u byte %u\n",
                                    entries[i], n, k ? 99 : 0, count, b);
                            return 1;
                        }
                        trials++;
                    }
                }
            }
        }
    }
    printf("MAIN 01-10 DVS setup: %u trials passed\n", trials);
    return 0;
}
