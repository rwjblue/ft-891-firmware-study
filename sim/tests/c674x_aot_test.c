/* Offline host unit tests for the Tier 3 static AOT C674x-to-C99 accelerator
 * (sim/core/c674x_aot.{h,c}). 100% synthetic machine code — zero stock firmware.
 * Every scenario runs identically on both the C99 interpreter and the AOT engine
 * and asserts bit-exact registers/memory and cycle-exact counters. */
#if !defined(_WIN32)
#define _POSIX_C_SOURCE 200809L
#endif

#include "c674x.h"
#include "c674x_aot.h"
#include "ft891_dsp_board.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#include <direct.h>
#include <process.h>
#else
#include <unistd.h>
#endif

#define C674X_L2_BASE 0x11800000u
#define C674X_L2_SIZE (256u * 1024u)

#define CHECK(cond)                                                          \
    do {                                                                     \
        if (!(cond)) {                                                       \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);  \
            exit(1);                                                         \
        }                                                                    \
    } while (0)

/* ---- Minimal C674x 32-bit Instruction Encoders ---- */

static uint32_t enc_nop(unsigned count, int p)
{
    return (((count - 1u) & 0xfu) << 13) | (p ? 1u : 0u);
}

static uint32_t enc_idle(void)
{
    return 0x0001e000u;
}

static uint32_t enc_dint(void)
{
    return 0x10004000u;
}

static uint32_t enc_rint(void)
{
    return 0x10006000u;
}

static uint32_t enc_mvk_s(int16_t imm16, unsigned dst, unsigned side, int p)
{
    return ((dst & 31u) << 23) | (((uint32_t)(uint16_t)imm16) << 7)
         | 0x28u | ((side & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_mvkh_s(uint16_t hi16, unsigned dst, unsigned side, int p)
{
    return ((dst & 31u) << 23) | ((uint32_t)hi16 << 7)
         | 0x68u | ((side & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_add_l_ri(int scst5, unsigned src2, unsigned dst, unsigned side, unsigned x, int p)
{
    return ((dst & 31u) << 23) | ((src2 & 31u) << 18) | (((uint32_t)scst5 & 31u) << 13)
         | ((x & 1u) << 12) | 0x0058u | ((side & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_mv_l(unsigned src2, unsigned dst, unsigned side, unsigned x, int p)
{
    return enc_add_l_ri(0, src2, dst, side, x, p);
}

static uint32_t enc_mpy_m(unsigned src1, unsigned src2, unsigned dst, unsigned side, unsigned x, int p)
{
    return ((dst & 31u) << 23) | ((src2 & 31u) << 18) | ((src1 & 31u) << 13)
         | ((x & 1u) << 12) | 0x0c80u | ((side & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_mpy32_m(unsigned src1, unsigned src2, unsigned dst, unsigned side, unsigned x, int p)
{
    return ((dst & 31u) << 23) | ((src2 & 31u) << 18) | ((src1 & 31u) << 13)
         | ((x & 1u) << 12) | 0x0800u | ((side & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_stw_d(unsigned src, unsigned base, unsigned ucst5, unsigned y, unsigned s, int p)
{
    return ((src & 31u) << 23) | ((base & 31u) << 18) | ((ucst5 & 31u) << 13)
         | (1u << 9) | ((y & 1u) << 7) | 0x74u | ((s & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_ldw_d(unsigned base, unsigned ucst5, unsigned dst, unsigned y, unsigned s, int p)
{
    return ((dst & 31u) << 23) | ((base & 31u) << 18) | ((ucst5 & 31u) << 13)
         | (1u << 9) | ((y & 1u) << 7) | 0x64u | ((s & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_ldw_d_postinc(unsigned base, unsigned ucst5, unsigned dst, unsigned y, unsigned s, int p)
{
    /* mode = 11 (0xb = *base++[ucst5]) -> bits 12:9 = 0xb */
    return ((dst & 31u) << 23) | ((base & 31u) << 18) | ((ucst5 & 31u) << 13)
         | (0xbu << 9) | ((y & 1u) << 7) | 0x64u | ((s & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_stw_d_postinc(unsigned src, unsigned base, unsigned ucst5, unsigned y, unsigned s, int p)
{
    return ((src & 31u) << 23) | ((base & 31u) << 18) | ((ucst5 & 31u) << 13)
         | (0xbu << 9) | ((y & 1u) << 7) | 0x74u | ((s & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_callp(uint32_t insn_addr, uint32_t target_addr, unsigned side, int p)
{
    int32_t disp = (int32_t)(target_addr - (insn_addr & ~31u)) >> 2;
    return (((uint32_t)disp & 0x1fffffu) << 7) | 0x10u | ((side & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_b_reg(unsigned src2_b, int p)
{
    /* B.S2 src2_b (op = 0x362) */
    return ((src2_b & 31u) << 18) | 0x0362u | (p ? 1u : 0u);
}

static uint32_t enc_b_irp(int p)
{
    return 0x001800e2u | (p ? 1u : 0u);
}

static uint32_t enc_mvc_to_ctrl(unsigned src2_b, unsigned crf_dst, unsigned crhi, int p)
{
    return ((crf_dst & 31u) << 23) | ((src2_b & 31u) << 18) | ((crhi & 31u) << 13)
         | 0x03a2u | (p ? 1u : 0u);
}

static uint32_t enc_sploop(unsigned ii, int p)
{
    return (((ii - 1u) & 31u) << 23) | 0x00038000u | (p ? 1u : 0u);
}

static uint32_t enc_spkernel(unsigned kfstg, int p)
{
    return ((kfstg & 63u) << 22) | 0x00034000u | (p ? 1u : 0u);
}

static uint32_t enc_fp_op(uint32_t op10, unsigned src1, unsigned src2, unsigned dst, unsigned side, unsigned x, int p)
{
    return ((dst & 31u) << 23) | ((src2 & 31u) << 18) | ((src1 & 31u) << 13)
         | ((x & 1u) << 12) | op10 | ((side & 1u) << 1) | (p ? 1u : 0u);
}

static void put_u32(uint8_t *buf, uint32_t off, uint32_t val)
{
    buf[off + 0u] = (uint8_t)val;
    buf[off + 1u] = (uint8_t)(val >> 8);
    buf[off + 2u] = (uint8_t)(val >> 16);
    buf[off + 3u] = (uint8_t)(val >> 24);
}

static uint32_t get_u32(const uint8_t *buf, uint32_t off)
{
    return (uint32_t)buf[off + 0u]
         | ((uint32_t)buf[off + 1u] << 8)
         | ((uint32_t)buf[off + 2u] << 16)
         | ((uint32_t)buf[off + 3u] << 24);
}

static uint32_t f32_bits(float f)
{
    union { float f; uint32_t u; } x;
    x.f = f;
    return x.u;
}

static void make_cache_dir(char out[256], const char *tag)
{
    const char *tmp = getenv("TMPDIR");
    if (tmp == NULL || tmp[0] == '\0') tmp = "/tmp";
#if defined(_WIN32)
    snprintf(out, 256u, "%s\\c674x_aot_test_%d_%s", tmp, (int)_getpid(), tag);
#else
    snprintf(out, 256u, "%s/c674x_aot_test_%ld_%s", tmp, (long)getpid(), tag);
#endif
}

static void run_and_compare_cpu(const uint8_t *l2_init,
                                uint32_t entry_pc,
                                uint64_t cycles,
                                const char *cache_dir,
                                struct c674x_cpu *out_aot_cpu,
                                uint8_t *out_aot_l2,
                                struct c674x_aot_stats *out_stats)
{
    static struct c674x_cpu ref_cpu, aot_cpu;
    static struct c674x_pkt_cache ref_cache, aot_cache;
    static uint8_t ref_l2[C674X_L2_SIZE];
    static uint8_t aot_l2[C674X_L2_SIZE];
    struct c674x_bus bus;
    struct c674x_aot_options opts;
    struct c674x_aot *aot;
    int ref_rc, aot_rc;

    memcpy(ref_l2, l2_init, C674X_L2_SIZE);
    memcpy(aot_l2, l2_init, C674X_L2_SIZE);

    memset(&bus, 0, sizeof(bus));
    bus.l2_base = C674X_L2_BASE;
    bus.l2_size = C674X_L2_SIZE;

    bus.l2_ram = ref_l2;
    c674x_init(&ref_cpu, bus);
    c674x_attach_cache(&ref_cpu, &ref_cache);
    ref_cpu.pc = entry_pc;
    ref_rc = c674x_run_cycles(&ref_cpu, cycles);

    bus.l2_ram = aot_l2;
    c674x_init(&aot_cpu, bus);
    c674x_attach_cache(&aot_cpu, &aot_cache);
    aot_cpu.pc = entry_pc;
    memset(&opts, 0, sizeof(opts));
    opts.cache_dir = cache_dir;
    opts.entry_pc = entry_pc;
    aot = c674x_aot_attach(&aot_cpu, &opts);
    CHECK(aot != NULL);

    aot_rc = c674x_run_cycles(&aot_cpu, cycles);
    CHECK(aot_rc == ref_rc);
    CHECK(aot_cpu.status == ref_cpu.status);
    CHECK(aot_cpu.pc == ref_cpu.pc);
    CHECK(aot_cpu.cycle == ref_cpu.cycle);
    CHECK(aot_cpu.active_cycles == ref_cpu.active_cycles);
    CHECK(aot_cpu.packets_executed == ref_cpu.packets_executed);
    CHECK(memcmp(aot_cpu.gpr, ref_cpu.gpr, sizeof(aot_cpu.gpr)) == 0);
    CHECK(memcmp(aot_cpu.ctrl, ref_cpu.ctrl, sizeof(aot_cpu.ctrl)) == 0);
    CHECK(memcmp(aot_l2, ref_l2, C674X_L2_SIZE) == 0);

    if (out_stats != NULL) c674x_aot_get_stats(aot, out_stats);
    if (out_aot_cpu != NULL) *out_aot_cpu = aot_cpu;
    if (out_aot_l2 != NULL) memcpy(out_aot_l2, aot_l2, C674X_L2_SIZE);

    c674x_aot_destroy(aot);
}

/* 1. Cold compile -> warm cache hit + SHA-256 key isolation on L2 modification */
static void test_aot_cache_and_key_isolation(const char *cache_dir)
{
    static uint8_t l2[C674X_L2_SIZE];
    struct c674x_aot_stats st1, st2, st3;
    struct c674x_cpu cpu_out;

    memset(l2, 0, sizeof(l2));
    put_u32(l2, 0x00u, enc_mvk_s(42, 4u, 0u, 0));
    put_u32(l2, 0x04u, enc_add_l_ri(8, 4u, 5u, 0u, 0u, 0));
    put_u32(l2, 0x08u, enc_nop(5u, 0));

    run_and_compare_cpu(l2, C674X_L2_BASE, 7ULL, cache_dir, &cpu_out, NULL, &st1);
    CHECK(st1.cache_hit == 0);
    CHECK(st1.dirty == 0);
    CHECK(st1.packets_compiled >= 3u);
    CHECK(cpu_out.gpr[C674X_REG_A(5u)] == 50u);

    /* Second attach with identical L2 must be a warm cache hit with identical SHA-256 key */
    run_and_compare_cpu(l2, C674X_L2_BASE, 7ULL, cache_dir, &cpu_out, NULL, &st2);
    CHECK(st2.cache_hit == 1);
    CHECK(strcmp(st1.cache_key, st2.cache_key) == 0);
    CHECK(cpu_out.gpr[C674X_REG_A(5u)] == 50u);

    /* Change immediate 42 -> 99: cache key must change and recompile cleanly */
    put_u32(l2, 0x00u, enc_mvk_s(99, 4u, 0u, 0));
    run_and_compare_cpu(l2, C674X_L2_BASE, 7ULL, cache_dir, &cpu_out, NULL, &st3);
    CHECK(st3.cache_hit == 0);
    CHECK(strcmp(st1.cache_key, st3.cache_key) != 0);
    CHECK(cpu_out.gpr[C674X_REG_A(5u)] == 107u);
}

/* 2. Superblock, VLIW parallel swap, E1/E2/E4/E5 latencies, and hot CALLP + B B3 leaf stub */
static void test_aot_superblock_vliw_and_leaf(const char *cache_dir)
{
    static uint8_t l2[C674X_L2_SIZE];
    static uint8_t l2_out[C674X_L2_SIZE];
    struct c674x_cpu cpu_out;
    struct c674x_aot_stats st;
    uint32_t pc = 0u;
    uint32_t leaf_off = 0x200u;
    unsigned k;

    memset(l2, 0, sizeof(l2));
    /* Leaf subroutine at L2_BASE + 0x200: A4 = A4 + 7; B B3; NOP 5 */
    put_u32(l2, leaf_off + 0x00u, enc_b_reg(3u, 1));
    put_u32(l2, leaf_off + 0x04u, enc_add_l_ri(7, 4u, 4u, 0u, 0u, 0));
    put_u32(l2, leaf_off + 0x08u, enc_nop(5u, 0));

    /* Setup A1=10, A2=20, A4=1, B4=L2_BASE+0x1000 */
    put_u32(l2, pc, enc_mvk_s(10, 1u, 0u, 1)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(20, 2u, 1u, 0)); pc += 4u;
    /* Parallel swap A1 <-> A2 (reads old values simultaneously!) */
    put_u32(l2, pc, enc_mv_l(2u, 1u, 0u, 1u, 1)); pc += 4u; /* A1 = B2 (20) */
    put_u32(l2, pc, enc_mv_l(1u, 2u, 1u, 1u, 0)); pc += 4u; /* B2 = A1 (10) */
    /* E2 MPY & E4 MPY32 & E5 LDW/STW */
    put_u32(l2, pc, enc_mvk_s(1, 4u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mpy_m(1u, 2u, 6u, 0u, 1u, 0)); pc += 4u;     /* A6 = 20 * 10 = 200 (E2) */
    put_u32(l2, pc, enc_mpy32_m(1u, 2u, 7u, 0u, 1u, 0)); pc += 4u;   /* A7 = 200 (E4) */
    put_u32(l2, pc, enc_mvk_s(0x1000, 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x1180u, 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_stw_d(6u, 4u, 0u, 1u, 0u, 0)); pc += 4u;     /* *(B4) = A6 (200) */
    put_u32(l2, pc, enc_ldw_d(4u, 0u, 8u, 1u, 0u, 0)); pc += 4u;     /* A8 = *(B4) (E5) */
    put_u32(l2, pc, enc_nop(5u, 0)); pc += 4u;

    /* Call leaf 5 times (>= 4 refs triggers hot leaf-stub helper generation!) */
    for (k = 0u; k < 5u; ++k) {
        put_u32(l2, pc, enc_callp(C674X_L2_BASE + pc, C674X_L2_BASE + leaf_off, 1u, 0));
        pc += 4u;
    }
    put_u32(l2, pc, enc_nop(5u, 0));

    run_and_compare_cpu(l2, C674X_L2_BASE, 90ULL, cache_dir, &cpu_out, l2_out, &st);
    CHECK(st.dirty == 0);
    CHECK(cpu_out.gpr[C674X_REG_A(1u)] == 20u);
    CHECK(cpu_out.gpr[C674X_REG_B(2u)] == 10u);
    CHECK(cpu_out.gpr[C674X_REG_A(6u)] == 200u);
    CHECK(cpu_out.gpr[C674X_REG_A(7u)] == 200u);
    CHECK(cpu_out.gpr[C674X_REG_A(8u)] == 200u);
    CHECK(cpu_out.gpr[C674X_REG_A(4u)] == 1u + 5u * 7u);
    CHECK(get_u32(l2_out, 0x1000u) == 200u);
}

/* 3. SPLOOP (ii=6 scalar pipeline + FP normal & subnormal bailout!) */
static void test_aot_sploop_fp_and_subnormal(const char *cache_dir)
{
    static uint8_t l2[C674X_L2_SIZE];
    static uint8_t l2_out[C674X_L2_SIZE];
    struct c674x_cpu cpu_out;
    struct c674x_aot_stats st;
    uint32_t pc = 0u;
    unsigned i;

    memset(l2, 0, sizeof(l2));
    /* Input array at 0x11801000 (8 floats), output at 0x11801100 */
    for (i = 0u; i < 8u; ++i) {
        put_u32(l2, 0x1000u + i * 4u, f32_bits((float)(i + 1u) * 1.5f));
    }

    /* B0 = 8 (8 iters -> ILC=8), MVC B0, ILC (crf=13, crhi=0) */
    put_u32(l2, pc, enc_mvk_s(8, 0u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvc_to_ctrl(0u, 13u, 0u, 0)); pc += 4u;
    /* A4 = 0x11801000 (in), B4 = 0x11801100 (out), A5 = 2.0f (0x40000000) */
    put_u32(l2, pc, enc_mvk_s(0x1000, 4u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x1180u, 4u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(0x1100, 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x1180u, 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(0, 5u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x4000u, 5u, 0u, 0)); pc += 4u;
    /* SPLOOP 6: load A6 = *A4++, NOP 4, MPYSP A6, A5, A7, NOP 3, STW A7, *B4++, SPKERNEL 0 */
    put_u32(l2, pc, enc_sploop(6u, 0)); pc += 4u;
    put_u32(l2, pc, enc_ldw_d_postinc(4u, 1u, 6u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_nop(4u, 0)); pc += 4u;
    put_u32(l2, pc, enc_fp_op(0x0e00u, 6u, 5u, 7u, 0u, 0u, 0)); pc += 4u; /* MPYSP.M1 A6, A5, A7 */
    put_u32(l2, pc, enc_nop(3u, 0)); pc += 4u;
    put_u32(l2, pc, enc_stw_d_postinc(7u, 4u, 1u, 1u, 0u, 1)); pc += 4u;
    put_u32(l2, pc, enc_spkernel(0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_nop(5u, 0));

    run_and_compare_cpu(l2, C674X_L2_BASE, 120ULL, cache_dir, &cpu_out, l2_out, &st);
    CHECK(st.sploops_compiled >= 1u);
    CHECK(st.dirty == 0);
    for (i = 0u; i < 8u; ++i) {
        CHECK(get_u32(l2_out, 0x1100u + i * 4u) == f32_bits((float)(i + 1u) * 3.0f));
    }

    /* Inject a subnormal SP input (0x00000001) at index 4 to exercise branchless FP bailout! */
    put_u32(l2, 0x1000u + 4u * 4u, 0x00000001u);
    run_and_compare_cpu(l2, C674X_L2_BASE, 120ULL, cache_dir, &cpu_out, l2_out, &st);
    CHECK(st.dirty == 0);
    CHECK(get_u32(l2_out, 0x1100u + 4u * 4u) == 0u); /* C674x flushes subnormal input to 0 */
}

/* 4. Non-default FADCR rounding mode fallback (RTZ vs RNE) */
static void test_aot_fp_rounding_fallback(const char *cache_dir)
{
    static uint8_t l2[C674X_L2_SIZE];
    struct c674x_cpu cpu_out;
    uint32_t pc = 0u;

    memset(l2, 0, sizeof(l2));
    /* A4 = 1.0f (0x3f800000), A5 = 2^-24 (0x33800000) + 2^-25 (0x33400000 -> 0x33c00000) */
    put_u32(l2, pc, enc_mvk_s(0, 4u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x3f80u, 4u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(0, 5u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x33c0u, 5u, 0u, 0)); pc += 4u;
    /* Set FADCR (crf=18, crhi=0) = 0x0200 (round toward zero on side 1) */
    put_u32(l2, pc, enc_mvk_s(0x0200, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvc_to_ctrl(1u, 18u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_nop(2u, 0)); pc += 4u;
    /* ADDSP.L1 A4, A5, A6 (op = 0x0218) -> RTZ keeps 0x3f800000, RNE would round up to 0x3f800001 */
    put_u32(l2, pc, enc_fp_op(0x0218u, 4u, 5u, 6u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_nop(5u, 0));

    run_and_compare_cpu(l2, C674X_L2_BASE, 25ULL, cache_dir, &cpu_out, NULL, NULL);
    CHECK(cpu_out.gpr[C674X_REG_A(6u)] == 0x3f800000u);
}

/* 5. IDLE + PDCCMD Supervisor MEGPD + Timer64P2 INT4 wakeup + B IRP + DINT/RINT */
static void test_aot_idle_int5_and_birp(const char *cache_dir)
{
    static struct ft891_dsp_board ref_b, aot_b;
    static uint8_t l2[C674X_L2_SIZE];
    struct c674x_aot_options opts;
    struct c674x_aot *aot;
    uint32_t pc = 0x400u;
    uint32_t stop_pc;

    memset(l2, 0, sizeof(l2));
    /* ISTP = 0x11800000 -> INT4 vector at 0x11800080: increment A10, B IRP, NOP 5 */
    put_u32(l2, 0x0080u, enc_add_l_ri(1, 10u, 10u, 0u, 0u, 0));
    put_u32(l2, 0x0084u, enc_b_irp(0));
    put_u32(l2, 0x0088u, enc_nop(5u, 0));

    /* Entry at 0x11800400: enable IER (INT4=bit 4, NMIE=bit 1) + CSR.GIE, write PDCCMD=0x10000, IDLE, DINT/RINT */
    put_u32(l2, pc, enc_mvk_s(0x0012, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvc_to_ctrl(1u, 4u, 0u, 0)); pc += 4u;  /* IER = 0x12 (NMIE | INT4) */
    put_u32(l2, pc, enc_mvk_s(1, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvc_to_ctrl(1u, 1u, 0u, 0)); pc += 4u;  /* CSR = 1 (GIE) */
    put_u32(l2, pc, enc_mvk_s((int16_t)(FT891_DSP_PDCCMD_ADDR & 0xffffu), 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s((uint16_t)(FT891_DSP_PDCCMD_ADDR >> 16), 4u, 1u, 0)); pc += 4u;  /* B4 = PDCCMD */
    put_u32(l2, pc, enc_mvk_s(0, 5u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x0001u, 5u, 1u, 0)); pc += 4u;  /* B5 = 0x00010000 (MEGPD) */
    put_u32(l2, pc, enc_stw_d(5u, 4u, 0u, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_idle()); pc += 4u;
    put_u32(l2, pc, enc_dint()); pc += 4u;
    put_u32(l2, pc, enc_add_l_ri(5, 11u, 11u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_rint()); pc += 4u;
    stop_pc = C674X_L2_BASE + pc;
    put_u32(l2, pc, enc_nop(5u, 0));

    ft891_dsp_board_init(&ref_b);
    ft891_dsp_board_load_l2(&ref_b, l2, sizeof(l2));
    ft891_dsp_board_mmio_write(&ref_b, FT891_DSP_INTC_BASE + 0x104u, 4u, 0x00000019u);
    ref_b.timer2_prescale = 1ULL;
    ft891_dsp_board_mmio_write(&ref_b, FT891_DSP_TIMER2_BASE + 0x18u, 4u, 500u);
    ft891_dsp_board_mmio_write(&ref_b, FT891_DSP_TIMER2_BASE + 0x24u, 4u, 1u);
    ft891_dsp_board_mmio_write(&ref_b, FT891_DSP_TIMER2_BASE + 0x44u, 4u, 1u);
    ft891_dsp_board_mmio_write(&ref_b, FT891_DSP_TIMER2_BASE + 0x20u, 4u, 0x80u);
    ref_b.cpu.pc = C674X_L2_BASE + 0x400u;
    ref_b.cpu.ctrl[C674X_CTRL_ISTP] = C674X_L2_BASE;
    ref_b.target_min_int5 = 0;
    ref_b.max_cycles = 2000ULL;
    ref_b.stop_on_breakpoint = 1u;
    ref_b.breakpoint_pc = stop_pc;
    ft891_dsp_board_run(&ref_b);

    ft891_dsp_board_init(&aot_b);
    ft891_dsp_board_load_l2(&aot_b, l2, sizeof(l2));
    ft891_dsp_board_mmio_write(&aot_b, FT891_DSP_INTC_BASE + 0x104u, 4u, 0x00000019u);
    aot_b.timer2_prescale = 1ULL;
    ft891_dsp_board_mmio_write(&aot_b, FT891_DSP_TIMER2_BASE + 0x18u, 4u, 500u);
    ft891_dsp_board_mmio_write(&aot_b, FT891_DSP_TIMER2_BASE + 0x24u, 4u, 1u);
    ft891_dsp_board_mmio_write(&aot_b, FT891_DSP_TIMER2_BASE + 0x44u, 4u, 1u);
    ft891_dsp_board_mmio_write(&aot_b, FT891_DSP_TIMER2_BASE + 0x20u, 4u, 0x80u);
    aot_b.cpu.pc = C674X_L2_BASE + 0x400u;
    aot_b.cpu.ctrl[C674X_CTRL_ISTP] = C674X_L2_BASE;
    aot_b.target_min_int5 = 0;
    aot_b.max_cycles = 2000ULL;
    aot_b.stop_on_breakpoint = 1u;
    aot_b.breakpoint_pc = stop_pc;
    memset(&opts, 0, sizeof(opts));
    opts.cache_dir = cache_dir;
    opts.entry_pc = C674X_L2_BASE + 0x400u;
    aot = c674x_aot_attach(&aot_b.cpu, &opts);
    CHECK(aot != NULL);
    ft891_dsp_board_run(&aot_b);

    CHECK(aot_b.cpu.gpr[C674X_REG_A(10u)] == 1u);
    CHECK(aot_b.cpu.gpr[C674X_REG_A(11u)] == 5u);
    CHECK(aot_b.megpd_sleep_cycles > 0u);
    CHECK(aot_b.megpd_sleep_cycles == ref_b.megpd_sleep_cycles);
    CHECK(aot_b.cpu.cycle == ref_b.cpu.cycle);
    CHECK(aot_b.cpu.active_cycles == ref_b.cpu.active_cycles);
    CHECK(aot_b.cpu.gpr[C674X_REG_A(10u)] == ref_b.cpu.gpr[C674X_REG_A(10u)]);
    CHECK(aot_b.cpu.gpr[C674X_REG_A(11u)] == ref_b.cpu.gpr[C674X_REG_A(11u)]);
    c674x_aot_destroy(aot);
}

/* 6. EMIFA CS2 write-guard fault inside AOT */
static void test_aot_emifa_write_guard(const char *cache_dir)
{
    static struct ft891_dsp_board ref_b, aot_b;
    static uint8_t l2[C674X_L2_SIZE];
    struct c674x_aot_options opts;
    struct c674x_aot *aot;
    uint32_t pc = 0u;

    memset(l2, 0, sizeof(l2));
    /* Write to EMIFA CS2 SBL region 0x60000000 -> must fault immediately */
    put_u32(l2, pc, enc_mvk_s(0, 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x6000u, 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(0x1234, 5u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_stw_d(5u, 4u, 0u, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_nop(5u, 0));

    ft891_dsp_board_init(&ref_b);
    ft891_dsp_board_load_l2(&ref_b, l2, sizeof(l2));
    ref_b.cpu.pc = C674X_L2_BASE;
    ref_b.target_min_int5 = 0;
    ref_b.max_cycles = 50ULL;
    ft891_dsp_board_run(&ref_b);

    ft891_dsp_board_init(&aot_b);
    ft891_dsp_board_load_l2(&aot_b, l2, sizeof(l2));
    aot_b.cpu.pc = C674X_L2_BASE;
    aot_b.target_min_int5 = 0;
    aot_b.max_cycles = 50ULL;
    memset(&opts, 0, sizeof(opts));
    opts.cache_dir = cache_dir;
    opts.entry_pc = C674X_L2_BASE;
    aot = c674x_aot_attach(&aot_b.cpu, &opts);
    CHECK(aot != NULL);
    ft891_dsp_board_run(&aot_b);

    CHECK(ref_b.cpu.status == C674X_FAULT_FLASH_WRITE);
    CHECK(aot_b.cpu.status == ref_b.cpu.status);
    CHECK(aot_b.emifa_sbl_faults == 1u);
    CHECK(aot_b.cpu.cycle == ref_b.cpu.cycle);
    CHECK(aot_b.cpu.fault_addr == ref_b.cpu.fault_addr);
    c674x_aot_destroy(aot);
}

/* 7. Adjacent .bss write (no false invalidation!) vs true self-modifying L2 code write */
static void test_aot_smc_and_adjacent_bss(const char *cache_dir)
{
    static uint8_t l2[C674X_L2_SIZE];
    static uint8_t l2_out[C674X_L2_SIZE];
    struct c674x_cpu cpu_out;
    struct c674x_aot_stats st;
    uint32_t pc = 0u;
    uint32_t bss_off = 0x100u; /* Same 512-byte page as code at 0x000, but NOT in code_hw_mask! */
    uint32_t smc_off;

    /* Part A: write to adjacent .bss word in same 512-byte page -> dirty MUST stay 0! */
    memset(l2, 0, sizeof(l2));
    put_u32(l2, pc, enc_mvk_s((int16_t)bss_off, 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x1180u, 4u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(0x5a5a, 5u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_stw_d(5u, 4u, 0u, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_nop(5u, 0));

    run_and_compare_cpu(l2, C674X_L2_BASE, 10ULL, cache_dir, &cpu_out, l2_out, &st);
    CHECK(st.dirty == 0);
    CHECK(get_u32(l2_out, bss_off) == 0x5a5au);

    /* Part B: overwrite a compiled instruction word ahead of PC -> dirty MUST become 1
     * and the newly written instruction (MVK 77, A9) MUST execute bit-exactly via fallback! */
    memset(l2, 0, sizeof(l2));
    pc = 0u;
    smc_off = 0x20u;
    {
        uint32_t new_insn = enc_mvk_s(77, 9u, 0u, 0);
        put_u32(l2, pc, enc_mvk_s((int16_t)smc_off, 4u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvkh_s(0x1180u, 4u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvk_s((int16_t)(new_insn & 0xffffu), 5u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvkh_s((uint16_t)(new_insn >> 16), 5u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_stw_d(5u, 4u, 0u, 1u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_nop(3u, 0)); pc += 4u;
        CHECK(pc <= smc_off);
        while (pc < smc_off) { put_u32(l2, pc, enc_nop(1u, 0)); pc += 4u; }
        /* Original compiled instruction at smc_off sets A9 = 11; SMC overwrites it to A9 = 77! */
        put_u32(l2, smc_off, enc_mvk_s(11, 9u, 0u, 0));
        put_u32(l2, smc_off + 4u, enc_nop(5u, 0));
    }

    run_and_compare_cpu(l2, C674X_L2_BASE, 20ULL, cache_dir, &cpu_out, l2_out, &st);
    CHECK(st.dirty == 1);
    CHECK(cpu_out.gpr[C674X_REG_A(9u)] == 77u);

    /* Part C: AOT store overwriting code previously executed ONLY via interpreter fallback
     * (outside static discovery) MUST invalidate the interpreter packet cache! */
    memset(l2, 0, sizeof(l2));
    {
        uint32_t dyn_off = 0x2000u; /* undiscovered target page (different 512 B page from entry) */
        uint32_t ret1_off = 0x40u;
        uint32_t ret2_off = 0x60u;
        uint32_t new_insn = enc_mvk_s(77, 9u, 0u, 0);
        uint32_t ptr_off = 0x1000u; /* holds dyn target address at runtime so CFG cannot see it */
        put_u32(l2, ptr_off, C674X_L2_BASE + dyn_off);
        /* Dynamic function at 0x2000: MVK 11, A9; B B3; NOP 5 */
        put_u32(l2, dyn_off + 0x00u, enc_mvk_s(11, 9u, 0u, 0));
        put_u32(l2, dyn_off + 0x04u, enc_b_reg(3u, 0));
        put_u32(l2, dyn_off + 0x08u, enc_nop(5u, 0));

        /* Entry at 0x00: load indirect fn ptr from [0x1000] into B0, set B3=ret1, call B B0 */
        pc = 0u;
        put_u32(l2, pc, enc_mvk_s((int16_t)ptr_off, 4u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvkh_s(0x1180u, 4u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_ldw_d(4u, 0u, 0u, 1u, 1u, 0)); pc += 4u; /* LDW *+B4[0], B0 (lat 5) */
        put_u32(l2, pc, enc_mvk_s((int16_t)ret1_off, 3u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvkh_s(0x1180u, 3u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_nop(4u, 0)); pc += 4u;
        put_u32(l2, pc, enc_b_reg(0u, 0)); pc += 4u;
        put_u32(l2, pc, enc_nop(5u, 0)); pc += 4u;
        CHECK(pc <= ret1_off);

        /* ret1 (0x40): overwrite 0x11802000 with MVK 77, A9 via AOT STW, then call B0 again! */
        pc = ret1_off;
        put_u32(l2, pc, enc_mvk_s((int16_t)(new_insn & 0xffffu), 5u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvkh_s((uint16_t)(new_insn >> 16), 5u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_stw_d(5u, 0u, 0u, 1u, 1u, 0)); pc += 4u; /* STW B5, *+B0[0] */
        put_u32(l2, pc, enc_mvk_s((int16_t)ret2_off, 3u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvkh_s(0x1180u, 3u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_b_reg(0u, 0)); pc += 4u;
        put_u32(l2, pc, enc_nop(5u, 0)); pc += 4u;
        CHECK(pc <= ret2_off);
        put_u32(l2, ret2_off, enc_nop(5u, 0));

        /* Must match interpreter bit-exactly AND produce A9 = 77 (not stale cached 11)! */
        run_and_compare_cpu(l2, C674X_L2_BASE, 60ULL, cache_dir, &cpu_out, l2_out, &st);
        CHECK(cpu_out.gpr[C674X_REG_A(9u)] == 77u);
    }

    /* Part D: turning word 7 (offset 28) of a discovered fetch packet from an ordinary word
     * into a compact-packet header (0xe0400000) MUST invalidate AOT! */
    memset(l2, 0, sizeof(l2));
    {
        /* Fetch packet 0 (0x00..0x1f): CALLP jumps to 0x20 so discovery stops at 0x00
         * (before word 7 at 0x1c, which is initially 0x00000000, not a compact header). */
        put_u32(l2, 0x00u, enc_callp(0x00u, 0x20u, 0u, 0));
        put_u32(l2, 0x04u, enc_mvk_s(42, 9u, 0u, 0));
        /* 0x20: write 0xe0400000 to 0x1180001c (word 7 of fetch packet 0) */
        pc = 0x20u;
        put_u32(l2, pc, enc_mvk_s(0x001c, 4u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvkh_s(0x1180u, 4u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvk_s(0x0000, 5u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvkh_s(0xe040u, 5u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_stw_d(5u, 4u, 0u, 1u, 1u, 0)); pc += 4u;
        put_u32(l2, pc, enc_mvk_s(0, 9u, 0u, 0)); pc += 4u;
        put_u32(l2, pc, enc_nop(4u, 0)); pc += 4u;

        run_and_compare_cpu(l2, C674X_L2_BASE, 25ULL, cache_dir, &cpu_out, l2_out, &st);
        CHECK(st.dirty == 1);
    }

    /* Part E: cacheless CPU (cpu->cache == NULL) preserves pending E1 writebacks identically to interpreter */
    {
        static struct c674x_cpu ref_nc, aot_nc;
        static uint8_t ref_nc_l2[C674X_L2_SIZE];
        static uint8_t aot_nc_l2[C674X_L2_SIZE];
        struct c674x_bus bus;
        struct c674x_aot_options opts;
        struct c674x_aot *aot;

        memset(ref_nc_l2, 0, sizeof(ref_nc_l2));
        put_u32(ref_nc_l2, 0x00u, enc_mvk_s(8, 0u, 1u, 0)); /* MVK 8, B0 */
        put_u32(ref_nc_l2, 0x04u, enc_mvc_to_ctrl(0u, 13u, 0u, 0)); /* MVC B0, ILC */
        put_u32(ref_nc_l2, 0x08u, enc_nop(4u, 0));
        memcpy(aot_nc_l2, ref_nc_l2, sizeof(aot_nc_l2));

        memset(&bus, 0, sizeof(bus));
        bus.l2_base = C674X_L2_BASE;
        bus.l2_size = C674X_L2_SIZE;

        bus.l2_ram = ref_nc_l2;
        c674x_init(&ref_nc, bus);
        ref_nc.pc = C674X_L2_BASE;
        CHECK(c674x_run_cycles(&ref_nc, 1ULL) == C674X_OK);

        bus.l2_ram = aot_nc_l2;
        c674x_init(&aot_nc, bus);
        aot_nc.pc = C674X_L2_BASE;
        memset(&opts, 0, sizeof(opts));
        opts.cache_dir = cache_dir;
        opts.entry_pc = C674X_L2_BASE;
        aot = c674x_aot_attach(&aot_nc, &opts);
        CHECK(aot != NULL);
        CHECK(c674x_run_cycles(&aot_nc, 1ULL) == C674X_OK);

        CHECK(ref_nc.gpr[C674X_REG_B(0u)] == 0u);
        CHECK(aot_nc.gpr[C674X_REG_B(0u)] == 0u);
        CHECK(memcmp(aot_nc.gpr, ref_nc.gpr, sizeof(aot_nc.gpr)) == 0);
        c674x_aot_destroy(aot);
    }
}

/* 8. AMR != 0 circular addressing fallback & clean re-entry */
static void test_aot_amr_circular_fallback(const char *cache_dir)
{
    static uint8_t l2[C674X_L2_SIZE];
    static uint8_t l2_out[C674X_L2_SIZE];
    struct c674x_cpu cpu_out;
    struct c674x_aot_stats st;
    uint32_t pc = 0u;

    memset(l2, 0, sizeof(l2));
    /* Place 4 words at 0x11801000..0x1180100f (16-byte aligned circular buffer, BK0=3 -> 2^(3+1)=16B) */
    put_u32(l2, 0x1000u, 101u);
    put_u32(l2, 0x1004u, 102u);
    put_u32(l2, 0x1008u, 103u);
    put_u32(l2, 0x100cu, 104u);

    /* AMR = (3 << 16) | 1 (A4 uses BK0=16 bytes); A4 = 0x1180100c */
    put_u32(l2, pc, enc_mvk_s(0x0001, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x0003u, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvc_to_ctrl(1u, 0u, 0u, 0)); pc += 4u; /* AMR */
    put_u32(l2, pc, enc_mvk_s(0x100c, 4u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x1180u, 4u, 0u, 0)); pc += 4u;
    /* LDW *A4++[1], A6 -> reads 104 and wraps A4 back to 0x11801000! */
    put_u32(l2, pc, enc_ldw_d_postinc(4u, 1u, 6u, 0u, 0u, 0)); pc += 4u;
    /* LDW *A4++[1], A7 -> reads 101! */
    put_u32(l2, pc, enc_ldw_d_postinc(4u, 1u, 7u, 0u, 0u, 0)); pc += 4u;
    /* Restore AMR = 0 so AOT cleanly re-enters */
    put_u32(l2, pc, enc_mvk_s(0, 1u, 1u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvc_to_ctrl(1u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_nop(5u, 0));

    run_and_compare_cpu(l2, C674X_L2_BASE, 20ULL, cache_dir, &cpu_out, l2_out, &st);
    CHECK(st.dirty == 0);
    CHECK(cpu_out.gpr[C674X_REG_A(6u)] == 104u);
    CHECK(cpu_out.gpr[C674X_REG_A(7u)] == 101u);
    CHECK(cpu_out.gpr[C674X_REG_A(4u)] == 0x11801004u);
}

/* 9. Double-precision (6/7-cycle latency) writeback landing inside a folded superblock */
static void test_aot_dp_latency_into_superblock(const char *cache_dir)
{
    static uint8_t l2[C674X_L2_SIZE];
    static uint8_t l2_out[C674X_L2_SIZE];
    struct c674x_cpu cpu_out;
    struct c674x_aot_stats st;
    uint32_t pc = 0u;

    memset(l2, 0, sizeof(l2));
    /* A1:A0 = 1.5 (0x3ff80000_00000000), A3:A2 = 2.25 (0x40020000_00000000) */
    put_u32(l2, pc, enc_mvk_s(0, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(0, 1u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x3ff8u, 1u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(0, 2u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvk_s(0, 3u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_mvkh_s(0x4002u, 3u, 0u, 0)); pc += 4u;
    /* ADDDP.L1 A1:A0, A3:A2, A5:A4 (COLD32, split latency 6/7 -> lo@t+6, hi@t+7) */
    put_u32(l2, pc, (4u << 23) | (2u << 18) | (0u << 13) | 0x0318u); pc += 4u;
    /* Folded superblock spanning 8 cycles so A4 lands at t=5 and A5 lands at t=6 inside SB! */
    put_u32(l2, pc, enc_mvk_s(1, 6u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_add_l_ri(1, 6u, 6u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_add_l_ri(1, 6u, 6u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_add_l_ri(1, 6u, 6u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_add_l_ri(1, 6u, 6u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_add_l_ri(1, 6u, 6u, 0u, 0u, 0)); pc += 4u;
    put_u32(l2, pc, enc_add_l_ri(1, 6u, 6u, 0u, 0u, 0)); pc += 4u;
    /* Consume A5 (1.5 + 2.25 = 3.75 -> hi=0x400e0000) + A6 (7) -> A7 = 0x400e0007 */
    put_u32(l2, pc, (7u << 23) | (6u << 18) | (5u << 13) | 0x0078u); pc += 4u;
    put_u32(l2, pc, enc_nop(5u, 0));

    run_and_compare_cpu(l2, C674X_L2_BASE, 25ULL, cache_dir, &cpu_out, l2_out, &st);
    CHECK(st.dirty == 0);
    CHECK(cpu_out.gpr[C674X_REG_A(5u)] == 0x400e0000u);
    CHECK(cpu_out.gpr[C674X_REG_A(7u)] == 0x400e0007u);
}

int main(void)
{
    char cache_dir[256];
    CHECK(c674x_aot_supported() == 1);
    make_cache_dir(cache_dir, "suite");

    test_aot_cache_and_key_isolation(cache_dir);
    test_aot_superblock_vliw_and_leaf(cache_dir);
    test_aot_sploop_fp_and_subnormal(cache_dir);
    test_aot_fp_rounding_fallback(cache_dir);
    test_aot_idle_int5_and_birp(cache_dir);
    test_aot_emifa_write_guard(cache_dir);
    test_aot_smc_and_adjacent_bss(cache_dir);
    test_aot_amr_circular_fallback(cache_dir);
    test_aot_dp_latency_into_superblock(cache_dir);

    printf("c674x_aot_test: 9/9 offline AOT parity suites passed\n");
    return 0;
}
