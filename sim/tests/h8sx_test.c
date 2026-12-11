/* Offline host unit tests for the clean-room MIT C99 H8SX/1653 CPU core. */
#include "h8sx.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MEM_SIZE 0x10000u

struct flat_mem {
    uint8_t low[MEM_SIZE];   /* 0x000000..0x00ffff */
    uint8_t high[MEM_SIZE];  /* 0xff0000..0xffffff */
};

static uint8_t flat_read8(void *ctx, uint32_t addr)
{
    struct flat_mem *m = (struct flat_mem *)ctx;
    if (addr < MEM_SIZE) return m->low[addr];
    if (addr >= 0xff0000u) return m->high[addr - 0xff0000u];
    return 0xffu;
}

static void flat_write8(void *ctx, uint32_t addr, uint8_t val)
{
    struct flat_mem *m = (struct flat_mem *)ctx;
    if (addr < MEM_SIZE) m->low[addr] = val;
    else if (addr >= 0xff0000u) m->high[addr - 0xff0000u] = val;
}

static void load_code(struct flat_mem *m, uint32_t addr, const uint8_t *bytes, size_t len)
{
    for (size_t i = 0; i < len; ++i) {
        flat_write8(m, addr + (uint32_t)i, bytes[i]);
    }
}

static void setup(struct h8sx_cpu *c, struct flat_mem *m, uint32_t start_pc)
{
    struct h8sx_bus bus;
    memset(m, 0, sizeof(*m));
    memset(&bus, 0, sizeof(bus));
    bus.ctx = m;
    bus.read8 = flat_read8;
    bus.write8 = flat_write8;
    h8sx_init(c, bus);
    /* Vector 0 = start_pc */
    h8sx_write32(c, 0u, start_pc);
    h8sx_reset(c);
    c->er[7] = 0x00fff0u;
}

#define CHECK(cond)                                                          \
    do {                                                                     \
        if (!(cond)) {                                                       \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);  \
            exit(1);                                                         \
        }                                                                    \
    } while (0)

static void test_alu_and_flags(void)
{
    struct flat_mem m;
    struct h8sx_cpu c;
    /* mov.b #0x7f, r0l; add.b #0x01, r0l (V=1,N=1,H=1,C=0);
     * sub.b #0x80, r0l (Z=1,N=0,V=1? wait: 0x80-0x80=0, V=0,C=0);
     * mov.b #0x99, r1l; add.b #0x01, r1l; daa r1l (-> 0x00, C=1, Z=1);
     * sleep */
    static const uint8_t prog[] = {
        0xf8, 0x7f,       /* mov.b #0x7f, r0l */
        0x88, 0x01,       /* add.b #0x01, r0l -> 0x80 (H=1,N=1,V=1,C=0,Z=0) */
        0x0c, 0x89,       /* mov.b r0l, r1l */
        0xf9, 0x99,       /* mov.b #0x99, r1l */
        0x89, 0x01,       /* add.b #0x01, r1l -> 0x9a */
        0x0f, 0x09,       /* daa r1l -> 0x00, C=1, Z=1 */
        0x01, 0x80        /* sleep */
    };
    setup(&c, &m, 0x0100u);
    load_code(&m, 0x0100u, prog, sizeof(prog));

    CHECK(h8sx_step(&c) == H8SX_OK);
    CHECK(h8sx_get_r8(&c, 8u) == 0x7fu);

    CHECK(h8sx_step(&c) == H8SX_OK);
    CHECK(h8sx_get_r8(&c, 8u) == 0x80u);
    CHECK((c.ccr & (H8SX_CCR_H | H8SX_CCR_N | H8SX_CCR_Z | H8SX_CCR_V | H8SX_CCR_C))
          == (H8SX_CCR_H | H8SX_CCR_N | H8SX_CCR_V));

    CHECK(h8sx_run(&c, 10u) == 5u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK(h8sx_get_r8(&c, 9u) == 0x00u);
    CHECK((c.ccr & (H8SX_CCR_Z | H8SX_CCR_C)) == (H8SX_CCR_Z | H8SX_CCR_C));
}

static void test_daa_all_bcd_pairs(void)
{
    struct flat_mem m;
    struct h8sx_cpu c;
    static const uint8_t prog[] = {
        0x08, 0x98, /* add.b r1l, r0l */
        0x0f, 0x08, /* daa r0l */
        0x01, 0x80  /* sleep */
    };
    for (unsigned a = 0; a < 100u; ++a) {
        for (unsigned b = 0; b < 100u; ++b) {
            uint8_t ba = (uint8_t)(((a / 10u) << 4) | (a % 10u));
            uint8_t bb = (uint8_t)(((b / 10u) << 4) | (b % 10u));
            unsigned sum = a + b;
            uint8_t exp = (uint8_t)((((sum % 100u) / 10u) << 4) | (sum % 10u));
            setup(&c, &m, 0x0100u);
            load_code(&m, 0x0100u, prog, sizeof(prog));
            h8sx_set_r8(&c, 8u, ba);
            h8sx_set_r8(&c, 9u, bb);
            h8sx_run(&c, 10u);
            CHECK(h8sx_get_r8(&c, 8u) == exp);
            CHECK(((c.ccr & H8SX_CCR_C) != 0) == (sum >= 100u));
        }
    }
}

static void test_mul_div_shifts_and_bitops(void)
{
    struct flat_mem m;
    struct h8sx_cpu c;
    static const uint8_t prog[] = {
        0xf8, 0x0a,             /* mov.b #10, r0l */
        0xf0, 0x23,             /* mov.b #35, r0h */
        0x50, 0x00,             /* mulxu.b r0h, r0 -> r0 = 350 (0x015e) */
        0xf9, 0x0a,             /* mov.b #10, r1l */
        0x51, 0x90,             /* divxu.b r1l, r0 -> q=35(0x23) in r0l, rem=0 in r0h */
        0x10, 0x48,             /* shll.b #2, r0l -> 0x8c */
        0x70, 0x08,             /* bset #0, r0l -> 0x8d */
        0x72, 0x78,             /* bclr #7, r0l -> 0x0d */
        0x73, 0x28,             /* btst #2, r0l -> bit 2 is 1 -> Z=0 */
        0x77, 0x38,             /* bld #3, r0l -> bit 3 is 1 -> C=1 */
        0x01, 0x80              /* sleep */
    };
    setup(&c, &m, 0x0100u);
    load_code(&m, 0x0100u, prog, sizeof(prog));
    h8sx_run(&c, 32u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK(h8sx_get_r8(&c, 8u) == 0x0du);
    CHECK((c.ccr & H8SX_CCR_Z) == 0u);
    CHECK((c.ccr & H8SX_CCR_C) == H8SX_CCR_C);
}

static void test_h8sx_extensions_and_stack(void)
{
    struct flat_mem m;
    struct h8sx_cpu c;
    /* Test 01 7d (mov.b #imm, @aa:32), 6a 38 (bset #3, @aa:32),
     * 6a 30 (btst #3, @aa:32), 79 74 (mov.w #imm16, @aa:32),
     * 7a 74 (mov.l #imm32, @aa:32), 78 88 7a 89 (mova/b.l),
     * stm.l/ldm.l, jsr + rts/l, and bra/s delay slot. */
    static const uint8_t prog[] = {
        /* 0x0100: mov.b #0x12, @0xff2000:32 */
        0x01, 0x7d, 0x48, 0x12, 0x00, 0xff, 0x20, 0x00,
        /* 0x0108: bset #3, @0xff2000:32 -> 0x1a */
        0x6a, 0x38, 0x00, 0xff, 0x20, 0x00, 0x70, 0x30,
        /* 0x0110: mov.w #0xabcd, @0xff2002:32 */
        0x79, 0x74, 0xab, 0xcd, 0x48, 0x00, 0x00, 0xff, 0x20, 0x02,
        /* 0x011a: mov.l #0x11223344, @0xff2004:32 */
        0x7a, 0x74, 0x11, 0x22, 0x33, 0x44, 0x48, 0x00, 0x00, 0xff, 0x20, 0x04,
        /* 0x0126: mov.b #5, r0l; mova/w.l @(0x1000:16, r0.w), er1 -> 0x100a */
        0xf0, 0x00, 0xf8, 0x05,
        0x78, 0x09, 0x7a, 0xb9, 0x10, 0x00,
        /* 0x0130: jsr @0x000200:24 */
        0x5e, 0x00, 0x02, 0x00,
        /* 0x0134: bra/s +4 (delay slot sets r2l=0x55, skips mov.b #0x99,r2l) */
        0x40, 0x05,
        0xfa, 0x55, /* delay slot at 0x0136 */
        0xfa, 0x99, /* skipped at 0x0138 */
        /* 0x013a: sleep */
        0x01, 0x80
    };
    /* Subroutine at 0x0200: stm.l er4-er5, @-sp; clobber er4/er5; rts/l er4-er5 */
    static const uint8_t sub[] = {
        0x01, 0x10, 0x6d, 0xf4, /* stm.l er4-er5, @-sp */
        0x7a, 0x04, 0xde, 0xad, 0xbe, 0xef,
        0x7a, 0x05, 0xba, 0xad, 0xf0, 0x0d,
        0x54, 0x15              /* rts/l er4-er5 */
    };
    setup(&c, &m, 0x0100u);
    c.er[4] = 0x12345678u;
    c.er[5] = 0x9abcdef0u;
    load_code(&m, 0x0100u, prog, sizeof(prog));
    load_code(&m, 0x0200u, sub, sizeof(sub));

    h8sx_run(&c, 64u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK(h8sx_read8(&c, 0xff2000u) == 0x1au);
    CHECK(h8sx_read16(&c, 0xff2002u) == 0xabcdu);
    CHECK(h8sx_read32(&c, 0xff2004u) == 0x11223344u);
    CHECK(c.er[1] == 0x100au);
    CHECK(c.er[4] == 0x12345678u);
    CHECK(c.er[5] == 0x9abcdef0u);
    CHECK(c.er[7] == 0x00fff0u);
    CHECK(h8sx_get_r8(&c, 10u) == 0x55u);
}

static void test_h8sx_short_imms_shifts_and_disp32(void)
{
    struct flat_mem m;
    struct h8sx_cpu c;
    static const uint8_t prog[] = {
        /* mov.l #3, er0; add.l #4, er0 (-> 7); sub.l #2, er0 (-> 5); cmp.l #5, er0 (Z=1) */
        0x0f, 0xb8,
        0x0a, 0xc8,
        0x1a, 0xa8,
        0x1f, 0xd8,
        /* mov.l #0x1234:16, er1 (zero-extended); sub.l #0x0034:16, er1 (-> 0x1200) */
        0x7a, 0x09, 0x12, 0x34,
        0x7a, 0x39, 0x00, 0x34,
        /* shll.w #4, r1 (-> 0x2000); shlr.w #8, r1 (-> 0x0020) */
        0x10, 0x21,
        0x11, 0x61,
        /* mov.b #1, r2l; shll.b #3, r2l (03 83 10 0a -> 8) */
        0xfa, 0x01,
        0x03, 0x83, 0x10, 0x0a,
        /* mov.l #0x00ff2000, er3; mov.l er1, @er3+ (01 03 6d b1); mov.b #0x77, @(3:2, er3) (01 7d 33 77) */
        0x7a, 0x03, 0x00, 0xff, 0x20, 0x00,
        0x01, 0x03, 0x6d, 0xb1,
        0x01, 0x7d, 0x33, 0x77,
        /* mov.b @(0x00ff2007:32, er4), @er3 (er4=0 -> copies 0x77 to 0xff2004) */
        0x7a, 0x04, 0x00, 0x00, 0x00, 0x00,
        0x01, 0x78, 0xcc, 0x03, 0x00, 0xff, 0x20, 0x07,
        /* mov.l @(0x00ff2000:32, er4), er5 (78 c0 6b 25) */
        0x78, 0xc0, 0x6b, 0x25, 0x00, 0xff, 0x20, 0x00,
        0x01, 0x80
    };
    setup(&c, &m, 0x0100u);
    load_code(&m, 0x0100u, prog, sizeof(prog));
    h8sx_run(&c, 64u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK(c.er[0] == 5u);
    CHECK(c.er[1] == 0x00000020u);
    CHECK(h8sx_get_r8(&c, 10u) == 8u);
    CHECK(c.er[3] == 0x00ff2004u);
    CHECK(h8sx_read32(&c, 0xff2000u) == 0x00000020u);
    CHECK(h8sx_read8(&c, 0xff2007u) == 0x77u);
    CHECK(h8sx_read8(&c, 0xff2004u) == 0x77u);
    CHECK(c.er[5] == 0x00000020u);

    /* Regression: DIVXS signed N/Z flags, 0x80000000 / -1 without UB, and post-inc wrap. */
    {
        static const uint8_t ub_prog[] = {
            0x01, 0xd0, 0x53, 0x10, /* divxs.w r1, er0 */
            0x01, 0x7d, 0x82, 0x55, /* mov.b #0x55, @er2+ */
            0x01, 0x80
        };
        /* -10 / 2 -> q=-5 (0xfffb), r=0, N=1, Z=0 */
        setup(&c, &m, 0x0100u);
        c.er[0] = (uint32_t)-10;
        h8sx_set_r16(&c, 1u, 2u);
        load_code(&m, 0x0100u, ub_prog, sizeof(ub_prog));
        CHECK(h8sx_step(&c) == H8SX_OK);
        CHECK(c.er[0] == 0x0000fffbu);
        CHECK((c.ccr & (H8SX_CCR_N | H8SX_CCR_Z)) == H8SX_CCR_N);

        /* -10 / -2 -> q=+5, r=0, N=0, Z=0 */
        setup(&c, &m, 0x0100u);
        c.er[0] = (uint32_t)-10;
        h8sx_set_r16(&c, 1u, (uint16_t)-2);
        load_code(&m, 0x0100u, ub_prog, sizeof(ub_prog));
        CHECK(h8sx_step(&c) == H8SX_OK);
        CHECK(c.er[0] == 0x00000005u);
        CHECK((c.ccr & (H8SX_CCR_N | H8SX_CCR_Z)) == 0u);

        /* -10 / 0 -> N=0, Z=1 */
        setup(&c, &m, 0x0100u);
        c.er[0] = (uint32_t)-10;
        h8sx_set_r16(&c, 1u, 0u);
        load_code(&m, 0x0100u, ub_prog, sizeof(ub_prog));
        CHECK(h8sx_step(&c) == H8SX_OK);
        CHECK((c.ccr & (H8SX_CCR_N | H8SX_CCR_Z)) == H8SX_CCR_Z);

        /* 0x80000000 / -1 and post-inc across 0x7fffffff -> no UB */
        setup(&c, &m, 0x0100u);
        c.er[0] = 0x80000000u;
        h8sx_set_r16(&c, 1u, 0xffffu);
        c.er[2] = 0x7fffffffu;
        load_code(&m, 0x0100u, ub_prog, sizeof(ub_prog));
        CHECK(h8sx_step(&c) == H8SX_OK);
        h8sx_run(&c, 16u);
        CHECK(c.status == H8SX_SLEEP);
        CHECK(c.er[2] == 0x80000000u);

        /* Nested BRA/S in a delay slot must fault cleanly instead of recursing. */
        {
            static const uint8_t nested_bras[] = {0x40, 0x01, 0x40, 0x01};
            setup(&c, &m, 0x0100u);
            load_code(&m, 0x0100u, nested_bras, sizeof(nested_bras));
            CHECK(h8sx_step(&c) == H8SX_FAULT_UNIMPL);
            CHECK(c.fault_pc == 0x0102u);
        }

        /* JSR @ER7 must capture target before push32 decrements ER7. */
        {
            static const uint8_t jsr_sp[] = {0x5d, 0x70}; /* jsr @er7 */
            setup(&c, &m, 0x0100u);
            c.er[7] = 0x0200u;
            load_code(&m, 0x0100u, jsr_sp, sizeof(jsr_sp));
            CHECK(h8sx_step(&c) == H8SX_OK);
            CHECK(c.pc == 0x0200u);
            CHECK(c.er[7] == 0x01fcu);
            CHECK(h8sx_read32(&c, 0x01fcu) == 0x0102u);
        }
    }
}

static void test_irq_mode0_and_mode2(void)
{
    struct flat_mem m;
    struct h8sx_cpu c;
    /* Main at 0x0100: andc #0x7f, ccr; sleep; mov.b #0x77, r0l; sleep */
    static const uint8_t main_prog[] = {
        0x06, 0x7f,       /* enable interrupts in Mode 0 */
        0x01, 0x80,       /* sleep */
        0xf8, 0x77,       /* mov.b #0x77, r0l */
        0x01, 0x80        /* sleep */
    };
    /* ISR at 0x0300: stm.l er0-er1, @-sp; mov.b #0x42, @0xff2010:32; rte/l er0-er1 */
    static const uint8_t isr[] = {
        0x01, 0x10, 0x6d, 0xf0,
        0x01, 0x7d, 0x48, 0x42, 0x00, 0xff, 0x20, 0x10,
        0x56, 0x11
    };

    /* Mode 0 test */
    setup(&c, &m, 0x0100u);
    c.intm = 0u;
    h8sx_write32(&c, 88u * 4u, 0x0300u);
    load_code(&m, 0x0100u, main_prog, sizeof(main_prog));
    load_code(&m, 0x0300u, isr, sizeof(isr));

    /* Masked before andc #0x7f */
    CHECK(h8sx_irq(&c, 88u, 1u) == 0);
    h8sx_run(&c, 10u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK(h8sx_irq(&c, 88u, 1u) == 1);
    h8sx_run(&c, 20u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK(h8sx_read8(&c, 0xff2010u) == 0x42u);
    CHECK(h8sx_get_r8(&c, 8u) == 0x77u);
    CHECK(c.er[7] == 0x00fff0u);

    /* Mode 2 test (EXR priority mask) */
    setup(&c, &m, 0x0100u);
    c.intm = 2u;
    c.exr = 3u;
    h8sx_write32(&c, 88u * 4u, 0x0300u);
    load_code(&m, 0x0100u, main_prog, sizeof(main_prog));
    load_code(&m, 0x0300u, isr, sizeof(isr));
    h8sx_run(&c, 10u);
    CHECK(h8sx_irq(&c, 88u, 3u) == 0); /* priority 3 <= EXR 3 -> masked */
    CHECK(h8sx_irq(&c, 88u, 4u) == 1); /* priority 4 > EXR 3 -> accepted */
    CHECK((c.exr & 7u) == 4u);
    h8sx_run(&c, 20u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK((c.exr & 7u) == 3u);         /* EXR restored by rte/l */
    CHECK(h8sx_read8(&c, 0xff2010u) == 0x42u);
    CHECK(h8sx_get_r8(&c, 8u) == 0x77u);
    CHECK(c.er[7] == 0x00fff0u);
}

static void test_overlapping_ea_and_post_updates(void)
{
    struct h8sx_cpu c;
    struct flat_mem m;

    /* 01 78 80 80: mov.b @ER0+, @ER0+ updates ER0 between source and destination */
    {
        static const uint8_t code[] = { 0x01, 0x78, 0x80, 0x80, 0x01, 0x80 };
        setup(&c, &m, 0x0100u);
        load_code(&m, 0x0100u, code, sizeof(code));
        c.er[0] = 0x00000200u;
        h8sx_write8(&c, 0x0200u, 0x5au);
        h8sx_write8(&c, 0x0201u, 0x00u);
        h8sx_run(&c, 10u);
        CHECK(c.status == H8SX_SLEEP);
        CHECK(c.er[0] == 0x00000202u);
        CHECK(h8sx_read8(&c, 0x0200u) == 0x5au);
        CHECK(h8sx_read8(&c, 0x0201u) == 0x5au);
    }

    /* 01 53 6d 80: mov.w R0, @ER0+ stores updated R0 (0x0202) at original addr 0x0200 */
    {
        static const uint8_t code[] = { 0x01, 0x53, 0x6d, 0x80, 0x01, 0x80 };
        setup(&c, &m, 0x0100u);
        load_code(&m, 0x0100u, code, sizeof(code));
        c.er[0] = 0x00000200u;
        h8sx_run(&c, 10u);
        CHECK(c.status == H8SX_SLEEP);
        CHECK(c.er[0] == 0x00000202u);
        CHECK(h8sx_read16(&c, 0x0200u) == 0x0202u);
    }

    /* 01 73 6c 88: mov.b R0L, @ER0+ stores updated R0L (0x01) at original addr 0x0200 */
    {
        static const uint8_t code[] = { 0x01, 0x73, 0x6c, 0x88, 0x01, 0x80 };
        setup(&c, &m, 0x0100u);
        load_code(&m, 0x0100u, code, sizeof(code));
        c.er[0] = 0x00000200u;
        h8sx_run(&c, 10u);
        CHECK(c.status == H8SX_SLEEP);
        CHECK(c.er[0] == 0x00000201u);
        CHECK(h8sx_read8(&c, 0x0200u) == 0x01u);
    }

    /* 01 03 6d 80: mov.l ER0, @ER0+ stores updated ER0 (0x0204) at original addr 0x0200 */
    {
        static const uint8_t code[] = { 0x01, 0x03, 0x6d, 0x80, 0x01, 0x80 };
        setup(&c, &m, 0x0100u);
        load_code(&m, 0x0100u, code, sizeof(code));
        c.er[0] = 0x00000200u;
        h8sx_run(&c, 10u);
        CHECK(c.status == H8SX_SLEEP);
        CHECK(c.er[0] == 0x00000204u);
        CHECK(h8sx_read32(&c, 0x0200u) == 0x00000204u);
    }

    /* 01 00 6d 80: mov.l ER0, @-ER0 stores decremented ER0 (0x01fc) at 0x01fc */
    {
        static const uint8_t code[] = { 0x01, 0x00, 0x6d, 0x80, 0x01, 0x80 };
        setup(&c, &m, 0x0100u);
        load_code(&m, 0x0100u, code, sizeof(code));
        c.er[0] = 0x00000200u;
        h8sx_run(&c, 10u);
        CHECK(c.status == H8SX_SLEEP);
        CHECK(c.er[0] == 0x000001fcu);
        CHECK(h8sx_read32(&c, 0x01fcu) == 0x000001fcu);
    }
}

static void test_vbr_sbr_mem_alu_and_h8sx_muldiv(void)
{
    struct h8sx_cpu c;
    struct flat_mem m;

    /* LDC/STC VBR/SBR + 6a 35 cmp.b/add.b @aa:32, @aa:32 + 01 cc mulxu.b #imm4 + 01 ca mulu.l + 01 da divu.l */
    static const uint8_t code[] = {
        0x03, 0x60,                                     /* ldc er0, vbr */
        0x03, 0x71,                                     /* ldc er1, sbr */
        0x02, 0x62,                                     /* stc vbr, er2 */
        0x02, 0x73,                                     /* stc sbr, er3 */
        0x6a, 0x35, 0x00, 0x00, 0x02, 0x00, 0x48, 0x10, /* add.b @0x200:32, @0x201:32 */
        0x00, 0x00, 0x02, 0x01,
        0x6a, 0x35, 0x00, 0x00, 0x02, 0x00, 0x48, 0x20, /* cmp.b @0x200:32, @0x202:32 */
        0x00, 0x00, 0x02, 0x02,
        0x01, 0xcc, 0x50, 0xa4,                         /* mulxu.b #10, r4 */
        0x01, 0xca, 0x52, 0x56,                         /* mulu.l er5, er6 */
        0x01, 0xde, 0x53, 0x56,                         /* divu.l #5, er6 */
        0x6a, 0xf5, 0x00, 0x00, 0x02, 0x10,             /* mov.b #5, @0x210:32 */
        0x6b, 0xfa, 0x00, 0x00, 0x02, 0x12,             /* mov.w #10, @0x212:32 */
        0x01, 0x80                                      /* sleep */
    };
    setup(&c, &m, 0x0100u);
    load_code(&m, 0x0100u, code, sizeof(code));
    c.er[0] = 0x00010000u;
    c.er[1] = 0x00ff0000u;
    h8sx_write8(&c, 0x0200u, 0x12u);
    h8sx_write8(&c, 0x0201u, 0x23u);
    h8sx_write8(&c, 0x0202u, 0x12u);
    c.er[4] = 0x00000007u;
    c.er[5] = 1000u;
    c.er[6] = 2500u;

    h8sx_run(&c, 30u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK(c.vbr == 0x00010000u && c.er[2] == 0x00010000u);
    CHECK(c.sbr == 0x00ff0000u && c.er[3] == 0x00ff0000u);
    CHECK(h8sx_read8(&c, 0x0201u) == 0x35u);
    CHECK((c.er[4] & 0xffffu) == 70u);
    CHECK(c.er[6] == 500000u);
    CHECK(h8sx_read8(&c, 0x0210u) == 5u);
    CHECK(h8sx_read16(&c, 0x0212u) == 10u);
}

static void test_h8sx_0104_mem32_alu(void)
{
    struct h8sx_cpu c;
    struct flat_mem m;

    /* 01 04 6b 2c <aa:32> 82 20 : cmp.l @0x200:32, @er2+ (dst < src -> C=1)
     * 01 04 6b 2c <aa:32> 82 20 : cmp.l @0x200:32, @er2+ (dst >= src -> C=0, Z=1)
     * 01 04 6d 1c 83 10         : add.l @er1+, @er3+
     * 01 04 69 1c 03 30         : sub.l @er1, @er3
     */
    static const uint8_t code[] = {
        0x01, 0x04, 0x6b, 0x2c, 0x00, 0x00, 0x02, 0x00, 0x82, 0x20, /* cmp.l @0x200, @er2+ */
        0x45, 0x02,                                                 /* bcs +2 (taken) */
        0x01, 0x80,                                                 /* sleep (skipped) */
        0x01, 0x04, 0x6b, 0x2c, 0x00, 0x00, 0x02, 0x00, 0x82, 0x20, /* cmp.l @0x200, @er2+ */
        0x44, 0x02,                                                 /* bcc +2 (taken) */
        0x01, 0x80,                                                 /* sleep (skipped) */
        0x01, 0x04, 0x6d, 0x1c, 0x83, 0x10,                         /* add.l @er1+, @er3+ */
        0x01, 0x04, 0x69, 0x1c, 0x03, 0x30,                         /* sub.l @er1, @er3 */
        0x01, 0x80                                                  /* sleep */
    };
    setup(&c, &m, 0x0100u);
    load_code(&m, 0x0100u, code, sizeof(code));
    h8sx_write32(&c, 0x0200u, 7000000u);
    h8sx_write32(&c, 0x0210u, 5000000u);
    h8sx_write32(&c, 0x0214u, 7000000u);
    h8sx_write32(&c, 0x0220u, 100u);
    h8sx_write32(&c, 0x0224u, 25u);
    h8sx_write32(&c, 0x0230u, 1000u);
    h8sx_write32(&c, 0x0234u, 500u);
    c.er[1] = 0x0220u;
    c.er[2] = 0x0210u;
    c.er[3] = 0x0230u;

    h8sx_run(&c, 20u);
    CHECK(c.status == H8SX_SLEEP);
    CHECK(c.er[2] == 0x0218u);
    CHECK(c.er[1] == 0x0224u);
    CHECK(c.er[3] == 0x0234u);
    CHECK(h8sx_read32(&c, 0x0230u) == 1100u);
    CHECK(h8sx_read32(&c, 0x0234u) == 475u);

    /* Faulted CPU must refuse IRQ delivery and preserve its fault status */
    c.status = H8SX_FAULT_UNIMPL;
    c.exr = 0u;
    CHECK(h8sx_irq(&c, 88u, 7u) == 0);
    CHECK(c.status == H8SX_FAULT_UNIMPL);
}

static void test_extended_alu(void)
{
    struct flat_mem m;
    struct h8sx_cpu c;
    static const uint8_t prog[] = {
        1, 14, 0xd1, 0x10, 0x02, 0x00, 0xff, 0xff,
        1, 14, 0xe1, 0x20, 0xfe, 0x00, 0xff, 0xff,
        1, 14, 0xd9, 0x38, 0, 0, 2, 0, 0, 0, 0xff, 0xfe,
        1, 14, 0x02, 0x30, 0, 1,
    };
    setup(&c, &m, 0x100);
    load_code(&m, c.pc, prog, sizeof(prog));
    c.er[1] = 0xabcd0102u;
    c.er[2] = 0x208u;
    CHECK(h8sx_step(&c) == H8SX_OK && c.pc == 0x108u);
    CHECK(h8sx_read32(&c, 0x208) == 65535u);
    CHECK(h8sx_step(&c) == H8SX_OK && c.pc == 0x110u && (c.ccr & H8SX_CCR_Z));
    CHECK(h8sx_step(&c) == H8SX_OK && c.pc == 0x11cu);
    CHECK(h8sx_read32(&c, 0x208) == 1u);
    CHECK(h8sx_step(&c) == H8SX_OK && c.pc == 0x122u);
    CHECK(h8sx_read32(&c, 0x208) == 0u);

    static const uint8_t indexed[] = {
        0x01, 0x71, 0x68, 0xa9, /* byte store at ER2 + 1 */
        0x78, 0x11, 0x6b, 0x20, 0, 0, 2, 4, /* word load at 0x204 + R1L * 2 */
    };
    load_code(&m, c.pc, indexed, sizeof(indexed));
    CHECK(h8sx_step(&c) == H8SX_OK && h8sx_read8(&c, 0x209) == 2);
    CHECK(h8sx_step(&c) == H8SX_OK && h8sx_get_r16(&c, 0) == 2);

    for (unsigned i = 0; i < 4; ++i) {
        uint8_t div[] = {1, (i & 1) ? 0xd2 : 0xd0, (i & 2) ? 0x53 : 0x51, 0x10};
        setup(&c, &m, 0x100);
        load_code(&m, c.pc, div, sizeof(div));
        c.er[0] = 0xffffffffu;
        c.er[1] = i ? 2u : 0x200u;
        CHECK(h8sx_step(&c) == H8SX_OK && (c.er[0] & 0xffu) == 0u);
        CHECK((c.ccr & (H8SX_CCR_N | H8SX_CCR_Z)) == H8SX_CCR_N);
    }
}

int main(void)
{
    test_extended_alu();
    test_alu_and_flags();
    test_daa_all_bcd_pairs();
    test_mul_div_shifts_and_bitops();
    test_h8sx_extensions_and_stack();
    test_h8sx_short_imms_shifts_and_disp32();
    test_irq_mode0_and_mode2();
    test_overlapping_ea_and_post_updates();
    test_vbr_sbr_mem_alu_and_h8sx_muldiv();
    test_h8sx_0104_mem32_alu();
    puts("H8SX CPU core: host unit tests passed (incl. 10,000 DAA BCD pairs)");
    return 0;
}
