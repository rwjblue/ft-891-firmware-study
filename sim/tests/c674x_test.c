/* Offline host unit tests for the clean-room MIT C99 TMS320C674x CPU core
 * and FT-891 DSP peripheral board emulator (zero stock firmware, zero Java). */
#include "c674x.h"
#include "ft891_dsp_board.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(cond)                                                          \
    do {                                                                     \
        if (!(cond)) {                                                       \
            fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);  \
            exit(1);                                                         \
        }                                                                    \
    } while (0)

/* ---- Minimal C674x 32-bit Instruction Encoders (for clean synthetic tests) ---- */

static uint32_t enc_nop(unsigned count, int p)
{
    /* count = 1..9 -> Nbit = count - 1 in bits 16:13 */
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
    return ((dst & 31u) << 23)
         | (((uint32_t)(uint16_t)imm16) << 7)
         | 0x28u
         | ((side & 1u) << 1)
         | (p ? 1u : 0u);
}

static uint32_t enc_mvkh_s(uint16_t hi16, unsigned dst, unsigned side, int p)
{
    return ((dst & 31u) << 23)
         | ((uint32_t)hi16 << 7)
         | 0x68u
         | ((side & 1u) << 1)
         | (p ? 1u : 0u);
}

static uint32_t enc_add_l_rr(unsigned src1, unsigned src2, unsigned dst, unsigned side, unsigned x, int p)
{
    return ((dst & 31u) << 23) | ((src2 & 31u) << 18) | ((src1 & 31u) << 13)
         | ((x & 1u) << 12) | 0x0078u | ((side & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_mv_l(unsigned src2, unsigned dst, unsigned side, unsigned x, int p)
{
    /* ADD.L 0, src2, dst (op = 0x0058) */
    return ((dst & 31u) << 23) | ((src2 & 31u) << 18) | ((x & 1u) << 12)
         | 0x0058u | ((side & 1u) << 1) | (p ? 1u : 0u);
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
    /* STW src, *+base[ucst5]: low3=5 (bits 4:2=101), op=7 (bits 6:4=111 -> bits 6:2=0x74), mode=1 (*+base[ucst5]) */
    return ((src & 31u) << 23) | ((base & 31u) << 18) | ((ucst5 & 31u) << 13)
         | (1u << 9) | ((y & 1u) << 7) | 0x74u | ((s & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_ldw_d(unsigned base, unsigned ucst5, unsigned dst, unsigned y, unsigned s, int p)
{
    /* LDW *+base[ucst5], dst: low3=1 (bits 4:2=001), op=6 (bits 6:4=110 -> bits 6:2=0x64), mode=1 */
    return ((dst & 31u) << 23) | ((base & 31u) << 18) | ((ucst5 & 31u) << 13)
         | (1u << 9) | ((y & 1u) << 7) | 0x64u | ((s & 1u) << 1) | (p ? 1u : 0u);
}

static uint32_t enc_mvc_to_ctrl(unsigned src2_b, unsigned crf_dst, unsigned crhi, int p)
{
    /* MVC.S2 src2_b, CtlDst (op = 0x3a2) */
    return ((crf_dst & 31u) << 23) | ((src2_b & 31u) << 18) | ((crhi & 31u) << 13)
         | 0x03a2u | (p ? 1u : 0u);
}

static uint32_t enc_mvc_from_ctrl(unsigned crf_src, unsigned crhi, unsigned dst_b, int p)
{
    /* MVC.S2 CtlReg, dst_b (op = 0x3e2) */
    return ((dst_b & 31u) << 23) | ((crf_src & 31u) << 18) | ((crhi & 31u) << 13)
         | 0x03e2u | (p ? 1u : 0u);
}

static uint32_t enc_b_irp(int p)
{
    return 0x001800e2u | (p ? 1u : 0u);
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

static void put_u16(uint8_t *buf, uint32_t off, uint16_t val)
{
    buf[off + 0u] = (uint8_t)val;
    buf[off + 1u] = (uint8_t)(val >> 8);
}

static uint32_t f32_bits(float f)
{
    union { float f; uint32_t u; } x;
    x.f = f;
    return x.u;
}

static uint64_t f64_bits(double d)
{
    union { double d; uint64_t u; } x;
    x.d = d;
    return x.u;
}

static struct ft891_dsp_board *alloc_board(void)
{
    struct ft891_dsp_board *b = (struct ft891_dsp_board *)calloc(1, sizeof(*b));
    CHECK(b != NULL);
    ft891_dsp_board_init(b);
    return b;
}

/* ---- Test 1: Parallel VLIW Packet Semantics & E1..E5 Pipeline Latencies ---- */
static void test_vliw_and_latencies(void)
{
    struct ft891_dsp_board *b = alloc_board();
    uint32_t pc = 0u;

    /* Parallel swap: MV A0, A1 || MV A1, A0 (tests pre-packet source snapshotting!) */
    put_u32(b->l2_ram, pc, enc_mv_l(0u, 1u, 0u, 0u, 1)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mv_l(1u, 0u, 1u, 1u, 0)); pc += 4u; /* writes B0? Wait: use B0/B1 or .S+.L */
    /* Reset and do clean A0 <-> A1 swap using .L1 (A0->A1) || .S1 (A1->A0: ADD.S 0, A1, A0 = 0x01a0) */
    pc = 0u;
    put_u32(b->l2_ram, pc, enc_mv_l(0u, 1u, 0u, 0u, 1)); pc += 4u;
    put_u32(b->l2_ram, pc, (0u << 23) | (1u << 18) | 0x01a0u); pc += 4u; /* MV.S1 A1, A0 */
    /* MPY A0, A1, A2 (latency 2: visible after 2 cycles) */
    put_u32(b->l2_ram, pc, enc_mpy_m(0u, 1u, 2u, 0u, 0u, 0)); pc += 4u;
    /* MPY32 A0, A1, A3 (latency 4: visible after 4 cycles) */
    put_u32(b->l2_ram, pc, enc_mpy32_m(0u, 1u, 3u, 0u, 0u, 0)); pc += 4u;
    /* STW A0, *+B4[0] then LDW *+B4[0], A5 (latency 5: visible after 5 cycles) */
    put_u32(b->l2_ram, pc, enc_stw_d(0u, 4u, 0u, 1u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_ldw_d(4u, 0u, 5u, 1u, 0u, 0)); pc += 4u;
    /* MVK + MVKH builds 0x12345678 in A6 */
    put_u32(b->l2_ram, pc, enc_mvk_s(0x5678, 6u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mvkh_s(0x1234u, 6u, 0u, 0)); pc += 4u;
    /* NOP 6 (drains all writebacks cleanly via O(1) skip) */
    put_u32(b->l2_ram, pc, enc_nop(6u, 0)); pc += 4u;

    c674x_cache_invalidate(&b->cpu);
    b->cpu.pc = FT891_DSP_L2_BASE;
    b->cpu.gpr[C674X_REG_A(0u)] = 7u;
    b->cpu.gpr[C674X_REG_A(1u)] = 11u;
    b->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_L2_BASE + 0x1000u;

    /* Cycle 0: parallel swap */
    CHECK(c674x_step_cycle(&b->cpu) == C674X_OK);
    c674x_commit_writebacks(&b->cpu);
    CHECK(b->cpu.gpr[C674X_REG_A(0u)] == 11u);
    CHECK(b->cpu.gpr[C674X_REG_A(1u)] == 7u);

    /* Cycle 1: MPY A0, A1, A2 (latency 2 -> commits on cycle 3) */
    CHECK(c674x_step_cycle(&b->cpu) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(2u)] == 0u); /* Not visible yet after 1 cycle */

    /* Cycle 2: MPY32 A0, A1, A3 (latency 4 -> commits on cycle 6) */
    CHECK(c674x_step_cycle(&b->cpu) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(2u)] == 0u); /* Still in flight until start of cycle 3 */

    /* Cycle 3: STW; at start of cycle 3 MPY result commits! */
    CHECK(c674x_step_cycle(&b->cpu) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(2u)] == 77u);
    CHECK(b->cpu.gpr[C674X_REG_A(3u)] == 0u); /* MPY32 not ready yet */

    /* Cycle 4: LDW *+B4[0], A5 (latency 5 -> commits on cycle 9) */
    CHECK(c674x_step_cycle(&b->cpu) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(5u)] == 0u);

    /* Run cycles 5..14 via batch c674x_run_cycles (exercises O(1) NOP skip stopping for wb) */
    CHECK(c674x_run_cycles(&b->cpu, 14ULL) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(3u)] == 77u);
    CHECK(b->cpu.gpr[C674X_REG_A(5u)] == 11u);
    CHECK(b->cpu.gpr[C674X_REG_A(6u)] == 0x12345678u);

    free(b);
}

/* ---- Test 2: Compact 16-bit Fetch Packet (CPKT) Expansion & Execution ---- */
static void test_compact_16bit_packet(void)
{
    struct ft891_dsp_board *b = alloc_board();
    /* Fetch packet 0x11800000..0x1180001f:
     * Word 7 header = 0xE0200000:
     *   bits 31:28 = 0xE (compact header)
     *   layout bit 21 = 1 -> word 0 (offsets 0, 2) is two 16-bit compact insns
     *   layout bit 22 = 1 -> word 1 (offsets 4, 6) is two 16-bit compact insns
     *   RS=0, DSZ=0, BR=0, SAT=0, p-bits=0 (all sequential)
     *
     * Slot 0 (0x00): Dpp STW A4, *B15--[1]  (j15=0, j14=0, ucst2=1 -> j13=0, t=0, j11=0, r4=4 -> 0x0277)
     * Slot 1 (0x02): Dpp LDW *++B15[1], A5  (j15=0, j14=1, ucst2=1 -> j13=0, t=0, j11=0, r4=5 -> 0x42f7)
     * Slot 2 (0x04): L3i ADD 3, A4, A6      (low2=0, s=0, j3=0, j10=1, j11=0, imm3=3->j15:13=3, src2=A4->j9:7=0, dst=A6->j6:4=2:
     *                                        wait: creg3(0,0,0)=A0? Let's use creg3(0,0,4)=A4, creg3(0,0,6)=A6!)
     * Slot 3 (0x06): Snop 5                 (0x4c6e: count=5 -> (4<<13)|0x0c6e = 0x8c6e)
     */
    uint16_t hw_push_a4 = (uint16_t)((4u << 7) | 0x0077u);
    uint16_t hw_pop_a5  = (uint16_t)((1u << 14) | (5u << 7) | 0x0077u);
    /* L3i: ADD +3, A4 (idx 4), A6 (idx 6): j15:13=3, t=0, j11=0, j10=1, j9:7=4, j6:4=6, j3=0, low2=0, s=0 */
    uint16_t hw_add3    = (uint16_t)((3u << 13) | (1u << 10) | (4u << 7) | (6u << 4));
    /* Snop 6: (5 << 13) | 0x0c6e */
    uint16_t hw_nop6    = (uint16_t)((5u << 13) | 0x0c6eu);

    put_u16(b->l2_ram, 0x00u, hw_push_a4);
    put_u16(b->l2_ram, 0x02u, hw_pop_a5);
    put_u16(b->l2_ram, 0x04u, hw_add3);
    put_u16(b->l2_ram, 0x06u, hw_nop6);
    put_u32(b->l2_ram, 0x1cu, 0xe0600000u); /* layout bits 21 & 22 set -> words 0 & 1 are 16-bit */

    c674x_cache_invalidate(&b->cpu);
    b->cpu.pc = FT891_DSP_L2_BASE;
    b->cpu.gpr[C674X_REG_A(4u)] = 0x12345678u;
    b->cpu.gpr[C674X_REG_B(15u)] = FT891_DSP_L2_BASE + 0x2000u;

    CHECK(c674x_run_cycles(&b->cpu, 10ULL) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(5u)] == 0x12345678u);
    CHECK(b->cpu.gpr[C674X_REG_A(6u)] == 0x1234567bu);
    CHECK(b->cpu.gpr[C674X_REG_B(15u)] == FT891_DSP_L2_BASE + 0x2000u);

    free(b);
}

/* ---- Test 3: SPLOOP + SPKERNEL + MVC -> ILC 4-Cycle Pipeline ---- */
static void test_sploop(void)
{
    struct ft891_dsp_board *b = alloc_board();
    uint32_t pc = 0u;

    /* MVK 10, B0; MVC B0, ILC (crf_dst=13, crhi=0); NOP 3; SPLOOP 1; ADD A1, A2, A2 || SPKERNEL 0; NOP 2 */
    put_u32(b->l2_ram, pc, enc_mvk_s(10, 0u, 1u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mvc_to_ctrl(0u, 13u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_nop(3u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_sploop(1u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_add_l_rr(1u, 2u, 2u, 0u, 0u, 1)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_spkernel(0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_nop(2u, 0)); pc += 4u;

    c674x_cache_invalidate(&b->cpu);
    b->cpu.pc = FT891_DSP_L2_BASE;
    b->cpu.gpr[C674X_REG_A(1u)] = 5u;
    b->cpu.gpr[C674X_REG_A(2u)] = 0u;

    /* Run via batch c674x_run_cycles (exercises steady-state flattened SPLOOP kernel!) */
    CHECK(c674x_run_cycles(&b->cpu, 25ULL) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(2u)] == 50u); /* 10 iterations * 5 */
    CHECK(b->cpu.loop.active == 0u);

    /* False-predicated [A1] SPLOOP 1 with A1 == 0 must NOT launch or decrement ILC */
    {
        struct ft891_dsp_board *bp = alloc_board();
        uint32_t p = 0u;
        put_u32(bp->l2_ram, p, enc_sploop(1u, 0) | (4u << 29)); p += 4u; /* [A1] SPLOOP 1 */
        put_u32(bp->l2_ram, p, enc_add_l_rr(3u, 2u, 2u, 0u, 0u, 1)); p += 4u;
        put_u32(bp->l2_ram, p, enc_spkernel(0u, 0)); p += 4u;
        put_u32(bp->l2_ram, p, enc_nop(2u, 0)); p += 4u;
        c674x_cache_invalidate(&bp->cpu);
        bp->cpu.pc = FT891_DSP_L2_BASE;
        bp->cpu.gpr[C674X_REG_A(1u)] = 0u; /* predicate false */
        bp->cpu.gpr[C674X_REG_A(3u)] = 5u;
        bp->cpu.gpr[C674X_REG_A(2u)] = 10u;
        bp->cpu.ctrl[C674X_CTRL_ILC] = 7u;
        bp->cpu.pipe_ilc = 7u;
        CHECK(c674x_run_cycles(&bp->cpu, 6ULL) == C674X_OK);
        CHECK(bp->cpu.gpr[C674X_REG_A(2u)] == 15u); /* body ran once as fallthrough */
        CHECK(bp->cpu.ctrl[C674X_CTRL_ILC] == 7u);
        CHECK(bp->cpu.loop.active == 0u);
        free(bp);
    }

    /* Parallel packet [A1] SPLOOP 1 || MVK 1, A1 starting with A1==0 MUST skip launch
     * in BOTH cached and uncached execution (predicate evaluated before E1 commit)! */
    {
        int use_cache;
        for (use_cache = 0; use_cache < 2; ++use_cache) {
            struct ft891_dsp_board *bp = alloc_board();
            uint32_t p = 0u;
            if (!use_cache) c674x_attach_cache(&bp->cpu, NULL);
            put_u32(bp->l2_ram, p, enc_sploop(1u, 1) | (4u << 29)); p += 4u; /* [A1] SPLOOP 1 || */
            put_u32(bp->l2_ram, p, enc_mvk_s(1, 1u, 0u, 0)); p += 4u;        /* MVK 1, A1 */
            put_u32(bp->l2_ram, p, enc_add_l_rr(3u, 2u, 2u, 0u, 0u, 1)); p += 4u;
            put_u32(bp->l2_ram, p, enc_spkernel(0u, 0)); p += 4u;
            put_u32(bp->l2_ram, p, enc_nop(2u, 0)); p += 4u;
            c674x_cache_invalidate(&bp->cpu);
            bp->cpu.pc = FT891_DSP_L2_BASE;
            bp->cpu.gpr[C674X_REG_A(1u)] = 0u; /* false at packet entry! */
            bp->cpu.gpr[C674X_REG_A(3u)] = 5u;
            bp->cpu.gpr[C674X_REG_A(2u)] = 10u;
            bp->cpu.ctrl[C674X_CTRL_ILC] = 7u;
            bp->cpu.pipe_ilc = 7u;
            CHECK(c674x_run_cycles(&bp->cpu, 6ULL) == C674X_OK);
            CHECK(bp->cpu.gpr[C674X_REG_A(1u)] == 1u);
            CHECK(bp->cpu.gpr[C674X_REG_A(2u)] == 15u); /* body ran once, NOT 7x! */
            CHECK(bp->cpu.ctrl[C674X_CTRL_ILC] == 7u);
            CHECK(bp->cpu.loop.active == 0u);
            free(bp);
        }
    }

    free(b);
}

/* ---- Test 4: IEEE-754 SP & DP Floating-Point Operations & Latencies ---- */
static void test_floating_point(void)
{
    struct ft891_dsp_board *b = alloc_board();
    uint32_t pc = 0u;

    /* A0 = 1.5f, A1 = 2.25f
     * ADDSP.L1 A0, A1, A2   (op=0x0218) -> 3.75f  (lat 4)
     * SUBSP.L1 A1, A0, A3   (op=0x0238) -> 0.75f  (lat 4)
     * MPYSP.M1 A0, A1, A4   (op=0x0e00) -> 3.375f (lat 4)
     * SPDP.S1  A0, A7:A6    (op=0x00a0) -> 1.5    (lat 1/2)
     * INTDP.L1 A10, A9:A8   (op=0x0738) -> -42.0  (lat 4/5)
     * NOP 5
     * ADDDP.L1 A7:A6, A9:A8, A13:A12 (op=0x0318) -> -40.5 (lat 6/7)
     * MPYDP.M1 A7:A6, A9:A8, A15:A14 (op=0x0700) -> -63.0 (lat 9/10)
     * NOP 9
     * DPSP.L1  A13:A12, A16 (op=0x0138) -> -40.5f (lat 4)
     * SPINT.L1 A2, A17      (op=0x0158) -> 4      (round-to-nearest-even of 3.75f, lat 4)
     * NOP 6
     */
    put_u32(b->l2_ram, pc, enc_fp_op(0x0218u, 0u, 1u, 2u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_fp_op(0x0238u, 1u, 0u, 3u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_fp_op(0x0e00u, 0u, 1u, 4u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_fp_op(0x00a0u, 0u, 0u, 6u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_fp_op(0x0738u, 0u, 10u, 8u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_nop(5u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_fp_op(0x0318u, 6u, 8u, 12u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_fp_op(0x0700u, 6u, 8u, 14u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_nop(9u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_fp_op(0x0138u, 0u, 12u, 16u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_fp_op(0x0158u, 0u, 2u, 17u, 0u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_nop(6u, 0)); pc += 4u;

    c674x_cache_invalidate(&b->cpu);
    b->cpu.pc = FT891_DSP_L2_BASE;
    b->cpu.gpr[C674X_REG_A(0u)] = f32_bits(1.5f);
    b->cpu.gpr[C674X_REG_A(1u)] = f32_bits(2.25f);
    b->cpu.gpr[C674X_REG_A(10u)] = (uint32_t)(int32_t)-42;

    CHECK(c674x_run_cycles(&b->cpu, 40ULL) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(2u)] == f32_bits(3.75f));
    CHECK(b->cpu.gpr[C674X_REG_A(3u)] == f32_bits(0.75f));
    CHECK(b->cpu.gpr[C674X_REG_A(4u)] == f32_bits(3.375f));
    {
        uint64_t a76 = ((uint64_t)b->cpu.gpr[C674X_REG_A(7u)] << 32) | b->cpu.gpr[C674X_REG_A(6u)];
        uint64_t a98 = ((uint64_t)b->cpu.gpr[C674X_REG_A(9u)] << 32) | b->cpu.gpr[C674X_REG_A(8u)];
        uint64_t a1312 = ((uint64_t)b->cpu.gpr[C674X_REG_A(13u)] << 32) | b->cpu.gpr[C674X_REG_A(12u)];
        uint64_t a1514 = ((uint64_t)b->cpu.gpr[C674X_REG_A(15u)] << 32) | b->cpu.gpr[C674X_REG_A(14u)];
        CHECK(a76 == f64_bits(1.5));
        CHECK(a98 == f64_bits(-42.0));
        CHECK(a1312 == f64_bits(-40.5));
        CHECK(a1514 == f64_bits(-63.0));
    }
    CHECK(b->cpu.gpr[C674X_REG_A(16u)] == f32_bits(-40.5f));
    CHECK(b->cpu.gpr[C674X_REG_A(17u)] == 4u);

    /* Cached fast paths must preserve INEXACT status flags (FADCR / FMCR) identically to uncached */
    {
        int use_cache;
        uint32_t fadcr_add[2], fadcr_sub[2], fmcr_mpy[2], fadcr_dpsp[2], fadcr_intsp[2];
        for (use_cache = 0; use_cache < 2; ++use_cache) {
            struct ft891_dsp_board *bf = alloc_board();
            if (!use_cache) c674x_attach_cache(&bf->cpu, NULL);
            /* ADDSP.L1: 1.0f + 2^-24 -> 1.0f, inexact -> FADCR |= 0x80 */
            put_u32(bf->l2_ram, 0x00u, enc_fp_op(0x0218u, 0u, 1u, 2u, 0u, 0u, 0));
            put_u32(bf->l2_ram, 0x04u, enc_nop(5u, 0));
            c674x_cache_invalidate(&bf->cpu);
            bf->cpu.pc = FT891_DSP_L2_BASE;
            bf->cpu.gpr[C674X_REG_A(0u)] = 0x3f800000u; /* 1.0f */
            bf->cpu.gpr[C674X_REG_A(1u)] = 0x33800000u; /* 2^-24 */
            CHECK(c674x_run_cycles(&bf->cpu, 6ULL) == C674X_OK);
            CHECK(bf->cpu.gpr[C674X_REG_A(2u)] == 0x3f800000u);
            fadcr_add[use_cache] = bf->cpu.ctrl[C674X_CTRL_FADCR];

            /* SUBSP.L1: 1.0f - 2^-25 -> 1.0f, inexact -> FADCR |= 0x80 */
            bf->cpu.ctrl[C674X_CTRL_FADCR] = 0u;
            put_u32(bf->l2_ram, 0x00u, enc_fp_op(0x0238u, 0u, 1u, 2u, 0u, 0u, 0));
            c674x_cache_invalidate(&bf->cpu);
            bf->cpu.pc = FT891_DSP_L2_BASE;
            bf->cpu.gpr[C674X_REG_A(1u)] = 0x33000000u; /* 2^-25 */
            CHECK(c674x_run_cycles(&bf->cpu, bf->cpu.cycle + 6ULL) == C674X_OK);
            fadcr_sub[use_cache] = bf->cpu.ctrl[C674X_CTRL_FADCR];

            /* MPYSP.M1: (1 + 2^-23) * (1 + 2^-23) -> inexact -> FMCR |= 0x80 */
            bf->cpu.ctrl[C674X_CTRL_FMCR] = 0u;
            put_u32(bf->l2_ram, 0x00u, enc_fp_op(0x0e00u, 0u, 1u, 2u, 0u, 0u, 0));
            c674x_cache_invalidate(&bf->cpu);
            bf->cpu.pc = FT891_DSP_L2_BASE;
            bf->cpu.gpr[C674X_REG_A(0u)] = 0x3f800001u;
            bf->cpu.gpr[C674X_REG_A(1u)] = 0x3f800001u;
            CHECK(c674x_run_cycles(&bf->cpu, bf->cpu.cycle + 6ULL) == C674X_OK);
            fmcr_mpy[use_cache] = bf->cpu.ctrl[C674X_CTRL_FMCR];

            /* DPSP.L1: 1.0 + 2^-52 -> inexact -> FADCR |= 0x80 */
            bf->cpu.ctrl[C674X_CTRL_FADCR] = 0u;
            put_u32(bf->l2_ram, 0x00u, enc_fp_op(0x0138u, 0u, 6u, 2u, 0u, 0u, 0));
            c674x_cache_invalidate(&bf->cpu);
            bf->cpu.pc = FT891_DSP_L2_BASE;
            bf->cpu.gpr[C674X_REG_A(6u)] = 0x00000001u;
            bf->cpu.gpr[C674X_REG_A(7u)] = 0x3ff00000u;
            CHECK(c674x_run_cycles(&bf->cpu, bf->cpu.cycle + 6ULL) == C674X_OK);
            fadcr_dpsp[use_cache] = bf->cpu.ctrl[C674X_CTRL_FADCR];

            /* INTSP.L1: 0x01000001 (16777217) -> inexact -> FADCR |= 0x80 */
            bf->cpu.ctrl[C674X_CTRL_FADCR] = 0u;
            put_u32(bf->l2_ram, 0x00u, enc_fp_op(0x0958u, 0u, 0u, 2u, 0u, 0u, 0));
            c674x_cache_invalidate(&bf->cpu);
            bf->cpu.pc = FT891_DSP_L2_BASE;
            bf->cpu.gpr[C674X_REG_A(0u)] = 0x01000001u;
            CHECK(c674x_run_cycles(&bf->cpu, bf->cpu.cycle + 6ULL) == C674X_OK);
            fadcr_intsp[use_cache] = bf->cpu.ctrl[C674X_CTRL_FADCR];
            free(bf);
        }
        CHECK(fadcr_add[0] == 0x80u && fadcr_add[1] == 0x80u);
        CHECK(fadcr_sub[0] == 0x80u && fadcr_sub[1] == 0x80u);
        CHECK(fmcr_mpy[0] == 0x80u && fmcr_mpy[1] == 0x80u);
        CHECK(fadcr_dpsp[0] == 0x80u && fadcr_dpsp[1] == 0x80u);
        CHECK(fadcr_intsp[0] == 0x80u && fadcr_intsp[1] == 0x80u);
    }

    /* Reverse SUBSP.S (0x0eb8) must preserve original src1/src2 NaN FADCR flags in cached and uncached modes */
    {
        int use_cache;
        uint32_t fadcr_rev[2];
        for (use_cache = 0; use_cache < 2; ++use_cache) {
            struct ft891_dsp_board *br = alloc_board();
            if (!use_cache) c674x_attach_cache(&br->cpu, NULL);
            put_u32(br->l2_ram, 0x00u, enc_fp_op(0x0eb8u, 0u, 1u, 2u, 0u, 0u, 0));
            put_u32(br->l2_ram, 0x04u, enc_nop(5u, 0));
            c674x_cache_invalidate(&br->cpu);
            br->cpu.pc = FT891_DSP_L2_BASE;
            br->cpu.gpr[C674X_REG_A(0u)] = 0x7fc00000u; /* src1 = QNaN -> FADCR bit 0 (NAN1 = 0x1) */
            br->cpu.gpr[C674X_REG_A(1u)] = 0x3f800000u; /* src2 = 1.0f */
            CHECK(c674x_run_cycles(&br->cpu, 6ULL) == C674X_OK);
            fadcr_rev[use_cache] = br->cpu.ctrl[C674X_CTRL_FADCR];
            free(br);
        }
        CHECK(fadcr_rev[0] == 0x1u && fadcr_rev[1] == 0x1u);
    }

    /* Directed rounding mode on finite DP ADDDP and MPYDP */
    {
        struct ft891_dsp_board *bd = alloc_board();
        uint64_t r_add, r_mpy;
        /* ADDDP.L1 A7:A6, A9:A8, A13:A12 with FADCR RMODE1 = 2 (+inf) on 1.0 + 2^-53 -> 0x3ff0000000000001 */
        /* MPYDP.M1 A7:A6, A9:A8, A15:A14 with FMCR  RMODE1 = 2 (+inf) on (1+2^-52)*(1+2^-52) -> 0x3ff0000000000003 */
        put_u32(bd->l2_ram, 0x00u, enc_fp_op(0x0318u, 6u, 8u, 12u, 0u, 0u, 0));
        put_u32(bd->l2_ram, 0x04u, enc_nop(8u, 0));
        c674x_cache_invalidate(&bd->cpu);
        bd->cpu.pc = FT891_DSP_L2_BASE;
        bd->cpu.ctrl[C674X_CTRL_FADCR] = (2u << 9); /* RMODE1 = +inf */
        bd->cpu.gpr[C674X_REG_A(6u)] = 0x00000000u;
        bd->cpu.gpr[C674X_REG_A(7u)] = 0x3ff00000u; /* 1.0 */
        bd->cpu.gpr[C674X_REG_A(8u)] = 0x00000000u;
        bd->cpu.gpr[C674X_REG_A(9u)] = 0x3ca00000u; /* 2^-53 */
        CHECK(c674x_run_cycles(&bd->cpu, 10ULL) == C674X_OK);
        r_add = ((uint64_t)bd->cpu.gpr[C674X_REG_A(13u)] << 32) | bd->cpu.gpr[C674X_REG_A(12u)];
        CHECK(r_add == 0x3ff0000000000001ULL);
        CHECK((bd->cpu.ctrl[C674X_CTRL_FADCR] & 0x80u) == 0x80u);

        put_u32(bd->l2_ram, 0x00u, enc_fp_op(0x0700u, 6u, 8u, 14u, 0u, 0u, 0));
        put_u32(bd->l2_ram, 0x04u, enc_nop(10u, 0));
        c674x_cache_invalidate(&bd->cpu);
        bd->cpu.pc = FT891_DSP_L2_BASE;
        bd->cpu.ctrl[C674X_CTRL_FMCR] = (2u << 9); /* RMODE1 = +inf */
        bd->cpu.gpr[C674X_REG_A(6u)] = 0x00000001u;
        bd->cpu.gpr[C674X_REG_A(7u)] = 0x3ff00000u; /* 1 + 2^-52 */
        bd->cpu.gpr[C674X_REG_A(8u)] = 0x00000001u;
        bd->cpu.gpr[C674X_REG_A(9u)] = 0x3ff00000u; /* 1 + 2^-52 */
        CHECK(c674x_run_cycles(&bd->cpu, bd->cpu.cycle + 12ULL) == C674X_OK);
        r_mpy = ((uint64_t)bd->cpu.gpr[C674X_REG_A(15u)] << 32) | bd->cpu.gpr[C674X_REG_A(14u)];
        CHECK(r_mpy == 0x3ff0000000000003ULL); /* 1 + 2^-51 + 2^-104 rounded up -> 1 + 3*2^-52 */
        CHECK((bd->cpu.ctrl[C674X_CTRL_FMCR] & 0x80u) == 0x80u);
        free(bd);
    }

    free(b);
}

/* ---- Test 5: DINT / RINT & CSR.GIE <-> TSR.GIE Mirroring ---- */
static void test_dint_rint_and_gie_mirror(void)
{
    struct ft891_dsp_board *b = alloc_board();
    uint32_t pc = 0u;

    /* Enable GIE via MVC B0, CSR (crf_dst=1); read TSR into B1 (crf_src=26);
     * DINT; read CSR into B2 (crf_src=1); read TSR into B3 (crf_src=26);
     * RINT; read CSR into B4; read TSR into B5 */
    put_u32(b->l2_ram, pc, enc_mvk_s(1, 0u, 1u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mvc_to_ctrl(0u, 1u, 0u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mvc_from_ctrl(26u, 0u, 1u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_dint()); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mvc_from_ctrl(1u, 0u, 2u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mvc_from_ctrl(26u, 0u, 3u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_rint()); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mvc_from_ctrl(1u, 0u, 4u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_mvc_from_ctrl(26u, 0u, 5u, 0)); pc += 4u;
    put_u32(b->l2_ram, pc, enc_nop(2u, 0)); pc += 4u;

    c674x_cache_invalidate(&b->cpu);
    b->cpu.pc = FT891_DSP_L2_BASE;

    CHECK(c674x_run_cycles(&b->cpu, 15ULL) == C674X_OK);
    CHECK((b->cpu.gpr[C674X_REG_B(1u)] & 1u) == 1u); /* TSR.GIE mirrored CSR.GIE=1 */
    CHECK((b->cpu.gpr[C674X_REG_B(2u)] & 1u) == 0u); /* DINT cleared CSR.GIE */
    CHECK((b->cpu.gpr[C674X_REG_B(3u)] & 3u) == 2u); /* DINT saved GIE into TSR.SGIE=1, GIE=0 */
    CHECK((b->cpu.gpr[C674X_REG_B(4u)] & 1u) == 1u); /* RINT restored CSR.GIE=1 */
    CHECK((b->cpu.gpr[C674X_REG_B(5u)] & 1u) == 1u); /* RINT restored TSR.GIE=1 */
    CHECK(b->cpu.gie_enabled_cycle == 2ULL);

    free(b);
}

/* ---- Test 6: Interrupt Delivery (INT5) & B.S2 IRP Return ---- */
static void test_interrupt_and_b_irp(void)
{
    struct ft891_dsp_board *b = alloc_board();
    /* Main code at 0x11800400 (after vector table at 0x11800000):
     * 0x400: NOP 1
     * 0x404: MVK 99, A1
     * 0x408: NOP 2
     * INT5 vector at 0x11800000 + (5 << 5) = 0x0a0:
     * 0x0a0: MVK 42, A0
     * 0x0a4: B.S2 IRP
     * 0x0a8: NOP 5
     */
    put_u32(b->l2_ram, 0x400u, enc_nop(1u, 0));
    put_u32(b->l2_ram, 0x404u, enc_mvk_s(99, 1u, 0u, 0));
    put_u32(b->l2_ram, 0x408u, enc_nop(2u, 0));

    put_u32(b->l2_ram, 0x0a0u, enc_mvk_s(42, 0u, 0u, 0));
    put_u32(b->l2_ram, 0x0a4u, enc_b_irp(0));
    put_u32(b->l2_ram, 0x0a8u, enc_nop(5u, 0));

    c674x_cache_invalidate(&b->cpu);
    b->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
    b->cpu.ctrl[C674X_CTRL_ISTP] = FT891_DSP_L2_BASE;
    b->cpu.ctrl[C674X_CTRL_IER] = 1u | (1u << 5);
    c674x_write_reg32(&b->cpu, (uint8_t)(C674X_CTRL_BASE + C674X_CTRL_CSR), 0x101u, 0xffffffffu);
    c674x_irq(&b->cpu, 5u);

    CHECK(c674x_run_cycles(&b->cpu, 15ULL) == C674X_OK);
    CHECK(b->cpu.gpr[C674X_REG_A(0u)] == 42u); /* ISR executed */
    CHECK(b->cpu.gpr[C674X_REG_A(1u)] == 99u); /* Returned cleanly to main via B IRP */
    CHECK((b->cpu.ctrl[C674X_CTRL_CSR] & 1u) == 1u); /* GIE restored */
    CHECK((b->cpu.ctrl[C674X_CTRL_TSR] & 1u) == 1u); /* TSR.GIE restored */
    CHECK(b->int5_frames == 1u);

    free(b);
}

/* ---- Test 7: IDLE Deadlock Fault, PDCCMD Privilege Fault, & MEGPD Sleep ---- */
static void test_idle_and_pdccmd(void)
{
    /* 7a: IDLE with GIE == 0 must fail closed with C674X_FAULT_IDLE_DEADLOCK */
    {
        struct ft891_dsp_board *b = alloc_board();
        put_u32(b->l2_ram, 0x00u, enc_idle());
        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_L2_BASE;
        b->cpu.ctrl[C674X_CTRL_IER] = 1u | (1u << 4);
        CHECK(c674x_step_cycle(&b->cpu) == C674X_FAULT_IDLE_DEADLOCK);
        free(b);
    }

    /* 7b: PDCCMD write in User mode (TSR.CXM == 1) must fail closed with C674X_FAULT_PRIVILEGE */
    {
        struct ft891_dsp_board *b = alloc_board();
        b->cpu.ctrl[C674X_CTRL_TSR] = (1u << 6); /* CXM = 1 (User) */
        ft891_dsp_board_mmio_write(b, FT891_DSP_PDCCMD_ADDR, 4u, 0x00010000u);
        CHECK(b->cpu.status == C674X_FAULT_PRIVILEGE);
        CHECK(b->cpu.fault_addr == FT891_DSP_PDCCMD_ADDR);
        free(b);
    }

    /* 7c: Supervisor PDCCMD MEGPD + IDLE + Timer64P2 INT4 wakeup accounting */
    {
        struct ft891_dsp_board *b = alloc_board();
        /* Map Timer64P2 event 0x19 (T64P2_ALL) -> INT4 (INTMUX1 byte 0) */
        ft891_dsp_board_mmio_write(b, FT891_DSP_INTC_BASE + 0x104u, 4u, 0x00000019u);
        /* Configure Timer64P2 period = 500, continuous mode (TGCR=1, TCR=0x80, INTCTLSTAT=1) */
        b->timer2_prescale = 1ULL;
        ft891_dsp_board_mmio_write(b, FT891_DSP_TIMER2_BASE + 0x18u, 4u, 500u);
        ft891_dsp_board_mmio_write(b, FT891_DSP_TIMER2_BASE + 0x24u, 4u, 1u);
        ft891_dsp_board_mmio_write(b, FT891_DSP_TIMER2_BASE + 0x44u, 4u, 1u);
        ft891_dsp_board_mmio_write(b, FT891_DSP_TIMER2_BASE + 0x20u, 4u, 0x80u);

        /* Arm PDCCMD MEGPD (bit 16) in Supervisor mode */
        ft891_dsp_board_mmio_write(b, FT891_DSP_PDCCMD_ADDR, 4u, 0x00010000u);
        CHECK(b->cpu.status == C674X_OK);

        /* Program at 0x400: IDLE; NOP 1; NOP 1 (breakpoint at 0x408 after INT4 returns) */
        put_u32(b->l2_ram, 0x400u, enc_idle());
        put_u32(b->l2_ram, 0x404u, enc_nop(1u, 0));
        put_u32(b->l2_ram, 0x408u, enc_nop(1u, 0));
        /* INT4 vector at 0x080: B.S2 IRP; NOP 5 */
        put_u32(b->l2_ram, 0x080u, enc_b_irp(0));
        put_u32(b->l2_ram, 0x084u, enc_nop(5u, 0));

        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
        b->cpu.ctrl[C674X_CTRL_ISTP] = FT891_DSP_L2_BASE;
        b->cpu.ctrl[C674X_CTRL_IER] = 1u | (1u << 4);
        c674x_write_reg32(&b->cpu, (uint8_t)(C674X_CTRL_BASE + C674X_CTRL_CSR), 0x101u, 0xffffffffu);
        b->stop_on_breakpoint = 1u;
        b->breakpoint_pc = FT891_DSP_L2_BASE + 0x408u;
        b->max_cycles = 2000ULL;

        CHECK(ft891_dsp_board_run(b) == C674X_OK);
        CHECK(b->idle_entries == 1u);
        CHECK(b->megpd_idle_entries == 1u);
        CHECK(b->cpu.idle_cycles == 1000ULL);       /* 500 * 2 CPU cycles per SYSCLK2 tick */
        CHECK(b->megpd_sleep_cycles == 1000ULL);
        CHECK(b->wakeups[4] == 1u);
        CHECK((b->pdccmd & (1u << 16)) == 0u);      /* One-shot cleared on wake */
        free(b);
    }
}

/* ---- Test 8: SPI1 Dynamic Timing from SPIFMT0 + ADC101S021 + INT7 ---- */
static void test_spi1_dynamic_timing(void)
{
    struct ft891_dsp_board *b = alloc_board();
    uint32_t buf_val;

    /* Map SPI1 event 0x2b (43) -> INT7 (INTMUX1 byte 3) */
    ft891_dsp_board_mmio_write(b, FT891_DSP_INTC_BASE + 0x104u, 4u, (0x2bu << 24));
    /* SPIFMT0 (0x50): CHARLEN = 16 (bits 4:0), PRESCALE = 45 (bits 15:8)
     * -> transfer_cycles = 2 * 16 * (45 + 1) = 1472 CPU cycles */
    ft891_dsp_board_mmio_write(b, FT891_DSP_SPI1_BASE + 0x50u, 4u, (45u << 8) | 16u);
    /* Enable SPI1 RXINT in SPIINT0 (0x08 bit 8) */
    ft891_dsp_board_mmio_write(b, FT891_DSP_SPI1_BASE + 0x08u, 4u, (1u << 8));
    b->mock_adc_sample = 0x03a5u;

    /* Trigger transfer via SPIDAT0 (0x38) at cycle 100 */
    b->cpu.cycle = 100ULL;
    ft891_dsp_board_mmio_write(b, FT891_DSP_SPI1_BASE + 0x38u, 4u, 0u);
    CHECK(b->next_spi1_cycle == 100ULL + 1472ULL);

    /* Advance to completion cycle and service peripherals */
    b->cpu.cycle = 1572ULL;
    ft891_dsp_board_service_peripherals(b);
    CHECK(b->spi1_transfers == 1u);
    CHECK((b->cpu.ctrl[C674X_CTRL_IFR] & (1u << 7)) != 0u);
    buf_val = (uint32_t)ft891_dsp_board_mmio_read(b, FT891_DSP_SPI1_BASE + 0x40u, 4u);
    CHECK((buf_val & 0xffffu) == (0x03a5u << 2));
    /* Second read reports RXEMPTY (bit 31) */
    buf_val = (uint32_t)ft891_dsp_board_mmio_read(b, FT891_DSP_SPI1_BASE + 0x40u, 4u);
    CHECK((buf_val & 0x80000000u) != 0u);

    free(b);
}

/* ---- Test 9: EMIFA CS2 NOR Flash Write-Guard ---- */
static void test_emifa_write_guard(void)
{
    /* 9a: Default dvs_flash_guard == 1 faults immediately on ANY EMIFA NOR write */
    {
        struct ft891_dsp_board *b = alloc_board();
        CHECK(b->dvs_flash_guard == 1u);
        /* Pre-GIE EMIFA controller config write (e.g. AWCC 0x68000004) is permitted */
        ft891_dsp_board_mmio_write(b, 0x68000004u, 4u, 0x80u);
        CHECK(b->cpu.status == C674X_OK);
        CHECK(b->emifa_writes == 0u);

        /* Writing DVS region [0x60180000, 0x60400000) under default guard MUST fault! */
        b->cpu.pc = 0x11801234u;
        ft891_dsp_board_mmio_write(b, 0x60180010u, 4u, 0xdeadbeefu);
        CHECK(b->cpu.status == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_EMIFA_NOR);
        CHECK(b->dvs_guard_pc == 0x11801234u);
        CHECK(b->dvs_guard_addr == 0x60180010u);
        CHECK(b->emifa_writes == 1u);
        CHECK(b->emifa_sbl_faults == 0u);
        free(b);
    }

    /* 9b: Post-GIE write to EMIFA config range (0x68000004) trips guard */
    {
        struct ft891_dsp_board *b = alloc_board();
        b->cpu.gie_enabled_cycle = 100ULL;
        b->cpu.pc = 0x11801240u;
        ft891_dsp_board_mmio_write(b, 0x68000004u, 4u, 0x80u);
        CHECK(b->cpu.status == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_EMIFA_NOR);
        CHECK(b->dvs_guard_addr == 0x68000004u);
        free(b);
    }

    /* 9c: Opt-out (--allow-dvs-flash) permits DVS region, while SBL stays permanently guarded */
    {
        struct ft891_dsp_board *b = alloc_board();
        ft891_dsp_board_set_dvs_flash_guard(b, 0);
        CHECK(b->dvs_flash_guard == 0u);

        ft891_dsp_board_mmio_write(b, 0x60180010u, 4u, 0xdeadbeefu);
        CHECK(b->cpu.status == C674X_OK);
        CHECK(b->emifa_writes == 1u);
        CHECK(b->emifa_sbl_faults == 0u);
        CHECK((uint32_t)ft891_dsp_board_mmio_read(b, 0x60180010u, 4u) == 0xdeadbeefu);

        /* Writing SBL protected region [0x60000000, 0x60180000) MUST still fault fail-closed! */
        ft891_dsp_board_mmio_write(b, 0x60000000u, 4u, 0x12345678u);
        CHECK(b->cpu.status == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_EMIFA_SBL);
        CHECK(b->cpu.fault_addr == 0x60000000u);
        CHECK(b->emifa_writes == 2u);
        CHECK(b->emifa_sbl_faults == 1u);
        free(b);
    }
}

/* ---- Test 10: Fail-Closed Unimplemented Opcode & Cache Invalidation on SMC ---- */
static void test_unimpl_and_cache_invalidation(void)
{
    /* 10a: Unimplemented opcode faults with C674X_FAULT_UNIMPL + exact PC & raw word */
    {
        struct ft891_dsp_board *b = alloc_board();
        /* Reserved / unallocated 32-bit encoding (low3=6, unallocated .L op=0x0f38) */
        uint32_t bad_word = 0x00000f38u;
        put_u32(b->l2_ram, 0x00u, bad_word);
        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_L2_BASE;
        CHECK(c674x_run_cycles(&b->cpu, 5ULL) == C674X_FAULT_UNIMPL);
        CHECK(b->cpu.fault_pc == FT891_DSP_L2_BASE);
        CHECK(b->cpu.fault_opcode == bad_word);
        free(b);
    }

    /* 10b: Self-modifying code in L2 RAM invalidates the halfword-indexed packet cache */
    {
        struct ft891_dsp_board *b = alloc_board();
        /* 0x00: MVK 1, A4 (target instruction that will be patched to MVK 2, A4)
         * 0x04: STW A5, *+B4[0] (writes MVK 2, A4 over 0x11800000!)
         * 0x08: NOP 1
         */
        put_u32(b->l2_ram, 0x00u, enc_mvk_s(1, 4u, 0u, 0));
        put_u32(b->l2_ram, 0x04u, enc_stw_d(5u, 4u, 0u, 1u, 0u, 0));
        put_u32(b->l2_ram, 0x08u, enc_nop(1u, 0));

        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_L2_BASE;
        b->cpu.gpr[C674X_REG_A(5u)] = enc_mvk_s(2, 4u, 0u, 0);
        b->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_L2_BASE;

        /* First 2 cycles: cache & run MVK 1, A4, then STW overwrites 0x11800000 with MVK 2, A4 */
        CHECK(c674x_run_cycles(&b->cpu, 2ULL) == C674X_OK);
        CHECK(b->cpu.gpr[C674X_REG_A(4u)] == 1u);
        /* Cache was invalidated by the code-page store! */
        CHECK(b->pkt_cache.pkt_count == 0u);

        /* Re-execute 0x11800000: must decode and execute the new MVK 2, A4! */
        b->cpu.pc = FT891_DSP_L2_BASE;
        CHECK(c674x_run_cycles(&b->cpu, 3ULL) == C674X_OK);
        CHECK(b->cpu.gpr[C674X_REG_A(4u)] == 2u);
        free(b);
    }
}

/* ---- Test 11: Freestanding Audio Callback Roundtrip & Timed UART0 Command Injection ---- */

struct test_audio_state {
    int32_t rx_s0[128];
    int32_t rx_s1[128];
    unsigned rx_idx;
    int32_t tx_s0[128];
    int32_t tx_s1[128];
    unsigned tx_idx;
};

static void test_rx_cb(void *ctx, int32_t *s0, int32_t *s1)
{
    struct test_audio_state *st = (struct test_audio_state *)ctx;
    if (st->rx_idx < 128u) {
        *s0 = st->rx_s0[st->rx_idx];
        *s1 = st->rx_s1[st->rx_idx];
        st->rx_idx++;
    } else {
        *s0 = 0;
        *s1 = 0;
    }
}

static void test_tx_cb(void *ctx, int32_t s0, int32_t s1)
{
    struct test_audio_state *st = (struct test_audio_state *)ctx;
    if (st->tx_idx < 128u) {
        st->tx_s0[st->tx_idx] = s0;
        st->tx_s1[st->tx_idx] = s1;
        st->tx_idx++;
    }
}

static void test_audio_callbacks_and_timed_cmds(void)
{
    struct ft891_dsp_board *b = alloc_board();
    struct test_audio_state st;
    uint8_t cmd_late[3] = { 0x45u, 0x05u, 0x00u };
    uint8_t cmd_early[3] = { 0x31u, 0x00u, 0x00u };
    unsigned i;

    memset(&st, 0, sizeof(st));
    for (i = 0u; i < 64u; ++i) {
        st.rx_s0[i] = (int32_t)(i * 1000u) - 32000;
        st.rx_s1[i] = -(int32_t)(i * 500u);
    }

    /* Configure EDMA PaRAM 0 (RX -> 0x11820000, 16 bytes = 2 stereo frames) and
     * PaRAM 1 (TX <- 0x11820000, same buffer for direct loopback verification!) */
    ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4000u + 0x00u, 4u, (1u << 20)); /* TCINTEN, TCC=0 */
    ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4000u + 0x08u, 4u, 0x00010010u); /* BCNT=1, ACNT=16 */
    ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4000u + 0x0cu, 4u, 0x11820000u); /* DST */
    ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4000u + 0x14u, 4u, 0x0000ffffu); /* LINK=NULL */

    ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4020u + 0x04u, 4u, 0x11820000u); /* SRC */
    ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4020u + 0x08u, 4u, 0x00010010u); /* BCNT=1, ACNT=16 */
    ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4020u + 0x14u, 4u, 0x0000ffffu); /* LINK=NULL */

    /* Enable EDMA RX+TX channels & McASP0 GBLCTL to start audio stream */
    ft891_dsp_board_set_audio_callbacks(b, &st, test_rx_cb, test_tx_cb);
    ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x2230u, 4u, 3u);
    ft891_dsp_board_mmio_write(b, FT891_DSP_MCASP0_BASE + 0x44u, 4u, 0x1c1cu);
    CHECK(b->audio_stream_started == 1u);
    CHECK(b->next_audio_cycle == FT891_DSP_AUDIO_PERIOD);

    /* Schedule two timed UART0 commands out of order -> must sort and inject at exact cycles */
    CHECK(ft891_dsp_board_add_timed_uart_cmd(b, 50000ULL, cmd_late, 3u) == 1);
    CHECK(ft891_dsp_board_add_timed_uart_cmd(b, 10000ULL, cmd_early, 3u) == 1);
    CHECK(b->timed_cmd_count == 2u);
    CHECK(b->next_timed_cmd_cycle == 10000ULL);

    /* Advance to cycle 10000: only early command injected */
    b->cpu.cycle = 10000ULL;
    ft891_dsp_board_service_peripherals(b);
    CHECK(b->timed_cmds_injected == 1ULL);
    CHECK(b->uart_rx_count == 3ULL);
    CHECK(ft891_dsp_board_mmio_read(b, FT891_DSP_UART0_BASE + 0x00u, 4u) == 0x31u);
    CHECK(ft891_dsp_board_mmio_read(b, FT891_DSP_UART0_BASE + 0x00u, 4u) == 0x00u);
    CHECK(ft891_dsp_board_mmio_read(b, FT891_DSP_UART0_BASE + 0x00u, 4u) == 0x00u);

    /* Advance to cycle 50000: late command injected */
    b->cpu.cycle = 50000ULL;
    ft891_dsp_board_service_peripherals(b);
    CHECK(b->timed_cmds_injected == 2ULL);
    CHECK(b->uart_rx_count == 6ULL);
    CHECK(ft891_dsp_board_mmio_read(b, FT891_DSP_UART0_BASE + 0x00u, 4u) == 0x45u);
    CHECK(ft891_dsp_board_mmio_read(b, FT891_DSP_UART0_BASE + 0x00u, 4u) == 0x05u);
    CHECK(ft891_dsp_board_mmio_read(b, FT891_DSP_UART0_BASE + 0x00u, 4u) == 0x00u);

    /* Advance to first McASP0 DMA period: RX fills 0x11820000, TX captures exact loopback */
    b->cpu.cycle = FT891_DSP_AUDIO_PERIOD;
    ft891_dsp_board_service_peripherals(b);
    CHECK(st.rx_idx == 2u);
    CHECK(st.tx_idx == 2u);
    CHECK(st.tx_s0[0] == st.rx_s0[0] && st.tx_s1[0] == st.rx_s1[0]);
    CHECK(st.tx_s0[1] == st.rx_s0[1] && st.tx_s1[1] == st.rx_s1[1]);

    free(b);

    /* Late timed command after target_min_int5 must be drained and observed for >= 4 ms */
    {
        struct ft891_dsp_board *b2 = alloc_board();
        struct test_audio_state st2;
        uint8_t cmd_byte[1] = { 0x5au };
        uint64_t trigger = 2ULL * FT891_DSP_AUDIO_PERIOD;

        memset(&st2, 0, sizeof(st2));
        /* Map EDMA event 0x08 -> INT5, UART0 event 0x26 -> INT6 */
        ft891_dsp_board_mmio_write(b2, FT891_DSP_INTC_BASE + 0x104u, 4u, (0x08u << 8) | (0x26u << 16));
        ft891_dsp_board_mmio_write(b2, FT891_DSP_UART0_BASE + 0x04u, 4u, 1u); /* UART0 IER: ERBI */
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4000u + 0x00u, 4u, (1u << 20));
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4000u + 0x08u, 4u, 0x00010010u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4000u + 0x0cu, 4u, 0x11820000u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4000u + 0x14u, 4u, 0x0000ffffu);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4020u + 0x04u, 4u, 0x11820000u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4020u + 0x08u, 4u, 0x00010010u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4020u + 0x14u, 4u, 0x0000ffffu);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x2260u, 4u, 1u); /* IESR bit 0 */

        /* Main loop at 0x400: IDLE; B.S2 B4; NOP 5 */
        put_u32(b2->l2_ram, 0x400u, enc_idle());
        put_u32(b2->l2_ram, 0x404u, 0x00100362u); /* B.S2 B4 */
        put_u32(b2->l2_ram, 0x408u, enc_nop(5u, 0));

        /* INT5 at 0x0a0: B IRP; NOP 5 */
        put_u32(b2->l2_ram, 0x0a0u, enc_b_irp(0));
        put_u32(b2->l2_ram, 0x0a4u, enc_nop(5u, 0));

        /* INT6 (UART0 RX) at 0x0c0: LDW *+B5[0], A0; NOP 4; STW A0, *+B6[0]; B IRP; NOP 5 */
        put_u32(b2->l2_ram, 0x0c0u, enc_ldw_d(5u, 0u, 0u, 1u, 0u, 0));
        put_u32(b2->l2_ram, 0x0c4u, enc_nop(4u, 0));
        put_u32(b2->l2_ram, 0x0c8u, enc_stw_d(0u, 6u, 0u, 1u, 0u, 0));
        put_u32(b2->l2_ram, 0x0ccu, enc_b_irp(0));
        put_u32(b2->l2_ram, 0x0d0u, enc_nop(5u, 0));

        c674x_cache_invalidate(&b2->cpu);
        b2->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
        b2->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_L2_BASE + 0x400u;
        b2->cpu.gpr[C674X_REG_B(5u)] = FT891_DSP_UART0_BASE + 0x00u; /* RBR */
        b2->cpu.gpr[C674X_REG_B(6u)] = FT891_DSP_L2_BASE + 0x21000u;
        b2->cpu.ctrl[C674X_CTRL_ISTP] = FT891_DSP_L2_BASE;
        b2->cpu.ctrl[C674X_CTRL_IER] = 1u | (1u << 5) | (1u << 6);
        c674x_write_reg32(&b2->cpu, (uint8_t)(C674X_CTRL_BASE + C674X_CTRL_CSR), 0x101u, 0xffffffffu);

        ft891_dsp_board_set_audio_callbacks(b2, &st2, test_rx_cb, test_tx_cb);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x2230u, 4u, 3u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_MCASP0_BASE + 0x44u, 4u, 0x1c1cu);
        CHECK(ft891_dsp_board_add_timed_uart_cmd(b2, trigger, cmd_byte, 1u) == 1);

        /* target_min_int5=1 is satisfied BEFORE trigger, yet run must process the cmd + >=4 ms */
        b2->target_min_int5 = 1;
        b2->max_cycles = 20ULL * FT891_DSP_AUDIO_PERIOD;
        CHECK(ft891_dsp_board_run(b2) == C674X_OK);
        CHECK(ft891_dsp_board_target_reached(b2) == 1);
        CHECK(b2->timed_cmds_injected == 1ULL);
        CHECK(b2->uart_rx.count == 0u);
        CHECK(b2->l2_ram[0x21000u] == 0x5au);
        CHECK(b2->cpu.cycle >= trigger + FT891_DSP_FRAME4MS_BUDGET_CYCLES);
        CHECK(b2->cpu.cycle < b2->max_cycles);
        CHECK(b2->int5_frames >= 13ULL);
        CHECK(b2->profile.dma_tick_count >= 14ULL);
        CHECK(st2.tx_idx >= 28u);

        /* Same late command with insufficient max_cycles must report target_reached == 0 */
        ft891_dsp_board_reset(b2);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_INTC_BASE + 0x104u, 4u, (0x08u << 8) | (0x26u << 16));
        ft891_dsp_board_mmio_write(b2, FT891_DSP_UART0_BASE + 0x04u, 4u, 1u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4000u + 0x00u, 4u, (1u << 20));
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4000u + 0x08u, 4u, 0x00010010u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4000u + 0x0cu, 4u, 0x11820000u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x4000u + 0x14u, 4u, 0x0000ffffu);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x2260u, 4u, 1u);
        b2->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
        b2->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_L2_BASE + 0x400u;
        b2->cpu.gpr[C674X_REG_B(5u)] = FT891_DSP_UART0_BASE + 0x00u;
        b2->cpu.gpr[C674X_REG_B(6u)] = FT891_DSP_L2_BASE + 0x21000u;
        b2->cpu.ctrl[C674X_CTRL_ISTP] = FT891_DSP_L2_BASE;
        b2->cpu.ctrl[C674X_CTRL_IER] = 1u | (1u << 5) | (1u << 6);
        c674x_write_reg32(&b2->cpu, (uint8_t)(C674X_CTRL_BASE + C674X_CTRL_CSR), 0x101u, 0xffffffffu);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_EDMA_BASE + 0x2230u, 4u, 1u);
        ft891_dsp_board_mmio_write(b2, FT891_DSP_MCASP0_BASE + 0x44u, 4u, 0x1c1cu);
        CHECK(ft891_dsp_board_add_timed_uart_cmd(b2, trigger, cmd_byte, 1u) == 1);
        b2->target_min_int5 = 1;
        b2->max_cycles = 3ULL * FT891_DSP_AUDIO_PERIOD;
        CHECK(ft891_dsp_board_run(b2) == C674X_OK);
        CHECK(b2->int5_frames >= 1ULL);
        CHECK(ft891_dsp_board_target_reached(b2) == 0);

        free(b2);
    }

    /* Same-timestamp timed commands totaling > 16 bytes must backpressure without RX FIFO loss */
    {
        struct ft891_dsp_board *b3 = alloc_board();
        uint8_t cmd16[16];
        uint8_t cmd3[3] = { 0xa1u, 0xb2u, 0xc3u };
        unsigned k;

        for (k = 0u; k < 16u; ++k) cmd16[k] = (uint8_t)(0x10u + k);
        CHECK(ft891_dsp_board_add_timed_uart_cmd(b3, 10000ULL, cmd16, 16u) == 1);
        CHECK(ft891_dsp_board_add_timed_uart_cmd(b3, 10000ULL, cmd3, 3u) == 1);

        b3->cpu.cycle = 10000ULL;
        ft891_dsp_board_service_peripherals(b3);
        /* Only the 16-byte command fits; the 3-byte command waits for RX FIFO space */
        CHECK(b3->timed_cmds_injected == 1ULL);
        CHECK(b3->timed_cmd_next == 1u);
        CHECK(b3->uart_rx.count == 16u);
        CHECK(b3->next_timed_cmd_cycle == UINT64_MAX);

        /* Reading 3 bytes preserves cmd16[0..2] and re-arms cmd3 injection */
        for (k = 0u; k < 3u; ++k) {
            CHECK(ft891_dsp_board_mmio_read(b3, FT891_DSP_UART0_BASE + 0x00u, 4u) == cmd16[k]);
        }
        CHECK(b3->next_timed_cmd_cycle == 10000ULL);
        ft891_dsp_board_service_peripherals(b3);
        CHECK(b3->timed_cmds_injected == 2ULL);
        CHECK(b3->timed_cmd_next == 2u);
        CHECK(b3->uart_rx.count == 16u);

        /* Remaining 13 bytes of cmd16 + all 3 bytes of cmd3 arrive intact in exact order */
        for (k = 3u; k < 16u; ++k) {
            CHECK(ft891_dsp_board_mmio_read(b3, FT891_DSP_UART0_BASE + 0x00u, 4u) == cmd16[k]);
        }
        for (k = 0u; k < 3u; ++k) {
            CHECK(ft891_dsp_board_mmio_read(b3, FT891_DSP_UART0_BASE + 0x00u, 4u) == cmd3[k]);
        }
        CHECK(b3->uart_rx.count == 0u);

        free(b3);
    }
}

/* ---- Test 12: Built-In 368.64 MHz CPU-Budget Profiler & Overrun Detection ---- */
static void test_cpu_budget_profiler(void)
{
    /* 12a: Normal within-budget INT5 ISR (toggles GP1[0]) + GP1[1] pulse + 12-tick 4 ms frame */
    {
        struct ft891_dsp_board *b = alloc_board();
        /* Map EDMA event 0x08 -> INT5 (INTMUX1 byte 1) */
        ft891_dsp_board_mmio_write(b, FT891_DSP_INTC_BASE + 0x104u, 4u, (0x08u << 8));
        /* Configure EDMA PaRAM 0 (TCINTEN=1, TCC=0, DST=0x11820000, ACNT=8) */
        ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4000u + 0x00u, 4u, (1u << 20));
        ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4000u + 0x08u, 4u, 0x00010008u);
        ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4000u + 0x0cu, 4u, 0x11820000u);
        ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x4000u + 0x14u, 4u, 0x0000ffffu);
        ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x2260u, 4u, 1u); /* IESR bit 0 */

        /* Main loop at 0x400: IDLE; B 0x400; NOP 5 (using B.S1 disp = 0 -> self-branch: 0x00000010? Use IDLE loop!) */
        /* Put IDLE at 0x400, B.S1 -4 (0x11800400) -> use B.S2 B4 with B4=0x11800400 */
        put_u32(b->l2_ram, 0x400u, enc_idle());
        put_u32(b->l2_ram, 0x404u, 0x00100362u); /* B.S2 B4 */
        put_u32(b->l2_ram, 0x408u, enc_nop(5u, 0));

        /* INT5 vector at 0x0a0: STW A0, *+B5[0] (SET GP1[0]); NOP 9; STW A0, *+B6[0] (CLR GP1[0]); B IRP; NOP 5 */
        put_u32(b->l2_ram, 0x0a0u, enc_stw_d(0u, 5u, 0u, 1u, 0u, 0));
        put_u32(b->l2_ram, 0x0a4u, enc_nop(9u, 0));
        put_u32(b->l2_ram, 0x0a8u, enc_stw_d(0u, 6u, 0u, 1u, 0u, 0));
        put_u32(b->l2_ram, 0x0acu, enc_b_irp(0));
        put_u32(b->l2_ram, 0x0b0u, enc_nop(5u, 0));

        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
        b->cpu.gpr[C674X_REG_A(0u)] = (1u << 16);
        b->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_L2_BASE + 0x400u;
        b->cpu.gpr[C674X_REG_B(5u)] = FT891_DSP_GPIO_BASE + 0x18u; /* SET_DATA01 */
        b->cpu.gpr[C674X_REG_B(6u)] = FT891_DSP_GPIO_BASE + 0x1cu; /* CLR_DATA01 */
        b->cpu.ctrl[C674X_CTRL_ISTP] = FT891_DSP_L2_BASE;
        b->cpu.ctrl[C674X_CTRL_IER] = 1u | (1u << 5);
        c674x_write_reg32(&b->cpu, (uint8_t)(C674X_CTRL_BASE + C674X_CTRL_CSR), 0x101u, 0xffffffffu);

        /* Start audio stream */
        ft891_dsp_board_mmio_write(b, FT891_DSP_EDMA_BASE + 0x2230u, 4u, 1u);
        ft891_dsp_board_mmio_write(b, FT891_DSP_MCASP0_BASE + 0x44u, 4u, 0x1c1cu);

        /* Run 12 INT5 periods + 50 cycles so the 12th INT5 completes */
        b->max_cycles = 12ULL * FT891_DSP_AUDIO_PERIOD + 50ULL;
        CHECK(ft891_dsp_board_run(b) == C674X_OK);
        CHECK(b->profile.int5_count == 12ULL);
        CHECK(b->profile.int5_cycles_min == 17ULL);
        CHECK(b->profile.int5_cycles_max == 17ULL);
        CHECK(b->profile.int5_overruns == 0ULL);
        CHECK(b->profile.frame4ms_count == 1ULL);
        CHECK(b->profile.frame4ms_active_max < 1000ULL); /* Mostly IDLE! */
        CHECK(b->profile.frame4ms_overruns == 0ULL);
        CHECK(b->profile.gp1_0_pulse_count == 12ULL);
        CHECK(b->profile.gp1_0_cycles_min == 10ULL);
        CHECK(b->profile.gp1_0_high_cycles == 120ULL);
        free(b);
    }

    /* 12b: Over-budget INT5 ISR (> 122,880 cycles) must record int5_overruns == 1 */
    {
        struct ft891_dsp_board *b = alloc_board();
        /* INT5 at 0x0a0: decrement A1 loop until 0 (~130,000 cycles), then B IRP; NOP 5
         * 0x0a0: [A1] SUB A1, 1, A1 (L2: ADD.L1 -1, A1, A1 = op 0x0058 with scst5=0x1f)
         * 0x0a4: [A1] B.S2 B5 (loop to 0x0a0)
         * 0x0a8: NOP 5
         * 0x0ac: B IRP
         * 0x0b0: NOP 5
         */
        put_u32(b->l2_ram, 0x400u, 0x00100362u); /* B.S2 B4 (loop at 0x400) */
        put_u32(b->l2_ram, 0x404u, enc_nop(5u, 0));
        /* [A1] ADD.L1 -1, A1, A1: creg=4(A1), dst=1, src2=1, src1=0x1f(-1), op=0x0058 */
        put_u32(b->l2_ram, 0x0a0u, (4u << 29) | (1u << 23) | (1u << 18) | (0x1fu << 13) | 0x0058u);
        /* [A1] B.S2 B5 */
        put_u32(b->l2_ram, 0x0a4u, (4u << 29) | (5u << 18) | 0x00000362u);
        put_u32(b->l2_ram, 0x0a8u, enc_nop(5u, 0));
        put_u32(b->l2_ram, 0x0acu, enc_b_irp(0));
        put_u32(b->l2_ram, 0x0b0u, enc_nop(5u, 0));

        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
        b->cpu.gpr[C674X_REG_A(1u)] = 20000u; /* 20000 * 7 = 140,000 cycles > 122,880! */
        b->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_L2_BASE + 0x400u;
        b->cpu.gpr[C674X_REG_B(5u)] = FT891_DSP_L2_BASE + 0x0a0u;
        b->cpu.ctrl[C674X_CTRL_ISTP] = FT891_DSP_L2_BASE;
        b->cpu.ctrl[C674X_CTRL_IER] = 1u | (1u << 5);
        c674x_write_reg32(&b->cpu, (uint8_t)(C674X_CTRL_BASE + C674X_CTRL_CSR), 0x101u, 0xffffffffu);
        c674x_irq(&b->cpu, 5u);

        b->max_cycles = 160000ULL;
        CHECK(ft891_dsp_board_run(b) == C674X_OK);
        CHECK(b->profile.int5_count == 1ULL);
        CHECK(b->profile.int5_cycles_max > FT891_DSP_INT5_BUDGET_CYCLES);
        CHECK(b->profile.int5_overruns == 1ULL);
        free(b);
    }

    /* 12c: Over-budget GP1[1] 4 ms AF-task pulse (> 1,474,560 cycles) records frame4ms_overruns */
    {
        struct ft891_dsp_board *b = alloc_board();
        b->cpu.cycle = 1000ULL;
        ft891_dsp_board_mmio_write(b, FT891_DSP_GPIO_BASE + 0x18u, 4u, (1u << 17));
        b->cpu.cycle = 1000ULL + FT891_DSP_FRAME4MS_BUDGET_CYCLES + 100ULL;
        ft891_dsp_board_mmio_write(b, FT891_DSP_GPIO_BASE + 0x1cu, 4u, (1u << 17));
        CHECK(b->profile.gp1_1_pulse_count == 1ULL);
        CHECK(b->profile.gp1_1_cycles_max == FT891_DSP_FRAME4MS_BUDGET_CYCLES + 100ULL);
        CHECK(b->profile.frame4ms_overruns == 1ULL);
        free(b);
    }
}

/* ---- Test 13: Fail-Loudly DVS Writer PC & dsp_dvs_state Guards ---- */
static void test_dvs_writer_and_state_guards(void)
{
    /* 13a: Executing any of the three stock DVS NOR writer entrypoints trips guard */
    static const uint32_t writers[3] = {
        FT891_DSP_ADDR_DVS_FLASH_ERASE,
        FT891_DSP_ADDR_DVS_RECORD_APPEND,
        FT891_DSP_ADDR_DVS_RECORD_FLUSH
    };
    unsigned w;
    for (w = 0u; w < 3u; ++w) {
        struct ft891_dsp_board *b = alloc_board();
        uint32_t off = writers[w] - FT891_DSP_L2_BASE;
        put_u32(b->l2_ram, off, enc_nop(1u, 0));
        put_u32(b->l2_ram, off + 4u, enc_nop(1u, 0));
        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = writers[w];
        b->max_cycles = 10ULL;

        CHECK(ft891_dsp_board_run(b) == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_DVS_WRITER_PC);
        CHECK(b->dvs_guard_pc == writers[w]);

        /* Opting out (--allow-dvs-flash) lets the same PC execute cleanly */
        ft891_dsp_board_reset(b);
        ft891_dsp_board_set_dvs_flash_guard(b, 0);
        b->cpu.pc = writers[w];
        b->max_cycles = 2ULL;
        CHECK(ft891_dsp_board_run(b) == C674X_OK);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_NONE);
        free(b);
    }

    /* 13b: dsp_dvs_state (0x11833300..0x11833327) allows pre-GIE dsp_dvs_init, blocks unexpected writes */
    {
        struct ft891_dsp_board *b = alloc_board();
        uint32_t init_off = FT891_DSP_ADDR_DVS_INIT_LO - FT891_DSP_L2_BASE;

        /* Legitimate pre-GIE init write from inside dsp_dvs_init succeeds */
        put_u32(b->l2_ram, init_off, enc_stw_d(5u, 4u, 0u, 1u, 0u, 0));
        put_u32(b->l2_ram, init_off + 4u, enc_nop(1u, 0));
        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_ADDR_DVS_INIT_LO;
        b->cpu.gpr[C674X_REG_A(5u)] = 0x11223344u;
        b->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_ADDR_DVS_STATE_LO;
        b->max_cycles = 2ULL;
        CHECK(ft891_dsp_board_run(b) == C674X_OK);
        CHECK(b->dvs_state_init_writes == 1ULL);
        CHECK(b->dvs_state_unexpected_writes == 0ULL);

        /* Unexpected write from outside dsp_dvs_init (0x11800400) MUST trip guard & NOT mutate L2! */
        put_u32(b->l2_ram, 0x400u, enc_stw_d(5u, 4u, 0u, 1u, 0u, 0));
        put_u32(b->l2_ram, 0x404u, enc_nop(1u, 0));
        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
        b->cpu.gpr[C674X_REG_A(5u)] = 0xdeadbeefu;
        b->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_ADDR_DVS_STATE_LO;
        b->max_cycles = b->cpu.cycle + 4ULL;
        CHECK(ft891_dsp_board_run(b) == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_DVS_STATE_WRITE);
        CHECK(b->dvs_guard_pc == FT891_DSP_L2_BASE + 0x400u);
        CHECK(b->dvs_guard_addr == FT891_DSP_ADDR_DVS_STATE_LO);
        CHECK(b->dvs_state_unexpected_writes == 1ULL);
        /* Original init value must still be intact (blocked write did not corrupt L2) */
        CHECK(b->l2_ram[FT891_DSP_ADDR_DVS_STATE_LO - FT891_DSP_L2_BASE] == 0x44u);

        /* With --allow-dvs-flash, unexpected write is permitted */
        ft891_dsp_board_reset(b);
        ft891_dsp_board_set_dvs_flash_guard(b, 0);
        b->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
        b->cpu.gpr[C674X_REG_A(5u)] = 0xdeadbeefu;
        b->cpu.gpr[C674X_REG_B(4u)] = FT891_DSP_ADDR_DVS_STATE_LO;
        b->max_cycles = 2ULL;
        CHECK(ft891_dsp_board_run(b) == C674X_OK);
        CHECK(b->l2_ram[FT891_DSP_ADDR_DVS_STATE_LO - FT891_DSP_L2_BASE] == 0xefu);
        free(b);
    }
}

/* ---- Test 14: JEDEC CFI NOR Flash State Machine & SBL Protection ---- */
static void test_dvs_cfi_nor_flash(void)
{
    uint8_t *nor = (uint8_t *)malloc(FT891_DSP_DVS_NOR_SIZE);
    CHECK(nor != NULL);

    /* 14a: Write-buffer programming (16 halfwords), real NOR old&new ANDing, and 64 KiB sector erase */
    {
        struct ft891_dsp_board *b = alloc_board();
        uint32_t base0 = 0x60180000u; /* CH1 sector 0 */
        uint32_t base1 = 0x60190000u; /* CH1 sector 1 */
        uint8_t out[4];
        unsigned i;

        memset(nor, 0xff, FT891_DSP_DVS_NOR_SIZE);
        ft891_dsp_board_attach_dvs_nor(b, nor, FT891_DSP_DVS_NOR_SIZE);
        ft891_dsp_board_set_dvs_flash_guard(b, 0);
        ft891_dsp_board_set_dvs_cfi(b, 1);

        /* Erased flash reads 0xFFFF */
        CHECK(ft891_dsp_board_mmio_read(b, base0, 2u) == 0xffffu);

        /* 16-word write-buffer burst at base0 using odd unlock address 0x60000555 */
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000555u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, base0, 2u, 0x0025u);
        ft891_dsp_board_mmio_write(b, base0, 2u, 0x000fu); /* 16 words */
        for (i = 0u; i < 16u; ++i) {
            ft891_dsp_board_mmio_write(b, base0 + i * 2u, 2u, (uint16_t)(0x55a0u + i));
        }
        /* Data must NOT be committed until 0x29 confirm */
        CHECK(ft891_dsp_board_mmio_read(b, base0, 2u) == 0xffffu);
        ft891_dsp_board_mmio_write(b, base0, 2u, 0x0029u);
        CHECK(b->cpu.status == C674X_OK);
        CHECK(b->emifa_sbl_faults == 0u);
        CHECK(b->dvs_cfi_wbuf_programs == 1u);
        CHECK(b->dvs_cfi_state == FT891_DSP_CFI_IDLE);
        for (i = 0u; i < 16u; ++i) {
            CHECK(ft891_dsp_board_mmio_read(b, base0 + i * 2u, 2u) == (uint16_t)(0x55a0u + i));
        }

        /* Real NOR AND-programming: programming 0x0FF0 over 0x55A0 yields 0x05A0 */
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000554u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, base0, 2u, 0x0025u);
        ft891_dsp_board_mmio_write(b, base0, 2u, 0x0000u); /* 1 word */
        ft891_dsp_board_mmio_write(b, base0, 2u, 0x0ff0u);
        ft891_dsp_board_mmio_write(b, base0, 2u, 0x0029u);
        CHECK(b->cpu.status == C674X_OK);
        CHECK(b->dvs_cfi_wbuf_programs == 2u);
        CHECK(ft891_dsp_board_mmio_read(b, base0, 2u) == 0x05a0u);

        /* Also program 1 word in adjacent sector 1 to verify sector erase isolation */
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000554u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, base1, 2u, 0x0025u);
        ft891_dsp_board_mmio_write(b, base1, 2u, 0x0000u);
        ft891_dsp_board_mmio_write(b, base1, 2u, 0x1234u);
        ft891_dsp_board_mmio_write(b, base1, 2u, 0x0029u);
        CHECK(ft891_dsp_board_read_dvs_nor(b, base1, out, 2u) == 2u);
        CHECK(out[0] == 0x34u && out[1] == 0x12u);

        /* 17-word burst (count=16 > MX29GL640E 16-word max) must abort without programming */
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000554u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, base0 + 0x40u, 2u, 0x0025u);
        ft891_dsp_board_mmio_write(b, base0 + 0x40u, 2u, 0x0010u); /* 17 words */
        CHECK(b->dvs_cfi_state == FT891_DSP_CFI_IDLE);

        /* Burst crossing a 32-byte write-buffer page (0x6018005E -> 0x60180060) must abort */
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000554u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, base0 + 0x5eu, 2u, 0x0025u);
        ft891_dsp_board_mmio_write(b, base0 + 0x5eu, 2u, 0x0001u); /* 2 words */
        ft891_dsp_board_mmio_write(b, base0 + 0x5eu, 2u, 0x1111u);
        ft891_dsp_board_mmio_write(b, base0 + 0x60u, 2u, 0x2222u);
        ft891_dsp_board_mmio_write(b, base0 + 0x5eu, 2u, 0x0029u);
        CHECK(b->dvs_cfi_state == FT891_DSP_CFI_IDLE);
        CHECK(b->dvs_cfi_wbuf_programs == 3u);
        CHECK(ft891_dsp_board_mmio_read(b, base0 + 0x5eu, 2u) == 0xffffu);
        CHECK(ft891_dsp_board_mmio_read(b, base0 + 0x60u, 2u) == 0xffffu);

        /* 6-cycle JEDEC sector erase on sector 0 clears base0 back to 0xFFFF, keeps base1 intact */
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000555u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x0080u);
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000555u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, base0, 2u, 0x0030u);
        CHECK(b->cpu.status == C674X_OK);
        CHECK(b->emifa_sbl_faults == 0u);
        CHECK(b->dvs_cfi_sectors_erased == 1u);
        CHECK(ft891_dsp_board_mmio_read(b, base0, 2u) == 0xffffu);
        CHECK(ft891_dsp_board_mmio_read(b, base1, 2u) == 0x1234u);

        /* Reset clears CFI FSM state while preserving NOR flash contents */
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        CHECK(b->dvs_cfi_state == FT891_DSP_CFI_UNLOCK1);
        ft891_dsp_board_reset(b);
        CHECK(b->dvs_cfi_state == FT891_DSP_CFI_IDLE);
        CHECK(b->dvs_nor_buf == nor);
        CHECK(ft891_dsp_board_mmio_read(b, base1, 2u) == 0x1234u);
        free(b);
    }

    /* 14b: Unlock followed by SBL sector erase (< 0x60180000) MUST hard-fault */
    {
        struct ft891_dsp_board *b = alloc_board();
        ft891_dsp_board_set_dvs_flash_guard(b, 0);
        ft891_dsp_board_set_dvs_cfi(b, 1);
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000554u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x0080u);
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000554u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, 0x60170000u, 2u, 0x0030u);
        CHECK(b->cpu.status == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_EMIFA_SBL);
        CHECK(b->emifa_sbl_faults == 1u);
        CHECK(b->dvs_cfi_sectors_erased == 0u);
        free(b);
    }

    /* 14c: Unlock followed by SBL write-buffer setup (< 0x60180000) MUST hard-fault */
    {
        struct ft891_dsp_board *b = alloc_board();
        ft891_dsp_board_set_dvs_flash_guard(b, 0);
        ft891_dsp_board_set_dvs_cfi(b, 1);
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        ft891_dsp_board_mmio_write(b, 0x60000554u, 2u, 0x0055u);
        ft891_dsp_board_mmio_write(b, 0x60000000u, 2u, 0x0025u);
        CHECK(b->cpu.status == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_EMIFA_SBL);
        CHECK(b->emifa_sbl_faults == 1u);
        free(b);
    }

    /* 14d: Non-unlock write to SBL or unlock write while dvs_flash_guard == 1 MUST hard-fault */
    {
        struct ft891_dsp_board *b = alloc_board();
        ft891_dsp_board_set_dvs_cfi(b, 1);
        /* Default dvs_flash_guard == 1 still blocks even 0x60000AAA = 0xAA */
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x00aau);
        CHECK(b->cpu.status == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_EMIFA_SBL);
        CHECK(b->emifa_sbl_faults == 1u);

        /* With guard disabled and CFI enabled, non-unlock write to 0x60000AAA still faults */
        ft891_dsp_board_reset(b);
        ft891_dsp_board_set_dvs_flash_guard(b, 0);
        ft891_dsp_board_set_dvs_cfi(b, 1);
        ft891_dsp_board_mmio_write(b, 0x60000aaau, 2u, 0x1234u);
        CHECK(b->cpu.status == C674X_FAULT_FLASH_WRITE);
        CHECK(b->dvs_guard_trip == FT891_DSP_GUARD_EMIFA_SBL);
        CHECK(b->emifa_sbl_faults == 1u);
        free(b);
    }

    free(nor);
}

/* ---- Test 15: SPRUFE8B §4.2.14 4-Phase MPYDP Operand Reads (INTDP -> 3 cycles -> MPYDP) ---- */
static void test_mpydp_phased_reads(void)
{
    /* INTDP.L1 A6, A9:A8 (op=0x0738, side=0): writes A8 at E4 (+4), A9 at E5 (+5).
     * MPYDP.M1X A9:A8, B5:B4, A11:A10 (op=0x0700, side=0, x=1):
     *   issued 3 cycles after INTDP (E1=+3, E2=+4, E3=+5, E4=+6).
     * At E1, A8 still holds stale incoming scratch; at E2, INTDP has committed A8;
     * at E3/E4, INTDP has committed A9. */
    uint32_t insn_intdp = (8u << 23) | (6u << 18) | 0x0738u;
    uint32_t insn_mpydp = (10u << 23) | (4u << 18) | (8u << 13) | (1u << 12) | 0x0700u;
    /* log10(2) = 0x3fd34413_509f79ff */
    uint32_t b4_lo = 0x509f79ffu;
    uint32_t b5_hi = 0x3fd34413u;
    uint32_t poisons[3] = { 0x00000000u, 0xdeadbeefu, 0xffffffffu };
    uint64_t results[3];
    unsigned p;

    for (p = 0u; p < 3u; ++p) {
        struct ft891_dsp_board *b = alloc_board();
        uint32_t pc = FT891_DSP_L2_BASE + 0x400u;
        put_u32(b->l2_ram, 0x400u, insn_intdp);      /* cycle 0 */
        put_u32(b->l2_ram, 0x404u, enc_nop(2u, 0));  /* cycles 1, 2 */
        put_u32(b->l2_ram, 0x408u, insn_mpydp);      /* cycle 3 (3 cycles after INTDP) */
        put_u32(b->l2_ram, 0x40cu, enc_nop(9u, 0));
        put_u32(b->l2_ram, 0x410u, enc_nop(4u, 0));

        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = pc;
        b->cpu.gpr[C674X_REG_A(6u)] = 3u;
        b->cpu.gpr[C674X_REG_A(8u)] = poisons[p];
        b->cpu.gpr[C674X_REG_A(9u)] = poisons[p];
        b->cpu.gpr[C674X_REG_B(4u)] = b4_lo;
        b->cpu.gpr[C674X_REG_B(5u)] = b5_hi;
        b->cpu.ctrl[C674X_CTRL_FMCR] = 0u;

        CHECK(c674x_run_cycles(&b->cpu, 20u) == C674X_OK);
        c674x_drain_pipeline(&b->cpu);
        results[p] = ((uint64_t)b->cpu.gpr[C674X_REG_A(11u)] << 32)
                   | (uint64_t)b->cpu.gpr[C674X_REG_A(10u)];
        free(b);
    }

    /* Clean A8=0 must match exact 3.0 * log10(2) = 0x3fece61c_f8ef36fe */
    CHECK(results[0] == 0x3fece61cf8ef36feULL);
    /* Under 4-phase partial products, stale E1 A8 affects only p_ll (<= 2^-40, top 40 bits identical) */
    CHECK((results[1] >> 12) == (results[0] >> 12));
    CHECK((results[2] >> 12) == (results[0] >> 12));

    /* INTDP(0) -> 3 cycles -> MPYDP with poisoned A8 must return exact +0.0 and zero FMCR */
    {
        struct ft891_dsp_board *b = alloc_board();
        put_u32(b->l2_ram, 0x400u, insn_intdp);
        put_u32(b->l2_ram, 0x404u, enc_nop(2u, 0));
        put_u32(b->l2_ram, 0x408u, insn_mpydp);
        put_u32(b->l2_ram, 0x40cu, enc_nop(9u, 0));
        put_u32(b->l2_ram, 0x410u, enc_nop(4u, 0));

        c674x_cache_invalidate(&b->cpu);
        b->cpu.pc = FT891_DSP_L2_BASE + 0x400u;
        b->cpu.gpr[C674X_REG_A(6u)] = 0u;
        b->cpu.gpr[C674X_REG_A(8u)] = 0xffffffffu;
        b->cpu.gpr[C674X_REG_A(9u)] = 0xffffffffu;
        b->cpu.gpr[C674X_REG_B(4u)] = b4_lo;
        b->cpu.gpr[C674X_REG_B(5u)] = b5_hi;
        b->cpu.ctrl[C674X_CTRL_FMCR] = 0u;

        CHECK(c674x_run_cycles(&b->cpu, 20u) == C674X_OK);
        c674x_drain_pipeline(&b->cpu);
        CHECK(b->cpu.gpr[C674X_REG_A(10u)] == 0u);
        CHECK(b->cpu.gpr[C674X_REG_A(11u)] == 0u);
        CHECK(b->cpu.ctrl[C674X_CTRL_FMCR] == 0u);
        free(b);
    }
}

int main(void)
{
    test_vliw_and_latencies();
    test_compact_16bit_packet();
    test_sploop();
    test_floating_point();
    test_dint_rint_and_gie_mirror();
    test_interrupt_and_b_irp();
    test_idle_and_pdccmd();
    test_spi1_dynamic_timing();
    test_emifa_write_guard();
    test_unimpl_and_cache_invalidation();
    test_audio_callbacks_and_timed_cmds();
    test_cpu_budget_profiler();
    test_dvs_writer_and_state_guards();
    test_dvs_cfi_nor_flash();
    test_mpydp_phased_reads();
    printf("C674x CPU + DSP board: 15 test suites passed\n");
    return 0;
}
