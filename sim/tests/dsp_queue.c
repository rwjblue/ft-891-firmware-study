/* Execute MAIN 01-10's mode, 0x52 and 0x55 producers with the real queue helper.
 * The Python driver supplies the digest-checked MAIN image on stdin. */
#include "h8sx.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
    STARTUP = 0x2023e, PASSBAND = 0x1fecc, PUSH = 0x1f0ec, RETURN_PC = 0x60000,
    QUEUE_MODE = 0x1fe32, MODE_TABLE = 0x1fea6, SYNC = 0x1ff3c,
    CACHE = 0xff2d3b, UI = 0xff201d,
    MODE = 0xff2070, MENU = 0xff8d8f, MANUAL = 0xff2055, ATAS = 0xff2054,
    SPOT = 0xff2019, DISPLAY = 0xff2011, TUNER = 0xff2027,
    FLAGS = 0xff202d, QUEUE = 0xff2d52, CAPACITY = 100,
    STACK_TOP = 0xffc000, STACK_SIZE = 64
};

static uint8_t image[0x60000];

struct fixture {
    uint8_t flags, mode, menu, manual, atas, spot, display, tuner;
    unsigned entry;
    int substitute;
    uint8_t bfo, cw_bfo, polarity, ui, cache[2];
    unsigned table_reads, index, ui_writes, cache_reads[2], cache_writes[2];
    unsigned mode_reads, menu_reads;
    uint8_t queue[2 + 3 * CAPACITY]; /* count, head, 100 triples */
    uint8_t stack[STACK_SIZE];
};

static uint8_t *ram(struct fixture *f, uint32_t addr)
{
    if (addr >= QUEUE && addr - QUEUE < sizeof(f->queue)) return &f->queue[addr - QUEUE];
    if (addr >= STACK_TOP - STACK_SIZE && addr < STACK_TOP)
        return &f->stack[addr - (STACK_TOP - STACK_SIZE)];
    fputs("unexpected MAIN queue bus access\n", stderr);
    exit(1);
}

static uint8_t read8(void *ctx, uint32_t addr)
{
    struct fixture *f = ctx;
    if (f->entry == QUEUE_MODE && addr >= MODE_TABLE && addr < MODE_TABLE + 12) {
        f->table_reads++;
        f->index = addr - MODE_TABLE;
        if (f->substitute && f->index == 5) return 6;
    }
    if (addr < sizeof(image)) return image[addr];
    if (f->entry == QUEUE_MODE) {
        switch (addr) {
        case UI: return f->ui;
        case CACHE: case CACHE + 1:
            f->cache_reads[addr - CACHE]++;
            return f->cache[addr - CACHE];
        case 0xff8d6c: return f->bfo;
        case 0xff8d6e: return f->cw_bfo;
        case 0xff8da2: return f->polarity;
        /* Supply a VFO/list state that permits fixed BFO selection. */
        case 0xff2010: case 0xff2032: case 0xff8cd0: case 0xff8cd1: case 0xff8ce4: return 0;
        }
    }
    if (addr == FLAGS && f->entry != QUEUE_MODE) return f->flags;
    if (f->entry == STARTUP) return *ram(f, addr);
    switch (addr) {
    case MODE: f->mode_reads++; return f->mode;
    case MENU:
        if (f->entry != PASSBAND) return *ram(f, addr);
        f->menu_reads++;
        return f->menu;
    case MANUAL: return f->manual;
    case ATAS: return f->atas;
    case SPOT: return f->spot;
    case DISPLAY: return f->display;
    case TUNER: return f->tuner;
    default: return *ram(f, addr);
    }
}

static void write8(void *ctx, uint32_t addr, uint8_t value)
{
    struct fixture *f = ctx;
    if (f->entry == QUEUE_MODE && addr == UI) {
        f->ui_writes++;
        f->ui = value;
    } else if (f->entry == QUEUE_MODE && (addr == CACHE || addr == CACHE + 1)) {
        f->cache_writes[addr - CACHE]++;
        f->cache[addr - CACHE] = value;
    } else {
        *ram(f, addr) = value;
    }
}

static void seed_queue(struct fixture *f, unsigned head, unsigned count)
{
    f->queue[0] = (uint8_t)count;
    f->queue[1] = (uint8_t)head;
    /* Distinct slot markers expose shifts as well as writes to the wrong slot. */
    for (unsigned slot = 0; slot < CAPACITY; slot++)
        memset(&f->queue[2 + 3 * slot], 0x80 + slot, 3);
}

static void start(struct h8sx_cpu *cpu, struct h8sx_bus bus, unsigned entry)
{
    h8sx_init(cpu, bus);
    /* Do not let zeroed registers supply the expected high argument byte. */
    for (unsigned i = 0; i < 7; i++) cpu->er[i] = 0xa5a5a5a5u;
    cpu->pc = entry;
    cpu->er[7] = STACK_TOP - 4;
    h8sx_write32(cpu, cpu->er[7], RETURN_PC);
}

static int trial(unsigned entry, unsigned flags, unsigned head, unsigned count,
                 unsigned mode, unsigned menu, unsigned controls)
{
    struct fixture f;
    struct h8sx_cpu cpu;
    struct h8sx_bus bus = {.ctx = &f, .read8 = read8, .write8 = write8};
    uint8_t expected[sizeof(f.queue)];
    unsigned pushes = 0, mode_calls = 0, dispatches = 0, effective = mode & 15;
    unsigned enabled = (flags >> 5) & 1u;
    unsigned opcode = 0x52, value = 0x32, mode_reads = 0, menu_reads = 0;

    memset(&f, 0xa5, sizeof(f));
    f.flags = (uint8_t)flags;
    f.mode_reads = f.menu_reads = 0;
    f.entry = entry;
    if (entry == PASSBAND) {
        f.mode = (uint8_t)mode;
        f.menu = (uint8_t)menu;
        /* Set unrelated bits too. The five controls are independent inputs. */
        f.manual = (controls & 1) ? 0xff : 0x7f;
        f.atas = (controls & 2) ? 0xff : 0xef;
        f.spot = (controls & 4) ? 0xff : 0xfd;
        f.display = (controls & 8) ? 0xff : 0xbf;
        f.tuner = (controls & 16) ? 0xff : 0x7f;
        if ((controls & 7) || ((controls & 24) == 24 && effective != 3)) effective = 2;
        mode_reads = (flags & 0x90) != 0;
        menu_reads = mode_reads && effective < 2;
        enabled = mode_reads && effective < 10 && effective != 5;
        opcode = 0x55;
        value = effective < 2 ? menu & 7 : effective == 4 ? 2 : 3;
    }
    seed_queue(&f, head, count);
    memcpy(expected, f.queue, sizeof(expected));
    if (enabled) {
        unsigned tail = (head + count) % CAPACITY;
        expected[0] = (uint8_t)(count < CAPACITY ? count + 1 : CAPACITY);
        expected[1] = (uint8_t)((head + (count == CAPACITY)) % CAPACITY);
        expected[2 + tail * 3] = (uint8_t)opcode;
        expected[3 + tail * 3] = (uint8_t)value;
        expected[4 + tail * 3] = 0;
    }

    start(&cpu, bus, entry);
    for (unsigned i = 0; cpu.pc != RETURN_PC && i < 256; i++) {
        int push = cpu.pc >= PUSH && cpu.pc < 0x1f158;
        if (entry == STARTUP) {
            if (!push && !(cpu.pc >= STARTUP && cpu.pc < 0x20254)) return 0;
        } else if (!push && !(cpu.pc >= PASSBAND && cpu.pc < 0x1ff3c) &&
                   !(cpu.pc >= 0x26952 && cpu.pc < 0x26996) && /* mode helpers */
                   !(cpu.pc >= 0x2a6aa && cpu.pc < 0x2a6c8)) return 0; /* switch */
        if (cpu.pc == 0x2695c) {
            if ((cpu.er[0] & 255) != (mode & 15)) return 0;
            mode_calls++;
        }
        if (cpu.pc == 0x2a6aa) {
            if ((cpu.er[0] & 255) != effective) return 0;
            dispatches++;
        }
        if (cpu.pc == PUSH) pushes++;
        if (h8sx_step(&cpu) != H8SX_OK) return 0;
    }
    return cpu.pc == RETURN_PC && cpu.er[7] == STACK_TOP && pushes == enabled &&
           mode_calls == mode_reads && dispatches == mode_reads && f.mode_reads == mode_reads &&
           f.menu_reads == menu_reads && memcmp(expected, f.queue, sizeof(expected)) == 0;
}

static unsigned sideband(unsigned id, unsigned settings)
{
    switch (id) {
    case 0: case 1: return (settings & 1) ? 0 : 1;
    case 2: case 3: return (settings & 2) ? 3 : 2;
    case 6: case 7: return (settings & 4) ? 6 : 7;
    case 8: case 9: return (settings & 8) ? 8 : 9;
    default: return id;
    }
}

static int mode_trial(unsigned mode, unsigned tx, unsigned controls, unsigned settings,
                      unsigned flags, unsigned hit, unsigned full, unsigned substitute)
{
    struct fixture f = {0};
    struct h8sx_cpu cpu;
    struct h8sx_bus bus = {.ctx = &f, .read8 = read8, .write8 = write8};
    uint8_t expected[sizeof(f.queue)];
    unsigned effective = mode, pushes = 0, mode_calls = 0, bfo_calls = 0, swaps = 0, syncs = 0;
    if ((controls & 7) || (tx && (controls & 8) && mode != 3)) effective = 2;
    unsigned bfo = sideband(effective, settings), index = bfo;
    if ((settings & 16) && (index == 6 || index == 7)) index ^= 1;
    /* Controls change only the FM table read, not the file. */
    unsigned code = substitute ? 6 : image[MODE_TABLE + index];
    unsigned old = hit ? code : (substitute ? 5 : 0xff);
    unsigned send = old != code || (!tx && (flags & 0xc0));
    /* controls: manual, ATAS, spot and tuner override, respectively. */
    f.entry = QUEUE_MODE;
    f.mode = 0xf0 | mode;
    f.display = tx << 6;
    f.manual = (controls & 1) << 7;
    f.atas = (controls & 2) << 3;
    f.spot = (controls & 4) >> 1;
    f.tuner = (controls & 8) << 4;
    /* settings: SSB, CW, RTTY and DATA sideband, then both polarities. */
    f.bfo = settings & 0x0d;
    f.cw_bfo = (settings >> 1) & 1;
    f.polarity = ((settings & 16) >> 1) | ((settings & 32) >> 3);
    f.ui = flags;
    f.substitute = substitute;
    f.cache[tx] = old;
    f.cache[!tx] = hit ? 0xff : code;
    seed_queue(&f, 99, full ? CAPACITY : 0);
    memcpy(expected, f.queue, sizeof(expected));
    if (send) {
        /* Slots 99, 0 and 1. A full queue drops three entries. */
        expected[0] = full ? CAPACITY : 3;
        expected[1] = full ? 2 : 99;
        uint8_t commands[] = {tx ? 0x51 : 0x31, code, 0, 0x3a, 0, 0, 0x39, 1, 0};
        memcpy(expected + 2 + 3 * 99, commands, 3);
        memcpy(expected + 2, commands + 3, 6);
    }
    start(&cpu, bus, QUEUE_MODE);
    for (unsigned i = 0; cpu.pc != RETURN_PC && i < 512; i++) {
        uint32_t pc = cpu.pc;
        if (!(pc >= PUSH && pc < 0x1f158) && !(pc >= QUEUE_MODE && pc < MODE_TABLE) &&
            !(pc >= 0x1feb2 && pc < PASSBAND) && !(pc >= SYNC && pc < 0x1ff52) &&
            !(pc >= 0x26952 && pc < 0x26b18) && /* mode and BFO helpers */
            !(pc >= 0x3b9e && pc < 0x3bea) && /* plain VFO check and shared exit */
            pc != 0x3d4a && pc != 0x3d4c) return 0;
        if (pc == 0x2695c) {
            if ((cpu.er[0] & 255) != mode) return 0;
            mode_calls++;
        }
        if (pc == 0x269d6) {
            if ((cpu.er[0] & 255) != effective) return 0;
            bfo_calls++;
        }
        if (pc == 0x1feb2) {
            if ((cpu.er[0] & 255) != bfo) return 0;
            swaps++;
        }
        if (pc == PUSH) {
            if (f.cache[tx] != code || f.cache_writes[tx] != 1) return 0;
            pushes++;
        }
        if (pc == SYNC) {
            if (pushes != 1 || f.ui_writes != 1 || (f.ui & 0x40)) return 0;
            syncs++;
        }
        if (h8sx_step(&cpu) != H8SX_OK) return 0;
    }
    return cpu.pc == RETURN_PC && cpu.er[7] == STACK_TOP && mode_calls == 1 &&
           bfo_calls == 1 && swaps == 1 && f.mode_reads == 1 && f.table_reads == 1 &&
           f.index == index && pushes == 3 * send && syncs == send &&
           f.cache_reads[tx] == (tx || !(flags & 0xc0)) && !f.cache_reads[!tx] &&
           f.cache_writes[tx] == send && f.cache_writes[!tx] == 0 &&
           f.cache[tx] == code && f.cache[!tx] == (hit ? 0xff : code) &&
           f.ui_writes == send && f.ui == (send ? flags & ~0x40u : flags) &&
           memcmp(expected, f.queue, sizeof(expected)) == 0;
}

static int check_modes(void)
{
    unsigned trials = 0;
    if (image[MODE_TABLE + 4] != 5 || image[MODE_TABLE + 5] != 5 ||
        memchr(image + MODE_TABLE, 6, 12)) {
        fputs("Unexpected MAIN mode table for AM/FM\n", stderr);
        return 0;
    }
    for (unsigned mode = 0; mode < 10; mode++) {
        for (unsigned mask = 0; mask < 8; mask++) {
            unsigned tx = mask & 1, hit = (mask >> 1) & 1, full = mask >> 2;
            /* Cross all fixed BFO, polarity and TX override combinations. */
            for (unsigned i = 0; i < 1024; i++) {
                if (!mode_trial(mode, tx, i >> 6, i & 63, 0, hit, full, 0)) {
                    fprintf(stderr, "Mode selection mismatch: mode=%u mask=%u inputs=%u\n",
                            mode, mask, i);
                    return 0;
                }
                trials++;
            }
            for (unsigned flags = 0; flags < 256; flags++) {
                if (!mode_trial(mode, tx, 0, 0, flags, hit, full, 0)) {
                    fprintf(stderr, "Mode cache mismatch: mode=%u mask=%u flags=%u\n",
                            mode, mask, flags);
                    return 0;
                }
                trials++;
            }
        }
    }
    for (unsigned tx = 0; tx < 2; tx++) {
        if (!mode_trial(5, tx, 0, 0, 0, 0, 0, 1)) {
            fprintf(stderr, "FM table control mismatch: tx=%u\n", tx);
            return 0;
        }
    }
    printf("MAIN 01-10 0x1fe32: %u mode combinations and two FM table controls passed\n", trials);
    return 1;
}

int main(void)
{
    unsigned trials = 0;
    if (fread(image, 1, sizeof(image), stdin) != sizeof(image) || fgetc(stdin) != EOF) return 1;
    if (!check_modes()) return 1;
    for (unsigned flags = 0; flags < 256; flags++) {
        for (unsigned head = 0; head < CAPACITY; head++) {
            for (unsigned count = 0; count <= CAPACITY; count++) {
                if (!trial(STARTUP, flags, head, count, 0, 0, 0)) {
                    fprintf(stderr, "MAIN queue mismatch: flags=%u head=%u count=%u\n",
                            flags, head, count);
                    return 1;
                }
                trials++;
            }
        }
    }
    printf("MAIN 01-10 0x2023e: %u flag and DSP queue combinations passed\n", trials);
    trials = 0;
    /* All flag/mode bytes. Start at slot 99 with the next push wrapping. */
    for (unsigned mode = 0; mode < 256; mode++) {
        for (unsigned flags = 0; flags < 256; flags++) {
            if (!trial(PASSBAND, flags, 99, 1, mode, 0xfe, 0)) {
                fprintf(stderr, "TX passband gate mismatch: flags=%u mode=%u\n", flags, mode);
                return 1;
            }
            trials++;
        }
    }
    /* All menu bytes and override combinations, with empty and full queues. */
    for (unsigned mode = 0; mode < 16; mode++) {
        for (unsigned controls = 0; controls < 32; controls++) {
            for (unsigned menu = 0; menu < 256; menu++) {
                for (unsigned count = 0; count <= CAPACITY; count += CAPACITY) {
                    if (!trial(PASSBAND, 0x90, 99, count, 0xf0 | mode, menu, controls)) {
                        fprintf(stderr, "TX passband mismatch: mode=%u controls=%u menu=%u count=%u\n",
                                mode, controls, menu, count);
                        return 1;
                    }
                    trials++;
                }
            }
        }
    }
    printf("MAIN 01-10 0x1fecc: %u TX passband combinations passed\n", trials);
    return 0;
}
