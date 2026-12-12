/* Execute MAIN 01-10's 0x52 producer and its real queue helper in isolation.
 * The Python driver supplies the digest-checked MAIN image on stdin. */
#include "h8sx.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum {
    PRODUCER = 0x2023e, PUSH = 0x1f0ec, RETURN_PC = 0x60000,
    FLAGS = 0xff202d, QUEUE = 0xff2d52, CAPACITY = 100,
    STACK_TOP = 0xffc000, STACK_SIZE = 64
};

static uint8_t image[0x60000];

struct fixture {
    uint8_t flags;
    uint8_t queue[2 + 3 * CAPACITY]; /* count, head, 100 triples */
    uint8_t stack[STACK_SIZE];
};

static uint8_t *ram(struct fixture *f, uint32_t addr)
{
    if (addr == FLAGS) return &f->flags;
    if (addr >= QUEUE && addr - QUEUE < sizeof(f->queue)) return &f->queue[addr - QUEUE];
    if (addr >= STACK_TOP - STACK_SIZE && addr < STACK_TOP)
        return &f->stack[addr - (STACK_TOP - STACK_SIZE)];
    fputs("unexpected MAIN queue bus access\n", stderr);
    exit(1);
}

static uint8_t read8(void *ctx, uint32_t addr)
{
    return addr < sizeof(image) ? image[addr] : *ram(ctx, addr);
}

static void write8(void *ctx, uint32_t addr, uint8_t value)
{
    *ram(ctx, addr) = value;
}

static int trial(unsigned flags, unsigned head, unsigned count)
{
    struct fixture f;
    struct h8sx_cpu cpu;
    struct h8sx_bus bus = {.ctx = &f, .read8 = read8, .write8 = write8};
    uint8_t expected[sizeof(f.queue)];
    unsigned pushes = 0;
    unsigned enabled = (flags >> 5) & 1u;

    memset(&f, 0xa5, sizeof(f));
    f.flags = (uint8_t)flags;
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
        expected[2 + tail * 3] = 0x52;
        expected[3 + tail * 3] = 0x32;
        expected[4 + tail * 3] = 0;
    }

    h8sx_init(&cpu, bus);
    /* Do not let zeroed registers supply the expected high argument byte. */
    for (unsigned i = 0; i < 7; i++) cpu.er[i] = 0xa5a5a5a5u;
    cpu.pc = PRODUCER;
    cpu.er[7] = STACK_TOP - 4;
    h8sx_write32(&cpu, cpu.er[7], RETURN_PC);
    for (unsigned i = 0; cpu.pc != RETURN_PC && i < 128; i++) {
        if (!(cpu.pc >= PRODUCER && cpu.pc < 0x20254) &&
            !(cpu.pc >= PUSH && cpu.pc < 0x1f158)) return 0;
        if (cpu.pc == PUSH) pushes++;
        if (h8sx_step(&cpu) != H8SX_OK) return 0;
    }
    return cpu.pc == RETURN_PC && cpu.er[7] == STACK_TOP && pushes == enabled &&
           f.flags == flags && memcmp(expected, f.queue, sizeof(expected)) == 0;
}

int main(void)
{
    unsigned trials = 0;
    if (fread(image, 1, sizeof(image), stdin) != sizeof(image) || fgetc(stdin) != EOF) return 1;
    for (unsigned flags = 0; flags < 256; flags++) {
        for (unsigned head = 0; head < CAPACITY; head++) {
            for (unsigned count = 0; count <= CAPACITY; count++) {
                if (!trial(flags, head, count)) {
                    fprintf(stderr, "MAIN queue mismatch: flags=%u head=%u count=%u\n",
                            flags, head, count);
                    return 1;
                }
                trials++;
            }
        }
    }
    printf("MAIN 01-10 0x2023e: %u flag and DSP queue combinations passed\n", trials);
    return 0;
}
