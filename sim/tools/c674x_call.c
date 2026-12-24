/* Freestanding-core C99 isolated routine runner for TMS320C674x L2 images.
 *
 * Loads a 256 KiB L2 RAM image (synthetic in offline tests or user-supplied
 * decoded DSP 02-05 binary) and processes newline-delimited commands on stdin,
 * emitting one JSON object per query command on stdout.
 *
 * Build:
 *   cc -std=c99 -Wall -Wextra -Werror -pedantic -O2 -Isim/core \
 *       sim/core/c674x.c sim/tools/c674x_call.c -o c674x_call
 */
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "c674x.h"

#define L2_BASE 0x11800000u
#define L2_SIZE 0x00040000u
#define DEFAULT_RET_SENTINEL 0x1183ff80u
#define DEFAULT_DP           0x11835d28u
#define DEFAULT_SP           0x11835d20u

static uint8_t g_stock_l2[L2_SIZE];
static uint8_t g_base_l2[L2_SIZE];
static uint8_t g_work_l2[L2_SIZE];
static uint8_t g_cinit_mask[L2_SIZE];

static uint64_t mmio_read_zero(void *ctx, uint32_t addr, unsigned size)
{
    (void)ctx;
    (void)addr;
    (void)size;
    return 0u;
}

static void mmio_write_noop(void *ctx, uint32_t addr, unsigned size, uint64_t val)
{
    (void)ctx;
    (void)addr;
    (void)size;
    (void)val;
}

static uint32_t rd_le32(const uint8_t *buf, uint32_t off)
{
    return (uint32_t)buf[off]
         | ((uint32_t)buf[off + 1u] << 8)
         | ((uint32_t)buf[off + 2u] << 16)
         | ((uint32_t)buf[off + 3u] << 24);
}

static void wr_le32(uint8_t *buf, uint32_t off, uint32_t val)
{
    buf[off]      = (uint8_t)(val & 0xffu);
    buf[off + 1u] = (uint8_t)((val >> 8) & 0xffu);
    buf[off + 2u] = (uint8_t)((val >> 16) & 0xffu);
    buf[off + 3u] = (uint8_t)((val >> 24) & 0xffu);
}

static int parse_u32(const char *s, uint32_t *out)
{
    char *end = NULL;
    unsigned long long v;
    if (s == NULL || s[0] == '\0') return 0;
    v = strtoull(s, &end, 0);
    if (end == s || *end != '\0' || v > 0xffffffffULL) return 0;
    *out = (uint32_t)v;
    return 1;
}

static int parse_u64(const char *s, uint64_t *out)
{
    char *end = NULL;
    unsigned long long v;
    if (s == NULL || s[0] == '\0') return 0;
    v = strtoull(s, &end, 0);
    if (end == s || *end != '\0') return 0;
    *out = (uint64_t)v;
    return 1;
}

static int parse_gpr_slot(const char *name, uint8_t *slot_out)
{
    unsigned bank_off;
    unsigned long idx;
    char *end = NULL;
    if (name == NULL || (name[0] != 'A' && name[0] != 'B' && name[0] != 'a' && name[0] != 'b')) {
        return 0;
    }
    bank_off = (name[0] == 'B' || name[0] == 'b') ? 32u : 0u;
    if (name[1] == '\0') return 0;
    idx = strtoul(name + 1, &end, 10);
    if (end == name + 1 || *end != '\0' || idx >= 32ul) return 0;
    *slot_out = (uint8_t)(bank_off + (unsigned)idx);
    return 1;
}

static int parse_ctrl_idx(const char *name, uint8_t *idx_out)
{
    if (strcmp(name, "AMR") == 0)   { *idx_out = C674X_CTRL_AMR; return 1; }
    if (strcmp(name, "CSR") == 0)   { *idx_out = C674X_CTRL_CSR; return 1; }
    if (strcmp(name, "IER") == 0)   { *idx_out = C674X_CTRL_IER; return 1; }
    if (strcmp(name, "ISTP") == 0)  { *idx_out = C674X_CTRL_ISTP; return 1; }
    if (strcmp(name, "FADCR") == 0) { *idx_out = C674X_CTRL_FADCR; return 1; }
    if (strcmp(name, "FAUCR") == 0) { *idx_out = C674X_CTRL_FAUCR; return 1; }
    if (strcmp(name, "FMCR") == 0)  { *idx_out = C674X_CTRL_FMCR; return 1; }
    return 0;
}

static void reset_cpu(struct c674x_cpu *cpu)
{
    struct c674x_bus bus;
    memcpy(g_work_l2, g_base_l2, L2_SIZE);
    memset(&bus, 0, sizeof(bus));
    bus.ctx = g_work_l2;
    bus.mmio_read = mmio_read_zero;
    bus.mmio_write = mmio_write_noop;
    bus.l2_ram = g_work_l2;
    bus.l2_base = L2_BASE;
    bus.l2_size = L2_SIZE;
    c674x_init(cpu, bus);
    cpu->gpr[C674X_REG_B(3)] = DEFAULT_RET_SENTINEL;
    cpu->gpr[C674X_REG_B(14)] = DEFAULT_DP;
    cpu->gpr[C674X_REG_B(15)] = DEFAULT_SP;
}

static int verify_cinit_cmd(uint32_t cinit_addr, uint32_t allow_lo, uint32_t allow_hi)
{
    uint32_t pos = cinit_addr;
    uint32_t records = 0u;
    uint32_t total_bytes = 0u;
    uint32_t mismatches = 0u;
    uint32_t unexpected = 0u;
    uint32_t i;

    memset(g_cinit_mask, 0, sizeof(g_cinit_mask));

    if (pos < L2_BASE || pos + 4u > L2_BASE + L2_SIZE || (pos & 3u) != 0u) {
        printf("{\"ok\":false,\"error\":\"invalid_cinit_addr\"}\n");
        return 0;
    }

    while (1) {
        uint32_t sz, dst, src, off_src, off_dst;
        if (pos < L2_BASE || pos + 4u > L2_BASE + L2_SIZE) {
            printf("{\"ok\":false,\"error\":\"truncated_cinit_header\"}\n");
            return 0;
        }
        sz = rd_le32(g_stock_l2, pos - L2_BASE);
        if (sz == 0u) break;
        if (pos + 8u > L2_BASE + L2_SIZE) {
            printf("{\"ok\":false,\"error\":\"truncated_cinit_dest\"}\n");
            return 0;
        }
        dst = rd_le32(g_stock_l2, (pos + 4u) - L2_BASE);
        src = pos + 8u;
        if (sz > L2_SIZE || src < L2_BASE || src - L2_BASE + sz > L2_SIZE) {
            printf("{\"ok\":false,\"error\":\"cinit_src_oob\"}\n");
            return 0;
        }
        if (dst < L2_BASE || dst - L2_BASE + sz > L2_SIZE) {
            printf("{\"ok\":false,\"error\":\"cinit_dst_oob\"}\n");
            return 0;
        }
        off_src = src - L2_BASE;
        off_dst = dst - L2_BASE;
        records++;
        total_bytes += sz;
        for (i = 0u; i < sz; ++i) {
            g_cinit_mask[off_dst + i] = 1u;
            if (g_work_l2[off_dst + i] != g_stock_l2[off_src + i]) {
                mismatches++;
            }
        }
        /* TI C6000 .cinit records are 8-byte aligned */
        pos = (src + sz + 7u) & ~7u;
        if (records > 65536u) {
            printf("{\"ok\":false,\"error\":\"cinit_loop_limit\"}\n");
            return 0;
        }
    }

    for (i = 0u; i < L2_SIZE; ++i) {
        uint32_t addr = L2_BASE + i;
        if (g_cinit_mask[i]) continue;
        if (allow_hi > allow_lo && addr >= allow_lo && addr < allow_hi) continue;
        if (g_work_l2[i] != g_stock_l2[i]) {
            unexpected++;
        }
    }

    printf("{\"ok\":%s,\"records\":%" PRIu32 ",\"bytes\":%" PRIu32
           ",\"mismatches\":%" PRIu32 ",\"unexpected_writes\":%" PRIu32 "}\n",
           (mismatches == 0u && unexpected == 0u) ? "true" : "false",
           records, total_bytes, mismatches, unexpected);
    return 0;
}

int main(int argc, char **argv)
{
    FILE *fp;
    struct c674x_cpu cpu;
    char line[512];

    if (argc != 2) {
        fprintf(stderr, "Usage: c674x_call <l2_256k_bin>\n");
        return 2;
    }

    fp = fopen(argv[1], "rb");
    if (fp == NULL) {
        perror("fopen");
        return 2;
    }
    if (fread(g_stock_l2, 1u, L2_SIZE, fp) != L2_SIZE) {
        fprintf(stderr, "c674x_call: expected %u-byte L2 image\n", (unsigned)L2_SIZE);
        fclose(fp);
        return 2;
    }
    if (fgetc(fp) != EOF) {
        fprintf(stderr, "c674x_call: image larger than %u bytes\n", (unsigned)L2_SIZE);
        fclose(fp);
        return 2;
    }
    fclose(fp);

    memcpy(g_base_l2, g_stock_l2, L2_SIZE);
    reset_cpu(&cpu);

    while (fgets(line, (int)sizeof(line), stdin) != NULL) {
        char *tok0 = strtok(line, " \t\r\n");
        if (tok0 == NULL || tok0[0] == '#') continue;

        if (strcmp(tok0, "quit") == 0) {
            break;
        } else if (strcmp(tok0, "reset") == 0) {
            reset_cpu(&cpu);
        } else if (strcmp(tok0, "base_from_work") == 0) {
            memcpy(g_base_l2, g_work_l2, L2_SIZE);
        } else if (strcmp(tok0, "reg") == 0) {
            char *rname = strtok(NULL, " \t\r\n");
            char *rval = strtok(NULL, " \t\r\n");
            uint8_t slot = 0u;
            uint32_t val = 0u;
            if (!parse_gpr_slot(rname, &slot) || !parse_u32(rval, &val)) {
                fprintf(stderr, "c674x_call: invalid reg command\n");
                return 2;
            }
            cpu.gpr[slot] = val;
        } else if (strcmp(tok0, "ctrl") == 0) {
            char *cname = strtok(NULL, " \t\r\n");
            char *cval = strtok(NULL, " \t\r\n");
            uint8_t idx = 0u;
            uint32_t val = 0u;
            if (!parse_ctrl_idx(cname, &idx) || !parse_u32(cval, &val)) {
                fprintf(stderr, "c674x_call: invalid ctrl command\n");
                return 2;
            }
            cpu.ctrl[idx] = val;
        } else if (strcmp(tok0, "watch") == 0) {
            char *aval = strtok(NULL, " \t\r\n");
            uint32_t addr = 0u;
            if (!parse_u32(aval, &addr)) {
                fprintf(stderr, "c674x_call: invalid watch command\n");
                return 2;
            }
            cpu.watch_pc = addr;
            cpu.watch_pc_hit = 0u;
            cpu.watch_pc_cycle = -1;
        } else if (strcmp(tok0, "write32") == 0) {
            char *aval = strtok(NULL, " \t\r\n");
            char *vstr = strtok(NULL, " \t\r\n");
            uint32_t addr = 0u, val = 0u;
            if (!parse_u32(aval, &addr) || !parse_u32(vstr, &val)
                || addr < L2_BASE || addr - L2_BASE + 4u > L2_SIZE) {
                fprintf(stderr, "c674x_call: invalid write32 command\n");
                return 2;
            }
            wr_le32(g_work_l2, addr - L2_BASE, val);
        } else if (strcmp(tok0, "read32") == 0) {
            char *aval = strtok(NULL, " \t\r\n");
            uint32_t addr = 0u;
            if (!parse_u32(aval, &addr) || addr < L2_BASE || addr - L2_BASE + 4u > L2_SIZE) {
                fprintf(stderr, "c674x_call: invalid read32 command\n");
                return 2;
            }
            printf("{\"addr\":\"0x%08" PRIx32 "\",\"val\":\"0x%08" PRIx32 "\"}\n",
                   addr, rd_le32(g_work_l2, addr - L2_BASE));
        } else if (strcmp(tok0, "verify_cinit") == 0) {
            char *cstr = strtok(NULL, " \t\r\n");
            char *lo_str = strtok(NULL, " \t\r\n");
            char *hi_str = strtok(NULL, " \t\r\n");
            uint32_t caddr = 0u, allow_lo = 0u, allow_hi = 0u;
            if (!parse_u32(cstr, &caddr)) {
                fprintf(stderr, "c674x_call: invalid verify_cinit command\n");
                return 2;
            }
            if (lo_str != NULL || hi_str != NULL) {
                if (!parse_u32(lo_str, &allow_lo) || !parse_u32(hi_str, &allow_hi)) {
                    fprintf(stderr, "c674x_call: invalid verify_cinit allow range\n");
                    return 2;
                }
            }
            verify_cinit_cmd(caddr, allow_lo, allow_hi);
        } else if (strcmp(tok0, "run") == 0) {
            char *estr = strtok(NULL, " \t\r\n");
            char *sstr = strtok(NULL, " \t\r\n");
            char *mstr = strtok(NULL, " \t\r\n");
            uint32_t entry = 0u, stop_pc = 0u;
            uint64_t max_cycles = 0u;
            int st;
            int stopped;
            if (!parse_u32(estr, &entry) || !parse_u32(sstr, &stop_pc)
                || !parse_u64(mstr, &max_cycles) || max_cycles == 0u) {
                fprintf(stderr, "c674x_call: invalid run command\n");
                return 2;
            }
            cpu.pc = entry;
            cpu.stop_on_breakpoint = (stop_pc != 0u) ? 1u : 0u;
            cpu.breakpoint_pc = stop_pc;
            st = c674x_run_cycles(&cpu, cpu.cycle + max_cycles);
            stopped = (stop_pc != 0u && st == C674X_OK && cpu.pc == stop_pc) ? 1 : 0;
            if (stopped) {
                c674x_drain_pipeline(&cpu);
            }
            printf("{\"status\":%d,\"stopped\":%s,\"pc\":\"0x%08" PRIx32 "\""
                   ",\"cycles\":%" PRIu64 ",\"watch_hit\":%s,\"watch_cycle\":%" PRId64
                   ",\"a4\":\"0x%08" PRIx32 "\",\"a5\":\"0x%08" PRIx32 "\""
                   ",\"b3\":\"0x%08" PRIx32 "\",\"b4\":\"0x%08" PRIx32 "\""
                   ",\"b5\":\"0x%08" PRIx32 "\",\"b14\":\"0x%08" PRIx32 "\""
                   ",\"b15\":\"0x%08" PRIx32 "\""
                   ",\"fmcr\":\"0x%08" PRIx32 "\",\"fadcr\":\"0x%08" PRIx32 "\""
                   ",\"faucr\":\"0x%08" PRIx32 "\""
                   ",\"fault_pc\":\"0x%08" PRIx32 "\",\"fault_opcode\":\"0x%08" PRIx32 "\"}\n",
                   st, stopped ? "true" : "false", cpu.pc, cpu.cycle,
                   cpu.watch_pc_hit ? "true" : "false", cpu.watch_pc_cycle,
                   cpu.gpr[C674X_REG_A(4)], cpu.gpr[C674X_REG_A(5)],
                   cpu.gpr[C674X_REG_B(3)], cpu.gpr[C674X_REG_B(4)],
                   cpu.gpr[C674X_REG_B(5)], cpu.gpr[C674X_REG_B(14)],
                   cpu.gpr[C674X_REG_B(15)],
                   cpu.ctrl[C674X_CTRL_FMCR], cpu.ctrl[C674X_CTRL_FADCR],
                   cpu.ctrl[C674X_CTRL_FAUCR],
                   cpu.fault_pc, cpu.fault_opcode);
        } else {
            fprintf(stderr, "c674x_call: unknown command '%s'\n", tok0);
            return 2;
        }
    }

    return 0;
}
