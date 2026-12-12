/* Execute MAIN 01-10's 0x52 and 0x55 producers with the real queue helper.
 * The Python driver supplies the digest-checked MAIN image on stdin. */
#include "h8sx.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
    STARTUP = 0x2023e, PASSBAND = 0x1fecc, PUSH = 0x1f0ec, RETURN_PC = 0x60000,
    MODE = 0xff2070, MENU = 0xff8d8f, MANUAL = 0xff2055, ATAS = 0xff2054,
    SPOT = 0xff2019, DISPLAY = 0xff2011, TUNER = 0xff2027,
    FLAGS = 0xff202d, QUEUE = 0xff2d52, CAPACITY = 100,
    STACK_TOP = 0xffc000, STACK_SIZE = 64
};

static uint8_t image[0x60000];

struct fixture {
    uint8_t flags, mode, menu, manual, atas, spot, display, tuner;
    int passband;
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
    if (addr < sizeof(image)) return image[addr];
    if (addr == FLAGS) return f->flags;
    if (!f->passband) return *ram(f, addr);
    switch (addr) {
    case MODE: f->mode_reads++; return f->mode;
    case MENU: f->menu_reads++; return f->menu;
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
    *ram(ctx, addr) = value;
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
    f.passband = entry == PASSBAND;
    if (f.passband) {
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
    f.queue[0] = (uint8_t)count;
    f.queue[1] = (uint8_t)head;
    /* Distinct slot markers expose shifts as well as writes to the wrong slot. */
    for (unsigned slot = 0; slot < CAPACITY; slot++)
        memset(&f.queue[2 + 3 * slot], 0x80 + slot, 3);
    memcpy(expected, f.queue, sizeof(expected));
    if (enabled) {
        unsigned tail = (head + count) % CAPACITY;
        expected[0] = (uint8_t)(count < CAPACITY ? count + 1 : CAPACITY);
        expected[1] = (uint8_t)((head + (count == CAPACITY)) % CAPACITY);
        expected[2 + tail * 3] = (uint8_t)opcode;
        expected[3 + tail * 3] = (uint8_t)value;
        expected[4 + tail * 3] = 0;
    }

    h8sx_init(&cpu, bus);
    /* Do not let zeroed registers supply the expected high argument byte. */
    for (unsigned i = 0; i < 7; i++) cpu.er[i] = 0xa5a5a5a5u;
    cpu.pc = entry;
    cpu.er[7] = STACK_TOP - 4;
    h8sx_write32(&cpu, cpu.er[7], RETURN_PC);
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

int main(void)
{
    unsigned trials = 0;
    if (fread(image, 1, sizeof(image), stdin) != sizeof(image) || fgetc(stdin) != EOF) return 1;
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
