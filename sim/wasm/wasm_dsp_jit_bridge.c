/*
 * Clean-room freestanding C99 C674x -> WebAssembly JIT bridge for ft891sim.wasm.
 *
 * Linked with -Wl,--export-table so client-side site/web/c674x_wasm_jit.js can
 * compile discovered C674x L2 execute packets and SPLOOP kernels into a raw
 * WebAssembly module via WebAssembly.compile() and install its exported
 * `aot_run` directly into __indirect_function_table with zero JS boundary
 * crossings on the hot execution path.
 */
#include <stddef.h>
#include <stdint.h>

#include "ft891_dsp_board.h"

#if defined(__wasm__)
#  define WASM_EXPORT __attribute__((visibility("default")))
#else
#  define WASM_EXPORT
#endif

extern struct ft891_dsp_board *ft891_wasm_dsp_board(void);

#define DISC_MAX_PKTS    C674X_PKT_POOL_CAP
#define DISC_MAX_OPS     C674X_OP_POOL_CAP
#define DISC_MAX_COLD    C674X_COLD_POOL_CAP
#define DISC_MAX_SPLOOPS C674X_SPLOOP_CACHE_CAP
#define DISC_Q_CAP       8192u
#define DISC_HW_MASK_W   (C674X_L2_HW_COUNT / 64u)

/* Compact discovered packet record read by site/web/c674x_wasm_jit.js */
struct jit_pkt_rec {
    uint32_t pc;
    uint32_t next_pc;
    uint32_t op_start;
    uint32_t ctrl_cold_idx; /* 0xffffffff if none */
    uint8_t op_count;
    uint8_t span;
    uint8_t has_ctrl;
    uint8_t _pad;
};

struct jit_work_item {
    uint32_t pc;
    int8_t delay_rem;
};

/* Discovery tables in linear memory (.bss, zero binary bloat) */
static struct jit_pkt_rec g_disc_pkts[DISC_MAX_PKTS];
static struct c674x_op g_disc_ops[DISC_MAX_OPS];
static struct c674x_sploop_tpl g_disc_sploops[DISC_MAX_SPLOOPS];
static uint32_t g_disc_sploop_cold_base[DISC_MAX_SPLOOPS];
static uint32_t g_disc_pkt_count = 0u;
static uint32_t g_disc_op_count = 0u;
static uint32_t g_disc_cold_count = 0u;
static uint32_t g_disc_sploop_count = 0u;

/* Double-buffered runtime lookup tables so an active JIT module stays live
 * on g_active_bank while a cold-path recompile discovers/emits into g_stage_bank. */
static struct c674x_insn g_disc_cold[2][DISC_MAX_COLD];
static uint64_t g_pkt_hw_mask[2][DISC_HW_MASK_W];
static uint64_t g_code_hw_mask[2][DISC_HW_MASK_W];
static uint64_t g_code_page_mask[2][C674X_CODE_PG_WORDS];
static int32_t g_pc_to_chunk[2][C674X_L2_HW_COUNT];
static int32_t g_pc_to_sploop[2][C674X_L2_HW_COUNT];
static uint8_t g_is_target[C674X_L2_HW_COUNT];
static uint32_t g_active_bank = 0u;
static uint32_t g_stage_bank = 0u;
static uint8_t g_stage_armed = 0u;

/* Ephemeral static-BFS scratch */
static uint8_t g_vis[C674X_L2_HW_COUNT];
static uint8_t g_rec[C674X_L2_HW_COUNT];
static struct jit_work_item g_queue[DISC_Q_CAP];
static uint32_t g_q_head = 0u;
static uint32_t g_q_tail = 0u;

static uint32_t g_aot_code_gen = 0u;
static uint32_t g_max_code_off = 0u;

static void update_max_code_off(const struct c674x_cpu *cpu)
{
    uint32_t max_off = 0u;
    uint32_t w;
    for (w = 0u; w < C674X_CODE_PG_WORDS; ++w) {
        uint64_t bits = cpu->aot_code_page_mask[w];
        if (bits != 0ULL) {
            uint32_t b = 63u;
            for (;;) {
                if ((bits & (1ULL << b)) != 0ULL) {
                    uint32_t end_off = ((w * 64u + b) + 1u) * 512u;
                    if (end_off > max_off) max_off = end_off;
                    break;
                }
                if (b == 0u) break;
                b--;
            }
        }
    }
    g_max_code_off = max_off;
}

static int aot_stub_fn(struct c674x_cpu *cpu, uint64_t cycle_limit)
{
    (void)cpu;
    (void)cycle_limit;
    return -1;
}

static void aot_invalidate_fn(struct c674x_cpu *cpu)
{
    uint32_t i;
    g_aot_code_gen++;
    g_stage_armed = 0u;
    cpu->aot_run = NULL;
    cpu->aot_pkt_hw_mask = NULL;
    for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
        cpu->aot_code_page_mask[i] = 0ULL;
    }
    g_max_code_off = 0u;
}

static void aot_check_l2_write_fn(struct c674x_cpu *cpu, uint32_t off, uint32_t size)
{
    uint32_t cur = off & ~1u;
    uint32_t end = off + size;
    int hit_active = 0;
    int hit_stage = 0;
    if (end > cpu->bus.l2_size) end = cpu->bus.l2_size;
    while (cur < end) {
        uint32_t hw = cur >> 1;
        uint64_t bit = 1ULL << (hw & 63u);
        if (cpu->aot_run != NULL && (g_code_hw_mask[g_active_bank][hw >> 6] & bit) != 0ULL) {
            hit_active = 1;
        }
        if (g_stage_armed && (g_code_hw_mask[g_stage_bank][hw >> 6] & bit) != 0ULL) {
            hit_stage = 1;
        }
        if (hit_active && (!g_stage_armed || hit_stage)) {
            break;
        }
        cur += 2u;
    }
    if (hit_active) {
        aot_invalidate_fn(cpu);
    } else if (hit_stage) {
        uint32_t i;
        g_aot_code_gen++;
        g_stage_armed = 0u;
        for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
            cpu->aot_code_page_mask[i] =
                (cpu->aot_run != NULL) ? g_code_page_mask[g_active_bank][i] : 0ULL;
        }
        update_max_code_off(cpu);
    }
}

static void arm_aot_smc_watch(struct c674x_cpu *cpu)
{
    uint32_t i;
    g_stage_armed = 1u;
    if (cpu->aot_run != NULL) {
        /* Keep active JIT live while watching both active and staged code pages. */
        for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
            cpu->aot_code_page_mask[i] =
                g_code_page_mask[g_active_bank][i] | g_code_page_mask[g_stage_bank][i];
        }
    } else {
        for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
            cpu->aot_code_page_mask[i] = g_code_page_mask[g_stage_bank][i];
        }
        cpu->aot_pkt_hw_mask = NULL;
    }
    update_max_code_off(cpu);
    cpu->aot_invalidate = aot_invalidate_fn;
    cpu->aot_check_l2_write = aot_check_l2_write_fn;
}

static int pc_is_guarded(const struct c674x_cpu *cpu, uint32_t pc)
{
    uint8_t i;
    if (cpu->guard_pc_count == 0u || pc < cpu->guard_pc_min || pc > cpu->guard_pc_max) {
        return 0;
    }
    for (i = 0u; i < cpu->guard_pc_count; ++i) {
        if (cpu->guard_pcs[i] == pc) {
            return 1;
        }
    }
    return 0;
}

static uint32_t disc_read_u32(const struct c674x_cpu *cpu, uint32_t addr)
{
    uint32_t off = addr - cpu->bus.l2_base;
    const uint8_t *p;
    if (off > cpu->bus.l2_size - 4u) return 0u;
    p = cpu->bus.l2_ram + off;
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void disc_enqueue(const struct c674x_cpu *cpu, uint32_t pc, int8_t delay_rem)
{
    uint32_t off = pc - cpu->bus.l2_base;
    uint32_t hw;
    uint8_t want;
    if (off >= cpu->bus.l2_size || (off & 1u) != 0u) return;
    if (delay_rem < 0 && (pc & 3u) == 0u &&
        disc_read_u32(cpu, pc) == 0u && disc_read_u32(cpu, pc + 4u) == 0u) {
        return;
    }
    hw = off >> 1;
    want = (delay_rem < 0) ? 2u : 1u;
    if (g_vis[hw] >= want) return;
    if (g_q_tail >= DISC_Q_CAP) return;
    g_vis[hw] = want;
    g_queue[g_q_tail].pc = pc;
    g_queue[g_q_tail].delay_rem = delay_rem;
    g_q_tail++;
}

static void disc_seed_istp(const struct c674x_cpu *cpu, uint32_t istp)
{
    uint32_t base = istp & ~0x3ffu;
    uint32_t v;
    for (v = 0u; v < 16u; ++v) {
        disc_enqueue(cpu, base + v * 32u, -1);
    }
}

static void disc_mark_code_bytes(const struct c674x_cpu *cpu, uint32_t addr, uint32_t len)
{
    uint32_t off = addr - cpu->bus.l2_base;
    uint32_t end;
    if (off >= cpu->bus.l2_size) return;
    end = off + len;
    if (end > cpu->bus.l2_size) end = cpu->bus.l2_size;
    for (off &= ~1u; off < end; off += 2u) {
        uint32_t hw = off >> 1;
        uint32_t pg = off >> 9;
        g_code_hw_mask[g_stage_bank][hw >> 6] |= (1ULL << (hw & 63u));
        g_code_page_mask[g_stage_bank][pg >> 6] |= (1ULL << (pg & 63u));
    }
}

static uint32_t disc_add_cold(const struct c674x_insn *ci)
{
    uint32_t idx;
    if (g_disc_cold_count >= DISC_MAX_COLD) return 0xffffffffu;
    idx = g_disc_cold_count++;
    g_disc_cold[g_stage_bank][idx] = *ci;
    return idx;
}

static int disc_has_sploop(uint32_t body_pc, uint8_t ii)
{
    uint32_t i;
    for (i = 0u; i < g_disc_sploop_count; ++i) {
        if (g_disc_sploops[i].body_start_pc == body_pc && g_disc_sploops[i].ii == ii) return 1;
    }
    return 0;
}

static void sort_disc_pkts(void)
{
    uint32_t n = g_disc_pkt_count;
    uint32_t gap, i, j;
    for (gap = n >> 1; gap > 0u; gap >>= 1) {
        for (i = gap; i < n; ++i) {
            struct jit_pkt_rec tmp = g_disc_pkts[i];
            for (j = i; j >= gap && g_disc_pkts[j - gap].pc > tmp.pc; j -= gap) {
                g_disc_pkts[j] = g_disc_pkts[j - gap];
            }
            g_disc_pkts[j] = tmp;
        }
    }
}

static void disc_reset_tables(struct c674x_cpu *cpu)
{
    uint32_t i;
    g_stage_bank = (cpu != NULL && cpu->aot_run != NULL) ? (g_active_bank ^ 1u) : g_active_bank;
    g_stage_armed = 0u;
    g_disc_pkt_count = 0u;
    g_disc_op_count = 0u;
    g_disc_cold_count = 0u;
    g_disc_sploop_count = 0u;
    for (i = 0u; i < C674X_L2_HW_COUNT; ++i) {
        g_pc_to_chunk[g_stage_bank][i] = -1;
        g_pc_to_sploop[g_stage_bank][i] = -1;
    }
    for (i = 0u; i < DISC_HW_MASK_W; ++i) {
        g_pkt_hw_mask[g_stage_bank][i] = 0ULL;
        g_code_hw_mask[g_stage_bank][i] = 0ULL;
    }
    for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
        g_code_page_mask[g_stage_bank][i] = 0ULL;
    }
}

static void disc_record_sploop(struct c674x_cpu *cpu, const struct c674x_decoded_pkt *dpkt)
{
    struct c674x_sploop_tpl tpl;
    if (!c674x_decode_sploop_tpl(cpu, &dpkt->ctrl_insn, dpkt->next_pc, &tpl)) {
        return;
    }
    {
        uint32_t ca;
        for (ca = dpkt->next_pc; ca < tpl.post_body_pc; ca += 2u) {
            disc_mark_code_bytes(cpu, ca, 2u);
        }
    }
    if (tpl.steady_ready && g_disc_sploop_count < DISC_MAX_SPLOOPS
        && !disc_has_sploop(tpl.body_start_pc, tpl.ii)) {
        uint32_t sidx = g_disc_sploop_count++;
        uint8_t c;
        uint32_t soff = tpl.body_start_pc - cpu->bus.l2_base;
        g_disc_sploop_cold_base[sidx] = g_disc_cold_count;
        for (c = 0u; c < tpl.loop_cold_count; ++c) {
            (void)disc_add_cold(&tpl.loop_cold[c]);
        }
        g_disc_sploops[sidx] = tpl;
        if (soff < cpu->bus.l2_size && (soff & 1u) == 0u) {
            g_pc_to_sploop[g_stage_bank][soff >> 1] = (int32_t)sidx;
        }
    }
}

WASM_EXPORT uint32_t wasm_aot_discover_from_cache(void)
{
    struct ft891_dsp_board *b = ft891_wasm_dsp_board();
    struct c674x_cpu *cpu = &b->cpu;
    const struct c674x_pkt_cache *cache = cpu->cache;
    uint32_t hw;

    disc_reset_tables(cpu);
    if (cache == NULL) return 0u;

    for (hw = 0u; hw < C674X_L2_HW_COUNT; ++hw) {
        uint16_t slot = cache->pkt_idx[hw];
        uint32_t pc;
        struct c674x_decoded_pkt dpkt;
        uint32_t cold_base, ctrl_cold_idx, op_start;
        uint8_t k;
        if (slot == 0xffffu) continue;
        pc = cpu->bus.l2_base + (hw << 1);
        /* Leave guarded DVS writer PCs uncompiled so interpreter always fires on_guard_pc */
        if (pc_is_guarded(cpu, pc)) continue;
        if (!c674x_decode_packet_ops(cpu, pc, &dpkt)) continue;
        if (g_disc_pkt_count >= DISC_MAX_PKTS
            || g_disc_op_count + dpkt.op_count > DISC_MAX_OPS) {
            break;
        }

        cold_base = g_disc_cold_count;
        ctrl_cold_idx = 0xffffffffu;
        op_start = g_disc_op_count;
        for (k = 0u; k < dpkt.cold_count; ++k) {
            if (disc_add_cold(&dpkt.cold_insns[k]) == 0xffffffffu) break;
        }
        if (dpkt.has_ctrl != 0u) {
            ctrl_cold_idx = disc_add_cold(&dpkt.ctrl_insn);
        }
        for (k = 0u; k < dpkt.op_count; ++k) {
            struct c674x_op op = dpkt.ops[k];
            if (op.op == C674X_OP_COLD32 || op.op == C674X_OP_COLD16) {
                op.imm = cold_base + op.imm;
            }
            g_disc_ops[g_disc_op_count++] = op;
        }
        {
            struct jit_pkt_rec *r = &g_disc_pkts[g_disc_pkt_count++];
            r->pc = dpkt.pc;
            r->next_pc = dpkt.next_pc;
            r->op_start = op_start;
            r->ctrl_cold_idx = ctrl_cold_idx;
            r->op_count = dpkt.op_count;
            r->span = dpkt.span;
            r->has_ctrl = dpkt.has_ctrl;
            r->_pad = 0u;
        }
        g_pkt_hw_mask[g_stage_bank][hw >> 6] |= (1ULL << (hw & 63u));
        for (k = 0u; k < dpkt.raw_count; ++k) {
            disc_mark_code_bytes(cpu, dpkt.insn_addrs[k], 4u);
        }
        if ((dpkt.has_ctrl & 2u) != 0u) {
            disc_record_sploop(cpu, &dpkt);
        }
    }
    if (g_disc_pkt_count > 0u) {
        arm_aot_smc_watch(cpu);
    }
    return g_disc_pkt_count;
}

WASM_EXPORT uint32_t wasm_aot_discover(uint32_t entry_pc)
{
    struct ft891_dsp_board *b = ft891_wasm_dsp_board();
    struct c674x_cpu *cpu = &b->cpu;
    uint32_t i;

    disc_reset_tables(cpu);
    g_q_head = 0u;
    g_q_tail = 0u;
    for (i = 0u; i < C674X_L2_HW_COUNT; ++i) {
        g_vis[i] = 0u;
        g_rec[i] = 0u;
    }

    disc_enqueue(cpu, entry_pc, -1);
    disc_seed_istp(cpu, cpu->ctrl[C674X_CTRL_ISTP]);

    while (g_q_head < g_q_tail) {
        struct jit_work_item item = g_queue[g_q_head++];
        uint32_t pc = item.pc;
        int8_t delay_rem = item.delay_rem;
        uint32_t cval[64];
        uint8_t cvalid[64];
        unsigned steps = 0u;
        unsigned zero_run = 0u;

        for (i = 0u; i < 64u; ++i) {
            cval[i] = 0u;
            cvalid[i] = 0u;
        }

        while (steps < 2048u) {
            uint32_t off = pc - cpu->bus.l2_base;
            uint32_t hw;
            struct c674x_decoded_pkt dpkt;
            int uncond_term = 0;
            uint8_t k;

            if (off >= cpu->bus.l2_size || (off & 1u) != 0u) break;
            if (pc_is_guarded(cpu, pc)) break;
            hw = off >> 1;

            if ((pc & 3u) == 0u && disc_read_u32(cpu, pc) == 0u) {
                if (++zero_run >= 8u) break;
            } else {
                zero_run = 0u;
            }

            if (steps > 0u) {
                uint8_t want = (delay_rem < 0) ? 2u : 1u;
                if (g_vis[hw] >= want) break;
                g_vis[hw] = want;
            }
            steps++;

            if (!c674x_decode_packet_ops(cpu, pc, &dpkt)) break;

            if (!g_rec[hw]) {
                uint32_t cold_base = g_disc_cold_count;
                uint32_t ctrl_cold_idx = 0xffffffffu;
                uint32_t op_start = g_disc_op_count;
                if (g_disc_pkt_count >= DISC_MAX_PKTS
                    || g_disc_op_count + dpkt.op_count > DISC_MAX_OPS) {
                    break;
                }
                for (k = 0u; k < dpkt.cold_count; ++k) {
                    if (disc_add_cold(&dpkt.cold_insns[k]) == 0xffffffffu) break;
                }
                if (dpkt.has_ctrl != 0u) {
                    ctrl_cold_idx = disc_add_cold(&dpkt.ctrl_insn);
                }
                for (k = 0u; k < dpkt.op_count; ++k) {
                    struct c674x_op op = dpkt.ops[k];
                    if (op.op == C674X_OP_COLD32 || op.op == C674X_OP_COLD16) {
                        op.imm = cold_base + op.imm;
                    }
                    g_disc_ops[g_disc_op_count++] = op;
                }
                {
                    struct jit_pkt_rec *r = &g_disc_pkts[g_disc_pkt_count++];
                    r->pc = dpkt.pc;
                    r->next_pc = dpkt.next_pc;
                    r->op_start = op_start;
                    r->ctrl_cold_idx = ctrl_cold_idx;
                    r->op_count = dpkt.op_count;
                    r->span = dpkt.span;
                    r->has_ctrl = dpkt.has_ctrl;
                    r->_pad = 0u;
                }
                g_rec[hw] = 1u;
                g_pkt_hw_mask[g_stage_bank][hw >> 6] |= (1ULL << (hw & 63u));
                for (k = 0u; k < dpkt.raw_count; ++k) {
                    disc_mark_code_bytes(cpu, dpkt.insn_addrs[k], 4u);
                }
            }

            for (k = 0u; k < dpkt.op_count; ++k) {
                const struct c674x_op *op = &dpkt.ops[k];
                if (op->op == C674X_OP_MVK) {
                    if (op->pred_reg == 0xffu) {
                        cval[op->dst] = op->imm;
                        cvalid[op->dst] = 1u;
                    } else {
                        cvalid[op->dst] = 0u;
                    }
                    if (op->imm >= cpu->bus.l2_base
                        && op->imm < cpu->bus.l2_base + cpu->bus.l2_size
                        && (op->imm & 1u) == 0u) {
                        disc_enqueue(cpu, op->imm, -1);
                    }
                } else if (op->op == C674X_OP_MVKH && op->pred_reg == 0xffu) {
                    if (cvalid[op->dst]) {
                        cval[op->dst] = (cval[op->dst] & 0xffffu) | op->imm;
                        if (op->dst == C674X_REG_B(3u)
                            && cval[op->dst] >= cpu->bus.l2_base
                            && cval[op->dst] < cpu->bus.l2_base + cpu->bus.l2_size
                            && (cval[op->dst] & 1u) == 0u) {
                            disc_enqueue(cpu, cval[op->dst], -1);
                        }
                    }
                } else if (op->op == C674X_OP_MV && op->pred_reg == 0xffu) {
                    if (cvalid[op->src2]) {
                        cval[op->dst] = cval[op->src2];
                        cvalid[op->dst] = 1u;
                    } else {
                        cvalid[op->dst] = 0u;
                    }
                } else if (op->op == C674X_OP_B_IMM) {
                    disc_enqueue(cpu, op->imm, -1);
                    if (op->pred_reg == 0xffu) uncond_term = 1;
                } else if (op->op == C674X_OP_CALLP) {
                    disc_enqueue(cpu, op->imm, -1);
                    disc_enqueue(cpu, dpkt.next_pc, -1);
                    cvalid[op->dst] = 0u;
                } else if (op->op == C674X_OP_B_REG) {
                    if (op->src2 != C674X_REG_B(3u) && cvalid[op->src2]
                        && cval[op->src2] >= cpu->bus.l2_base
                        && cval[op->src2] < cpu->bus.l2_base + cpu->bus.l2_size) {
                        disc_enqueue(cpu, cval[op->src2], -1);
                    }
                    if (op->pred_reg == 0xffu) uncond_term = 1;
                } else if (op->op == C674X_OP_COLD32) {
                    const struct c674x_insn *ci = &dpkt.cold_insns[op->imm];
                    uint32_t w = ci->raw;
                    if ((w & 0x00000ffeu) == 0x000003a2u) {
                        uint32_t crf = (w >> 23) & 31u;
                        uint32_t crhi = (w >> 13) & 31u;
                        uint32_t xbit = (w >> 12) & 1u;
                        uint8_t s2x = (uint8_t)((xbit ? 0u : 32u) + ((w >> 18) & 31u));
                        if (crf == 5u && (crhi & 16u) == 0u && cvalid[s2x]) {
                            disc_seed_istp(cpu, cval[s2x]);
                        }
                    }
                    if ((w & 0x00001ffcu) == 0x00001020u || (w & 0x00001ffcu) == 0x00000020u) {
                        uint32_t raw10 = (w >> 13) & 0x3ffu;
                        int32_t disp = (int32_t)(raw10 << 22) >> 22;
                        disc_enqueue(cpu, (ci->addr & ~31u) + ((uint32_t)disp << 2), -1);
                    }
                    if (((w & 0x0fffffffu) == 0x001800e2u || (w & 0x0fffffffu) == 0x001800e3u
                         || (w & 0x0fffffffu) == 0x001c00e2u || (w & 0x0fffffffu) == 0x001c00e3u)
                        && ci->pred_reg < 0) {
                        uncond_term = 1;
                    }
                    if (op->dst < 64u) cvalid[op->dst] = 0u;
                } else if (op->op == C674X_OP_COLD16) {
                    const struct c674x_insn *ci = &dpkt.cold_insns[op->imm];
                    uint16_t hw16 = (uint16_t)ci->raw;
                    uint32_t low2 = (hw16 >> 1) & 3u;
                    uint32_t j3 = (hw16 >> 3) & 1u;
                    uint32_t j4 = (hw16 >> 4) & 1u;
                    uint32_t j5 = (hw16 >> 5) & 1u;
                    uint32_t br = ci->hdr_br_sat & 1u;
                    if (low2 == 1u && j3 == 1u && br != 0u) {
                        uint32_t pce1 = ci->addr & ~31u;
                        if (j5 == 0u && j4 == 1u) {
                            int32_t disp = (int32_t)(((uint32_t)(hw16 >> 6) & 0x3ffu) << 22) >> 22;
                            disc_enqueue(cpu, pce1 + ((uint32_t)disp << 2), -1);
                            disc_enqueue(cpu, ci->packet_next, -1);
                        } else if ((hw16 & 0xc000u) == 0xc000u) {
                            uint32_t disp = (hw16 >> 6) & 0xffu;
                            disc_enqueue(cpu, pce1 + (disp << 1), -1);
                            if (j5 == 0u) uncond_term = 1;
                        } else {
                            int32_t disp = (int32_t)(((uint32_t)(hw16 >> 6) & 0x7fu) << 25) >> 25;
                            disc_enqueue(cpu, pce1 + ((uint32_t)disp << 1), -1);
                            if (j5 == 0u) uncond_term = 1;
                        }
                    } else if ((hw16 & 0x187eu) == 0x006eu) {
                        uncond_term = 1;
                    }
                    if (op->dst < 64u) cvalid[op->dst] = 0u;
                } else if (op->dst < 64u
                           && !(op->op >= C674X_OP_STW_IMM && op->op <= C674X_OP_STDW_IMM)) {
                    cvalid[op->dst] = 0u;
                }
            }

            if ((dpkt.has_ctrl & 2u) != 0u) {
                struct c674x_sploop_tpl tpl;
                if (c674x_decode_sploop_tpl(cpu, &dpkt.ctrl_insn, dpkt.next_pc, &tpl)) {
                    disc_record_sploop(cpu, &dpkt);
                    pc = tpl.post_body_pc;
                    delay_rem = -1;
                    continue;
                }
            }

            if (delay_rem >= 0) {
                int32_t rem = (int32_t)delay_rem - (int32_t)dpkt.span;
                if (rem <= 0) break;
                delay_rem = (int8_t)rem;
                pc = dpkt.next_pc;
            } else if (uncond_term) {
                int32_t rem = 6 - (int32_t)dpkt.span;
                if (rem <= 0) break;
                delay_rem = (int8_t)rem;
                pc = dpkt.next_pc;
            } else {
                pc = dpkt.next_pc;
            }
        }
    }

    sort_disc_pkts();
    if (g_disc_pkt_count > 0u) {
        arm_aot_smc_watch(cpu);
    }
    return g_disc_pkt_count;
}

static void mark_target_pc(uint32_t pc)
{
    uint32_t off = pc - FT891_DSP_L2_BASE;
    if (off < FT891_DSP_L2_SIZE && (off & 1u) == 0u) {
        g_is_target[off >> 1] = 1u;
    }
}

WASM_EXPORT void wasm_compute_targets(uint32_t entry_pc)
{
    struct ft891_dsp_board *b = ft891_wasm_dsp_board();
    uint32_t i, v;

    for (i = 0u; i < C674X_L2_HW_COUNT; ++i) g_is_target[i] = 0u;
    mark_target_pc(entry_pc);
    {
        uint32_t istp = b->cpu.ctrl[C674X_CTRL_ISTP] & ~0x3ffu;
        for (v = 0u; v < 16u; ++v) mark_target_pc(istp + v * 32u);
    }
    for (v = 0u; v < 16u; ++v) {
        mark_target_pc(0x11816c00u + v * 32u);
        mark_target_pc(0x11816e00u + v * 32u);
    }
    for (i = 0u; i < g_disc_sploop_count; ++i) {
        mark_target_pc(g_disc_sploops[i].post_body_pc);
    }
    for (i = 0u; i < g_disc_pkt_count; ++i) {
        const struct jit_pkt_rec *r = &g_disc_pkts[i];
        uint8_t k;
        if (r->has_ctrl != 0u) mark_target_pc(r->next_pc);
        for (k = 0u; k < r->op_count; ++k) {
            const struct c674x_op *op = &g_disc_ops[r->op_start + k];
            if (op->op == C674X_OP_B_IMM) {
                mark_target_pc(op->imm);
            } else if (op->op == C674X_OP_CALLP) {
                mark_target_pc(op->imm);
                mark_target_pc(r->next_pc);
            } else if (op->op == C674X_OP_MVK) {
                if (op->imm >= FT891_DSP_L2_BASE && op->imm < FT891_DSP_L2_END
                    && (op->imm & 1u) == 0u) {
                    mark_target_pc(op->imm);
                }
            } else if (op->op == C674X_OP_COLD32) {
                const struct c674x_insn *ci = &g_disc_cold[g_stage_bank][op->imm];
                uint32_t w = ci->raw;
                if ((w & 0x00001ffcu) == 0x00001020u || (w & 0x00001ffcu) == 0x00000020u) {
                    uint32_t raw10 = (w >> 13) & 0x3ffu;
                    int32_t disp = (int32_t)(raw10 << 22) >> 22;
                    mark_target_pc((ci->addr & ~31u) + ((uint32_t)disp << 2));
                }
                mark_target_pc(r->next_pc);
            } else if (op->op == C674X_OP_COLD16) {
                const struct c674x_insn *ci = &g_disc_cold[g_stage_bank][op->imm];
                uint16_t hw16 = (uint16_t)ci->raw;
                uint32_t low2 = (hw16 >> 1) & 3u;
                uint32_t j3 = (hw16 >> 3) & 1u;
                uint32_t j4 = (hw16 >> 4) & 1u;
                uint32_t j5 = (hw16 >> 5) & 1u;
                uint32_t br = ci->hdr_br_sat & 1u;
                if (low2 == 1u && j3 == 1u && br != 0u) {
                    uint32_t pce1 = ci->addr & ~31u;
                    if (j5 == 0u && j4 == 1u) {
                        int32_t disp = (int32_t)(((uint32_t)(hw16 >> 6) & 0x3ffu) << 22) >> 22;
                        mark_target_pc(pce1 + ((uint32_t)disp << 2));
                        mark_target_pc(ci->packet_next);
                    } else if ((hw16 & 0xc000u) == 0xc000u) {
                        uint32_t disp = (hw16 >> 6) & 0xffu;
                        mark_target_pc(pce1 + (disp << 1));
                    } else {
                        int32_t disp = (int32_t)(((uint32_t)(hw16 >> 6) & 0x7fu) << 25) >> 25;
                        mark_target_pc(pce1 + ((uint32_t)disp << 1));
                    }
                }
                mark_target_pc(r->next_pc);
            }
        }
    }
    {
        uint32_t cval[64];
        uint8_t cvalid[64];
        for (v = 0u; v < 64u; ++v) {
            cval[v] = 0u;
            cvalid[v] = 0u;
        }
        for (i = 0u; i < g_disc_pkt_count; ++i) {
            const struct jit_pkt_rec *r = &g_disc_pkts[i];
            uint8_t k;
            if (i > 0u && g_disc_pkts[i - 1u].next_pc != r->pc) {
                for (v = 0u; v < 64u; ++v) cvalid[v] = 0u;
            }
            for (k = 0u; k < r->op_count; ++k) {
                const struct c674x_op *op = &g_disc_ops[r->op_start + k];
                if (op->op == C674X_OP_MVK && op->pred_reg == 0xffu) {
                    cval[op->dst] = op->imm;
                    cvalid[op->dst] = 1u;
                } else if (op->op == C674X_OP_MVKH && op->pred_reg == 0xffu && cvalid[op->dst]) {
                    cval[op->dst] = (cval[op->dst] & 0xffffu) | op->imm;
                    if (cval[op->dst] >= FT891_DSP_L2_BASE && cval[op->dst] < FT891_DSP_L2_END
                        && (cval[op->dst] & 1u) == 0u) {
                        mark_target_pc(cval[op->dst]);
                    }
                }
            }
        }
    }
}

WASM_EXPORT struct c674x_cpu *wasm_cpu_ptr(void)
{
    return &ft891_wasm_dsp_board()->cpu;
}

WASM_EXPORT uint32_t wasm_disc_pkt_count(void) { return g_disc_pkt_count; }
WASM_EXPORT uint32_t wasm_disc_op_count(void) { return g_disc_op_count; }
WASM_EXPORT uint32_t wasm_disc_cold_count(void) { return g_disc_cold_count; }
WASM_EXPORT uint32_t wasm_disc_sploop_count(void) { return g_disc_sploop_count; }

WASM_EXPORT const void *wasm_disc_pkts_ptr(void) { return g_disc_pkts; }
WASM_EXPORT const void *wasm_disc_ops_ptr(void) { return g_disc_ops; }
WASM_EXPORT const void *wasm_disc_cold_ptr(void) { return g_disc_cold[g_stage_bank]; }
WASM_EXPORT const void *wasm_disc_sploops_ptr(void) { return g_disc_sploops; }
WASM_EXPORT const void *wasm_disc_sploop_cold_base_ptr(void) { return g_disc_sploop_cold_base; }
WASM_EXPORT const void *wasm_pc_to_chunk_ptr(void) { return g_pc_to_chunk[g_stage_bank]; }
WASM_EXPORT const void *wasm_pc_to_sploop_ptr(void) { return g_pc_to_sploop[g_stage_bank]; }
WASM_EXPORT const void *wasm_code_page_mask_ptr(void) { return g_code_page_mask[g_stage_bank]; }
WASM_EXPORT const void *wasm_code_page_mask_watch_ptr(void) { return ft891_wasm_dsp_board()->cpu.aot_code_page_mask; }
WASM_EXPORT const uint32_t *wasm_max_code_off_ptr(void) { return &g_max_code_off; }
WASM_EXPORT const uint8_t *wasm_is_target_ptr(void) { return g_is_target; }

WASM_EXPORT uint32_t wasm_get_aot_slot(void)
{
    return (uint32_t)(uintptr_t)&aot_stub_fn;
}

WASM_EXPORT uint32_t wasm_get_aot_active(void)
{
    return ft891_wasm_dsp_board()->cpu.aot_run != NULL ? 1u : 0u;
}

WASM_EXPORT uint32_t wasm_get_aot_code_gen(void)
{
    return g_aot_code_gen;
}

WASM_EXPORT void wasm_cancel_staged_aot(void)
{
    struct c674x_cpu *cpu = &ft891_wasm_dsp_board()->cpu;
    uint32_t i;
    g_stage_armed = 0u;
    if (cpu->aot_run != NULL) {
        for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
            cpu->aot_code_page_mask[i] = g_code_page_mask[g_active_bank][i];
        }
        update_max_code_off(cpu);
    } else {
        for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
            cpu->aot_code_page_mask[i] = 0ULL;
        }
        g_max_code_off = 0u;
        cpu->aot_invalidate = NULL;
        cpu->aot_check_l2_write = NULL;
    }
}

WASM_EXPORT void wasm_enable_aot(int32_t enable)
{
    struct c674x_cpu *cpu = &ft891_wasm_dsp_board()->cpu;
    uint32_t i;
    if (enable) {
        g_active_bank = g_stage_bank;
        g_stage_armed = 0u;
        for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
            cpu->aot_code_page_mask[i] = g_code_page_mask[g_active_bank][i];
        }
        update_max_code_off(cpu);
        cpu->aot_pkt_hw_mask = g_pkt_hw_mask[g_active_bank];
        cpu->aot_run = aot_stub_fn;
        cpu->aot_invalidate = aot_invalidate_fn;
        cpu->aot_check_l2_write = aot_check_l2_write_fn;
    } else {
        g_stage_armed = 0u;
        for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
            cpu->aot_code_page_mask[i] = 0ULL;
        }
        g_max_code_off = 0u;
        cpu->aot_run = NULL;
        cpu->aot_pkt_hw_mask = NULL;
        cpu->aot_invalidate = NULL;
        cpu->aot_check_l2_write = NULL;
    }
}

/* ---- 18 Thin Direct WASM-to-WASM Runtime Helpers ---- */

WASM_EXPORT void rt_exec_cold32(struct c674x_cpu *cpu, uint32_t cold_idx)
{
    c674x_rt_exec_cold32(cpu, &g_disc_cold[g_active_bank][cold_idx]);
}

WASM_EXPORT void rt_exec_cold16(struct c674x_cpu *cpu, uint32_t cold_idx)
{
    c674x_rt_exec_cold16(cpu, &g_disc_cold[g_active_bank][cold_idx]);
}

WASM_EXPORT int32_t rt_handle_ctrl(struct c674x_cpu *cpu,
                                   uint32_t has_ctrl,
                                   uint32_t ctrl_cold_idx,
                                   uint32_t next_pc,
                                   uint32_t span)
{
    return (int32_t)c674x_rt_handle_ctrl(cpu, (uint8_t)has_ctrl,
                                         &g_disc_cold[g_active_bank][ctrl_cold_idx], next_pc, (uint8_t)span);
}

WASM_EXPORT void rt_accept_irq(struct c674x_cpu *cpu, uint32_t irq_num)
{
    c674x_rt_accept_irq(cpu, irq_num);
}

WASM_EXPORT uint32_t rt_mmio_read32(struct c674x_cpu *cpu, uint32_t addr)
{
    return (uint32_t)cpu->bus.mmio_read(cpu->bus.ctx, addr, 4u);
}

WASM_EXPORT uint32_t rt_mmio_read16(struct c674x_cpu *cpu, uint32_t addr)
{
    return (uint32_t)cpu->bus.mmio_read(cpu->bus.ctx, addr, 2u);
}

WASM_EXPORT uint32_t rt_mmio_read8(struct c674x_cpu *cpu, uint32_t addr)
{
    return (uint32_t)cpu->bus.mmio_read(cpu->bus.ctx, addr, 1u);
}

WASM_EXPORT uint64_t rt_mmio_read64(struct c674x_cpu *cpu, uint32_t addr)
{
    return cpu->bus.mmio_read(cpu->bus.ctx, addr, 8u);
}

WASM_EXPORT void rt_mmio_write32(struct c674x_cpu *cpu, uint32_t addr, uint32_t val)
{
    cpu->bus.mmio_write(cpu->bus.ctx, addr, 4u, (uint64_t)val);
}

WASM_EXPORT void rt_mmio_write16(struct c674x_cpu *cpu, uint32_t addr, uint32_t val)
{
    cpu->bus.mmio_write(cpu->bus.ctx, addr, 2u, (uint64_t)val);
}

WASM_EXPORT void rt_mmio_write8(struct c674x_cpu *cpu, uint32_t addr, uint32_t val)
{
    cpu->bus.mmio_write(cpu->bus.ctx, addr, 1u, (uint64_t)val);
}

WASM_EXPORT void rt_mmio_write64(struct c674x_cpu *cpu, uint32_t addr, uint64_t val)
{
    cpu->bus.mmio_write(cpu->bus.ctx, addr, 8u, val);
}

WASM_EXPORT void rt_on_l2_write(struct c674x_cpu *cpu, uint32_t addr, uint32_t size, uint64_t val)
{
    if (cpu->bus.on_l2_write != NULL) {
        cpu->bus.on_l2_write(cpu->bus.ctx, addr, size, val);
    }
}

WASM_EXPORT void rt_fp_slow_sp(struct c674x_cpu *cpu, uint32_t op_kind,
                               uint32_t a, uint32_t b, uint32_t dst, uint32_t aux)
{
    c674x_rt_fp_slow_sp(cpu, (uint8_t)op_kind, a, b, (uint8_t)dst, (uint8_t)aux);
}

WASM_EXPORT void rt_fp_slow_dpsp(struct c674x_cpu *cpu, uint64_t raw, uint32_t dst, uint32_t aux)
{
    c674x_rt_fp_slow_dpsp(cpu, raw, (uint8_t)dst, (uint8_t)aux);
}

WASM_EXPORT void rt_commit_wb_slow(struct c674x_cpu *cpu)
{
    c674x_commit_writebacks(cpu);
}

WASM_EXPORT void rt_check_l2_write(struct c674x_cpu *cpu, uint32_t off, uint32_t size)
{
    c674x_rt_check_l2_write(cpu, off, size);
}

WASM_EXPORT void rt_set_fault(struct c674x_cpu *cpu, uint32_t st, uint32_t addr)
{
    c674x_set_fault(cpu, (enum c674x_status)st, addr);
}

/* ---- Exact Struct Offset / Capacity Export for JS Bytecode Emitter ---- */

WASM_EXPORT uint32_t wasm_offset(uint32_t id)
{
    switch (id) {
    case 0u:  return (uint32_t)offsetof(struct c674x_cpu, gpr);
    case 1u:  return (uint32_t)offsetof(struct c674x_cpu, ctrl);
    case 2u:  return (uint32_t)offsetof(struct c674x_cpu, pipe_ilc);
    case 3u:  return (uint32_t)offsetof(struct c674x_cpu, pc);
    case 4u:  return (uint32_t)offsetof(struct c674x_cpu, cycle);
    case 5u:  return (uint32_t)offsetof(struct c674x_cpu, active_cycles);
    case 6u:  return (uint32_t)offsetof(struct c674x_cpu, packets_executed);
    case 7u:  return (uint32_t)offsetof(struct c674x_cpu, nop_remaining);
    case 8u:  return (uint32_t)offsetof(struct c674x_cpu, status);
    case 9u:  return (uint32_t)offsetof(struct c674x_cpu, watch_pc);
    case 10u: return (uint32_t)offsetof(struct c674x_cpu, watch_pc_cycle);
    case 11u: return (uint32_t)offsetof(struct c674x_cpu, watch_pc_hit);
    case 12u: return (uint32_t)offsetof(struct c674x_cpu, stop_on_breakpoint);
    case 13u: return (uint32_t)offsetof(struct c674x_cpu, breakpoint_pc);
    case 14u: return (uint32_t)offsetof(struct c674x_cpu, run_limit);
    case 15u: return (uint32_t)offsetof(struct c674x_cpu, wb);
    case 16u: return (uint32_t)sizeof(struct c674x_wb_slot);
    case 17u: return (uint32_t)offsetof(struct c674x_wb_slot, reg);
    case 18u: return (uint32_t)offsetof(struct c674x_wb_slot, val);
    case 19u: return (uint32_t)offsetof(struct c674x_wb_slot, mask);
    case 20u: return (uint32_t)offsetof(struct c674x_wb_slot, count);
    case 21u: return (uint32_t)offsetof(struct c674x_wb_slot, has_slow);
    case 22u: return (uint32_t)offsetof(struct c674x_cpu, wb_mask);
    case 23u: return (uint32_t)offsetof(struct c674x_cpu, wb_slow_mask);
    case 24u: return (uint32_t)offsetof(struct c674x_cpu, total_pending_wb);
    case 25u: return (uint32_t)offsetof(struct c674x_cpu, deferred_count);
    case 26u: return (uint32_t)offsetof(struct c674x_cpu, br_cycle);
    case 27u: return (uint32_t)offsetof(struct c674x_cpu, br_target);
    case 28u: return (uint32_t)offsetof(struct c674x_cpu, br_count);
    case 29u: return (uint32_t)offsetof(struct c674x_cpu, loop.active);
    case 30u: return (uint32_t)offsetof(struct c674x_cpu, loop.kind);
    case 31u: return (uint32_t)offsetof(struct c674x_cpu, loop.ii);
    case 32u: return (uint32_t)offsetof(struct c674x_cpu, loop.initially_zero);
    case 33u: return (uint32_t)offsetof(struct c674x_cpu, loop.post_body_started);
    case 34u: return (uint32_t)offsetof(struct c674x_cpu, loop.dynlen);
    case 35u: return (uint32_t)offsetof(struct c674x_cpu, loop.steady_ready);
    case 36u: return (uint32_t)offsetof(struct c674x_cpu, loop.ph);
    case 37u: return (uint32_t)offsetof(struct c674x_cpu, loop.t);
    case 38u: return (uint32_t)offsetof(struct c674x_cpu, loop.ilc);
    case 39u: return (uint32_t)offsetof(struct c674x_cpu, loop.final_iteration);
    case 40u: return (uint32_t)offsetof(struct c674x_cpu, loop.tpl);
    case 41u: return (uint32_t)offsetof(struct c674x_sploop_tpl, body_start_pc);
    case 42u: return (uint32_t)offsetof(struct c674x_sploop_tpl, ii);
    case 43u: return (uint32_t)offsetof(struct c674x_sploop_tpl, dynlen);
    case 44u: return (uint32_t)offsetof(struct c674x_sploop_tpl, steady_count);
    case 45u: return (uint32_t)offsetof(struct c674x_sploop_tpl, steady_ops);
    case 46u: return (uint32_t)sizeof(struct c674x_sploop_tpl);
    case 47u: return (uint32_t)sizeof(struct jit_pkt_rec);
    case 48u: return (uint32_t)sizeof(struct c674x_op);
    case 49u: return (uint32_t)offsetof(struct c674x_cpu, bus.watch_write_lo);
    case 50u: return (uint32_t)offsetof(struct c674x_cpu, bus.watch_write_hi);
    case 51u: return (uint32_t)offsetof(struct c674x_cpu, bus.on_l2_write);
    case 52u: return (uint32_t)offsetof(struct c674x_cpu, aot_run);
    case 53u: return (uint32_t)offsetof(struct c674x_sploop_tpl, cycles);
    case 54u: return (uint32_t)sizeof(struct c674x_loop_cycle);
    case 55u: return (uint32_t)offsetof(struct c674x_loop_cycle, ops);
    case 56u: return (uint32_t)offsetof(struct c674x_loop_cycle, compiled);
    case 57u: return (uint32_t)offsetof(struct c674x_loop_cycle, count);
    case 58u: return (uint32_t)offsetof(struct c674x_loop_cycle, mask);
    case 59u: return (uint32_t)sizeof(struct c674x_insn);
    case 60u: return (uint32_t)offsetof(struct c674x_insn, unit_bit);
    case 61u: return (uint32_t)offsetof(struct c674x_insn, flags);
    case 62u: return (uint32_t)offsetof(struct c674x_cpu, loop.post_body_pc);
    case 63u: return (uint32_t)offsetof(struct c674x_cpu, loop.drain_end);
    case 64u: return (uint32_t)offsetof(struct c674x_cpu, loop.first_post_body_cycle);
    case 65u: return (uint32_t)offsetof(struct c674x_cpu, loop.fetch_delay);
    case 66u: return (uint32_t)offsetof(struct c674x_cpu, loop.post_body_nop_remaining);
    case 67u: return (uint32_t)offsetof(struct c674x_sploop_tpl, post_body_pc);
    case 68u: return (uint32_t)offsetof(struct c674x_sploop_tpl, fetch_delay);
    case 69u: return (uint32_t)C674X_LOOP_STEADY_CAP;
    case 70u: return (uint32_t)offsetof(struct c674x_cpu, bus.watch_write2_lo);
    case 71u: return (uint32_t)offsetof(struct c674x_cpu, bus.watch_write2_hi);
    default:  return 0u;
    }
}
