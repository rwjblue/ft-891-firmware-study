/* Minimal ELF32-H8300 runner for the clean-room MIT C99 H8SX CPU core.
 *
 * Implements the same CLI surface as `h8300-elf-run --h8300sx <elf>` used by
 * ft891study's differential harnesses (including magic syscall 0xc7 write() and
 * the sleep r1=0xdead r2=0xbeef exit-code convention), allowing every existing
 * H8SX simulation suite to validate sim/core/h8sx.c directly against stock ROMs.
 */
#include "ft891_board.h"

#include <ctype.h>
#include <errno.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Full 16 MiB flat 24-bit address space (0x000000..0xffffff). */
#define SPACE_SIZE (1u << 24)

#define OBS_MAX_RULES 256u
#define OBS_DEFAULT_MAX_EVENTS 65536ULL
#define OBS_HARD_MAX_EVENTS 1048576ULL
#define OBS_BATCH_CAP 4096u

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

/* --- Opt-in observer config & NDJSON writer --- */

struct obs_config {
    uint8_t board;
    uint64_t max_events;
    struct h8sx_obs_rule rules[OBS_MAX_RULES];
    size_t rule_count;
};

struct obs_writer {
    FILE *fp;
    int io_error;
};

static const char *obs_board_name(uint8_t board)
{
    switch (board) {
    case H8SX_OBS_BOARD_MAIN:  return "main";
    case H8SX_OBS_BOARD_PANEL: return "panel";
    default:                   return "elf";
    }
}

static const char *obs_kind_name(uint8_t kind)
{
    switch (kind) {
    case H8SX_OBS_DATA_READ:    return "data_read";
    case H8SX_OBS_DATA_WRITE:   return "data_write";
    case H8SX_OBS_VECTOR_READ:  return "vector_read";
    case H8SX_OBS_EXC_READ:     return "exc_read";
    case H8SX_OBS_EXC_WRITE:    return "exc_write";
    case H8SX_OBS_EDGE_CALL:    return "call";
    case H8SX_OBS_EDGE_RETURN:  return "return";
    case H8SX_OBS_EDGE_JUMP:    return "jump";
    case H8SX_OBS_EDGE_BRA_S:   return "bra_s";
    case H8SX_OBS_EDGE_TRAP:    return "trap";
    case H8SX_OBS_EDGE_IRQ:     return "irq";
    case H8SX_OBS_EDGE_RTE:     return "rte";
    case H8SX_OBS_EDGE_SYSCALL: return "syscall";
    default:                    return "unknown";
    }
}

static int parse_u64_strict(const char *s, uint64_t *out)
{
    char *end = NULL;
    unsigned long long val;
    if (s == NULL || s[0] == '\0' || s[0] == '+' || s[0] == '-' || isspace((unsigned char)s[0])) {
        return 0;
    }
    errno = 0;
    val = strtoull(s, &end, 0);
    if (errno != 0 || end == s || *end != '\0') {
        return 0;
    }
    *out = (uint64_t)val;
    return 1;
}

static int parse_range_strict(const char *lo_s, const char *hi_s, uint32_t *lo_out, uint32_t *hi_out)
{
    uint64_t lo, hi;
    if (!parse_u64_strict(lo_s, &lo) || !parse_u64_strict(hi_s, &hi)) {
        return 0;
    }
    if (lo >= hi || hi > (uint64_t)SPACE_SIZE) {
        return 0;
    }
    *lo_out = (uint32_t)lo;
    *hi_out = (uint32_t)hi;
    return 1;
}

static uint32_t parse_mem_access_flags(const char *kind)
{
    if (strcmp(kind, "read") == 0)   return H8SX_OBS_WATCH_READ;
    if (strcmp(kind, "write") == 0)  return H8SX_OBS_WATCH_WRITE;
    if (strcmp(kind, "rw") == 0)     return H8SX_OBS_WATCH_READ | H8SX_OBS_WATCH_WRITE;
    if (strcmp(kind, "vector") == 0) return H8SX_OBS_WATCH_VECTOR;
    if (strcmp(kind, "exc") == 0)    return H8SX_OBS_WATCH_EXC;
    return 0u;
}

static int parse_watch_file(const char *path, struct obs_config *cfg)
{
    FILE *f;
    char line[1024];
    unsigned line_no = 0u;
    int seen_version = 0;
    int seen_board = 0;
    int seen_max_events = 0;

    memset(cfg, 0, sizeof(*cfg));
    cfg->board = H8SX_OBS_BOARD_ELF;
    cfg->max_events = OBS_DEFAULT_MAX_EVENTS;

    f = fopen(path, "r");
    if (!f) {
        perror(path);
        return 0;
    }

    while (fgets(line, (int)sizeof(line), f) != NULL) {
        size_t len = strlen(line);
        char *comment;
        char *p;
        char *toks[8];
        int ntok = 0;

        line_no++;
        if (len == sizeof(line) - 1u && line[len - 1u] != '\n') {
            int ch = fgetc(f);
            if (ch != EOF && ch != '\n') {
                fprintf(stderr, "%s:%u: line too long\n", path, line_no);
                fclose(f);
                return 0;
            }
        }

        comment = strchr(line, '#');
        if (comment != NULL) {
            *comment = '\0';
        }

        p = line;
        while (*p != '\0') {
            while (*p != '\0' && isspace((unsigned char)*p)) {
                p++;
            }
            if (*p == '\0') {
                break;
            }
            if (ntok >= 8) {
                fprintf(stderr, "%s:%u: too many tokens\n", path, line_no);
                fclose(f);
                return 0;
            }
            toks[ntok++] = p;
            while (*p != '\0' && !isspace((unsigned char)*p)) {
                p++;
            }
            if (*p != '\0') {
                *p++ = '\0';
            }
        }

        if (ntok == 0) {
            continue;
        }

        if (strcmp(toks[0], "version") == 0) {
            uint64_t ver;
            if (ntok != 2 || seen_version || !parse_u64_strict(toks[1], &ver)) {
                fprintf(stderr, "%s:%u: invalid version directive\n", path, line_no);
                fclose(f);
                return 0;
            }
            if (ver != (uint64_t)H8SX_OBS_PROTOCOL_VERSION) {
                fprintf(stderr, "%s:%u: unsupported observer version %llu (expected %u)\n",
                        path, line_no, (unsigned long long)ver, H8SX_OBS_PROTOCOL_VERSION);
                fclose(f);
                return 0;
            }
            seen_version = 1;
            continue;
        }

        if (strcmp(toks[0], "board") == 0) {
            if (ntok != 2 || seen_board) {
                fprintf(stderr, "%s:%u: invalid board directive\n", path, line_no);
                fclose(f);
                return 0;
            }
            if (strcmp(toks[1], "elf") == 0) {
                cfg->board = H8SX_OBS_BOARD_ELF;
            } else if (strcmp(toks[1], "main") == 0) {
                cfg->board = H8SX_OBS_BOARD_MAIN;
            } else if (strcmp(toks[1], "panel") == 0) {
                cfg->board = H8SX_OBS_BOARD_PANEL;
            } else {
                fprintf(stderr, "%s:%u: unknown board '%s'\n", path, line_no, toks[1]);
                fclose(f);
                return 0;
            }
            seen_board = 1;
            continue;
        }

        if (strcmp(toks[0], "max_events") == 0) {
            uint64_t cap;
            if (ntok != 2 || seen_max_events || !parse_u64_strict(toks[1], &cap)
                || cap > OBS_HARD_MAX_EVENTS) {
                fprintf(stderr, "%s:%u: invalid max_events (must be 0..%llu)\n",
                        path, line_no, (unsigned long long)OBS_HARD_MAX_EVENTS);
                fclose(f);
                return 0;
            }
            cfg->max_events = cap;
            seen_max_events = 1;
            continue;
        }

        if (strcmp(toks[0], "watch") == 0) {
            struct h8sx_obs_rule rule;
            memset(&rule, 0, sizeof(rule));
            if (cfg->rule_count >= OBS_MAX_RULES) {
                fprintf(stderr, "%s:%u: exceeded max rule count (%u)\n",
                        path, line_no, OBS_MAX_RULES);
                fclose(f);
                return 0;
            }
            if (ntok >= 2 && (strcmp(toks[1], "origin") == 0 || strcmp(toks[1], "dest") == 0)) {
                uint32_t kind_flags;
                if (ntok != 5) {
                    fprintf(stderr, "%s:%u: expected 'watch %s <kind> <lo> <hi>'\n",
                            path, line_no, toks[1]);
                    fclose(f);
                    return 0;
                }
                kind_flags = parse_mem_access_flags(toks[2]);
                if (kind_flags == 0u
                    || !parse_range_strict(toks[3], toks[4], &rule.lo, &rule.hi)) {
                    fprintf(stderr, "%s:%u: invalid %s watch rule\n", path, line_no, toks[1]);
                    fclose(f);
                    return 0;
                }
                rule.flags = kind_flags
                             | ((strcmp(toks[1], "origin") == 0) ? H8SX_OBS_WATCH_ORIGIN
                                                                 : H8SX_OBS_WATCH_DEST);
                cfg->rules[cfg->rule_count++] = rule;
                continue;
            }
            if (ntok >= 2 && strcmp(toks[1], "control") == 0) {
                if (ntok == 3 && strcmp(toks[2], "all") == 0) {
                    rule.lo = 0u;
                    rule.hi = 0u;
                    rule.flags = H8SX_OBS_WATCH_CONTROL_ALL;
                    cfg->rules[cfg->rule_count++] = rule;
                    continue;
                }
                if (ntok == 5 && strcmp(toks[2], "range") == 0
                    && parse_range_strict(toks[3], toks[4], &rule.lo, &rule.hi)) {
                    rule.flags = H8SX_OBS_WATCH_CONTROL;
                    cfg->rules[cfg->rule_count++] = rule;
                    continue;
                }
                fprintf(stderr, "%s:%u: invalid control watch rule\n", path, line_no);
                fclose(f);
                return 0;
            }
            fprintf(stderr, "%s:%u: unknown watch directive\n", path, line_no);
            fclose(f);
            return 0;
        }

        fprintf(stderr, "%s:%u: unknown directive '%s'\n", path, line_no, toks[0]);
        fclose(f);
        return 0;
    }

    if (ferror(f)) {
        perror(path);
        fclose(f);
        return 0;
    }
    fclose(f);

    if (!seen_version) {
        fprintf(stderr, "%s: missing required 'version %u' directive\n",
                path, H8SX_OBS_PROTOCOL_VERSION);
        return 0;
    }
    return 1;
}

static void obs_write_header(struct obs_writer *w,
                             const struct obs_config *cfg,
                             uint64_t insn_limit,
                             uint32_t entry)
{
    if (fprintf(w->fp,
                "{\"type\":\"header\",\"version\":%u,\"board\":\"%s\","
                "\"limits\":{\"max_events\":%llu,\"max_rules\":%u,\"insn_limit\":%llu},"
                "\"rule_count\":%lu,\"entry\":%u}\n",
                H8SX_OBS_PROTOCOL_VERSION,
                obs_board_name(cfg->board),
                (unsigned long long)cfg->max_events,
                OBS_MAX_RULES,
                (unsigned long long)insn_limit,
                (unsigned long)cfg->rule_count,
                entry) < 0) {
        w->io_error = 1;
    }
}

static void obs_flush_ndjson(void *ctx, const struct h8sx_obs_event *events, size_t count)
{
    struct obs_writer *w = (struct obs_writer *)ctx;
    size_t i;

    if (w->io_error) {
        return;
    }
    for (i = 0u; i < count; ++i) {
        const struct h8sx_obs_event *ev = &events[i];
        const char *delay_str = (ev->flags & H8SX_OBS_FLAG_DELAY_SLOT) ? "true" : "false";
        int rc;

        if ((ev->flags & H8SX_OBS_FLAG_HAS_REGS) == 0u) {
            rc = fprintf(w->fp,
                         "{\"type\":\"event\",\"board\":\"%s\",\"seq\":%llu,\"insn\":%llu,"
                         "\"pc\":%u,\"kind\":\"%s\",\"addr\":%u,\"width\":%u,"
                         "\"value\":%u,\"delay_slot\":%s}\n",
                         obs_board_name(ev->board),
                         (unsigned long long)ev->seq,
                         (unsigned long long)ev->insn,
                         ev->pc,
                         obs_kind_name(ev->kind),
                         ev->addr,
                         (unsigned)ev->width,
                         ev->value,
                         delay_str);
            if (rc < 0) {
                w->io_error = 1;
                return;
            }
            continue;
        }

        rc = fprintf(w->fp,
                     "{\"type\":\"event\",\"board\":\"%s\",\"seq\":%llu,\"insn\":%llu,"
                     "\"pc\":%u,\"kind\":\"%s\",\"to_pc\":%u,"
                     "\"er\":[%u,%u,%u,%u,%u,%u,%u,%u],"
                     "\"sp\":%u,\"ccr\":%u,\"exr\":%u",
                     obs_board_name(ev->board),
                     (unsigned long long)ev->seq,
                     (unsigned long long)ev->insn,
                     ev->pc,
                     obs_kind_name(ev->kind),
                     ev->addr,
                     ev->er[0], ev->er[1], ev->er[2], ev->er[3],
                     ev->er[4], ev->er[5], ev->er[6], ev->er[7],
                     ev->er[7] & 0x00ffffffu,
                     (unsigned)ev->ccr,
                     (unsigned)ev->exr);
        if (rc < 0) {
            w->io_error = 1;
            return;
        }

        if (ev->kind == H8SX_OBS_EDGE_CALL) {
            rc = fprintf(w->fp, ",\"ret_pc\":%u", ev->value);
        } else if (ev->kind == H8SX_OBS_EDGE_BRA_S) {
            rc = fprintf(w->fp, ",\"delay_pc\":%u", ev->value);
        } else if (ev->kind == H8SX_OBS_EDGE_TRAP) {
            rc = fprintf(w->fp, ",\"vector\":%u,\"ret_pc\":%u", (unsigned)ev->aux, ev->value);
        } else if (ev->kind == H8SX_OBS_EDGE_IRQ) {
            rc = fprintf(w->fp, ",\"vector\":%u,\"priority\":%u", ev->value, (unsigned)ev->aux);
        } else if (ev->kind == H8SX_OBS_EDGE_SYSCALL) {
            rc = fprintf(w->fp, ",\"fd\":%u", (unsigned)ev->aux);
        } else {
            rc = 0;
        }
        if (rc < 0 || fprintf(w->fp, ",\"delay_slot\":%s}\n", delay_str) < 0) {
            w->io_error = 1;
            return;
        }
    }
}

static int obs_finish_stream(struct obs_writer *w,
                             struct h8sx_observer *obs,
                             const struct h8sx_cpu *cpu,
                             const char *stop_reason,
                             int completed,
                             int exit_code)
{
    int close_err;
    h8sx_obs_flush(obs);
    if (!w->io_error) {
        if (fprintf(w->fp,
                    "{\"type\":\"summary\",\"version\":%u,\"board\":\"%s\","
                    "\"completed\":%s,\"stop_reason\":\"%s\",\"exit_code\":%d,"
                    "\"insns\":%llu,\"cycles\":%llu,"
                    "\"events_emitted\":%llu,\"events_matched\":%llu,"
                    "\"dropped\":%llu,\"overflow\":%s,\"final_pc\":%u}\n",
                    H8SX_OBS_PROTOCOL_VERSION,
                    obs_board_name(obs->board),
                    completed ? "true" : "false",
                    stop_reason,
                    exit_code,
                    (unsigned long long)cpu->insns,
                    (unsigned long long)cpu->cycles,
                    (unsigned long long)obs->emitted,
                    (unsigned long long)obs->total_matched,
                    (unsigned long long)obs->dropped,
                    obs->dropped > 0u ? "true" : "false",
                    cpu->pc & 0x00ffffffu) < 0) {
            w->io_error = 1;
        }
    }
    if (fflush(w->fp) != 0 || ferror(w->fp)) {
        w->io_error = 1;
    }
    close_err = fclose(w->fp);
    w->fp = NULL;
    if (close_err != 0 || w->io_error) {
        fprintf(stderr, "h8sx_elf_run: failed writing observer events\n");
        return 0;
    }
    return 1;
}

int main(int argc, char **argv)
{
    const char *elf_path = NULL;
    const char *observe_path = NULL;
    const char *events_path = NULL;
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
    int observe_enabled = 0;
    struct obs_config obs_cfg;
    struct h8sx_observer obs;
    struct h8sx_obs_event *obs_buf = NULL;
    struct obs_writer obs_w = {NULL, 0};
    const char *stop_reason = "insn_limit";
    int completed = 0;
    int exit_code = 98;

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
        if (strcmp(argv[i], "--observe") == 0) {
            if (observe_path != NULL || i + 1 >= argc || argv[i + 1][0] == '\0') {
                fprintf(stderr, "h8sx_elf_run: --observe requires a single watches file path\n");
                return 2;
            }
            observe_path = argv[++i];
            continue;
        }
        if (strcmp(argv[i], "--events") == 0) {
            if (events_path != NULL || i + 1 >= argc || argv[i + 1][0] == '\0') {
                fprintf(stderr, "h8sx_elf_run: --events requires a single output file path\n");
                return 2;
            }
            events_path = argv[++i];
            continue;
        }
        if (argv[i][0] == '-') {
            fprintf(stderr, "h8sx_elf_run: unknown option %s\n", argv[i]);
            return 2;
        }
        elf_path = argv[i];
    }
    if ((observe_path != NULL) != (events_path != NULL)) {
        fprintf(stderr, "h8sx_elf_run: --observe and --events must be specified together\n");
        return 2;
    }
    if (!elf_path) {
        fprintf(stderr,
                "usage: h8sx_elf_run [--h8300sx] [--strict] [--stack-floor ADDR] "
                "[--watch-cycles-int N] [--watch-pc-int ADDR] "
                "[--observe WATCHES --events EVENTS] <elf>\n");
        return 2;
    }

    if (observe_path != NULL) {
        if (!parse_watch_file(observe_path, &obs_cfg)) {
            return 2;
        }
        obs_w.fp = fopen(events_path, "wb");
        if (!obs_w.fp) {
            perror(events_path);
            return 2;
        }
        obs_buf = (struct h8sx_obs_event *)malloc(OBS_BATCH_CAP * sizeof(*obs_buf));
        if (!obs_buf) {
            fprintf(stderr, "out of memory\n");
            fclose(obs_w.fp);
            return 2;
        }
        h8sx_obs_init(&obs,
                      obs_cfg.board,
                      obs_cfg.rules,
                      obs_cfg.rule_count,
                      obs_buf,
                      OBS_BATCH_CAP,
                      obs_cfg.max_events);
        obs.on_flush = obs_flush_ndjson;
        obs.on_flush_ctx = &obs_w;
        observe_enabled = 1;
    }

    mach.mem = (uint8_t *)calloc(1u, SPACE_SIZE);
    if (!mach.mem) {
        fprintf(stderr, "out of memory\n");
        free(obs_buf);
        if (obs_w.fp) fclose(obs_w.fp);
        return 2;
    }
    mach.exit_code = 0;
    mach.done = 0;

    if (!load_elf32(elf_path, mach.mem, &entry)) {
        free(mach.mem);
        free(obs_buf);
        if (obs_w.fp) fclose(obs_w.fp);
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
    if (observe_enabled) {
        obs_write_header(&obs_w, &obs_cfg, limit, entry);
        h8sx_set_observer(&cpu, &obs);
    }

    while (!mach.done && cpu.insns < limit) {
        if (has_watch_pc && cpu.pc == watch_pc) {
            fflush(stdout);
            fprintf(stderr, "program stopped with signal 5 (Trace/breakpoint trap).\n");
            stop_reason = "watch_pc";
            completed = 0;
            exit_code = 5;
            goto finish;
        }
        if (has_watch_cycles && cpu.insns >= watch_cycles) {
            fflush(stdout);
            fprintf(stderr, "program stopped with signal 5 (Trace/breakpoint trap).\n");
            stop_reason = "watch_cycles";
            completed = 0;
            exit_code = 5;
            goto finish;
        }
        /* GNU sim magic write syscall at 0x0000c7: fd=er0, buf=er1, len=er2. */
        if (cpu.pc == 0x0000c7u) {
            uint32_t fd = cpu.er[0];
            uint32_t ptr = cpu.er[1] & 0x00ffffffu;
            uint32_t len = cpu.er[2];
            uint32_t ret_pc;
            if ((fd == 1u || fd == 2u) && len <= SPACE_SIZE && ptr <= SPACE_SIZE - len) {
                FILE *out = (fd == 1u) ? stdout : stderr;
                if (len > 0u) (void)fwrite(mach.mem + ptr, 1u, len, out);
                cpu.er[0] = len;
            } else {
                cpu.er[0] = (uint32_t)-1;
            }
            /* Return from jsr @0xc7:24 */
            ret_pc = h8sx_read32(&cpu, cpu.er[7]) & 0x00ffffffu;
            cpu.pc = ret_pc;
            cpu.er[7] += 4u;
            h8sx_obs_record_syscall(&cpu, 0x0000c7u, ret_pc, fd);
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
                stop_reason = mach.bad_write ? "strict_write" : "stack_floor";
                completed = 0;
                exit_code = 99;
                goto finish;
            }
            if (st == H8SX_SLEEP) {
                break;
            }
            if (st != H8SX_OK) {
                fprintf(stderr,
                        "h8sx_elf_run: fault status=%d at pc=0x%06x word=0x%04x (insns=%llu)\n",
                        st, cpu.fault_pc, cpu.fault_word, (unsigned long long)cpu.insns);
                stop_reason = "fault";
                completed = 0;
                exit_code = 99;
                goto finish;
            }
        }
    }

    if (!mach.done) {
        fprintf(stderr, "h8sx_elf_run: exceeded instruction limit at pc=0x%06x\n", cpu.pc);
        stop_reason = "insn_limit";
        completed = 0;
        exit_code = 98;
    } else {
        stop_reason = "sleep";
        completed = 1;
        exit_code = mach.exit_code;
    }

finish:
    fflush(stdout);
    if (observe_enabled) {
        if (!obs_finish_stream(&obs_w, &obs, &cpu, stop_reason, completed, exit_code)) {
            exit_code = 2;
        }
        free(obs_buf);
    }
    free(mach.mem);
    return exit_code;
}
