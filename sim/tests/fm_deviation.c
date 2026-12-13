/* MAIN 01-10 FM deviation: from both saved VFOs to the Port A clock edges.
 * The driver validates the private image before passing it on stdin. */
#include "h8sx.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
    ENTRY = 0x2be8c, RETURN_PC = 0x60000, STACK = 0xffc000,
    MODE = 0xff2070, LENGTH = 90, SPLIT = 0xff8cd3, SYNTH = 0xff2012,
    WAIT = 0xff2011, CACHE = 0xff2450, WIDE = 0xff8c72, NARROW = 0xff8c73,
    PORT = 0xffff59, CLOCK = 0x20, DATA = 0x40
};

static uint8_t image[RETURN_PC];

struct trial {
    uint8_t work[LENGTH], vfo[2][LENGTH], stack[64];
    uint8_t split, synth, wait, cache, wide, narrow, port;
    unsigned selected, copied, reads, wide_reads, narrow_reads, cache_reads, cache_writes;
    unsigned port_reads, port_writes, order_writes, delays, tx_loads, shifts, synth_writes;
    unsigned option_reads, width_reads, refresh_reads;
    uint8_t writes[39];
};

static void unexpected(uint32_t addr)
{
    fprintf(stderr, "Unexpected FM DAC bus access at %#x\n", addr);
    exit(1);
}

static uint8_t read8(void *ctx, uint32_t addr)
{
    struct trial *t = ctx;
    if (addr < sizeof(image)) return image[addr];
    if (addr >= STACK - sizeof(t->stack) && addr < STACK) return t->stack[STACK - 1 - addr];
    if (addr >= MODE + LENGTH && addr < MODE + 3 * LENGTH) {
        if (t->reads >= LENGTH || addr != MODE + (1 + t->selected) * LENGTH + t->reads)
            unexpected(addr);
        return t->vfo[t->selected][t->reads++];
    }
    if (addr == SPLIT) return t->split;
    if (addr == SYNTH) { t->refresh_reads++; return t->synth; }
    if (addr == WAIT) return t->wait;
    if (addr == PORT) { t->port_reads++; return t->port; }
    if (addr == CACHE && t->option_reads) { t->cache_reads++; return t->cache; }
    if (addr == WIDE && t->copied == LENGTH) { t->wide_reads++; return t->wide; }
    if (addr == MODE + 5 && t->wide_reads) { t->width_reads++; return t->work[5]; }
    if (addr == NARROW && t->width_reads && !t->option_reads) {
        t->narrow_reads++;
        return t->narrow;
    }
    if (addr == MODE + 3 && t->width_reads) { t->option_reads++; return t->work[3]; }
    unexpected(addr);
    return 0;
}

static void write8(void *ctx, uint32_t addr, uint8_t value)
{
    struct trial *t = ctx;
    if (addr >= STACK - sizeof(t->stack) && addr < STACK) t->stack[STACK - 1 - addr] = value;
    else if (addr >= MODE && addr < MODE + LENGTH) {
        if (addr != MODE + t->copied || t->reads != t->copied + 1) unexpected(addr);
        t->work[t->copied++] = value;
    } else if (addr == SYNTH) { t->synth_writes++; t->synth = value; }
    else if (addr == WAIT) { t->order_writes++; t->wait = value; }
    else if (addr == CACHE) { t->cache_writes++; t->cache = value; }
    else if (addr == PORT) {
        if (t->port_writes >= sizeof(t->writes) || t->cache_writes != 1) unexpected(addr);
        unsigned n = t->port_writes;
        /* Bit order is part of the contract even for symmetric payloads. */
        if ((n >= 2 && n < 14 && !(t->wait & 8)) || (n >= 14 && (t->wait & 8))) unexpected(addr);
        t->writes[t->port_writes++] = value;
        t->port = value;
    } else unexpected(addr);
}

static int waveform(const struct trial *t, uint8_t initial, unsigned value)
{
    /* Select the bus, assert CS5, then send four address bits low first
     * and eight data bits high first. Check data setup and both clock edges. */
    uint8_t port = (initial & ~0x18u) | 0x10u;
    if (t->writes[0] != port) return 0;
    port = (port & ~7u) | 5u;
    if (t->writes[1] != port) return 0;
    for (unsigned i = 0; i < 12; i++) {
        unsigned bit = i < 4 ? (3u >> i) & 1u : (value >> (11 - i)) & 1u;
        port = (port & ~DATA) | (bit ? DATA : 0);
        const uint8_t *pulse = t->writes + 2 + 3 * i;
        if (pulse[0] != port || pulse[1] != (port | CLOCK) || pulse[2] != port) return 0;
    }
    return t->writes[38] == (port & ~7u);
}

static int allowed_pc(unsigned pc)
{
    return (pc >= ENTRY && pc < 0x2beda) || pc == 0x2bd92 || /* producer and cached return */
           (pc >= 0x2c0e8 && pc < 0x2c104) || /* shared write */
           (pc >= 0x3a24 && pc < 0x3a30) || (pc >= 0x3a52 && pc < 0x3aa6) || /* VFO */
           (pc >= 0x2922e && pc < 0x29244) || (pc >= 0x2927e && pc < 0x29282) ||
           (pc >= 0x292a8 && pc < 0x292ca) || (pc >= 0x292d6 && pc < 0x292da) ||
           (pc >= 0x292e4 && pc < 0x292f2) || (pc >= 0x2930c && pc < 0x2935a) ||
           (pc >= 0x2a856 && pc < 0x2a862);
}

static int check(unsigned flags, unsigned input, unsigned control, unsigned mode)
{
    struct trial t = {0};
    struct h8sx_cpu cpu;
    struct h8sx_bus bus = {.ctx = &t, .read8 = read8, .write8 = write8};
    /* Two VFOs disagree on both options. The cache stores the scaled byte. */
    unsigned narrow = control & 1, tone = (control >> 1) & 1;
    unsigned hit = (control >> 2) & 1, force = (control >> 3) & 1;
    unsigned send = !hit || force;
    uint8_t selected = ((flags >> 7) ^ (flags >> 4)) & 1;
    uint8_t value = tone ? input * 9 / 10 : input;
    uint8_t port = (control & 16) ? 0xc8 : 0;
    uint8_t wait = (control & 16) ? 0xff : 0;
    uint8_t synth = (force << 2) | ((1 - selected) << 3) | 0x81;
    t.selected = selected;
    t.split = flags;
    t.port = port;
    t.wait = wait;
    t.synth = synth;
    t.wide = narrow ? input ^ 255 : input;
    t.narrow = narrow ? input : input ^ 255;
    t.cache = hit ? value : value ^ 255;
    for (unsigned bank = 0; bank < 2; bank++) {
        for (unsigned i = 0; i < LENGTH; i++) t.vfo[bank][i] = 3 * i + bank;
        t.vfo[bank][0] = bank == selected ? mode : (mode ^ 1u);
        t.vfo[bank][3] = ((bank == selected ? tone : !tone) << 6) | (flags & 0xbf);
        t.vfo[bank][5] = ((bank == selected ? narrow : !narrow) << 4) | (flags & 0xef);
    }
    h8sx_init(&cpu, bus);
    for (unsigned i = 0; i < 7; i++) cpu.er[i] = (control & 16) ? 0xa5a5a5a5u : 0;
    cpu.pc = ENTRY;
    cpu.er[7] = STACK - 4;
    h8sx_write32(&cpu, cpu.er[7], RETURN_PC);
    for (unsigned i = 0; cpu.pc != RETURN_PC && i < 2000; i++) {
        unsigned pc = cpu.pc;
        if (!allowed_pc(pc)) {
            fprintf(stderr, "Unexpected FM DAC path: %#x\n", pc);
            return 0;
        }
        if (pc == 0x3a24) t.tx_loads++;
        if (pc == 0x29314) t.shifts++;
        if (pc == 0x2a856) t.delays++;
        if (h8sx_step(&cpu) != H8SX_OK) {
            fprintf(stderr, "Unexpected H8 step at %#x\n", pc);
            return 0;
        }
    }
    return t.tx_loads == 1 && t.synth_writes == 1 && t.shifts == 12 * send &&
        t.refresh_reads == 1 + hit && t.width_reads == 1 && t.option_reads == 1 &&
        cpu.pc == RETURN_PC && cpu.er[7] == STACK && t.copied == LENGTH &&
        !memcmp(t.work, t.vfo[selected], LENGTH) && t.synth == ((synth & ~8u) | (selected << 3)) &&
        t.wide_reads == 1 && t.narrow_reads == narrow && t.cache_reads == 1 &&
        t.cache == value && t.cache_writes == send && t.order_writes == 2 * send &&
        t.wait == (send ? (wait & ~8u) : wait) && t.port_writes == 39 * send &&
        t.port_reads == t.port_writes && t.delays == 12 * send && (!send || waveform(&t, port, value));
}

int main(void)
{
    if (fread(image, 1, sizeof(image), stdin) != sizeof(image) || fgetc(stdin) != EOF) return 1;
    unsigned count = 0;
    /* All split/active choices, both options, hit/force and two seeds. */
    for (unsigned flags = 0; flags < 4; flags++) {
        for (unsigned input = 0; input < 256; input++) {
            for (unsigned control = 0; control < 32; control++) {
                if (!check(((flags & 1) << 7) | ((flags & 2) << 3), input, control, 5)) {
                    fprintf(stderr, "FM DAC mismatch: flags=%u input=%u control=%u\n",
                            flags, input, control);
                    return 1;
                }
                count++;
            }
        }
    }
    /* Vary unrelated split and option bits, including non-FM mode IDs. */
    for (unsigned flags = 0; flags < 256; flags++) {
        for (unsigned mode = 0; mode < 10; mode++) {
            for (unsigned control = 0; control < 4; control++) {
                if (!check(flags, 173, control, mode)) {
                    fprintf(stderr, "Option mismatch: flags=%u mode=%u control=%u\n",
                            flags, mode, control);
                    return 1;
                }
                count++;
            }
        }
    }
    printf("MAIN 01-10 0x2be8c: %u FM deviation trials passed\n", count);
    return 0;
}
