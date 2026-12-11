/* Minimal ELF32-H8300 runner for the clean-room MIT C99 H8SX CPU core.
 *
 * Implements the same CLI surface as `h8300-elf-run --h8300sx <elf>` used by
 * ft891study's differential harnesses (including magic syscall 0xc7 write() and
 * the sleep r1=0xdead r2=0xbeef exit-code convention), allowing every existing
 * H8SX simulation suite to validate sim/core/h8sx.c directly against stock ROMs.
 */
#include "ft891_board.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Full 16 MiB flat 24-bit address space (0x000000..0xffffff). */
#define SPACE_SIZE (1u << 24)

struct elf_machine {
    uint8_t *mem;
    int strict;
    int bad_write;
    uint32_t bad_addr;
    int exit_code;
    int done;
};

static uint8_t em_read8(void *ctx, uint32_t addr)
{
    struct elf_machine *m = (struct elf_machine *)ctx;
    return m->mem[addr & 0x00ffffffu];
}

static void em_write8(void *ctx, uint32_t addr, uint8_t val)
{
    struct elf_machine *m = (struct elf_machine *)ctx;
    addr &= 0x00ffffffu;
    if (m->strict && !(addr >= FT891_RAM_BASE && addr < FT891_RAM_BASE + FT891_RAM_SIZE)
        && addr < FT891_IO_EXT_BASE) {
        if (!m->bad_write) m->bad_addr = addr;
        m->bad_write = 1;
        return;
    }
    m->mem[addr] = val;
}

static uint16_t em_read16(void *ctx, uint32_t addr)
{
    struct elf_machine *m = (struct elf_machine *)ctx;
    uint32_t a = addr & 0x00ffffffu;
    return (uint16_t)(((uint16_t)m->mem[a] << 8) | m->mem[(a + 1u) & 0x00ffffffu]);
}

static void em_write16(void *ctx, uint32_t addr, uint16_t val)
{
    em_write8(ctx, addr, (uint8_t)(val >> 8));
    em_write8(ctx, addr + 1u, (uint8_t)val);
}

static int em_on_sleep(struct h8sx_cpu *c)
{
    struct elf_machine *m = (struct elf_machine *)c->bus.ctx;
    if (h8sx_get_r16(c, 1u) == 0xdeadu && h8sx_get_r16(c, 2u) == 0xbeefu) {
        m->exit_code = (int)h8sx_get_r8(c, 0u); /* r0h */
    } else {
        m->exit_code = 0;
    }
    m->done = 1;
    return 1;
}

static uint16_t be16(const uint8_t *p)
{
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}

static uint32_t be32(const uint8_t *p)
{
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16)
           | ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static int load_elf32(const char *path, uint8_t *mem, uint32_t *entry_out)
{
    FILE *f = fopen(path, "rb");
    uint8_t *buf;
    long sz;
    uint32_t phoff;
    uint16_t phentsize, phnum;

    if (!f) {
        perror(path);
        return 0;
    }
    if (fseek(f, 0, SEEK_END) != 0 || (sz = ftell(f)) < 52 || fseek(f, 0, SEEK_SET) != 0) {
        fclose(f);
        return 0;
    }
    buf = (uint8_t *)malloc((size_t)sz);
    if (!buf) {
        fclose(f);
        return 0;
    }
    if (fread(buf, 1, (size_t)sz, f) != (size_t)sz) {
        free(buf);
        fclose(f);
        return 0;
    }
    fclose(f);

    if (buf[0] != 0x7fu || buf[1] != 'E' || buf[2] != 'L' || buf[3] != 'F'
        || buf[4] != 1u || buf[5] != 2u) {
        fprintf(stderr, "%s: not a 32-bit big-endian ELF\n", path);
        free(buf);
        return 0;
    }

    *entry_out = be32(buf + 24) & 0x00ffffffu;
    phoff = be32(buf + 28);
    phentsize = be16(buf + 42);
    phnum = be16(buf + 44);
    if (phnum > 0u
        && (phentsize < 32u || phoff > (size_t)sz
            || (uint64_t)phnum * (uint64_t)phentsize > (uint64_t)((size_t)sz - phoff))) {
        fprintf(stderr, "%s: invalid or truncated program header table\n", path);
        free(buf);
        return 0;
    }

    for (uint16_t i = 0; i < phnum; ++i) {
        const uint8_t *ph = buf + phoff + (size_t)i * phentsize;
        uint32_t p_type, p_offset, p_paddr, p_filesz, p_memsz;
        p_type = be32(ph + 0);
        if (p_type != 1u) continue; /* PT_LOAD */
        p_offset = be32(ph + 4);
        p_paddr = be32(ph + 12) & 0x00ffffffu;
        p_filesz = be32(ph + 16);
        p_memsz = be32(ph + 20);
        if (p_filesz > p_memsz || p_offset > (size_t)sz || p_filesz > (size_t)sz - p_offset
            || p_paddr > SPACE_SIZE || p_memsz > SPACE_SIZE - p_paddr) {
            fprintf(stderr, "%s: program header out of bounds\n", path);
            free(buf);
            return 0;
        }
        if (p_filesz > 0u) memcpy(mem + p_paddr, buf + p_offset, p_filesz);
        if (p_memsz > p_filesz) memset(mem + p_paddr + p_filesz, 0, p_memsz - p_filesz);
    }

    free(buf);
    return 1;
}

int main(int argc, char **argv)
{
    const char *elf_path = NULL;
    struct elf_machine mach = {0};
    uint32_t stack_floor = 0;
    int stack_started = 0;
    struct h8sx_bus bus;
    struct h8sx_cpu cpu;
    uint32_t entry = 0u;
    uint64_t limit = 500000000ULL;
    int has_watch_cycles = 0;
    uint64_t watch_cycles = 0ULL;
    int has_watch_pc = 0;
    uint32_t watch_pc = 0u;

    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--h8300sx") == 0) continue;
        if (strcmp(argv[i], "--strict") == 0) {
            mach.strict = 1;
            continue;
        }
        if (strcmp(argv[i], "--stack-floor") == 0) {
            char *end;
            if (++i == argc) return 2;
            unsigned long floor = strtoul(argv[i], &end, 0);
            if (end == argv[i] || *end || !floor || floor >= SPACE_SIZE) return 2;
            stack_floor = (uint32_t)floor;
            continue;
        }
        if (strcmp(argv[i], "--watch-cycles-int") == 0) {
            char *end = NULL;
            if (i + 1 >= argc) {
                fprintf(stderr, "h8sx_elf_run: --watch-cycles-int requires a value\n");
                return 2;
            }
            watch_cycles = strtoull(argv[++i], &end, 0);
            if (end == argv[i] || *end != '\0') {
                fprintf(stderr, "h8sx_elf_run: invalid --watch-cycles-int %s\n", argv[i]);
                return 2;
            }
            has_watch_cycles = 1;
            continue;
        }
        if (strcmp(argv[i], "--watch-pc-int") == 0) {
            char *end = NULL;
            if (i + 1 >= argc) {
                fprintf(stderr, "h8sx_elf_run: --watch-pc-int requires a value\n");
                return 2;
            }
            watch_pc = (uint32_t)(strtoul(argv[++i], &end, 0) & 0x00ffffffu);
            if (end == argv[i] || *end != '\0') {
                fprintf(stderr, "h8sx_elf_run: invalid --watch-pc-int %s\n", argv[i]);
                return 2;
            }
            has_watch_pc = 1;
            continue;
        }
        if (argv[i][0] == '-') {
            fprintf(stderr, "h8sx_elf_run: unknown option %s\n", argv[i]);
            return 2;
        }
        elf_path = argv[i];
    }
    if (!elf_path) {
        fprintf(stderr, "usage: h8sx_elf_run [--h8300sx] [--strict] [--stack-floor ADDR] [--watch-cycles-int N] [--watch-pc-int ADDR] <elf>\n");
        return 2;
    }

    mach.mem = (uint8_t *)calloc(1u, SPACE_SIZE);
    if (!mach.mem) {
        fprintf(stderr, "out of memory\n");
        return 2;
    }
    mach.exit_code = 0;
    mach.done = 0;

    if (!load_elf32(elf_path, mach.mem, &entry)) {
        free(mach.mem);
        return 2;
    }

    memset(&bus, 0, sizeof(bus));
    bus.ctx = &mach;
    bus.read8 = em_read8;
    bus.write8 = em_write8;
    bus.read16 = em_read16;
    bus.write16 = em_write16;
    bus.on_sleep = em_on_sleep;

    h8sx_init(&cpu, bus);
    cpu.pc = entry;
    cpu.ccr = 0x80u;

    while (!mach.done && cpu.insns < limit) {
        if (has_watch_pc && cpu.pc == watch_pc) {
            fflush(stdout);
            fprintf(stderr, "program stopped with signal 5 (Trace/breakpoint trap).\n");
            free(mach.mem);
            return 5;
        }
        if (has_watch_cycles && cpu.insns >= watch_cycles) {
            fflush(stdout);
            fprintf(stderr, "program stopped with signal 5 (Trace/breakpoint trap).\n");
            free(mach.mem);
            return 5;
        }
        /* GNU sim magic write syscall at 0x0000c7: fd=er0, buf=er1, len=er2. */
        if (cpu.pc == 0x0000c7u) {
            uint32_t fd = cpu.er[0];
            uint32_t ptr = cpu.er[1] & 0x00ffffffu;
            uint32_t len = cpu.er[2];
            if ((fd == 1u || fd == 2u) && len <= SPACE_SIZE && ptr <= SPACE_SIZE - len) {
                FILE *out = (fd == 1u) ? stdout : stderr;
                if (len > 0u) (void)fwrite(mach.mem + ptr, 1u, len, out);
                cpu.er[0] = len;
            } else {
                cpu.er[0] = (uint32_t)-1;
            }
            /* Return from jsr @0xc7:24 */
            cpu.pc = h8sx_read32(&cpu, cpu.er[7]) & 0x00ffffffu;
            cpu.er[7] += 4u;
            continue;
        }
        {
            uint32_t pc = cpu.pc;
            int st = h8sx_step(&cpu);
            uint32_t sp = cpu.er[7] & 0xffffffu;
            if (sp) stack_started = 1;
            if (mach.bad_write || (stack_started && sp < stack_floor)) {
                fprintf(stderr, "h8sx_elf_run: %s 0x%06x at pc=0x%06x\n",
                        mach.bad_write ? "invalid write" : "stack below floor:",
                        mach.bad_write ? mach.bad_addr : sp, pc);
                free(mach.mem);
                return 99;
            }
            if (st == H8SX_SLEEP) {
                break;
            }
            if (st != H8SX_OK) {
                fprintf(stderr,
                        "h8sx_elf_run: fault status=%d at pc=0x%06x word=0x%04x (insns=%llu)\n",
                        st, cpu.fault_pc, cpu.fault_word, (unsigned long long)cpu.insns);
                free(mach.mem);
                return 99;
            }
        }
    }

    fflush(stdout);
    free(mach.mem);
    if (!mach.done) {
        fprintf(stderr, "h8sx_elf_run: exceeded instruction limit at pc=0x%06x\n", cpu.pc);
        return 98;
    }
    return mach.exit_code;
}
