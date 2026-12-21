/* Clean-room MIT C99 Tier 3 Static AOT C674x-to-C99 accelerator.
 *
 * Architecture:
 *  - Compiles cleanly to a freestanding no-op stub on __wasm__.
 *  - On native hosts (macOS .dylib, Linux .so, Windows .dll), performs static
 *    CFG discovery over L2 RAM from entry_pc + ISTP vectors (including
 *    MVK/MVKH + ADDKPC/B3 + MVC->ISTP + BDEC/BPOS tracking), discovers
 *    SPLOOP/SPLOOPD/SPLOOPW kernels, and emits register-resident freestanding
 *    C99 shards into a SHA-256-keyed local cache.
 *  - Compiles shards in parallel via host cc / clang / gcc / zig cc (-O2
 *    -fno-fast-math -ffp-contract=off) and loads the resulting shared library
 *    with dlopen/dlsym (or LoadLibraryA/GetProcAddress on Windows).
 *  - Uses exact halfword-granularity self-modifying-code tracking behind a
 *    fast 512-byte page pre-filter so adjacent .bss/.data writes never trigger
 *    false invalidations while true code overwrites immediately fall back to
 *    the interpreter.
 */
#if defined(__wasm__)

#include "c674x_aot.h"

int c674x_aot_supported(void)
{
    return 0;
}

struct c674x_aot *c674x_aot_attach(struct c674x_cpu *cpu,
                                   const struct c674x_aot_options *opts)
{
    (void)cpu;
    (void)opts;
    return NULL;
}

void c674x_aot_destroy(struct c674x_aot *aot)
{
    (void)aot;
}

void c674x_aot_get_stats(const struct c674x_aot *aot, struct c674x_aot_stats *out)
{
    uint8_t *p = (uint8_t *)out;
    size_t i;
    (void)aot;
    if (out == NULL) return;
    for (i = 0u; i < sizeof(*out); ++i) p[i] = 0u;
}

#else /* Native host implementation */

#if !defined(_WIN32)
#define _POSIX_C_SOURCE 200809L
#endif

#include "c674x_aot.h"

#include <errno.h>
#include <inttypes.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
#include <direct.h>
#include <process.h>
#include <windows.h>
#define AOT_LIB_EXT ".dll"
#define AOT_PATH_SEP '\\'
#else
#include <dlfcn.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>
#if defined(__APPLE__)
#define AOT_LIB_EXT ".dylib"
#else
#define AOT_LIB_EXT ".so"
#endif
#define AOT_PATH_SEP '/'
#endif

#define AOT_TRANSPILER_VERSION "ft891sim-c674x-aot-v11"
#define AOT_CHUNK_MAX_PKTS     64u
#define AOT_MAX_SHARDS         8u
#define AOT_MAX_SPLOOP_SHARDS  4u
#define AOT_MAX_LEAVES         16u
#define AOT_MAX_SPLOOPS        256u
#define AOT_DISCOVER_CAP       32768u
#define AOT_HW_MASK_WORDS      (C674X_L2_HW_COUNT / 64u) /* 2048 uint64_t = 16 KiB */

/* ---- Runtime ABI shared between host core and compiled AOT shared library ---- */

struct c674x_aot_rt {
    void (*exec_cold32)(struct c674x_cpu *cpu, const void *ci);
    void (*exec_cold16)(struct c674x_cpu *cpu, const void *ci);
    int (*handle_ctrl)(struct c674x_cpu *cpu,
                       uint8_t has_ctrl,
                       const void *ctrl_ci,
                       uint32_t next_pc,
                       uint8_t span);
    void (*accept_irq)(struct c674x_cpu *cpu, unsigned irq_num);
    uint64_t (*mmio_read)(struct c674x_cpu *cpu, uint32_t addr, unsigned size);
    void (*mmio_write)(struct c674x_cpu *cpu, uint32_t addr, unsigned size, uint64_t val);
    void (*on_l2_write)(struct c674x_cpu *cpu, uint32_t addr, unsigned size, uint64_t val);
    void (*write_reg32)(struct c674x_cpu *cpu, uint8_t slot, uint32_t val, uint32_t mask);
    void (*set_fault)(struct c674x_cpu *cpu, int status, uint32_t addr);
    void (*fp_slow_sp)(struct c674x_cpu *cpu, uint8_t op_kind,
                       uint32_t a, uint32_t b, uint8_t dst, uint8_t aux);
    void (*fp_slow_dpsp)(struct c674x_cpu *cpu, uint64_t raw, uint8_t dst, uint8_t aux);
    void (*check_l2_write)(struct c674x_cpu *cpu, uint32_t off, uint32_t size);
};

struct c674x_aot_module_info {
    uint32_t abi_magic;
    uint32_t packets_compiled;
    uint32_t sploops_compiled;
    uint32_t chunks_compiled;
    uint32_t cold_insns;
    uint64_t code_page_mask[C674X_CODE_PG_WORDS];
    const uint64_t *code_hw_mask;
    const uint64_t *pkt_hw_mask;
};

#define AOT_ABI_MAGIC 0x46543836u

typedef void (*aot_get_info_fn)(struct c674x_aot_module_info *out);
typedef int (*aot_run_fn)(struct c674x_cpu *cpu, const struct c674x_aot_rt *rt);

struct c674x_aot {
    struct c674x_cpu *cpu;
    void *dl_handle;
    aot_run_fn mod_run;
    const uint64_t *code_hw_mask;
    struct c674x_aot_rt rt;
    struct c674x_aot_stats stats;
};

/* ---- Freestanding SHA-256 (FIPS 180-4) ---- */

struct aot_sha256 {
    uint32_t state[8];
    uint64_t bits;
    uint8_t buf[64];
    size_t len;
};

static uint32_t sha_rotr(uint32_t x, unsigned n)
{
    return (x >> n) | (x << (32u - n));
}

static void sha_transform(struct aot_sha256 *s, const uint8_t block[64])
{
    static const uint32_t k[64] = {
        0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u,
        0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
        0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
        0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
        0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
        0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
        0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
        0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
        0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
        0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
        0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u,
        0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
        0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u,
        0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
        0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
        0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
    };
    uint32_t w[64];
    uint32_t a, b, c, d, e, f, g, h;
    unsigned i;

    for (i = 0u; i < 16u; ++i) {
        w[i] = ((uint32_t)block[i * 4u] << 24)
             | ((uint32_t)block[i * 4u + 1u] << 16)
             | ((uint32_t)block[i * 4u + 2u] << 8)
             | ((uint32_t)block[i * 4u + 3u]);
    }
    for (i = 16u; i < 64u; ++i) {
        uint32_t s0 = sha_rotr(w[i - 15u], 7u) ^ sha_rotr(w[i - 15u], 18u) ^ (w[i - 15u] >> 3);
        uint32_t s1 = sha_rotr(w[i - 2u], 17u) ^ sha_rotr(w[i - 2u], 19u) ^ (w[i - 2u] >> 10);
        w[i] = w[i - 16u] + s0 + w[i - 7u] + s1;
    }
    a = s->state[0]; b = s->state[1]; c = s->state[2]; d = s->state[3];
    e = s->state[4]; f = s->state[5]; g = s->state[6]; h = s->state[7];
    for (i = 0u; i < 64u; ++i) {
        uint32_t S1 = sha_rotr(e, 6u) ^ sha_rotr(e, 11u) ^ sha_rotr(e, 25u);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t t1 = h + S1 + ch + k[i] + w[i];
        uint32_t S0 = sha_rotr(a, 2u) ^ sha_rotr(a, 13u) ^ sha_rotr(a, 22u);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t t2 = S0 + maj;
        h = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    s->state[0] += a; s->state[1] += b; s->state[2] += c; s->state[3] += d;
    s->state[4] += e; s->state[5] += f; s->state[6] += g; s->state[7] += h;
}

static void sha_init(struct aot_sha256 *s)
{
    s->state[0] = 0x6a09e667u; s->state[1] = 0xbb67ae85u;
    s->state[2] = 0x3c6ef372u; s->state[3] = 0xa54ff53au;
    s->state[4] = 0x510e527fu; s->state[5] = 0x9b05688cu;
    s->state[6] = 0x1f83d9abu; s->state[7] = 0x5be0cd19u;
    s->bits = 0u;
    s->len = 0u;
}

static void sha_update(struct aot_sha256 *s, const void *data, size_t n)
{
    const uint8_t *p = (const uint8_t *)data;
    while (n > 0u) {
        size_t take = 64u - s->len;
        if (take > n) take = n;
        memcpy(s->buf + s->len, p, take);
        s->len += take;
        p += take;
        n -= take;
        if (s->len == 64u) {
            sha_transform(s, s->buf);
            s->bits += 512u;
            s->len = 0u;
        }
    }
}

static void sha_update_u32(struct aot_sha256 *s, uint32_t v)
{
    uint8_t b[4];
    b[0] = (uint8_t)v;
    b[1] = (uint8_t)(v >> 8);
    b[2] = (uint8_t)(v >> 16);
    b[3] = (uint8_t)(v >> 24);
    sha_update(s, b, 4u);
}

static void sha_final_hex(struct aot_sha256 *s, char hex_out[65])
{
    static const char hex[] = "0123456789abcdef";
    uint64_t total_bits = s->bits + (uint64_t)s->len * 8ULL;
    uint8_t pad = 0x80u;
    uint8_t zero = 0x00u;
    uint8_t len_be[8];
    unsigned i;

    sha_update(s, &pad, 1u);
    while (s->len != 56u) {
        sha_update(s, &zero, 1u);
    }
    for (i = 0u; i < 8u; ++i) {
        len_be[i] = (uint8_t)(total_bits >> ((7u - i) * 8u));
    }
    sha_update(s, len_be, 8u);
    for (i = 0u; i < 8u; ++i) {
        uint32_t v = s->state[i];
        hex_out[i * 8u + 0u] = hex[(v >> 28) & 0xfu];
        hex_out[i * 8u + 1u] = hex[(v >> 24) & 0xfu];
        hex_out[i * 8u + 2u] = hex[(v >> 20) & 0xfu];
        hex_out[i * 8u + 3u] = hex[(v >> 16) & 0xfu];
        hex_out[i * 8u + 4u] = hex[(v >> 12) & 0xfu];
        hex_out[i * 8u + 5u] = hex[(v >> 8) & 0xfu];
        hex_out[i * 8u + 6u] = hex[(v >> 4) & 0xfu];
        hex_out[i * 8u + 7u] = hex[v & 0xfu];
    }
    hex_out[64] = '\0';
}

/* ---- Runtime callbacks wired into struct c674x_aot_rt ---- */

static void aot_cpu_invalidate(struct c674x_cpu *cpu);

static void aot_cpu_check_l2_write(struct c674x_cpu *cpu, uint32_t off, uint32_t size)
{
    struct c674x_aot *aot = (struct c674x_aot *)cpu->aot_ctx;
    uint32_t hw0, hw1, hw;
    if (aot == NULL || aot->code_hw_mask == NULL || aot->stats.dirty || size == 0u) return;
    hw0 = off >> 1;
    hw1 = (off + size - 1u) >> 1;
    if (hw1 >= C674X_L2_HW_COUNT) hw1 = C674X_L2_HW_COUNT - 1u;
    for (hw = hw0; hw <= hw1; ++hw) {
        if ((aot->code_hw_mask[hw >> 6] & (1ULL << (hw & 63u))) != 0ULL) {
            c674x_cache_invalidate(cpu);
            return;
        }
    }
}

static void rt_exec_cold32(struct c674x_cpu *cpu, const void *ci)
{
    c674x_rt_exec_cold32(cpu, (const struct c674x_insn *)ci);
}

static void rt_exec_cold16(struct c674x_cpu *cpu, const void *ci)
{
    c674x_rt_exec_cold16(cpu, (const struct c674x_insn *)ci);
}

static int rt_handle_ctrl(struct c674x_cpu *cpu,
                          uint8_t has_ctrl,
                          const void *ctrl_ci,
                          uint32_t next_pc,
                          uint8_t span)
{
    return c674x_rt_handle_ctrl(cpu, has_ctrl, (const struct c674x_insn *)ctrl_ci, next_pc, span);
}

static void rt_accept_irq(struct c674x_cpu *cpu, unsigned irq_num)
{
    c674x_rt_accept_irq(cpu, irq_num);
}

static uint64_t rt_mmio_read(struct c674x_cpu *cpu, uint32_t addr, unsigned size)
{
    if (cpu->bus.mmio_read != NULL) {
        return cpu->bus.mmio_read(cpu->bus.ctx, addr, size);
    }
    return 0u;
}

static void rt_mmio_write(struct c674x_cpu *cpu, uint32_t addr, unsigned size, uint64_t val)
{
    if (cpu->bus.mmio_write != NULL) {
        cpu->bus.mmio_write(cpu->bus.ctx, addr, size, val);
    }
}

static void rt_on_l2_write(struct c674x_cpu *cpu, uint32_t addr, unsigned size, uint64_t val)
{
    if (cpu->bus.on_l2_write != NULL) {
        cpu->bus.on_l2_write(cpu->bus.ctx, addr, size, val);
    }
}

static void rt_write_reg32(struct c674x_cpu *cpu, uint8_t slot, uint32_t val, uint32_t mask)
{
    c674x_write_reg32(cpu, slot, val, mask);
}

static void rt_set_fault(struct c674x_cpu *cpu, int status, uint32_t addr)
{
    c674x_set_fault(cpu, (enum c674x_status)status, addr);
}

static void rt_fp_slow_sp(struct c674x_cpu *cpu, uint8_t op_kind,
                          uint32_t a, uint32_t b, uint8_t dst, uint8_t aux)
{
    c674x_rt_fp_slow_sp(cpu, op_kind, a, b, dst, aux);
}

static void rt_fp_slow_dpsp(struct c674x_cpu *cpu, uint64_t raw, uint8_t dst, uint8_t aux)
{
    c674x_rt_fp_slow_dpsp(cpu, raw, dst, aux);
}

static void rt_check_l2_write(struct c674x_cpu *cpu, uint32_t off, uint32_t size)
{
    c674x_rt_check_l2_write(cpu, off, size);
}

/* ---- Core hooks attached to struct c674x_cpu ---- */

static void aot_cpu_invalidate(struct c674x_cpu *cpu)
{
    struct c674x_aot *aot = (struct c674x_aot *)cpu->aot_ctx;
    uint32_t i;
    cpu->aot_run = NULL;
    cpu->aot_check_l2_write = NULL;
    cpu->aot_pkt_hw_mask = NULL;
    for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
        cpu->aot_code_page_mask[i] = 0ULL;
    }
    if (aot != NULL) {
        aot->stats.dirty = 1;
    }
}

static int aot_cpu_run(struct c674x_cpu *cpu, uint64_t cycle_limit)
{
    struct c674x_aot *aot = (struct c674x_aot *)cpu->aot_ctx;
    int rc;
    (void)cycle_limit;
    if (aot == NULL || aot->mod_run == NULL || aot->stats.dirty) {
        return -1;
    }
    aot->stats.aot_entries++;
    rc = aot->mod_run(cpu, &aot->rt);
    if (rc == -1) {
        aot->stats.fallbacks++;
    }
    return rc;
}

/* ---- Filesystem & Compiler Helpers ---- */

static int aot_mkdir_one(const char *path)
{
#if defined(_WIN32)
    if (_mkdir(path) == 0 || errno == EEXIST) return 1;
    return 0;
#else
    if (mkdir(path, 0700) == 0 || errno == EEXIST) return 1;
    return 0;
#endif
}

static int aot_mkdir_p(const char *path)
{
    char tmp[512];
    size_t len = strlen(path);
    size_t i;
    if (len == 0u || len >= sizeof(tmp)) return 0;
    memcpy(tmp, path, len + 1u);
    for (i = 1u; i < len; ++i) {
        if (tmp[i] == '/' || tmp[i] == '\\') {
            char saved = tmp[i];
            tmp[i] = '\0';
            (void)aot_mkdir_one(tmp);
            tmp[i] = saved;
        }
    }
    return aot_mkdir_one(tmp);
}

static int aot_file_exists(const char *path)
{
#if defined(_WIN32)
    DWORD attr = GetFileAttributesA(path);
    return (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY) == 0);
#else
    struct stat st;
    return (stat(path, &st) == 0 && S_ISREG(st.st_mode));
#endif
}

static void aot_resolve_cache_root(const struct c674x_aot_options *opts, char out[384])
{
    const char *env;
    if (opts != NULL && opts->cache_dir != NULL && opts->cache_dir[0] != '\0') {
        snprintf(out, 384u, "%s", opts->cache_dir);
        return;
    }
    env = getenv("FT891_AOT_CACHE_DIR");
    if (env != NULL && env[0] != '\0') {
        snprintf(out, 384u, "%s", env);
        return;
    }
#if defined(_WIN32)
    env = getenv("LOCALAPPDATA");
    if (env != NULL && env[0] != '\0') {
        snprintf(out, 384u, "%s\\ft891sim-aot", env);
        return;
    }
    env = getenv("TEMP");
    if (env != NULL && env[0] != '\0') {
        snprintf(out, 384u, "%s\\ft891sim-aot", env);
        return;
    }
    snprintf(out, 384u, "ft891sim-aot");
#else
    env = getenv("XDG_CACHE_HOME");
    if (env != NULL && env[0] != '\0') {
        snprintf(out, 384u, "%s/ft891sim-aot", env);
        return;
    }
    env = getenv("HOME");
    if (env != NULL && env[0] != '\0') {
        snprintf(out, 384u, "%s/.cache/ft891sim-aot", env);
        return;
    }
    env = getenv("TMPDIR");
    if (env != NULL && env[0] != '\0') {
        snprintf(out, 384u, "%s/ft891sim-aot", env);
        return;
    }
    snprintf(out, 384u, "/tmp/ft891sim-aot");
#endif
}

struct aot_compiler_spec {
    char cmd[128];
    char subcmd[16];
};

static int aot_is_executable_in_path(const char *name)
{
#if defined(_WIN32)
    (void)name;
    return 1;
#else
    const char *path_env;
    const char *p;
    char full[512];
    if (strchr(name, '/') != NULL) {
        return access(name, X_OK) == 0;
    }
    path_env = getenv("PATH");
    if (path_env == NULL) return 0;
    p = path_env;
    while (*p != '\0') {
        const char *colon = strchr(p, ':');
        size_t dlen = (colon != NULL) ? (size_t)(colon - p) : strlen(p);
        if (dlen > 0u && dlen + strlen(name) + 2u < sizeof(full)) {
            memcpy(full, p, dlen);
            full[dlen] = '/';
            strcpy(full + dlen + 1u, name);
            if (access(full, X_OK) == 0) return 1;
        }
        if (colon == NULL) break;
        p = colon + 1;
    }
    return 0;
#endif
}

static int aot_detect_compiler(const struct c674x_aot_options *opts, struct aot_compiler_spec *out)
{
    const char *cand = NULL;
    memset(out, 0, sizeof(*out));
    if (opts != NULL && opts->cc_path != NULL && opts->cc_path[0] != '\0') {
        cand = opts->cc_path;
    } else if ((cand = getenv("FT891_AOT_CC")) != NULL && cand[0] != '\0') {
        /* use env */
    } else if ((cand = getenv("CC")) != NULL && cand[0] != '\0') {
        /* use CC */
    } else {
        cand = NULL;
    }

    if (cand != NULL) {
        const char *sp = strchr(cand, ' ');
        if (sp != NULL) {
            size_t n = (size_t)(sp - cand);
            if (n >= sizeof(out->cmd)) n = sizeof(out->cmd) - 1u;
            memcpy(out->cmd, cand, n);
            out->cmd[n] = '\0';
            while (*sp == ' ') sp++;
            snprintf(out->subcmd, sizeof(out->subcmd), "%s", sp);
        } else {
            snprintf(out->cmd, sizeof(out->cmd), "%s", cand);
            if (strcmp(out->cmd, "zig") == 0) {
                snprintf(out->subcmd, sizeof(out->subcmd), "cc");
            }
        }
        return aot_is_executable_in_path(out->cmd);
    }

    if (aot_is_executable_in_path("cc")) {
        snprintf(out->cmd, sizeof(out->cmd), "cc");
        return 1;
    }
    if (aot_is_executable_in_path("clang")) {
        snprintf(out->cmd, sizeof(out->cmd), "clang");
        return 1;
    }
    if (aot_is_executable_in_path("gcc")) {
        snprintf(out->cmd, sizeof(out->cmd), "gcc");
        return 1;
    }
    if (aot_is_executable_in_path("zig")) {
        snprintf(out->cmd, sizeof(out->cmd), "zig");
        snprintf(out->subcmd, sizeof(out->subcmd), "cc");
        return 1;
    }
    return 0;
}

static int aot_run_proc(char *const argv[], int verbose)
{
#if defined(_WIN32)
    (void)verbose;
    return _spawnvp(_P_WAIT, argv[0], (const char *const *)argv) == 0;
#else
    pid_t pid = fork();
    int status = 0;
    if (pid < 0) return 0;
    if (pid == 0) {
        if (!verbose) {
            FILE *devnull = fopen("/dev/null", "wb");
            if (devnull != NULL) {
                (void)dup2(fileno(devnull), STDERR_FILENO);
                (void)dup2(fileno(devnull), STDOUT_FILENO);
                fclose(devnull);
            }
        }
        execvp(argv[0], argv);
        _exit(127);
    }
    while (waitpid(pid, &status, 0) < 0) {
        if (errno != EINTR) return 0;
    }
    return WIFEXITED(status) && WEXITSTATUS(status) == 0;
#endif
}

/* ---- Static CFG & SPLOOP Discovery ---- */

struct aot_pkt_rec {
    uint32_t pc;
    uint32_t next_pc;
    uint8_t op_count;
    uint8_t span;
    uint8_t has_ctrl;
    uint32_t cold_base;
    uint32_t ctrl_cold_idx;
    struct c674x_op ops[16];
};

struct aot_work_item {
    uint32_t pc;
    int8_t delay_rem;
};

struct aot_discover {
    struct aot_pkt_rec *pkts;
    uint32_t pkt_count;
    uint32_t pkt_cap;

    struct c674x_insn *cold;
    uint32_t cold_count;
    uint32_t cold_cap;

    struct c674x_sploop_tpl *sploops;
    uint32_t sploop_cold_base[AOT_MAX_SPLOOPS];
    uint32_t sploop_count;

    uint64_t code_page_mask[C674X_CODE_PG_WORDS];
    uint64_t code_hw_mask[AOT_HW_MASK_WORDS];
    uint32_t max_code_off;
    uint32_t istp_bases[16];
    uint32_t istp_count;

    uint8_t *vis;
    uint8_t *is_target;
    struct aot_work_item *queue;
    uint32_t q_head;
    uint32_t q_tail;
    uint32_t q_cap;
};

static uint32_t disc_read_u32(const struct c674x_cpu *cpu, uint32_t addr)
{
    uint32_t off = addr - cpu->bus.l2_base;
    if (off + 4u > cpu->bus.l2_size) return 0u;
    {
        const uint8_t *p = cpu->bus.l2_ram + off;
        return (uint32_t)p[0] | ((uint32_t)p[1] << 8)
             | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
    }
}

static void disc_mark_code_bytes(struct aot_discover *d, const struct c674x_cpu *cpu,
                                 uint32_t addr, uint32_t size)
{
    uint32_t off = addr - cpu->bus.l2_base;
    uint32_t hw0, hw1, hw;
    uint32_t pg0, pg1;
    if (size == 0u || off >= cpu->bus.l2_size) return;
    if (off + size > cpu->bus.l2_size) size = cpu->bus.l2_size - off;
    if (off + size > d->max_code_off) d->max_code_off = off + size;
    pg0 = off >> 9;
    pg1 = (off + size - 1u) >> 9;
    if (pg0 < 512u) d->code_page_mask[pg0 >> 6] |= (1ULL << (pg0 & 63u));
    if (pg1 < 512u) d->code_page_mask[pg1 >> 6] |= (1ULL << (pg1 & 63u));
    hw0 = off >> 1;
    hw1 = (off + size - 1u) >> 1;
    if (hw1 >= C674X_L2_HW_COUNT) hw1 = C674X_L2_HW_COUNT - 1u;
    for (hw = hw0; hw <= hw1; ++hw) {
        d->code_hw_mask[hw >> 6] |= (1ULL << (hw & 63u));
    }
}

static void disc_mark_insn_addr(struct aot_discover *d, const struct c674x_cpu *cpu, uint32_t addr)
{
    uint32_t base = addr & ~31u;
    uint32_t off_in_fp = addr - base;
    uint32_t hdr = disc_read_u32(cpu, base + 28u);
    uint32_t len = 4u;
    /* Always track word 7 of every discovered fetch packet: fetch_packet() consults it
     * to check for a 0xe compact-packet header tag even if it was not a header initially. */
    disc_mark_code_bytes(d, cpu, base + 28u, 4u);
    if ((hdr >> 28) == 0xeu) {
        if (off_in_fp < 28u && (((hdr >> (21u + (off_in_fp >> 2))) & 1u) != 0u)) {
            len = 2u;
        }
    }
    disc_mark_code_bytes(d, cpu, addr, len);
}

static void disc_enqueue(struct aot_discover *d, const struct c674x_cpu *cpu,
                         uint32_t pc, int8_t delay_rem)
{
    uint32_t off = pc - cpu->bus.l2_base;
    uint32_t hw;
    uint8_t want;
    if (off >= cpu->bus.l2_size || (off & 1u) != 0u) return;
    hw = off >> 1;
    if (hw >= C674X_L2_HW_COUNT) return;
    if (delay_rem < 0) d->is_target[hw] = 1u;
    want = (delay_rem < 0) ? 2u : 1u;
    if (d->vis[hw] >= want) return;
    d->vis[hw] = want;
    if (d->q_tail < d->q_cap) {
        d->queue[d->q_tail].pc = pc;
        d->queue[d->q_tail].delay_rem = delay_rem;
        d->q_tail++;
    }
}

static uint32_t disc_add_cold(struct aot_discover *d, const struct c674x_insn *ci)
{
    if (d->cold_count >= d->cold_cap) {
        uint32_t ncap = (d->cold_cap == 0u) ? 4096u : d->cold_cap * 2u;
        struct c674x_insn *nb = (struct c674x_insn *)realloc(d->cold, (size_t)ncap * sizeof(*nb));
        if (nb == NULL) return 0xffffffffu;
        d->cold = nb;
        d->cold_cap = ncap;
    }
    d->cold[d->cold_count] = *ci;
    return d->cold_count++;
}

static int disc_add_pkt(struct aot_discover *d, const struct aot_pkt_rec *rec)
{
    if (d->pkt_count >= d->pkt_cap) {
        uint32_t ncap = (d->pkt_cap == 0u) ? 4096u : d->pkt_cap * 2u;
        struct aot_pkt_rec *nb;
        if (ncap > AOT_DISCOVER_CAP) ncap = AOT_DISCOVER_CAP;
        if (d->pkt_count >= ncap) return 0;
        nb = (struct aot_pkt_rec *)realloc(d->pkts, (size_t)ncap * sizeof(*nb));
        if (nb == NULL) return 0;
        d->pkts = nb;
        d->pkt_cap = ncap;
    }
    d->pkts[d->pkt_count++] = *rec;
    return 1;
}

static int disc_has_sploop(const struct aot_discover *d, uint32_t body_pc, uint8_t ii)
{
    uint32_t i;
    for (i = 0u; i < d->sploop_count; ++i) {
        if (d->sploops[i].body_start_pc == body_pc && d->sploops[i].ii == ii) return 1;
    }
    return 0;
}

static int cmp_pkt_pc(const void *a, const void *b)
{
    const struct aot_pkt_rec *pa = (const struct aot_pkt_rec *)a;
    const struct aot_pkt_rec *pb = (const struct aot_pkt_rec *)b;
    if (pa->pc < pb->pc) return -1;
    if (pa->pc > pb->pc) return 1;
    return 0;
}

static void disc_seed_istp(struct aot_discover *d, const struct c674x_cpu *cpu, uint32_t istp_val)
{
    uint32_t base = istp_val & 0xfffffc00u;
    uint32_t n;
    if (d->istp_count < 16u) {
        int dup = 0;
        for (n = 0u; n < d->istp_count; ++n) if (d->istp_bases[n] == base) dup = 1;
        if (!dup) d->istp_bases[d->istp_count++] = base;
    }
    for (n = 0u; n < 16u; ++n) {
        uint32_t vpc = base + n * 32u;
        if (disc_read_u32(cpu, vpc) != 0u) {
            disc_enqueue(d, cpu, vpc, -1);
        }
    }
}

static int aot_discover_code(struct c674x_cpu *cpu, uint32_t entry_pc, struct aot_discover *d)
{
    uint8_t *recorded;

    memset(d, 0, sizeof(*d));
    d->vis = (uint8_t *)calloc(C674X_L2_HW_COUNT, 1u);
    d->is_target = (uint8_t *)calloc(C674X_L2_HW_COUNT, 1u);
    recorded = (uint8_t *)calloc(C674X_L2_HW_COUNT, 1u);
    d->q_cap = 262144u;
    d->queue = (struct aot_work_item *)malloc((size_t)d->q_cap * sizeof(*d->queue));
    d->sploops = (struct c674x_sploop_tpl *)calloc(AOT_MAX_SPLOOPS, sizeof(*d->sploops));
    if (d->vis == NULL || d->is_target == NULL || recorded == NULL || d->queue == NULL || d->sploops == NULL) {
        free(recorded);
        return 0;
    }

    disc_enqueue(d, cpu, entry_pc, -1);
    disc_seed_istp(d, cpu, cpu->ctrl[C674X_CTRL_ISTP]);

    while (d->q_head < d->q_tail) {
        struct aot_work_item item = d->queue[d->q_head++];
        uint32_t pc = item.pc;
        int8_t delay_rem = item.delay_rem;
        uint32_t cval[64];
        uint8_t cvalid[64];
        unsigned steps = 0u;
        unsigned zero_run = 0u;

        memset(cval, 0, sizeof(cval));
        memset(cvalid, 0, sizeof(cvalid));

        while (steps < 2048u) {
            uint32_t off = pc - cpu->bus.l2_base;
            uint32_t hw;
            struct c674x_decoded_pkt dpkt;
            int uncond_term = 0;
            uint8_t k;

            if (off >= cpu->bus.l2_size || (off & 1u) != 0u) break;
            hw = off >> 1;
            if (hw >= C674X_L2_HW_COUNT) break;

            if ((pc & 3u) == 0u && disc_read_u32(cpu, pc) == 0u) {
                if (++zero_run >= 8u) break;
            } else {
                zero_run = 0u;
            }

            if (steps > 0u) {
                uint8_t want = (delay_rem < 0) ? 2u : 1u;
                if (d->vis[hw] >= want) break;
                d->vis[hw] = want;
            }
            steps++;

            if (!c674x_decode_packet_ops(cpu, pc, &dpkt)) {
                break;
            }

            if (!recorded[hw]) {
                struct aot_pkt_rec rec;
                memset(&rec, 0, sizeof(rec));
                rec.pc = dpkt.pc;
                rec.next_pc = dpkt.next_pc;
                rec.op_count = dpkt.op_count;
                rec.span = dpkt.span;
                rec.has_ctrl = dpkt.has_ctrl;
                rec.cold_base = d->cold_count;
                rec.ctrl_cold_idx = 0xffffffffu;

                for (k = 0u; k < dpkt.cold_count; ++k) {
                    if (disc_add_cold(d, &dpkt.cold_insns[k]) == 0xffffffffu) {
                        free(recorded);
                        return 0;
                    }
                }
                if (dpkt.has_ctrl != 0u) {
                    rec.ctrl_cold_idx = disc_add_cold(d, &dpkt.ctrl_insn);
                    if (rec.ctrl_cold_idx == 0xffffffffu) {
                        free(recorded);
                        return 0;
                    }
                }
                for (k = 0u; k < dpkt.op_count; ++k) {
                    rec.ops[k] = dpkt.ops[k];
                    if (rec.ops[k].op == C674X_OP_COLD32 || rec.ops[k].op == C674X_OP_COLD16) {
                        rec.ops[k].imm = rec.cold_base + dpkt.ops[k].imm;
                    }
                }
                if (!disc_add_pkt(d, &rec)) {
                    break;
                }
                recorded[hw] = 1u;
                for (k = 0u; k < dpkt.raw_count; ++k) {
                    disc_mark_insn_addr(d, cpu, dpkt.insn_addrs[k]);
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
                    /* ADDKPC decodes as MVK with an L2 code address (16-bit MVK is always < 0x10000 or >= 0xffff8000). */
                    if (op->imm >= cpu->bus.l2_base &&
                        op->imm < cpu->bus.l2_base + cpu->bus.l2_size &&
                        (op->imm & 1u) == 0u) {
                        disc_enqueue(d, cpu, op->imm, -1);
                    }
                } else if (op->op == C674X_OP_MVKH && op->pred_reg == 0xffu) {
                    if (cvalid[op->dst]) {
                        cval[op->dst] = (cval[op->dst] & 0xffffu) | op->imm;
                    }
                } else if (op->op == C674X_OP_MV && op->pred_reg == 0xffu) {
                    if (cvalid[op->src2]) {
                        cval[op->dst] = cval[op->src2];
                        cvalid[op->dst] = 1u;
                    } else {
                        cvalid[op->dst] = 0u;
                    }
                } else if (op->op == C674X_OP_B_IMM) {
                    disc_enqueue(d, cpu, op->imm, -1);
                    if (op->pred_reg == 0xffu) uncond_term = 1;
                } else if (op->op == C674X_OP_CALLP) {
                    disc_enqueue(d, cpu, op->imm, -1);
                    disc_enqueue(d, cpu, dpkt.next_pc, -1);
                    cvalid[op->dst] = 0u;
                } else if (op->op == C674X_OP_B_REG) {
                    if (op->src2 != C674X_REG_B(3u) && cvalid[op->src2] &&
                        cval[op->src2] >= cpu->bus.l2_base &&
                        cval[op->src2] < cpu->bus.l2_base + cpu->bus.l2_size) {
                        disc_enqueue(d, cpu, cval[op->src2], -1);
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
                            disc_seed_istp(d, cpu, cval[s2x]);
                        }
                    }
                    if ((w & 0x00001ffcu) == 0x00001020u || (w & 0x00001ffcu) == 0x00000020u) {
                        uint32_t raw10 = (w >> 13) & 0x3ffu;
                        int32_t disp = (int32_t)(raw10 << 22) >> 22;
                        uint32_t tgt = (ci->addr & ~31u) + ((uint32_t)disp << 2);
                        disc_enqueue(d, cpu, tgt, -1);
                    }
                    if (((w & 0x0fffffffu) == 0x001800e2u || (w & 0x0fffffffu) == 0x001800e3u ||
                         (w & 0x0fffffffu) == 0x001c00e2u || (w & 0x0fffffffu) == 0x001c00e3u) &&
                        ci->pred_reg < 0) {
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
                            /* Scs10: 16-bit CALLP */
                            int32_t disp = (int32_t)(((uint32_t)(hw16 >> 6) & 0x3ffu) << 22) >> 22;
                            disc_enqueue(d, cpu, pce1 + ((uint32_t)disp << 2), -1);
                            disc_enqueue(d, cpu, ci->packet_next, -1);
                        } else if ((hw16 & 0xc000u) == 0xc000u) {
                            /* Sbu8 / Sbu8c */
                            uint32_t disp = (hw16 >> 6) & 0xffu;
                            disc_enqueue(d, cpu, pce1 + (disp << 1), -1);
                            if (j5 == 0u) uncond_term = 1;
                        } else {
                            /* Sbs7 / Sbs7c */
                            int32_t disp = (int32_t)(((uint32_t)(hw16 >> 6) & 0x7fu) << 25) >> 25;
                            disc_enqueue(d, cpu, pce1 + ((uint32_t)disp << 1), -1);
                            if (j5 == 0u) uncond_term = 1;
                        }
                    } else if ((hw16 & 0x187eu) == 0x006eu) {
                        /* Sx1b: 16-bit BNOP reg */
                        uncond_term = 1;
                    }
                    if (op->dst < 64u) cvalid[op->dst] = 0u;
                } else if (op->dst < 64u && !(op->op >= C674X_OP_STW_IMM && op->op <= C674X_OP_STDW_IMM)) {
                    cvalid[op->dst] = 0u;
                    if (op->op == C674X_OP_LDDW_IMM || op->op == C674X_OP_MPYSP2DP ||
                        op->op == C674X_OP_SPDP || op->op == C674X_OP_INTDP) {
                        if (op->dst + 1u < 64u) cvalid[op->dst + 1u] = 0u;
                    }
                }
            }

            if ((dpkt.has_ctrl & 2u) != 0u) {
                struct c674x_sploop_tpl tpl;
                if (c674x_decode_sploop_tpl(cpu, &dpkt.ctrl_insn, dpkt.next_pc, &tpl)) {
                    uint32_t cur_addr;
                    for (cur_addr = dpkt.next_pc; cur_addr < tpl.post_body_pc; cur_addr += 2u) {
                        disc_mark_code_bytes(d, cpu, cur_addr, 2u);
                    }
                    if (tpl.steady_ready && d->sploop_count < AOT_MAX_SPLOOPS &&
                        !disc_has_sploop(d, tpl.body_start_pc, tpl.ii)) {
                        uint32_t sidx = d->sploop_count;
                        uint8_t c;
                        d->sploop_cold_base[sidx] = d->cold_count;
                        for (c = 0u; c < tpl.loop_cold_count; ++c) {
                            if (disc_add_cold(d, &tpl.loop_cold[c]) == 0xffffffffu) {
                                free(recorded);
                                return 0;
                            }
                        }
                        d->sploops[sidx] = tpl;
                        d->sploop_count++;
                    }
                    pc = tpl.post_body_pc;
                    if (pc >= cpu->bus.l2_base && pc < cpu->bus.l2_base + cpu->bus.l2_size && (pc & 1u) == 0u) {
                        d->is_target[(pc - cpu->bus.l2_base) >> 1] = 1u;
                    }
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

    free(recorded);
    if (d->pkt_count > 1u) {
        qsort(d->pkts, d->pkt_count, sizeof(*d->pkts), cmp_pkt_pc);
    }
    return 1;
}

static void aot_discover_free(struct aot_discover *d)
{
    free(d->pkts);
    free(d->cold);
    free(d->sploops);
    free(d->vis);
    free(d->is_target);
    free(d->queue);
    memset(d, 0, sizeof(*d));
}

/* ---- C99 Code Generator (Register-Resident + Zero Address-Taking + Fast NOP/Branch) ---- */

struct aot_leaf_info {
    uint32_t pkt_idx;
    uint32_t pc;
    uint32_t count;
    uint32_t total_span;
    uint8_t br_reg;
    uint8_t preserves_breg;
};

static int emit_common_header(const char *path,
                              const struct c674x_cpu *cpu,
                              uint32_t max_code_off,
                              const uint64_t code_page_mask[C674X_CODE_PG_WORDS],
                              const struct aot_leaf_info *leaves,
                              uint32_t num_leaves)
{
    FILE *fp = fopen(path, "wb");
    uint32_t i;
    if (fp == NULL) return 0;

    fprintf(fp,
            "/* Auto-generated freestanding C99 AOT support header (do not commit). */\n"
            "#ifndef FT891SIM_AOT_COMMON_H\n"
            "#define FT891SIM_AOT_COMMON_H\n"
            "#include <stddef.h>\n"
            "#include <stdint.h>\n"
            "#include <string.h>\n\n"
            "#if defined(__GNUC__) || defined(__clang__)\n"
            "#define AOT_LIKELY(x)   __builtin_expect(!!(x), 1)\n"
            "#define AOT_UNLIKELY(x) __builtin_expect(!!(x), 0)\n"
            "#define AOT_NOINLINE    __attribute__((noinline))\n"
            "#define AOT_INLINE      static inline __attribute__((always_inline))\n"
            "#else\n"
            "#define AOT_LIKELY(x)   (x)\n"
            "#define AOT_UNLIKELY(x) (x)\n"
            "#define AOT_NOINLINE\n"
            "#define AOT_INLINE      static inline\n"
            "#endif\n\n"
            "#define AOT_ABI_MAGIC 0x%08xu\n"
            "#define AOT_L2_BASE 0x%08xu\n"
            "#define AOT_L2_SIZE 0x%08xu\n"
            "#define AOT_MAX_CODE_OFF 0x%08xu\n"
            "#define AOT_L2_HW_COUNT %uu\n"
            "#define AOT_WB_SLOT_CAP %uu\n"
            "#define AOT_BR_QUEUE_CAP %uu\n"
            "#define AOT_CODE_PG_WORDS %uu\n"
            "#define AOT_HW_MASK_WORDS %uu\n"
            "#define AOT_INSN_U32S %uu\n\n",
            AOT_ABI_MAGIC,
            cpu->bus.l2_base,
            cpu->bus.l2_size,
            max_code_off,
            C674X_L2_HW_COUNT,
            C674X_WB_SLOT_CAP,
            C674X_BR_QUEUE_CAP,
            C674X_CODE_PG_WORDS,
            AOT_HW_MASK_WORDS,
            (unsigned)((sizeof(struct c674x_insn) + 3u) / 4u));

    fprintf(fp,
            "#define OFF_GPR              %zuu\n"
            "#define OFF_CTRL             %zuu\n"
            "#define OFF_PIPE_ILC         %zuu\n"
            "#define OFF_PC               %zuu\n"
            "#define OFF_CYCLE            %zuu\n"
            "#define OFF_ACTIVE_CYCLES    %zuu\n"
            "#define OFF_PACKETS_EXECUTED %zuu\n"
            "#define OFF_NOP_REMAINING    %zuu\n"
            "#define OFF_STATUS           %zuu\n"
            "#define OFF_IN_IDLE          %zuu\n"
            "#define OFF_WATCH_PC         %zuu\n"
            "#define OFF_WATCH_PC_HIT     %zuu\n"
            "#define OFF_STOP_ON_BP       %zuu\n"
            "#define OFF_BP_PC            %zuu\n"
            "#define OFF_GUARD_PC_MIN     %zuu\n"
            "#define OFF_GUARD_PC_MAX     %zuu\n"
            "#define OFF_GUARD_PC_COUNT   %zuu\n"
            "#define OFF_RUN_LIMIT        %zuu\n"
            "#define OFF_WB               %zuu\n"
            "#define SIZEOF_WB_SLOT       %zuu\n"
            "#define OFF_WB_REG           %zuu\n"
            "#define OFF_WB_VAL           %zuu\n"
            "#define OFF_WB_MASK          %zuu\n"
            "#define OFF_WB_COUNT         %zuu\n"
            "#define OFF_WB_HAS_SLOW      %zuu\n"
            "#define OFF_WB_MASK_BITS     %zuu\n"
            "#define OFF_WB_SLOW_MASK     %zuu\n"
            "#define OFF_TOTAL_PENDING_WB %zuu\n"
            "#define OFF_DEFERRED_COUNT   %zuu\n"
            "#define OFF_BR_CYCLE         %zuu\n"
            "#define OFF_BR_TARGET        %zuu\n"
            "#define OFF_BR_COUNT         %zuu\n"
            "#define OFF_LOOP_ACTIVE      %zuu\n"
            "#define OFF_LOOP_KIND        %zuu\n"
            "#define OFF_LOOP_II          %zuu\n"
            "#define OFF_LOOP_PRED_REG    %zuu\n"
            "#define OFF_LOOP_PRED_INV    %zuu\n"
            "#define OFF_LOOP_INIT_ZERO   %zuu\n"
            "#define OFF_LOOP_POST_START  %zuu\n"
            "#define OFF_LOOP_DYNLEN      %zuu\n"
            "#define OFF_LOOP_STEADY_RDY  %zuu\n"
            "#define OFF_LOOP_PH          %zuu\n"
            "#define OFF_LOOP_POST_PC     %zuu\n"
            "#define OFF_LOOP_FETCH_DELAY %zuu\n"
            "#define OFF_LOOP_T           %zuu\n"
            "#define OFF_LOOP_ILC         %zuu\n"
            "#define OFF_LOOP_FINAL_ITER  %zuu\n"
            "#define OFF_LOOP_DRAIN_END   %zuu\n"
            "#define OFF_LOOP_FIRST_POST  %zuu\n"
            "#define OFF_LOOP_POST_NOP    %zuu\n"
            "#define OFF_LOOP_TPL         %zuu\n"
            "#define OFF_TPL_BODY_PC      %zuu\n"
            "#define OFF_CACHE            %zuu\n"
            "#define OFF_CACHE_CODE_PG    %zuu\n"
            "#define OFF_AOT_CODE_PG      %zuu\n"
            "#define OFF_AOT_RUN          %zuu\n"
            "#define OFF_BUS_L2_RAM       %zuu\n"
            "#define OFF_BUS_ON_L2_WRITE  %zuu\n"
            "#define OFF_BUS_WATCH_LO     %zuu\n"
            "#define OFF_BUS_WATCH_HI     %zuu\n"
            "#define OFF_BUS_WATCH2_LO    %zuu\n"
            "#define OFF_BUS_WATCH2_HI    %zuu\n\n",
            offsetof(struct c674x_cpu, gpr),
            offsetof(struct c674x_cpu, ctrl),
            offsetof(struct c674x_cpu, pipe_ilc),
            offsetof(struct c674x_cpu, pc),
            offsetof(struct c674x_cpu, cycle),
            offsetof(struct c674x_cpu, active_cycles),
            offsetof(struct c674x_cpu, packets_executed),
            offsetof(struct c674x_cpu, nop_remaining),
            offsetof(struct c674x_cpu, status),
            offsetof(struct c674x_cpu, in_idle),
            offsetof(struct c674x_cpu, watch_pc),
            offsetof(struct c674x_cpu, watch_pc_hit),
            offsetof(struct c674x_cpu, stop_on_breakpoint),
            offsetof(struct c674x_cpu, breakpoint_pc),
            offsetof(struct c674x_cpu, guard_pc_min),
            offsetof(struct c674x_cpu, guard_pc_max),
            offsetof(struct c674x_cpu, guard_pc_count),
            offsetof(struct c674x_cpu, run_limit),
            offsetof(struct c674x_cpu, wb),
            sizeof(struct c674x_wb_slot),
            offsetof(struct c674x_wb_slot, reg),
            offsetof(struct c674x_wb_slot, val),
            offsetof(struct c674x_wb_slot, mask),
            offsetof(struct c674x_wb_slot, count),
            offsetof(struct c674x_wb_slot, has_slow),
            offsetof(struct c674x_cpu, wb_mask),
            offsetof(struct c674x_cpu, wb_slow_mask),
            offsetof(struct c674x_cpu, total_pending_wb),
            offsetof(struct c674x_cpu, deferred_count),
            offsetof(struct c674x_cpu, br_cycle),
            offsetof(struct c674x_cpu, br_target),
            offsetof(struct c674x_cpu, br_count),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, active),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, kind),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, ii),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, pred_reg),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, pred_inv),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, initially_zero),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, post_body_started),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, dynlen),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, steady_ready),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, ph),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, post_body_pc),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, fetch_delay),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, t),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, ilc),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, final_iteration),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, drain_end),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, first_post_body_cycle),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, post_body_nop_remaining),
            offsetof(struct c674x_cpu, loop) + offsetof(struct c674x_active_loop, tpl),
            offsetof(struct c674x_sploop_tpl, body_start_pc),
            offsetof(struct c674x_cpu, cache),
            offsetof(struct c674x_pkt_cache, code_page_mask),
            offsetof(struct c674x_cpu, aot_code_page_mask),
            offsetof(struct c674x_cpu, aot_run),
            offsetof(struct c674x_cpu, bus) + offsetof(struct c674x_bus, l2_ram),
            offsetof(struct c674x_cpu, bus) + offsetof(struct c674x_bus, on_l2_write),
            offsetof(struct c674x_cpu, bus) + offsetof(struct c674x_bus, watch_write_lo),
            offsetof(struct c674x_cpu, bus) + offsetof(struct c674x_bus, watch_write_hi),
            offsetof(struct c674x_cpu, bus) + offsetof(struct c674x_bus, watch_write2_lo),
            offsetof(struct c674x_cpu, bus) + offsetof(struct c674x_bus, watch_write2_hi));

    fprintf(fp,
            "#define CTRL_AMR   %uu\n"
            "#define CTRL_CSR   %uu\n"
            "#define CTRL_IER   %uu\n"
            "#define CTRL_IFR   %uu\n"
            "#define CTRL_ILC   %uu\n"
            "#define CTRL_FADCR %uu\n"
            "#define CTRL_FMCR  %uu\n"
            "#define OP_ADDSP   %uu\n"
            "#define OP_SUBSP   %uu\n"
            "#define OP_MPYSP   %uu\n"
            "#define OP_MPYSP2DP %uu\n"
            "#define OP_SPDP    %uu\n"
            "#define OP_INTSP   %uu\n"
            "#define STATUS_OK  0u\n"
            "#define FAULT_PIPE %uu\n"
            "#define AOT_RET_SYNC     0\n"
            "#define AOT_RET_DISPATCH 1\n"
            "#define AOT_RET_STATUS   2\n"
            "#define AOT_RET_FALLBACK 3\n\n",
            C674X_CTRL_AMR, C674X_CTRL_CSR, C674X_CTRL_IER, C674X_CTRL_IFR,
            C674X_CTRL_ILC, C674X_CTRL_FADCR, C674X_CTRL_FMCR,
            C674X_OP_ADDSP, C674X_OP_SUBSP, C674X_OP_MPYSP,
            C674X_OP_MPYSP2DP, C674X_OP_SPDP, C674X_OP_INTSP,
            C674X_FAULT_PIPELINE);

    fputs(
        "#define CPU_F(cpu, T, off) (*(T *)((uint8_t *)(cpu) + (off)))\n"
        "#define CPU_P(cpu, T, off) ((T *)((uint8_t *)(cpu) + (off)))\n"
        "#define WB_SLOT(cpu, idx)  ((uint8_t *)(cpu) + OFF_WB + (size_t)(idx) * SIZEOF_WB_SLOT)\n\n"
        "struct c674x_aot_rt {\n"
        "    void (*exec_cold32)(void *cpu, const void *ci);\n"
        "    void (*exec_cold16)(void *cpu, const void *ci);\n"
        "    int (*handle_ctrl)(void *cpu, uint8_t has_ctrl, const void *ctrl_ci, uint32_t next_pc, uint8_t span);\n"
        "    void (*accept_irq)(void *cpu, unsigned irq_num);\n"
        "    uint64_t (*mmio_read)(void *cpu, uint32_t addr, unsigned size);\n"
        "    void (*mmio_write)(void *cpu, uint32_t addr, unsigned size, uint64_t val);\n"
        "    void (*on_l2_write)(void *cpu, uint32_t addr, unsigned size, uint64_t val);\n"
        "    void (*write_reg32)(void *cpu, uint8_t slot, uint32_t val, uint32_t mask);\n"
        "    void (*set_fault)(void *cpu, int status, uint32_t addr);\n"
        "    void (*fp_slow_sp)(void *cpu, uint8_t op_kind, uint32_t a, uint32_t b, uint8_t dst, uint8_t aux);\n"
        "    void (*fp_slow_dpsp)(void *cpu, uint64_t raw, uint8_t dst, uint8_t aux);\n"
        "    void (*check_l2_write)(void *cpu, uint32_t off, uint32_t size);\n"
        "};\n\n"
        "struct c674x_aot_module_info {\n"
        "    uint32_t abi_magic;\n"
        "    uint32_t packets_compiled;\n"
        "    uint32_t sploops_compiled;\n"
        "    uint32_t chunks_compiled;\n"
        "    uint32_t cold_insns;\n"
        "    uint64_t code_page_mask[AOT_CODE_PG_WORDS];\n"
        "    const uint64_t *code_hw_mask;\n"
        "    const uint64_t *pkt_hw_mask;\n"
        "};\n\n"
        "struct aot_exec_ctx {\n"
        "    uint64_t cyc;\n"
        "    uint64_t active;\n"
        "    uint64_t pkts;\n"
        "    uint64_t limit;\n"
        "    uint64_t next_br;\n"
        "    uint32_t pc;\n"
        "    uint32_t wlo;\n"
        "    uint32_t wlen;\n"
        "    uint32_t gmin;\n"
        "    uint32_t gmax;\n"
        "    uint16_t wbm;\n"
        "    uint8_t brc;\n"
        "    uint8_t irq_ready;\n"
        "    uint8_t has_trap;\n"
        "};\n\n"
        "extern const uint32_t aot_cold_words[][AOT_INSN_U32S];\n\n"
        "/* Outlined helpers (L1i-resident; never take address of hot chunk locals!) */\n"
        "extern uint16_t aot_wb_fast_fn(void *cpu, uint64_t cyc);\n"
        "extern uint32_t aot_wb_commit_fn(void *cpu, const struct c674x_aot_rt *rt, uint64_t cyc);\n"
        "extern uint16_t aot_sched_gpr_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                 uint64_t target_cyc, uint32_t slot, uint32_t val, uint32_t pc);\n"
        "extern uint8_t aot_sched_br_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                               uint64_t target_cyc, uint32_t target_pc, uint8_t brc);\n"
        "extern int aot_commit_wb_slow_fn(void *cpu, const struct c674x_aot_rt *rt, uint64_t cyc);\n"
        "extern uint32_t aot_check_br_fn(void *cpu, uint64_t cyc);\n"
        "extern int aot_advance_nop_slow_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                   struct aot_exec_ctx *ctx, uint32_t rem_nop, uint32_t *landed_pc);\n"
        "extern uint64_t aot_mmio_rd_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                               uint32_t addr, unsigned size, uint64_t cyc,\n"
        "                               uint64_t active, uint64_t pkts, uint32_t cur_pc);\n"
        "extern int aot_store_cold_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                             uint32_t addr, unsigned size, uint64_t val, uint64_t cyc,\n"
        "                             uint64_t active, uint64_t pkts, uint32_t cur_pc);\n"
        "extern int aot_exec_cold_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                            int is16, uint32_t cold_idx, uint64_t cyc,\n"
        "                            uint64_t active, uint64_t pkts, uint32_t cur_pc);\n"
        "extern void aot_fp_slow_sp_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                              uint8_t op_kind, uint32_t a, uint32_t b, uint8_t dst, uint8_t aux,\n"
        "                              uint64_t cyc, uint32_t cur_pc);\n"
        "extern void aot_fp_slow_dpsp_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                uint64_t raw, uint8_t dst, uint8_t aux,\n"
        "                                uint64_t cyc, uint32_t cur_pc);\n"
        "extern void aot_pipe_fault_fn(void *cpu, const struct c674x_aot_rt *rt, uint32_t addr);\n\n",
        fp);

    for (i = 0u; i < num_leaves; ++i) {
        fprintf(fp,
                "extern int aot_leaf_%08x(void *cpu, const struct c674x_aot_rt *rt,\n"
                "                         uint64_t cyc, uint64_t active, uint64_t pkts,\n"
                "                         uint32_t wlo, uint32_t wlen);\n",
                leaves[i].pc);
    }
    fprintf(fp, "\nstatic const uint64_t aot_pg_mask[AOT_CODE_PG_WORDS] = {");
    for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
        fprintf(fp, "%s0x%016" PRIx64 "ULL", (i > 0u) ? "," : "", code_page_mask[i]);
    }
    fprintf(fp, "};\n\n");

    fputs(
        "AOT_INLINE uint32_t aot_f32_to_u32(float f) { uint32_t u; memcpy(&u, &f, 4u); return u; }\n"
        "AOT_INLINE float aot_u32_to_f32(uint32_t u) { float f; memcpy(&f, &u, 4u); return f; }\n"
        "AOT_INLINE uint64_t aot_f64_to_u64(double d) { uint64_t u; memcpy(&u, &d, 8u); return u; }\n"
        "AOT_INLINE double aot_u64_to_f64(uint64_t u) { double d; memcpy(&d, &u, 8u); return d; }\n"
        "AOT_INLINE int aot_sp_fast(uint32_t u) {\n"
        "    uint32_t a = u & 0x7fffffffu;\n"
        "    return (a == 0u) || ((a - 0x00800000u) < 0x7f000000u);\n"
        "}\n"
        "AOT_INLINE int aot_dp_fast(uint64_t u) {\n"
        "    uint64_t a = u & 0x7fffffffffffffffULL;\n"
        "    return (a == 0ULL) || ((a - 0x0010000000000000ULL) < 0x7fe0000000000000ULL);\n"
        "}\n"
        "AOT_INLINE uint32_t aot_sp_bad(uint32_t u) {\n"
        "    uint32_t a = u & 0x7fffffffu;\n"
        "    return (uint32_t)((a != 0u) & ((a - 0x00800000u) >= 0x7f000000u));\n"
        "}\n"
        "AOT_INLINE uint32_t aot_dp_bad(uint64_t u) {\n"
        "    uint64_t a = u & 0x7fffffffffffffffULL;\n"
        "    return (uint32_t)((a != 0ULL) & ((a - 0x0010000000000000ULL) >= 0x7fe0000000000000ULL));\n"
        "}\n"
        "AOT_INLINE int aot_fp_needs_flag(const void *cpu, uint32_t ctrl_idx, uint8_t aux) {\n"
        "    return ((CPU_P(cpu, const uint32_t, OFF_CTRL)[ctrl_idx] & (0x80u << aux)) == 0u) ||\n"
        "           (CPU_F(cpu, uint16_t, OFF_WB_SLOW_MASK) != 0u);\n"
        "}\n"
        "static inline uint32_t aot_clz32(uint32_t v) {\n"
        "#if defined(__GNUC__) || defined(__clang__)\n"
        "    return (v == 0u) ? 32u : (uint32_t)__builtin_clz(v);\n"
        "#else\n"
        "    uint32_t n = 0u;\n"
        "    if (v == 0u) return 32u;\n"
        "    if ((v & 0xffff0000u) == 0u) { n += 16u; v <<= 16; }\n"
        "    if ((v & 0xff000000u) == 0u) { n += 8u; v <<= 8; }\n"
        "    if ((v & 0xf0000000u) == 0u) { n += 4u; v <<= 4; }\n"
        "    if ((v & 0xc0000000u) == 0u) { n += 2u; v <<= 2; }\n"
        "    if ((v & 0x80000000u) == 0u) { n += 1u; }\n"
        "    return n;\n"
        "#endif\n"
        "}\n"
        "static inline uint32_t aot_ctz32(uint32_t v) {\n"
        "#if defined(__GNUC__) || defined(__clang__)\n"
        "    return (v == 0u) ? 32u : (uint32_t)__builtin_ctz(v);\n"
        "#else\n"
        "    uint32_t n = 0u;\n"
        "    if (v == 0u) return 32u;\n"
        "    if ((v & 0x0000ffffu) == 0u) { n += 16u; v >>= 16; }\n"
        "    if ((v & 0x000000ffu) == 0u) { n += 8u; v >>= 8; }\n"
        "    if ((v & 0x0000000fu) == 0u) { n += 4u; v >>= 4; }\n"
        "    if ((v & 0x00000003u) == 0u) { n += 2u; v >>= 2; }\n"
        "    if ((v & 0x00000001u) == 0u) { n += 1u; }\n"
        "    return n;\n"
        "#endif\n"
        "}\n"
        "AOT_INLINE uint32_t aot_rd32(const uint8_t *p) { uint32_t v; memcpy(&v, p, 4u); return v; }\n"
        "AOT_INLINE uint32_t aot_rd16(const uint8_t *p) { uint16_t v; memcpy(&v, p, 2u); return (uint32_t)v; }\n"
        "AOT_INLINE uint64_t aot_rd64(const uint8_t *p) { uint64_t v; memcpy(&v, p, 8u); return v; }\n"
        "AOT_INLINE void aot_wr32(uint8_t *p, uint32_t v) { memcpy(p, &v, 4u); }\n"
        "AOT_INLINE void aot_wr16(uint8_t *p, uint32_t v) { uint16_t h = (uint16_t)v; memcpy(p, &h, 2u); }\n"
        "AOT_INLINE void aot_wr64(uint8_t *p, uint64_t v) { memcpy(p, &v, 8u); }\n\n",
        fp);

    fputs(
        "static inline uint64_t aot_calc_next_br(const void *cpu, uint8_t brc) {\n"
        "    if (AOT_LIKELY(brc == 0u)) return ~(uint64_t)0ULL;\n"
        "    {\n"
        "        const uint64_t *bc = CPU_P(cpu, const uint64_t, OFF_BR_CYCLE);\n"
        "        uint64_t mn = bc[0];\n"
        "        uint8_t k;\n"
        "        for (k = 1u; k < brc; ++k) if (bc[k] < mn) mn = bc[k];\n"
        "        return mn;\n"
        "    }\n"
        "}\n\n"
        "static inline uint64_t aot_calc_stop(uint64_t limit, uint64_t next_br, uint8_t brc, uint8_t irq_ready) {\n"
        "    if (AOT_UNLIKELY(irq_ready != 0u && brc == 0u)) return 0ULL;\n"
        "    return (next_br < limit) ? next_br : limit;\n"
        "}\n\n"
        "AOT_INLINE uint16_t aot_sched_gpr_loop(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                          uint64_t target_cyc, uint8_t slot, uint32_t val,\n"
        "                                          uint16_t wbm, uint32_t pc) {\n"
        "    uint32_t ridx = (uint32_t)(target_cyc & 15u);\n"
        "    uint8_t *s = WB_SLOT(cpu, ridx);\n"
        "    uint8_t cnt = *(uint8_t *)(s + OFF_WB_COUNT);\n"
        "    if (AOT_UNLIKELY(cnt >= AOT_WB_SLOT_CAP)) { aot_pipe_fault_fn(cpu, rt, pc); return wbm; }\n"
        "    ((uint8_t *)(s + OFF_WB_REG))[cnt] = slot;\n"
        "    ((uint32_t *)(s + OFF_WB_VAL))[cnt] = val;\n"
        "    if (AOT_UNLIKELY(*(uint8_t *)(s + OFF_WB_HAS_SLOW) != 0u)) {\n"
        "        ((uint32_t *)(s + OFF_WB_MASK))[cnt] = 0xffffffffu;\n"
        "    }\n"
        "    *(uint8_t *)(s + OFF_WB_COUNT) = (uint8_t)(cnt + 1u);\n"
        "    return (uint16_t)(wbm | (uint16_t)(1u << ridx));\n"
        "}\n\n"
        "static inline uint8_t aot_refresh_irq(const void *cpu) {\n"
        "    const uint32_t *ctrl = CPU_P(cpu, const uint32_t, OFF_CTRL);\n"
        "    return (uint8_t)(((ctrl[CTRL_CSR] & 1u) != 0u) && ((ctrl[CTRL_IFR] & ctrl[CTRL_IER] & 0xfff0u) != 0u));\n"
        "}\n\n"
        "static inline int aot_state_slow(const void *cpu) {\n"
        "    const uint32_t *ctrl = CPU_P(cpu, const uint32_t, OFF_CTRL);\n"
        "    return (ctrl[CTRL_AMR] != 0u) ||\n"
        "           (((ctrl[CTRL_FADCR] | ctrl[CTRL_FMCR]) & 0x06000600u) != 0u) ||\n"
        "           (CPU_F(cpu, uint8_t, OFF_DEFERRED_COUNT) != 0u) ||\n"
        "           (CPU_F(cpu, void *, OFF_CACHE) == NULL) ||\n"
        "           (CPU_F(cpu, void *, OFF_AOT_RUN) == NULL);\n"
        "}\n\n"
        "AOT_INLINE int aot_l2_store_needs_slow(const void *cpu, uint32_t addr, uint32_t off, uint32_t sz,\n"
        "                                       uint32_t wlo, uint32_t wlen) {\n"
        "    uint32_t p0 = off >> 9;\n"
        "    uint32_t p1 = (off + sz - 1u) >> 9;\n"
        "    uint64_t hit = ((aot_pg_mask[p0 >> 6] >> (p0 & 63u)) |\n"
        "                    (aot_pg_mask[p1 >> 6] >> (p1 & 63u))) & 1ULL;\n"
        "    if (AOT_LIKELY(hit == 0ULL)) {\n"
        "        const uint8_t *ic = CPU_F(cpu, const uint8_t *, OFF_CACHE);\n"
        "        if (ic != NULL) {\n"
        "            const uint64_t *im = (const uint64_t *)(ic + OFF_CACHE_CODE_PG);\n"
        "            hit = ((im[p0 >> 6] >> (p0 & 63u)) | (im[p1 >> 6] >> (p1 & 63u))) & 1ULL;\n"
        "        }\n"
        "    }\n"
        "    uint32_t w2lo = CPU_F(cpu, uint32_t, OFF_BUS_WATCH2_LO);\n"
        "    uint32_t w2hi = CPU_F(cpu, uint32_t, OFF_BUS_WATCH2_HI);\n"
        "    int w2hit = (w2hi > w2lo) && (addr < w2hi && addr + sz > w2lo);\n"
        "    return AOT_UNLIKELY(hit != 0ULL || (uint32_t)(addr + 7u - wlo) < wlen || w2hit);\n"
        "}\n\n",
        fp);
    fputs(
        "static inline void aot_init_watch(const void *cpu, uint32_t *wlo_out, uint32_t *wlen_out) {\n"
        "    if (CPU_F(cpu, void *, OFF_BUS_ON_L2_WRITE) == NULL) {\n"
        "        *wlo_out = 0u; *wlen_out = 0u;\n"
        "    } else {\n"
        "        uint32_t lo = CPU_F(cpu, uint32_t, OFF_BUS_WATCH_LO);\n"
        "        uint32_t hi = CPU_F(cpu, uint32_t, OFF_BUS_WATCH_HI);\n"
        "        uint32_t lo2 = CPU_F(cpu, uint32_t, OFF_BUS_WATCH2_LO);\n"
        "        uint32_t hi2 = CPU_F(cpu, uint32_t, OFF_BUS_WATCH2_HI);\n"
        "        if (hi > lo) { *wlo_out = lo; *wlen_out = (hi - lo) + 7u; }\n"
        "        else if (hi2 > lo2) { *wlo_out = 0u; *wlen_out = 0u; }\n"
        "        else { *wlo_out = 0u; *wlen_out = 0xffffffffu; }\n"
        "    }\n"
        "}\n\n"
        "/* Fast inline WB commit for SPLOOP (register-resident wbm & pending_wb) */\n"
        "#define AOT_COMMIT_WB_LOOP(cpu, rt, gpr, cyc, wbm, pending_wb, on_after_commit, on_slow_exit) do { \\\n"
        "    uint32_t _ri = (uint32_t)((cyc) & 15u); \\\n"
        "    if (AOT_UNLIKELY(((wbm) & (uint16_t)(1u << _ri)) != 0u)) { \\\n"
        "        uint8_t *_s = WB_SLOT((cpu), _ri); \\\n"
        "        if (AOT_LIKELY(*(uint8_t *)(_s + OFF_WB_HAS_SLOW) == 0u)) { \\\n"
        "            uint8_t _n = *(uint8_t *)(_s + OFF_WB_COUNT), _k; \\\n"
        "            const uint8_t *_rr = (const uint8_t *)(_s + OFF_WB_REG); \\\n"
        "            const uint32_t *_vv = (const uint32_t *)(_s + OFF_WB_VAL); \\\n"
        "            if (AOT_LIKELY(_n == 1u)) { (gpr)[_rr[0]] = _vv[0]; } \\\n"
        "            else { for (_k = 0u; _k < _n; ++_k) (gpr)[_rr[_k]] = _vv[_k]; } \\\n"
        "            *(uint8_t *)(_s + OFF_WB_COUNT) = 0u; \\\n"
        "            (wbm) &= (uint16_t)~(1u << _ri); \\\n"
        "            (pending_wb) -= _n; \\\n"
        "            on_after_commit; \\\n"
        "        } else { \\\n"
        "            int _sr; \\\n"
        "            CPU_F((cpu), uint16_t, OFF_WB_MASK_BITS) = (wbm); \\\n"
        "            CPU_F((cpu), uint32_t, OFF_TOTAL_PENDING_WB) = (pending_wb); \\\n"
        "            _sr = aot_commit_wb_slow_fn((cpu), (rt), (cyc)); \\\n"
        "            (wbm) = CPU_F((cpu), uint16_t, OFF_WB_MASK_BITS); \\\n"
        "            (pending_wb) = CPU_F((cpu), uint32_t, OFF_TOTAL_PENDING_WB); \\\n"
        "            on_after_commit; \\\n"
        "            if (AOT_UNLIKELY((_sr & 1) != 0)) { on_slow_exit; } \\\n"
        "        } \\\n"
        "    } else { \\\n"
        "        on_after_commit; \\\n"
        "    } \\\n"
        "} while (0)\n\n"
        "#endif /* FT891SIM_AOT_COMMON_H */\n",
        fp);

    return fclose(fp) == 0;
}

struct aot_e1_entry {
    uint8_t dst;
    int has_pred;
    char var_name[28];
    char pred_name[28];
};

static void emit_flush_e1(FILE *fp, const struct aot_e1_entry *e1, unsigned e1_n,
                          const char *indent, uint32_t cur_pc, int is_loop)
{
    unsigned i;
    for (i = 0u; i < e1_n; ++i) {
        if (is_loop) {
            if (e1[i].has_pred) {
                fprintf(fp, "%sif (%s) { wbm = aot_sched_gpr_loop(cpu, rt, cyc + 1ULL, %uu, %s, wbm, 0x%08xu); pending_wb++; }\n",
                        indent, e1[i].pred_name, (unsigned)e1[i].dst, e1[i].var_name, cur_pc);
            } else {
                fprintf(fp, "%swbm = aot_sched_gpr_loop(cpu, rt, cyc + 1ULL, %uu, %s, wbm, 0x%08xu); pending_wb++;\n",
                        indent, (unsigned)e1[i].dst, e1[i].var_name, cur_pc);
            }
        } else {
            if (e1[i].has_pred) {
                fprintf(fp, "%sif (%s) wbm = aot_sched_gpr_fn(cpu, rt, cyc + 1ULL, %uu, %s, 0x%08xu);\n",
                        indent, e1[i].pred_name, (unsigned)e1[i].dst, e1[i].var_name, cur_pc);
            } else {
                fprintf(fp, "%swbm = aot_sched_gpr_fn(cpu, rt, cyc + 1ULL, %uu, %s, 0x%08xu);\n",
                        indent, (unsigned)e1[i].dst, e1[i].var_name, cur_pc);
            }
        }
    }
}

static void emit_direct_e1(FILE *fp, const struct aot_e1_entry *e1, unsigned e1_n, const char *indent)
{
    unsigned i;
    for (i = 0u; i < e1_n; ++i) {
        if (e1[i].has_pred) {
            fprintf(fp, "%sif (%s) gpr[%u] = %s;\n",
                    indent, e1[i].pred_name, (unsigned)e1[i].dst, e1[i].var_name);
        } else {
            fprintf(fp, "%sgpr[%u] = %s;\n",
                    indent, (unsigned)e1[i].dst, e1[i].var_name);
        }
    }
}

static void emit_commit_e1(FILE *fp, const struct aot_e1_entry *e1, unsigned e1_n,
                           const char *indent, uint32_t cur_pc, int is_loop)
{
    unsigned i;
    if (e1_n == 0u) return;
    fprintf(fp, "%sif (AOT_LIKELY((wbm & (uint16_t)(1u << ((cyc + 1ULL) & 15u))) == 0u)) {\n", indent);
    for (i = 0u; i < e1_n; ++i) {
        if (e1[i].has_pred) {
            fprintf(fp, "%s    if (%s) gpr[%u] = %s;\n",
                    indent, e1[i].pred_name, (unsigned)e1[i].dst, e1[i].var_name);
        } else {
            fprintf(fp, "%s    gpr[%u] = %s;\n",
                    indent, (unsigned)e1[i].dst, e1[i].var_name);
        }
    }
    fprintf(fp, "%s} else {\n", indent);
    for (i = 0u; i < e1_n; ++i) {
        if (is_loop) {
            if (e1[i].has_pred) {
                fprintf(fp, "%s    if (%s) { wbm = aot_sched_gpr_loop(cpu, rt, cyc + 1ULL, %uu, %s, wbm, 0x%08xu); pending_wb++; }\n",
                        indent, e1[i].pred_name, (unsigned)e1[i].dst, e1[i].var_name, cur_pc);
            } else {
                fprintf(fp, "%s    wbm = aot_sched_gpr_loop(cpu, rt, cyc + 1ULL, %uu, %s, wbm, 0x%08xu); pending_wb++;\n",
                        indent, (unsigned)e1[i].dst, e1[i].var_name, cur_pc);
            }
        } else {
            if (e1[i].has_pred) {
                fprintf(fp, "%s    if (%s) wbm = aot_sched_gpr_fn(cpu, rt, cyc + 1ULL, %uu, %s, 0x%08xu);\n",
                        indent, e1[i].pred_name, (unsigned)e1[i].dst, e1[i].var_name, cur_pc);
            } else {
                fprintf(fp, "%s    wbm = aot_sched_gpr_fn(cpu, rt, cyc + 1ULL, %uu, %s, 0x%08xu);\n",
                        indent, (unsigned)e1[i].dst, e1[i].var_name, cur_pc);
            }
        }
    }
    fprintf(fp, "%s}\n", indent);
}

static void emit_gpr(FILE *fp, unsigned r, int use_r)
{
    if (use_r) fprintf(fp, "r_%u", r);
    else fprintf(fp, "gpr[%u]", r);
}

static void emit_e1_rhs_mode(FILE *fp, const struct c674x_op *op, int use_r)
{
    switch (op->op) {
    case C674X_OP_MV:       emit_gpr(fp, op->src2, use_r); break;
    case C674X_OP_MVK:      fprintf(fp, "0x%08xu", op->imm); break;
    case C674X_OP_MVKH:     fprintf(fp, "("); emit_gpr(fp, op->dst, use_r); fprintf(fp, " & 0xffffu) | 0x%08xu", op->imm); break;
    case C674X_OP_ADD_RR:   emit_gpr(fp, op->src1, use_r); fprintf(fp, " + "); emit_gpr(fp, op->src2, use_r); break;
    case C674X_OP_ADD_RI:   emit_gpr(fp, op->src2, use_r); fprintf(fp, " + 0x%08xu", op->imm); break;
    case C674X_OP_SUB_RR:   emit_gpr(fp, op->src1, use_r); fprintf(fp, " - "); emit_gpr(fp, op->src2, use_r); break;
    case C674X_OP_SUB_IR:   fprintf(fp, "0x%08xu - ", op->imm); emit_gpr(fp, op->src2, use_r); break;
    case C674X_OP_AND_RR:   emit_gpr(fp, op->src1, use_r); fprintf(fp, " & "); emit_gpr(fp, op->src2, use_r); break;
    case C674X_OP_AND_RI:   emit_gpr(fp, op->src2, use_r); fprintf(fp, " & 0x%08xu", op->imm); break;
    case C674X_OP_ANDN_RR:  emit_gpr(fp, op->src1, use_r); fprintf(fp, " & ~"); emit_gpr(fp, op->src2, use_r); break;
    case C674X_OP_OR_RR:    emit_gpr(fp, op->src1, use_r); fprintf(fp, " | "); emit_gpr(fp, op->src2, use_r); break;
    case C674X_OP_OR_RI:    emit_gpr(fp, op->src2, use_r); fprintf(fp, " | 0x%08xu", op->imm); break;
    case C674X_OP_XOR_RR:   emit_gpr(fp, op->src1, use_r); fprintf(fp, " ^ "); emit_gpr(fp, op->src2, use_r); break;
    case C674X_OP_XOR_RI:   emit_gpr(fp, op->src2, use_r); fprintf(fp, " ^ 0x%08xu", op->imm); break;
    case C674X_OP_SHL_RI:   emit_gpr(fp, op->src2, use_r); fprintf(fp, " << %uu", op->imm & 31u); break;
    case C674X_OP_SHL_RR:
        fprintf(fp, "(("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 63u) >= 32u) ? 0u : (");
        emit_gpr(fp, op->src2, use_r); fprintf(fp, " << ("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 31u))");
        break;
    case C674X_OP_SHR_RI:
        fprintf(fp, "(uint32_t)((int32_t)"); emit_gpr(fp, op->src2, use_r); fprintf(fp, " >> %uu)", op->imm & 31u);
        break;
    case C674X_OP_SHR_RR:
        fprintf(fp, "(("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 63u) >= 32u) ? (((int32_t)");
        emit_gpr(fp, op->src2, use_r); fprintf(fp, " < 0) ? 0xffffffffu : 0u) : (uint32_t)((int32_t)");
        emit_gpr(fp, op->src2, use_r); fprintf(fp, " >> ("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 31u))");
        break;
    case C674X_OP_SHRU_RI:  emit_gpr(fp, op->src2, use_r); fprintf(fp, " >> %uu", op->imm & 31u); break;
    case C674X_OP_SHRU_RR:
        fprintf(fp, "(("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 63u) >= 32u) ? 0u : (");
        emit_gpr(fp, op->src2, use_r); fprintf(fp, " >> ("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 31u))");
        break;
    case C674X_OP_EXT_I:
        fprintf(fp, "(uint32_t)((int32_t)("); emit_gpr(fp, op->src2, use_r);
        fprintf(fp, " << %uu) >> %uu)", (unsigned)(op->src1 & 31u), (unsigned)(op->aux & 31u));
        break;
    case C674X_OP_EXTU_I:
        fprintf(fp, "("); emit_gpr(fp, op->src2, use_r);
        fprintf(fp, " << %uu) >> %uu", (unsigned)(op->src1 & 31u), (unsigned)(op->aux & 31u));
        break;
    case C674X_OP_SET_I: {
        uint32_t a = op->src1, b = op->aux;
        uint32_t m = (b < a) ? 0u : ((0xffffffffu >> (31u - (b - a))) << a);
        emit_gpr(fp, op->src2, use_r); fprintf(fp, " | 0x%08xu", m);
        break;
    }
    case C674X_OP_CLR_I: {
        uint32_t a = op->src1, b = op->aux;
        uint32_t m = (b < a) ? 0u : ((0xffffffffu >> (31u - (b - a))) << a);
        emit_gpr(fp, op->src2, use_r); fprintf(fp, " & 0x%08xu", ~m);
        break;
    }
    case C674X_OP_CMPEQ_RR:  fprintf(fp, "("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " == "); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPEQ_RI:  fprintf(fp, "(0x%08xu == ", op->imm); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPLT_RR:  fprintf(fp, "((int32_t)"); emit_gpr(fp, op->src1, use_r); fprintf(fp, " < (int32_t)"); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPLT_RI:  fprintf(fp, "((int32_t)0x%08xu < (int32_t)", op->imm); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPGT_RR:  fprintf(fp, "((int32_t)"); emit_gpr(fp, op->src1, use_r); fprintf(fp, " > (int32_t)"); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPGT_RI:  fprintf(fp, "((int32_t)0x%08xu > (int32_t)", op->imm); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPLTU_RR: fprintf(fp, "("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " < "); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPLTU_RI: fprintf(fp, "(0x%08xu < ", op->imm); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPGTU_RR: fprintf(fp, "("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " > "); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_CMPGTU_RI: fprintf(fp, "(0x%08xu > ", op->imm); emit_gpr(fp, op->src2, use_r); fprintf(fp, ") ? 1u : 0u"); break;
    case C674X_OP_ADD2:
        fprintf(fp, "((("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 0xffffu) + ("); emit_gpr(fp, op->src2, use_r);
        fprintf(fp, " & 0xffffu)) & 0xffffu) | ((("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " >> 16) + ("); emit_gpr(fp, op->src2, use_r); fprintf(fp, " >> 16)) << 16)");
        break;
    case C674X_OP_SUB2:
        fprintf(fp, "((("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 0xffffu) - ("); emit_gpr(fp, op->src2, use_r);
        fprintf(fp, " & 0xffffu)) & 0xffffu) | ((("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " >> 16) - ("); emit_gpr(fp, op->src2, use_r); fprintf(fp, " >> 16)) << 16)");
        break;
    case C674X_OP_LMBD_I:
        fprintf(fp, "%s(", (op->imm != 0u) ? "aot_clz32" : "aot_clz32(~");
        emit_gpr(fp, op->src2, use_r);
        fprintf(fp, "%s", (op->imm != 0u) ? ")" : "))");
        break;
    case C674X_OP_LMBD_R:
        fprintf(fp, "(("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 1u) != 0u) ? aot_clz32(");
        emit_gpr(fp, op->src2, use_r); fprintf(fp, ") : aot_clz32(~"); emit_gpr(fp, op->src2, use_r); fprintf(fp, ")");
        break;
    default:
        fprintf(fp, "0u");
        break;
    }
}

static void emit_e1_rhs(FILE *fp, const struct c674x_op *op)
{
    emit_e1_rhs_mode(fp, op, 0);
}

static void emit_ops_block(FILE *fp,
                           const struct c674x_op *ops,
                           uint8_t op_count,
                           uint32_t cur_pc,
                           int is_loop,
                           unsigned var_pfx,
                           const char *indent,
                           const char *exit_status_lbl,
                           int *has_slow_op_out,
                           struct aot_e1_entry *defer_e1_out,
                           unsigned *defer_e1_n_out)
{
    struct aot_e1_entry e1_local[32];
    struct aot_e1_entry *e1 = (defer_e1_out != NULL) ? defer_e1_out : e1_local;
    unsigned e1_n = 0u;
    uint8_t i;
    const char *pkts_expr = is_loop ? "CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED)" : "pkts";
    const char *active_expr = "(active0 + (cyc - cyc0))";
    int need_slow_dirty = 0;

    *has_slow_op_out = 0;
    for (i = 0u; i < op_count; ++i) {
        uint8_t o = ops[i].op;
        if (o == C674X_OP_COLD32 || o == C674X_OP_COLD16 ||
            (o >= C674X_OP_STW_IMM && o <= C674X_OP_STDW_IMM)) {
            need_slow_dirty = 1;
            break;
        }
    }
    if (need_slow_dirty) {
        *has_slow_op_out = 1;
    }

    for (i = 0u; i < op_count; ++i) {
        const struct c674x_op *op = &ops[i];
        int has_pred = (op->pred_reg != 0xffu);
        char pvar[28];

        if (op->op == C674X_OP_NOP || op->op == C674X_OP_END) continue;

        if (has_pred) {
            snprintf(pvar, sizeof(pvar), "p_%u_%u", var_pfx, (unsigned)i);
            fprintf(fp, "%sint %s = (gpr[%u] %s 0u);\n",
                    indent, pvar, (unsigned)op->pred_reg, op->pred_inv ? "==" : "!=");
        } else {
            pvar[0] = '\0';
        }

        if (op->op == C674X_OP_COLD32 || op->op == C674X_OP_COLD16) {
            if (has_pred) fprintf(fp, "%sif (%s) {\n", indent, pvar);
            if (e1_n > 0u) {
                emit_flush_e1(fp, e1, e1_n, has_pred ? "            " : "        ", cur_pc, is_loop);
                if (!has_pred) e1_n = 0u;
            }
            if (is_loop) {
                fprintf(fp,
                        "%s%sCPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) = wbm;\n"
                        "%s%sCPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB) = pending_wb;\n",
                        indent, has_pred ? "    " : "",
                        indent, has_pred ? "    " : "");
            }
            fprintf(fp,
                    "%s%s{ int _cr = aot_exec_cold_fn(cpu, rt, %d, %uu, cyc, %s, %s, 0x%08xu);\n"
                    "%s%s  wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
                    "%s%s  limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n",
                    indent, has_pred ? "    " : "",
                    (op->op == C674X_OP_COLD16) ? 1 : 0, op->imm, active_expr, pkts_expr, cur_pc,
                    indent, has_pred ? "    " : "",
                    indent, has_pred ? "    " : "");
            if (is_loop) {
                fprintf(fp,
                        "%s%s  pending_wb = CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB);\n"
                        "%s%s  slow_dirty |= (uint8_t)((_cr >> 2) & 1);\n",
                        indent, has_pred ? "    " : "",
                        indent, has_pred ? "    " : "");
            } else {
                fprintf(fp,
                        "%s%s  brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
                        "%s%s  next_br = aot_calc_next_br(cpu, brc);\n"
                        "%s%s  irq_ready = (uint8_t)((_cr >> 1) & 1);\n"
                        "%s%s  next_stop = aot_calc_stop(limit, next_br, brc, irq_ready);\n"
                        "%s%s  slow_dirty |= (uint8_t)((_cr >> 2) & 1);\n",
                        indent, has_pred ? "    " : "",
                        indent, has_pred ? "    " : "",
                        indent, has_pred ? "    " : "",
                        indent, has_pred ? "    " : "",
                        indent, has_pred ? "    " : "");
            }
            fprintf(fp, "%s%s  if (AOT_UNLIKELY((_cr & 1) != 0)) goto %s; }\n",
                    indent, has_pred ? "    " : "", exit_status_lbl);
            if (has_pred) fprintf(fp, "%s}\n", indent);
            continue;
        }

        if (op->op >= C674X_OP_MV && op->op <= C674X_OP_LMBD_R) {
            struct aot_e1_entry *ent = &e1[e1_n++];
            ent->dst = op->dst;
            ent->has_pred = has_pred;
            snprintf(ent->var_name, sizeof(ent->var_name), "e_%u_%u", var_pfx, (unsigned)i);
            if (has_pred) snprintf(ent->pred_name, sizeof(ent->pred_name), "%s", pvar);

            if (has_pred) {
                fprintf(fp, "%suint32_t %s = 0u; if (%s) %s = ", indent, ent->var_name, pvar, ent->var_name);
            } else {
                fprintf(fp, "%suint32_t %s = ", indent, ent->var_name);
            }
            emit_e1_rhs(fp, op);
            fprintf(fp, ";\n");
            continue;
        }

        if (op->op >= C674X_OP_LDW_IMM && op->op <= C674X_OP_STDW_IMM) {
            uint8_t amode = op->aux & 3u;
            int is_store = (op->op >= C674X_OP_STW_IMM);
            unsigned sz = 4u;
            if (op->op == C674X_OP_LDH_IMM || op->op == C674X_OP_LDHU_IMM || op->op == C674X_OP_STH_IMM) sz = 2u;
            else if (op->op == C674X_OP_LDB_IMM || op->op == C674X_OP_LDBU_IMM || op->op == C674X_OP_STB_IMM) sz = 1u;
            else if (op->op == C674X_OP_LDDW_IMM || op->op == C674X_OP_STDW_IMM) sz = 8u;

            if (amode != 0u) {
                struct aot_e1_entry *ent = &e1[e1_n++];
                ent->dst = op->src2;
                ent->has_pred = has_pred;
                snprintf(ent->var_name, sizeof(ent->var_name), "eb_%u_%u", var_pfx, (unsigned)i);
                if (has_pred) snprintf(ent->pred_name, sizeof(ent->pred_name), "%s", pvar);
                fprintf(fp, "%suint32_t %s = 0u;\n", indent, ent->var_name);
            }

            if (has_pred) fprintf(fp, "%sif (%s) {\n", indent, pvar);
            else fprintf(fp, "%s{\n", indent);

            fprintf(fp, "%s    uint32_t base = gpr[%u], eff = base + 0x%08xu, addr = %s, off = addr - AOT_L2_BASE;\n",
                    indent, op->src2, op->imm, (amode == 2u) ? "base" : "eff");
            if (amode != 0u) fprintf(fp, "%s    eb_%u_%u = eff;\n", indent, var_pfx, (unsigned)i);

            if (!is_store) {
                if (sz == 8u) {
                    fprintf(fp,
                            "%s    uint64_t dv = AOT_LIKELY(off <= AOT_L2_SIZE - 8u) ? aot_rd64(l2 + off) : aot_mmio_rd_fn(cpu, rt, addr, 8u, cyc, %s, %s, 0x%08xu);\n",
                            indent, active_expr, pkts_expr, cur_pc);
                    if (is_loop) {
                        fprintf(fp,
                                "%s    wbm = aot_sched_gpr_loop(cpu, rt, cyc + 5ULL, %uu, (uint32_t)dv, wbm, 0x%08xu); pending_wb++;\n"
                                "%s    wbm = aot_sched_gpr_loop(cpu, rt, cyc + 5ULL, %uu, (uint32_t)(dv >> 32), wbm, 0x%08xu); pending_wb++;\n",
                                indent, (unsigned)op->dst, cur_pc,
                                indent, (unsigned)(op->dst + 1u), cur_pc);
                    } else {
                        fprintf(fp,
                                "%s    wbm = aot_sched_gpr_fn(cpu, rt, cyc + 5ULL, %uu, (uint32_t)dv, 0x%08xu);\n"
                                "%s    wbm = aot_sched_gpr_fn(cpu, rt, cyc + 5ULL, %uu, (uint32_t)(dv >> 32), 0x%08xu);\n",
                                indent, (unsigned)op->dst, cur_pc,
                                indent, (unsigned)(op->dst + 1u), cur_pc);
                    }
                } else {
                    const char *rd_expr = (sz == 4u) ? "aot_rd32(l2 + off)"
                                        : (sz == 2u) ? "aot_rd16(l2 + off)"
                                                     : "(uint32_t)l2[off]";
                    fprintf(fp,
                            "%s    uint32_t lv = AOT_LIKELY(off <= AOT_L2_SIZE - %uu) ? %s : (uint32_t)aot_mmio_rd_fn(cpu, rt, addr, %uu, cyc, %s, %s, 0x%08xu);\n",
                            indent, sz, rd_expr, sz, active_expr, pkts_expr, cur_pc);
                    if (op->op == C674X_OP_LDH_IMM) fprintf(fp, "%s    lv = (uint32_t)(int32_t)(int16_t)lv;\n", indent);
                    else if (op->op == C674X_OP_LDB_IMM) fprintf(fp, "%s    lv = (uint32_t)(int32_t)(int8_t)lv;\n", indent);
                    if (is_loop) {
                        fprintf(fp, "%s    wbm = aot_sched_gpr_loop(cpu, rt, cyc + 5ULL, %uu, lv, wbm, 0x%08xu); pending_wb++;\n",
                                indent, (unsigned)op->dst, cur_pc);
                    } else {
                        fprintf(fp, "%s    wbm = aot_sched_gpr_fn(cpu, rt, cyc + 5ULL, %uu, lv, 0x%08xu);\n",
                                indent, (unsigned)op->dst, cur_pc);
                    }
                }
            } else {
                if (sz == 8u) {
                    fprintf(fp, "%s    uint64_t sv = ((uint64_t)gpr[%u] << 32) | (uint64_t)gpr[%u];\n",
                            indent, (unsigned)(op->dst + 1u), (unsigned)op->dst);
                } else {
                    uint32_t mask = (sz == 4u) ? 0xffffffffu : (sz == 2u) ? 0xffffu : 0xffu;
                    fprintf(fp, "%s    uint32_t sv = gpr[%u] & 0x%08xu;\n", indent, (unsigned)op->dst, mask);
                }
                fprintf(fp,
                        "%s    if (AOT_LIKELY(off <= AOT_L2_SIZE - %uu && !aot_l2_store_needs_slow(cpu, addr, off, %uu, wlo, wlen))) {\n",
                        indent, sz, sz);
                if (sz == 8u) fprintf(fp, "%s        aot_wr64(l2 + off, sv);\n", indent);
                else if (sz == 4u) fprintf(fp, "%s        aot_wr32(l2 + off, sv);\n", indent);
                else if (sz == 2u) fprintf(fp, "%s        aot_wr16(l2 + off, sv);\n", indent);
                else fprintf(fp, "%s        l2[off] = (uint8_t)sv;\n", indent);
                fprintf(fp,
                        "%s    } else {\n"
                        "%s        int _sr = aot_store_cold_fn(cpu, rt, addr, %uu, (uint64_t)sv, cyc, %s, %s, 0x%08xu);\n"
                        "%s        limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
                        "%s        slow_dirty |= (uint8_t)((_sr >> 2) & 1);\n",
                        indent, indent, sz, active_expr, pkts_expr, cur_pc, indent, indent);
                if (!is_loop) {
                    fprintf(fp,
                            "%s        irq_ready = (uint8_t)((_sr >> 1) & 1);\n"
                            "%s        next_stop = aot_calc_stop(limit, next_br, brc, irq_ready);\n",
                            indent, indent);
                }
                fprintf(fp,
                        "%s        if (AOT_UNLIKELY((_sr & 1) != 0)) goto %s;\n"
                        "%s    }\n",
                        indent, exit_status_lbl, indent);
            }
            fprintf(fp, "%s}\n", indent);
            continue;
        }

        if (op->op >= C674X_OP_MPY32 && op->op <= C674X_OP_MPYLH) {
            unsigned lat = (op->op == C674X_OP_MPY32) ? 4u : 2u;
            if (has_pred) fprintf(fp, "%sif (%s) { ", indent, pvar);
            else fprintf(fp, "%s", indent);
            if (is_loop) {
                fprintf(fp, "wbm = aot_sched_gpr_loop(cpu, rt, cyc + %uULL, %uu, ", lat, (unsigned)op->dst);
            } else {
                fprintf(fp, "wbm = aot_sched_gpr_fn(cpu, rt, cyc + %uULL, %uu, ", lat, (unsigned)op->dst);
            }
            switch (op->op) {
            case C674X_OP_MPY32: fprintf(fp, "gpr[%u] * gpr[%u]", op->src1, op->src2); break;
            case C674X_OP_MPY:   fprintf(fp, "(uint32_t)((int32_t)(int16_t)gpr[%u] * (int32_t)(int16_t)gpr[%u])", op->src1, op->src2); break;
            case C674X_OP_MPYU:  fprintf(fp, "(gpr[%u] & 0xffffu) * (gpr[%u] & 0xffffu)", op->src1, op->src2); break;
            case C674X_OP_MPYH:  fprintf(fp, "(uint32_t)(((int32_t)gpr[%u] >> 16) * ((int32_t)gpr[%u] >> 16))", op->src1, op->src2); break;
            case C674X_OP_MPYHL: fprintf(fp, "(uint32_t)(((int32_t)gpr[%u] >> 16) * (int32_t)(int16_t)gpr[%u])", op->src1, op->src2); break;
            case C674X_OP_MPYLH: fprintf(fp, "(uint32_t)((int32_t)(int16_t)gpr[%u] * ((int32_t)gpr[%u] >> 16))", op->src1, op->src2); break;
            default: fprintf(fp, "0u"); break;
            }
            if (is_loop) {
                fprintf(fp, ", wbm, 0x%08xu); pending_wb++;", cur_pc);
            } else {
                fprintf(fp, ", 0x%08xu);", cur_pc);
            }
            if (has_pred) fprintf(fp, " }\n");
            else fprintf(fp, "\n");
            continue;
        }

        if (op->op >= C674X_OP_ADDSP && op->op <= C674X_OP_INTDP) {
            const char *loop_flush = is_loop ? "CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) = wbm; CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB) = pending_wb; " : "";
            const char *loop_reload = is_loop ? " pending_wb = CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB);" : "";
            if (has_pred) fprintf(fp, "%sif (%s) {\n", indent, pvar);
            else fprintf(fp, "%s{\n", indent);
            switch (op->op) {
            case C674X_OP_ADDSP:
            case C674X_OP_SUBSP:
            case C674X_OP_MPYSP: {
                const char *sym = (op->op == C674X_OP_ADDSP) ? "+" : (op->op == C674X_OP_SUBSP) ? "-" : "*";
                const char *okind = (op->op == C674X_OP_ADDSP) ? "OP_ADDSP" : (op->op == C674X_OP_SUBSP) ? "OP_SUBSP" : "OP_MPYSP";
                const char *creg = (op->op == C674X_OP_MPYSP) ? "CTRL_FMCR" : "CTRL_FADCR";
                const char *sticky = (op->op == C674X_OP_ADDSP) ? " || (da != 0.0 && db != 0.0 && (fd == da || fd == db))"
                                   : (op->op == C674X_OP_SUBSP) ? " || (da != 0.0 && db != 0.0 && (fd == da || fd == -db))"
                                   : "";
                fprintf(fp,
                        "%s    uint32_t fa = gpr[%u], fb = gpr[%u];\n"
                        "%s    double da = (double)aot_u32_to_f32(fa), db = (double)aot_u32_to_f32(fb);\n"
                        "%s    double fd = da %s db;\n"
                        "%s    uint32_t fr = aot_f32_to_u32((float)fd);\n"
                        "%s    int inexact = ((double)aot_u32_to_f32(fr) != fd%s);\n"
                        "%s    if (AOT_LIKELY((aot_sp_bad(fa) | aot_sp_bad(fb) | aot_sp_bad(fr)) == 0u && ((fr & 0x7fffffffu) != 0u || fd == 0.0) && (!inexact || !aot_fp_needs_flag(cpu, %s, %uu)))) { ",
                        indent, op->src1, op->src2, indent, indent, sym, indent, indent, sticky, indent, creg, (unsigned)op->aux);
                if (is_loop) {
                    fprintf(fp, "wbm = aot_sched_gpr_loop(cpu, rt, cyc + 4ULL, %uu, fr, wbm, 0x%08xu); pending_wb++; }\n",
                            (unsigned)op->dst, cur_pc);
                } else {
                    fprintf(fp, "wbm = aot_sched_gpr_fn(cpu, rt, cyc + 4ULL, %uu, fr, 0x%08xu); }\n",
                            (unsigned)op->dst, cur_pc);
                }
                fprintf(fp,
                        "%s    else { %saot_fp_slow_sp_fn(cpu, rt, %s, fa, fb, %uu, %uu, cyc, 0x%08xu); wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);%s }\n",
                        indent, loop_flush, okind, (unsigned)op->dst, (unsigned)op->aux, cur_pc, loop_reload);
                break;
            }
            case C674X_OP_MPYSP2DP:
                fprintf(fp,
                        "%s    uint32_t fa = gpr[%u], fb = gpr[%u];\n"
                        "%s    if (AOT_LIKELY(aot_sp_fast(fa) && aot_sp_fast(fb))) {\n"
                        "%s        uint64_t fr = aot_f64_to_u64((double)aot_u32_to_f32(fa) * (double)aot_u32_to_f32(fb));\n",
                        indent, op->src1, op->src2, indent, indent);
                if (is_loop) {
                    fprintf(fp,
                            "%s        wbm = aot_sched_gpr_loop(cpu, rt, cyc + 4ULL, %uu, (uint32_t)fr, wbm, 0x%08xu); pending_wb++;\n"
                            "%s        wbm = aot_sched_gpr_loop(cpu, rt, cyc + 5ULL, %uu, (uint32_t)(fr >> 32), wbm, 0x%08xu); pending_wb++;\n",
                            indent, (unsigned)op->dst, cur_pc,
                            indent, (unsigned)(op->dst + 1u), cur_pc);
                } else {
                    fprintf(fp,
                            "%s        wbm = aot_sched_gpr_fn(cpu, rt, cyc + 4ULL, %uu, (uint32_t)fr, 0x%08xu);\n"
                            "%s        wbm = aot_sched_gpr_fn(cpu, rt, cyc + 5ULL, %uu, (uint32_t)(fr >> 32), 0x%08xu);\n",
                            indent, (unsigned)op->dst, cur_pc,
                            indent, (unsigned)(op->dst + 1u), cur_pc);
                }
                fprintf(fp,
                        "%s    } else { %saot_fp_slow_sp_fn(cpu, rt, OP_MPYSP2DP, fa, fb, %uu, %uu, cyc, 0x%08xu); wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);%s }\n",
                        indent, loop_flush, (unsigned)op->dst, (unsigned)op->aux, cur_pc, loop_reload);
                break;
            case C674X_OP_SPDP:
                fprintf(fp,
                        "%s    uint32_t fb = gpr[%u];\n"
                        "%s    if (AOT_LIKELY(aot_sp_fast(fb))) {\n"
                        "%s        uint64_t fr = aot_f64_to_u64((double)aot_u32_to_f32(fb));\n",
                        indent, op->src2, indent, indent);
                if (is_loop) {
                    fprintf(fp,
                            "%s        wbm = aot_sched_gpr_loop(cpu, rt, cyc + 1ULL, %uu, (uint32_t)fr, wbm, 0x%08xu); pending_wb++;\n"
                            "%s        wbm = aot_sched_gpr_loop(cpu, rt, cyc + 2ULL, %uu, (uint32_t)(fr >> 32), wbm, 0x%08xu); pending_wb++;\n",
                            indent, (unsigned)op->dst, cur_pc,
                            indent, (unsigned)(op->dst + 1u), cur_pc);
                } else {
                    fprintf(fp,
                            "%s        wbm = aot_sched_gpr_fn(cpu, rt, cyc + 1ULL, %uu, (uint32_t)fr, 0x%08xu);\n"
                            "%s        wbm = aot_sched_gpr_fn(cpu, rt, cyc + 2ULL, %uu, (uint32_t)(fr >> 32), 0x%08xu);\n",
                            indent, (unsigned)op->dst, cur_pc,
                            indent, (unsigned)(op->dst + 1u), cur_pc);
                }
                fprintf(fp,
                        "%s    } else { %saot_fp_slow_sp_fn(cpu, rt, OP_SPDP, 0u, fb, %uu, %uu, cyc, 0x%08xu); wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);%s }\n",
                        indent, loop_flush, (unsigned)op->dst, (unsigned)op->aux, cur_pc, loop_reload);
                break;
            case C674X_OP_DPSP:
                fprintf(fp,
                        "%s    uint64_t raw = ((uint64_t)gpr[%u] << 32) | (uint64_t)gpr[%u];\n"
                        "%s    double fd = aot_u64_to_f64(raw);\n"
                        "%s    uint32_t fr = aot_f32_to_u32((float)fd);\n"
                        "%s    if (AOT_LIKELY((aot_dp_bad(raw) | aot_sp_bad(fr)) == 0u && ((fr & 0x7fffffffu) != 0u || fd == 0.0) && ((double)aot_u32_to_f32(fr) == fd || !aot_fp_needs_flag(cpu, CTRL_FADCR, %uu)))) { ",
                        indent, (unsigned)(op->src2 + 1u), (unsigned)op->src2, indent, indent, indent, (unsigned)op->aux);
                if (is_loop) {
                    fprintf(fp, "wbm = aot_sched_gpr_loop(cpu, rt, cyc + 4ULL, %uu, fr, wbm, 0x%08xu); pending_wb++; }\n",
                            (unsigned)op->dst, cur_pc);
                } else {
                    fprintf(fp, "wbm = aot_sched_gpr_fn(cpu, rt, cyc + 4ULL, %uu, fr, 0x%08xu); }\n",
                            (unsigned)op->dst, cur_pc);
                }
                fprintf(fp,
                        "%s    else { %saot_fp_slow_dpsp_fn(cpu, rt, raw, %uu, %uu, cyc, 0x%08xu); wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);%s }\n",
                        indent, loop_flush, (unsigned)op->dst, (unsigned)op->aux, cur_pc, loop_reload);
                break;
            case C674X_OP_INTSP:
                fprintf(fp,
                        "%s    uint32_t fb = gpr[%u];\n"
                        "%s    double fd = (double)(int32_t)fb;\n"
                        "%s    uint32_t fr = aot_f32_to_u32((float)fd);\n"
                        "%s    if (AOT_LIKELY((double)aot_u32_to_f32(fr) == fd || !aot_fp_needs_flag(cpu, CTRL_FADCR, %uu))) { ",
                        indent, op->src2, indent, indent, indent, (unsigned)op->aux);
                if (is_loop) {
                    fprintf(fp, "wbm = aot_sched_gpr_loop(cpu, rt, cyc + 4ULL, %uu, fr, wbm, 0x%08xu); pending_wb++; }\n",
                            (unsigned)op->dst, cur_pc);
                } else {
                    fprintf(fp, "wbm = aot_sched_gpr_fn(cpu, rt, cyc + 4ULL, %uu, fr, 0x%08xu); }\n",
                            (unsigned)op->dst, cur_pc);
                }
                fprintf(fp,
                        "%s    else { %saot_fp_slow_sp_fn(cpu, rt, OP_INTSP, 0u, fb, %uu, %uu, cyc, 0x%08xu); wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);%s }\n",
                        indent, loop_flush, (unsigned)op->dst, (unsigned)op->aux, cur_pc, loop_reload);
                break;
            case C674X_OP_INTDP:
                fprintf(fp, "%s    uint64_t fr = aot_f64_to_u64((double)(int32_t)gpr[%u]);\n", indent, op->src2);
                if (is_loop) {
                    fprintf(fp,
                            "%s    wbm = aot_sched_gpr_loop(cpu, rt, cyc + 4ULL, %uu, (uint32_t)fr, wbm, 0x%08xu); pending_wb++;\n"
                            "%s    wbm = aot_sched_gpr_loop(cpu, rt, cyc + 5ULL, %uu, (uint32_t)(fr >> 32), wbm, 0x%08xu); pending_wb++;\n",
                            indent, (unsigned)op->dst, cur_pc,
                            indent, (unsigned)(op->dst + 1u), cur_pc);
                } else {
                    fprintf(fp,
                            "%s    wbm = aot_sched_gpr_fn(cpu, rt, cyc + 4ULL, %uu, (uint32_t)fr, 0x%08xu);\n"
                            "%s    wbm = aot_sched_gpr_fn(cpu, rt, cyc + 5ULL, %uu, (uint32_t)(fr >> 32), 0x%08xu);\n",
                            indent, (unsigned)op->dst, cur_pc,
                            indent, (unsigned)(op->dst + 1u), cur_pc);
                }
                break;
            default:
                break;
            }
            fprintf(fp, "%s}\n", indent);
            continue;
        }

        if (op->op == C674X_OP_B_IMM) {
            if (has_pred) fprintf(fp, "%sif (%s) { ", indent, pvar);
            else fprintf(fp, "%s{ ", indent);
            fprintf(fp, "brc = aot_sched_br_fn(cpu, rt, cyc + 6ULL, 0x%08xu, brc); if (cyc + 6ULL < next_br) next_br = cyc + 6ULL; next_stop = (next_br < limit) ? next_br : limit; }\n",
                    op->imm);
            continue;
        }
        if (op->op == C674X_OP_B_REG) {
            if (has_pred) fprintf(fp, "%sif (%s) { ", indent, pvar);
            else fprintf(fp, "%s{ ", indent);
            fprintf(fp, "brc = aot_sched_br_fn(cpu, rt, cyc + 6ULL, gpr[%u], brc); if (cyc + 6ULL < next_br) next_br = cyc + 6ULL; next_stop = (next_br < limit) ? next_br : limit; }\n",
                    (unsigned)op->src2);
            continue;
        }
        if (op->op == C674X_OP_CALLP) {
            struct aot_e1_entry *ent = &e1[e1_n++];
            ent->dst = op->dst;
            ent->has_pred = has_pred;
            snprintf(ent->var_name, sizeof(ent->var_name), "e_%u_%u", var_pfx, (unsigned)i);
            if (has_pred) snprintf(ent->pred_name, sizeof(ent->pred_name), "%s", pvar);
            fprintf(fp, "%suint32_t %s = 0x%08xu;\n", indent, ent->var_name, op->addr);
            if (has_pred) fprintf(fp, "%sif (%s) { ", indent, pvar);
            else fprintf(fp, "%s{ ", indent);
            fprintf(fp, "brc = aot_sched_br_fn(cpu, rt, cyc + 6ULL, 0x%08xu, brc); if (cyc + 6ULL < next_br) next_br = cyc + 6ULL; next_stop = (next_br < limit) ? next_br : limit; }\n",
                    op->imm);
            continue;
        }
    }

    if (defer_e1_out != NULL) {
        *defer_e1_n_out = e1_n;
    } else {
        emit_commit_e1(fp, e1, e1_n, indent, cur_pc, is_loop);
    }
}

static uint8_t flatten_sploop_phase(const struct c674x_sploop_tpl *tpl,
                                    uint32_t cold_base,
                                    uint8_t ph,
                                    struct c674x_op flat[C674X_LOOP_STEADY_CAP])
{
    uint8_t flat_n = 0u;
    uint8_t k;
    for (k = 0u; k < tpl->steady_count[ph]; ++k) {
        struct c674x_op op = tpl->steady_ops[ph][k];
        if (op.op == C674X_OP_END) break;
        if (op.op == C674X_OP_SKIP_IF_FALSE) {
            if (k + 1u < tpl->steady_count[ph]) {
                struct c674x_op next = tpl->steady_ops[ph][++k];
                next.pred_reg = op.pred_reg;
                next.pred_inv = op.pred_inv;
                if (next.op == C674X_OP_COLD32 || next.op == C674X_OP_COLD16) {
                    next.imm = cold_base + next.imm;
                }
                flat[flat_n++] = next;
            }
            continue;
        }
        if (op.op == C674X_OP_COLD32 || op.op == C674X_OP_COLD16) {
            op.imm = cold_base + op.imm;
        }
        flat[flat_n++] = op;
    }
    return flat_n;
}

static void emit_sploop_phase(FILE *fp,
                              const struct c674x_sploop_tpl *tpl,
                              uint32_t cold_base,
                              uint8_t ph,
                              int has_cold)
{
    struct c674x_op flat[C674X_LOOP_STEADY_CAP];
    uint8_t flat_n = flatten_sploop_phase(tpl, cold_base, ph, flat);
    int is_last_ph = ((uint8_t)(ph + 1u) == tpl->ii);
    int has_slow = 0;

    fprintf(fp, "    L_PH_%u:\n", (unsigned)ph);
    fprintf(fp, "        if (AOT_UNLIKELY(cyc >= limit)) { ph = %uu; goto L_DONE; }\n", (unsigned)ph);
    fprintf(fp, "        AOT_COMMIT_WB_LOOP(cpu, rt, gpr, cyc, wbm, pending_wb, { (void)0; }, { ph = %uu; goto L_DONE; });\n",
            (unsigned)ph);
    if (has_cold) {
        fprintf(fp, "        if (AOT_UNLIKELY(CPU_F(cpu, uint8_t, OFF_BR_COUNT) != 0u)) { ph = %uu; goto L_DONE; }\n",
                (unsigned)ph);
    }

    if (!is_last_ph) {
        if (flat_n > 0u) {
            fprintf(fp, "        {\n            uint8_t slow_dirty = 0u;\n");
            emit_ops_block(fp, flat, flat_n, tpl->body_start_pc, 1, (unsigned)ph, "            ",
                           "L_EXIT_STATUS", &has_slow, NULL, NULL);
            if (has_slow) {
                fprintf(fp, "            if (AOT_UNLIKELY(slow_dirty != 0u)) { cyc++; t++; ph = %uu; goto L_DONE; }\n",
                        (unsigned)(ph + 1u));
            } else {
                fprintf(fp, "            (void)slow_dirty;\n");
            }
            fprintf(fp, "        }\n");
        }
        fprintf(fp, "        cyc++; t++;\n");
    } else {
        fprintf(fp, "        {\n            uint8_t slow_dirty = 0u;\n");
        fprintf(fp,
                "            int sploopw_cond = 1;\n"
                "            if (AOT_UNLIKELY(kind == 3u)) {\n"
                "                int8_t pr = CPU_F(cpu, int8_t, OFF_LOOP_PRED_REG);\n"
                "                uint8_t pi = CPU_F(cpu, uint8_t, OFF_LOOP_PRED_INV);\n"
                "                sploopw_cond = (pr < 0) ? 1 : (((gpr[(uint8_t)pr] != 0u) ^ pi) != 0u);\n"
                "            }\n");
        if (flat_n > 0u) {
            emit_ops_block(fp, flat, flat_n, tpl->body_start_pc, 1, (unsigned)ph, "            ",
                           "L_EXIT_STATUS", &has_slow, NULL, NULL);
        }
        fprintf(fp,
                "            if (AOT_UNLIKELY(kind == 3u)) {\n"
                "                if (!sploopw_cond) {\n"
                "                    int32_t fi = t / %d, de = fi * %d + %d - 1;\n"
                "                    CPU_F(cpu, int32_t, OFF_LOOP_FINAL_ITER) = fi;\n"
                "                    CPU_F(cpu, int32_t, OFF_LOOP_DRAIN_END) = (de > t) ? de : t;\n"
                "                    CPU_F(cpu, int32_t, OFF_LOOP_FIRST_POST) = t + 1 + %d;\n"
                "                    ph = 0u; t++; cyc++; goto L_TERM;\n"
                "                }\n"
                "            } else if (kind == 1u || (kind == 2u && t >= 3)) {\n"
                "                if (AOT_UNLIKELY(kind == 2u && t < %d)) ilc = CPU_F(cpu, uint32_t, OFF_PIPE_ILC);\n"
                "                if (ilc > 0u) {\n"
                "                    ilc--; ilc_dirty = 1;\n",
                (int)tpl->ii, (int)tpl->ii, (int)tpl->dynlen, (int)tpl->fetch_delay,
                3 + (int)tpl->ii);
        if (has_cold) {
            fprintf(fp, "                    CPU_P(cpu, uint32_t, OFF_CTRL)[CTRL_ILC] = ilc; CPU_F(cpu, uint32_t, OFF_PIPE_ILC) = ilc; ilc_dirty = 0;\n");
        }
        fprintf(fp,
                "                } else {\n"
                "                    int32_t fi = t / %d, de = fi * %d + %d - 1;\n"
                "                    CPU_F(cpu, int32_t, OFF_LOOP_FINAL_ITER) = fi;\n"
                "                    CPU_F(cpu, int32_t, OFF_LOOP_DRAIN_END) = (de > t) ? de : t;\n"
                "                    CPU_F(cpu, int32_t, OFF_LOOP_FIRST_POST) = t + 1 + %d;\n"
                "                    ph = 0u; t++; cyc++; goto L_TERM;\n"
                "                }\n"
                "            }\n",
                (int)tpl->ii, (int)tpl->ii, (int)tpl->dynlen, (int)tpl->fetch_delay);
        if (has_slow) {
            fprintf(fp, "            if (AOT_UNLIKELY(slow_dirty != 0u)) { cyc++; t++; ph = 0u; goto L_DONE; }\n");
        } else {
            fprintf(fp, "            (void)slow_dirty;\n");
        }
        fprintf(fp, "        }\n        cyc++; t++;\n");
    }
}

struct aot_sl_del {
    uint8_t prod_ph;
    uint8_t land_ph;
    uint8_t lat;
    uint8_t wraps;
    uint8_t dst;
    uint8_t is_pred;
};

static void sl_touch_reg(uint64_t *mask, uint8_t r)
{
    if (r < 64u) *mask |= (1ULL << r);
}

static void emit_sl_flush_live_ex(FILE *fp,
                                  const struct aot_sl_del *del,
                                  unsigned ndel,
                                  uint8_t cur_ph,
                                  uint8_t ii,
                                  uint32_t body_pc,
                                  const char *indent,
                                  int allow_zero_to_gpr,
                                  int all_valid,
                                  int after_phase,
                                  uint8_t prev_p)
{
    unsigned pass, k;
    /* Emit oldest-first: wraps==1 in ascending prod_ph, then wraps==0 in ascending prod_ph */
    for (pass = 0u; pass < 2u; ++pass) {
        uint8_t p;
        for (p = 0u; p < ii; ++p) {
            for (k = 0u; k < ndel; ++k) {
                uint8_t want_w = (pass == 0u) ? 1u : 0u;
                unsigned dist;
                if (del[k].wraps != want_w || del[k].prod_ph != p) continue;
                dist = (del[k].land_ph >= cur_ph)
                     ? (unsigned)(del[k].land_ph - cur_ph)
                     : (unsigned)(del[k].land_ph + ii - cur_ph);
                if (all_valid && !del[k].is_pred) {
                    int live;
                    if (!after_phase) {
                        live = del[k].wraps
                             ? (del[k].prod_ph < cur_ph || cur_ph < del[k].land_ph)
                             : (del[k].prod_ph < cur_ph && cur_ph < del[k].land_ph);
                    } else {
                        live = del[k].wraps
                             ? (del[k].prod_ph <= prev_p || (unsigned)(prev_p + 1u) <= (unsigned)del[k].land_ph)
                             : (del[k].prod_ph <= prev_p && (unsigned)(prev_p + 1u) <= (unsigned)del[k].land_ph);
                    }
                    if (!live) continue;
                    if (dist == 0u && allow_zero_to_gpr) {
                        fprintf(fp, "%sgpr[%u] = d_%u;\n", indent, (unsigned)del[k].dst, k);
                    } else {
                        fprintf(fp, "%swbm = aot_sched_gpr_loop(cpu, rt, cyc + %uULL, %uu, d_%u, wbm, 0x%08xu); pending_wb++;\n",
                                indent, dist, (unsigned)del[k].dst, k, body_pc);
                    }
                } else {
                    if (dist == 0u && allow_zero_to_gpr) {
                        fprintf(fp, "%sif (dv_%u) { gpr[%u] = d_%u; dv_%u = 0u; }\n",
                                indent, k, (unsigned)del[k].dst, k, k);
                    } else {
                        fprintf(fp, "%sif (dv_%u) { wbm = aot_sched_gpr_loop(cpu, rt, cyc + %uULL, %uu, d_%u, wbm, 0x%08xu); pending_wb++; dv_%u = 0u; }\n",
                                indent, k, dist, (unsigned)del[k].dst, k, body_pc, k);
                    }
                }
            }
        }
    }
}

static void emit_sl_flush_live(FILE *fp,
                               const struct aot_sl_del *del,
                               unsigned ndel,
                               uint8_t cur_ph,
                               uint8_t ii,
                               uint32_t body_pc,
                               const char *indent,
                               int allow_zero_to_gpr)
{
    emit_sl_flush_live_ex(fp, del, ndel, cur_ph, ii, body_pc, indent, allow_zero_to_gpr, 0, 0, 0u);
}

static void emit_sl_store_regs(FILE *fp, uint64_t reg_mask, const char *indent)
{
    unsigned r;
    for (r = 0u; r < 64u; ++r) {
        if ((reg_mask & (1ULL << r)) != 0ULL) {
            fprintf(fp, "%sgpr[%u] = r_%u;\n", indent, r, r);
        }
    }
}

static void emit_sl_load_regs(FILE *fp, uint64_t reg_mask, const char *indent)
{
    unsigned r;
    for (r = 0u; r < 64u; ++r) {
        if ((reg_mask & (1ULL << r)) != 0ULL) {
            fprintf(fp, "%suint32_t r_%u = gpr[%u];\n", indent, r, r);
        }
    }
}

static void emit_sl_scalar_phases(FILE *fp,
                                  const struct c674x_sploop_tpl *tpl,
                                  struct c674x_op ph_ops[C674X_LOOP_MAX_II][C674X_LOOP_STEADY_CAP],
                                  const uint8_t ph_cnt[C674X_LOOP_MAX_II],
                                  const struct aot_sl_del *del,
                                  unsigned ndel,
                                  uint16_t op_del_idx[C674X_LOOP_MAX_II][C674X_LOOP_STEADY_CAP],
                                  uint16_t op_base_del_idx[C674X_LOOP_MAX_II][C674X_LOOP_STEADY_CAP],
                                  uint64_t reg_mask,
                                  int use_r,
                                  int with_wbm,
                                  int all_valid,
                                  const char *indent)
{
    uint8_t p;
    uint8_t ii = tpl->ii;
    uint32_t body_pc = tpl->body_start_pc;

    for (p = 0u; p < ii; ++p) {
        uint8_t i;
        unsigned pass, k;
        int has_store = 0;
        int has_fp_check = 0;

        /* 1. Optional incoming prolog WB commit (only in peel iter when with_wbm==1) */
        if (with_wbm) {
            fprintf(fp, "%sif (AOT_UNLIKELY(wbm != 0u)) {\n", indent);
            fprintf(fp, "%s    AOT_COMMIT_WB_LOOP(cpu, rt, gpr, cyc, wbm, pending_wb, { (void)0; }, {\n", indent);
            emit_sl_flush_live(fp, del, ndel, p, ii, body_pc, "                ", 1);
            fprintf(fp, "%s        ph = %uu; goto L_DONE;\n%s    });\n%s}\n", indent, (unsigned)p, indent, indent);
        }

        /* 2. Commit all delayed scalars landing at phase p (oldest-first: wraps==1 then wraps==0) */
        for (pass = 0u; pass < 2u; ++pass) {
            uint8_t pp;
            for (pp = 0u; pp < ii; ++pp) {
                for (k = 0u; k < ndel; ++k) {
                    uint8_t want_w = (pass == 0u) ? 1u : 0u;
                    if (del[k].land_ph != p || del[k].wraps != want_w || del[k].prod_ph != pp) continue;
                    if (all_valid && !del[k].is_pred) {
                        fprintf(fp, "%s", indent);
                        emit_gpr(fp, del[k].dst, use_r);
                        fprintf(fp, " = d_%u;\n", k);
                    } else {
                        fprintf(fp, "%sif (dv_%u) { ", indent, k);
                        emit_gpr(fp, del[k].dst, use_r);
                        fprintf(fp, " = d_%u; dv_%u = 0u; }\n", k, k);
                    }
                }
            }
        }

        /* 3. Branchless FP pre-check in phase p (1 branch per phase instead of 3 per op!) */
        for (i = 0u; i < ph_cnt[p]; ++i) {
            uint8_t o = ph_ops[p][i].op;
            if (o == C674X_OP_ADDSP || o == C674X_OP_SUBSP || o == C674X_OP_MPYSP ||
                o == C674X_OP_MPYSP2DP || o == C674X_OP_SPDP || o == C674X_OP_DPSP ||
                o == C674X_OP_INTSP) {
                has_fp_check = 1;
            }
            if (o >= C674X_OP_STW_IMM && o <= C674X_OP_STDW_IMM) has_store = 1;
        }

        fprintf(fp, "%s{\n", indent);
        for (i = 0u; i < ph_cnt[p]; ++i) {
            const struct c674x_op *op = &ph_ops[p][i];
            if (op->pred_reg != 0xffu) {
                fprintf(fp, "%s    int fp_%u = (", indent, (unsigned)i);
                emit_gpr(fp, op->pred_reg, use_r);
                fprintf(fp, " %s 0u);\n", op->pred_inv ? "==" : "!=");
            }
        }

        if (has_fp_check) {
            fprintf(fp, "%s    uint32_t _fp_bad = 0u;\n", indent);
            for (i = 0u; i < ph_cnt[p]; ++i) {
                const struct c674x_op *op = &ph_ops[p][i];
                int has_pred = (op->pred_reg != 0xffu);
                if (op->op == C674X_OP_ADDSP || op->op == C674X_OP_SUBSP || op->op == C674X_OP_MPYSP) {
                    const char *sym = (op->op == C674X_OP_ADDSP) ? "+" : (op->op == C674X_OP_SUBSP) ? "-" : "*";
                    const char *creg = (op->op == C674X_OP_MPYSP) ? "CTRL_FMCR" : "CTRL_FADCR";
                    const char *sticky = (op->op == C674X_OP_ADDSP) ? " || (da != 0.0 && db != 0.0 && (fd == da || fd == db))"
                                       : (op->op == C674X_OP_SUBSP) ? " || (da != 0.0 && db != 0.0 && (fd == da || fd == -db))"
                                       : "";
                    fprintf(fp, "%s    uint32_t fvr_%u = 0u;\n", indent, (unsigned)i);
                    if (has_pred) fprintf(fp, "%s    if (fp_%u) { ", indent, (unsigned)i);
                    else fprintf(fp, "%s    { ", indent);
                    fprintf(fp, "uint32_t fa = "); emit_gpr(fp, op->src1, use_r);
                    fprintf(fp, ", fb = "); emit_gpr(fp, op->src2, use_r);
                    fprintf(fp, "; double da = (double)aot_u32_to_f32(fa), db = (double)aot_u32_to_f32(fb), fd = da %s db; uint32_t fr = aot_f32_to_u32((float)fd); fvr_%u = fr; _fp_bad |= aot_sp_bad(fa) | aot_sp_bad(fb) | aot_sp_bad(fr) | (uint32_t)((fr & 0x7fffffffu) == 0u && fd != 0.0) | (uint32_t)(((double)aot_u32_to_f32(fr) != fd%s) && aot_fp_needs_flag(cpu, %s, %uu)); }\n",
                            sym, (unsigned)i, sticky, creg, (unsigned)op->aux);
                } else if (op->op == C674X_OP_MPYSP2DP) {
                    fprintf(fp, "%s    uint64_t fvd_%u = 0ULL;\n", indent, (unsigned)i);
                    if (has_pred) fprintf(fp, "%s    if (fp_%u) { ", indent, (unsigned)i);
                    else fprintf(fp, "%s    { ", indent);
                    fprintf(fp, "uint32_t fa = "); emit_gpr(fp, op->src1, use_r);
                    fprintf(fp, ", fb = "); emit_gpr(fp, op->src2, use_r);
                    fprintf(fp, "; fvd_%u = aot_f64_to_u64((double)aot_u32_to_f32(fa) * (double)aot_u32_to_f32(fb)); _fp_bad |= aot_sp_bad(fa) | aot_sp_bad(fb); }\n",
                            (unsigned)i);
                } else if (op->op == C674X_OP_SPDP) {
                    fprintf(fp, "%s    uint64_t fvd_%u = 0ULL;\n", indent, (unsigned)i);
                    if (has_pred) fprintf(fp, "%s    if (fp_%u) { ", indent, (unsigned)i);
                    else fprintf(fp, "%s    { ", indent);
                    fprintf(fp, "uint32_t fb = "); emit_gpr(fp, op->src2, use_r);
                    fprintf(fp, "; fvd_%u = aot_f64_to_u64((double)aot_u32_to_f32(fb)); _fp_bad |= aot_sp_bad(fb); }\n",
                            (unsigned)i);
                } else if (op->op == C674X_OP_DPSP) {
                    fprintf(fp, "%s    uint32_t fvr_%u = 0u;\n", indent, (unsigned)i);
                    if (has_pred) fprintf(fp, "%s    if (fp_%u) { ", indent, (unsigned)i);
                    else fprintf(fp, "%s    { ", indent);
                    fprintf(fp, "uint64_t raw = ((uint64_t)"); emit_gpr(fp, op->src2 + 1u, use_r);
                    fprintf(fp, " << 32) | (uint64_t)"); emit_gpr(fp, op->src2, use_r);
                    fprintf(fp, "; double fd = aot_u64_to_f64(raw); uint32_t fr = aot_f32_to_u32((float)fd); fvr_%u = fr; _fp_bad |= aot_dp_bad(raw) | aot_sp_bad(fr) | (uint32_t)((fr & 0x7fffffffu) == 0u && fd != 0.0) | (uint32_t)((double)aot_u32_to_f32(fr) != fd && aot_fp_needs_flag(cpu, CTRL_FADCR, %uu)); }\n",
                            (unsigned)i, (unsigned)op->aux);
                } else if (op->op == C674X_OP_INTSP) {
                    fprintf(fp, "%s    uint32_t fvr_%u = 0u;\n", indent, (unsigned)i);
                    if (has_pred) fprintf(fp, "%s    if (fp_%u) { ", indent, (unsigned)i);
                    else fprintf(fp, "%s    { ", indent);
                    fprintf(fp, "double fd = (double)(int32_t)"); emit_gpr(fp, op->src2, use_r);
                    fprintf(fp, "; uint32_t fr = aot_f32_to_u32((float)fd); fvr_%u = fr; _fp_bad |= (uint32_t)((double)aot_u32_to_f32(fr) != fd && aot_fp_needs_flag(cpu, CTRL_FADCR, %uu)); }\n",
                            (unsigned)i, (unsigned)op->aux);
                }
            }
            fprintf(fp, "%s    if (AOT_UNLIKELY(_fp_bad != 0u)) {\n", indent);
            if (use_r) emit_sl_store_regs(fp, reg_mask, "                    ");
            emit_sl_flush_live_ex(fp, del, ndel, p, ii, body_pc, "                    ", 0, all_valid, 0, 0u);
            fprintf(fp, "%s        ph = %uu; goto L_SCALAR_BAIL;\n%s    }\n", indent, (unsigned)p, indent);
        }

        if (has_store) {
            fprintf(fp, "%s    uint8_t slow_dirty = 0u;\n", indent);
        }

        /* 4. Execute ops of phase p, producing directly into d_<idx> (/ dv_<idx>) */
        for (i = 0u; i < ph_cnt[p]; ++i) {
            const struct c674x_op *op = &ph_ops[p][i];
            int has_pred = (op->pred_reg != 0xffu);
            uint16_t didx = op_del_idx[p][i];
            uint16_t bidx = op_base_del_idx[p][i];
            const char *set_dv_fmt = (all_valid && !has_pred) ? "" : "; dv_%u = 1u";

            if (op->op == C674X_OP_NOP || op->op == C674X_OP_END) continue;

            if (op->op >= C674X_OP_MV && op->op <= C674X_OP_LMBD_R) {
                if (has_pred) {
                    fprintf(fp, "%s    if (fp_%u) { d_%u = ", indent, (unsigned)i, (unsigned)didx);
                    emit_e1_rhs_mode(fp, op, use_r);
                    fprintf(fp, "; dv_%u = 1u; }\n", (unsigned)didx);
                } else {
                    fprintf(fp, "%s    d_%u = ", indent, (unsigned)didx);
                    emit_e1_rhs_mode(fp, op, use_r);
                    if (!all_valid) fprintf(fp, "; dv_%u = 1u;\n", (unsigned)didx);
                    else fprintf(fp, ";\n");
                }
                continue;
            }

            if (op->op >= C674X_OP_LDW_IMM && op->op <= C674X_OP_STDW_IMM) {
                uint8_t amode = op->aux & 3u;
                int is_store = (op->op >= C674X_OP_STW_IMM);
                unsigned sz = 4u;
                if (op->op == C674X_OP_LDH_IMM || op->op == C674X_OP_LDHU_IMM || op->op == C674X_OP_STH_IMM) sz = 2u;
                else if (op->op == C674X_OP_LDB_IMM || op->op == C674X_OP_LDBU_IMM || op->op == C674X_OP_STB_IMM) sz = 1u;
                else if (op->op == C674X_OP_LDDW_IMM || op->op == C674X_OP_STDW_IMM) sz = 8u;

                if (has_pred) fprintf(fp, "%s    if (fp_%u) {\n", indent, (unsigned)i);
                else fprintf(fp, "%s    {\n", indent);
                fprintf(fp, "%s        uint32_t base = ", indent); emit_gpr(fp, op->src2, use_r);
                fprintf(fp, ", eff = base + 0x%08xu, addr = %s, off = addr - AOT_L2_BASE;\n",
                        op->imm, (amode == 2u) ? "base" : "eff");
                if (amode != 0u) {
                    if (all_valid && !has_pred) fprintf(fp, "%s        d_%u = eff;\n", indent, (unsigned)bidx);
                    else fprintf(fp, "%s        d_%u = eff; dv_%u = 1u;\n", indent, (unsigned)bidx, (unsigned)bidx);
                }
                if (!is_store) {
                    if (sz == 8u) {
                        fprintf(fp,
                                "%s        uint64_t dv = AOT_LIKELY(off <= AOT_L2_SIZE - 8u) ? aot_rd64(l2 + off) : aot_mmio_rd_fn(cpu, rt, addr, 8u, cyc, active0 + (cyc - cyc0), CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED), 0x%08xu);\n",
                                indent, body_pc);
                        if (all_valid && !has_pred) {
                            fprintf(fp, "%s        d_%u = (uint32_t)dv; d_%u = (uint32_t)(dv >> 32);\n",
                                    indent, (unsigned)didx, (unsigned)(didx + 1u));
                        } else {
                            fprintf(fp, "%s        d_%u = (uint32_t)dv; dv_%u = 1u; d_%u = (uint32_t)(dv >> 32); dv_%u = 1u;\n",
                                    indent, (unsigned)didx, (unsigned)didx, (unsigned)(didx + 1u), (unsigned)(didx + 1u));
                        }
                    } else {
                        const char *rd_expr = (sz == 4u) ? "aot_rd32(l2 + off)"
                                            : (sz == 2u) ? "aot_rd16(l2 + off)"
                                                         : "(uint32_t)l2[off]";
                        fprintf(fp,
                                "%s        uint32_t lv = AOT_LIKELY(off <= AOT_L2_SIZE - %uu) ? %s : (uint32_t)aot_mmio_rd_fn(cpu, rt, addr, %uu, cyc, active0 + (cyc - cyc0), CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED), 0x%08xu);\n",
                                indent, sz, rd_expr, sz, body_pc);
                        if (op->op == C674X_OP_LDH_IMM) fprintf(fp, "%s        lv = (uint32_t)(int32_t)(int16_t)lv;\n", indent);
                        else if (op->op == C674X_OP_LDB_IMM) fprintf(fp, "%s        lv = (uint32_t)(int32_t)(int8_t)lv;\n", indent);
                        if (all_valid && !has_pred) fprintf(fp, "%s        d_%u = lv;\n", indent, (unsigned)didx);
                        else fprintf(fp, "%s        d_%u = lv; dv_%u = 1u;\n", indent, (unsigned)didx, (unsigned)didx);
                    }
                } else {
                    if (sz == 8u) {
                        fprintf(fp, "%s        uint64_t sv = ((uint64_t)", indent); emit_gpr(fp, op->dst + 1u, use_r);
                        fprintf(fp, " << 32) | (uint64_t)"); emit_gpr(fp, op->dst, use_r); fprintf(fp, ";\n");
                    } else {
                        uint32_t mask = (sz == 4u) ? 0xffffffffu : (sz == 2u) ? 0xffffu : 0xffu;
                        fprintf(fp, "%s        uint32_t sv = ", indent); emit_gpr(fp, op->dst, use_r);
                        fprintf(fp, " & 0x%08xu;\n", mask);
                    }
                    fprintf(fp,
                            "%s        if (AOT_LIKELY(off <= AOT_L2_SIZE - %uu && !aot_l2_store_needs_slow(cpu, addr, off, %uu, wlo, wlen))) {\n",
                            indent, sz, sz);
                    if (sz == 8u) fprintf(fp, "%s            aot_wr64(l2 + off, sv);\n", indent);
                    else if (sz == 4u) fprintf(fp, "%s            aot_wr32(l2 + off, sv);\n", indent);
                    else if (sz == 2u) fprintf(fp, "%s            aot_wr16(l2 + off, sv);\n", indent);
                    else fprintf(fp, "%s            l2[off] = (uint8_t)sv;\n", indent);
                    fprintf(fp,
                            "%s        } else {\n"
                            "%s            int _sr = aot_store_cold_fn(cpu, rt, addr, %uu, (uint64_t)sv, cyc, active0 + (cyc - cyc0), CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED), 0x%08xu);\n"
                            "%s            limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
                            "%s            if (AOT_UNLIKELY((_sr & 1) != 0)) {\n",
                            indent, indent, sz, body_pc, indent, indent);
                    if (use_r) emit_sl_store_regs(fp, reg_mask, "                        ");
                    fprintf(fp, "%s                goto L_EXIT_STATUS;\n%s            }\n", indent, indent);
                    fprintf(fp, "%s            if ((_sr & 4) != 0 || cyc + %uULL > limit) slow_dirty = 1u;\n%s        }\n",
                            indent, (unsigned)(ii - p), indent);
                }
                fprintf(fp, "%s    }\n", indent);
                continue;
            }

            if (op->op >= C674X_OP_MPY32 && op->op <= C674X_OP_MPYLH) {
                if (has_pred) fprintf(fp, "%s    if (fp_%u) { d_%u = ", indent, (unsigned)i, (unsigned)didx);
                else fprintf(fp, "%s    d_%u = ", indent, (unsigned)didx);
                switch (op->op) {
                case C674X_OP_MPY32: emit_gpr(fp, op->src1, use_r); fprintf(fp, " * "); emit_gpr(fp, op->src2, use_r); break;
                case C674X_OP_MPY:   fprintf(fp, "(uint32_t)((int32_t)(int16_t)"); emit_gpr(fp, op->src1, use_r); fprintf(fp, " * (int32_t)(int16_t)"); emit_gpr(fp, op->src2, use_r); fprintf(fp, ")"); break;
                case C674X_OP_MPYU:  fprintf(fp, "("); emit_gpr(fp, op->src1, use_r); fprintf(fp, " & 0xffffu) * ("); emit_gpr(fp, op->src2, use_r); fprintf(fp, " & 0xffffu)"); break;
                case C674X_OP_MPYH:  fprintf(fp, "(uint32_t)(((int32_t)"); emit_gpr(fp, op->src1, use_r); fprintf(fp, " >> 16) * ((int32_t)"); emit_gpr(fp, op->src2, use_r); fprintf(fp, " >> 16))"); break;
                case C674X_OP_MPYHL: fprintf(fp, "(uint32_t)(((int32_t)"); emit_gpr(fp, op->src1, use_r); fprintf(fp, " >> 16) * (int32_t)(int16_t)"); emit_gpr(fp, op->src2, use_r); fprintf(fp, ")"); break;
                case C674X_OP_MPYLH: fprintf(fp, "(uint32_t)((int32_t)(int16_t)"); emit_gpr(fp, op->src1, use_r); fprintf(fp, " * ((int32_t)"); emit_gpr(fp, op->src2, use_r); fprintf(fp, " >> 16))"); break;
                default: fprintf(fp, "0u"); break;
                }
                if (has_pred) fprintf(fp, "; dv_%u = 1u; }\n", (unsigned)didx);
                else if (!all_valid) fprintf(fp, "; dv_%u = 1u;\n", (unsigned)didx);
                else fprintf(fp, ";\n");
                continue;
            }

            if (op->op == C674X_OP_ADDSP || op->op == C674X_OP_SUBSP || op->op == C674X_OP_MPYSP || op->op == C674X_OP_DPSP || op->op == C674X_OP_INTSP) {
                if (has_pred) fprintf(fp, "%s    if (fp_%u) { d_%u = fvr_%u; dv_%u = 1u; }\n", indent, (unsigned)i, (unsigned)didx, (unsigned)i, (unsigned)didx);
                else if (!all_valid) fprintf(fp, "%s    d_%u = fvr_%u; dv_%u = 1u;\n", indent, (unsigned)didx, (unsigned)i, (unsigned)didx);
                else fprintf(fp, "%s    d_%u = fvr_%u;\n", indent, (unsigned)didx, (unsigned)i);
                continue;
            }
            if (op->op == C674X_OP_MPYSP2DP || op->op == C674X_OP_SPDP) {
                if (has_pred) {
                    fprintf(fp, "%s    if (fp_%u) { d_%u = (uint32_t)fvd_%u; dv_%u = 1u; d_%u = (uint32_t)(fvd_%u >> 32); dv_%u = 1u; }\n",
                            indent, (unsigned)i, (unsigned)didx, (unsigned)i, (unsigned)didx, (unsigned)(didx + 1u), (unsigned)i, (unsigned)(didx + 1u));
                } else if (!all_valid) {
                    fprintf(fp, "%s    d_%u = (uint32_t)fvd_%u; dv_%u = 1u; d_%u = (uint32_t)(fvd_%u >> 32); dv_%u = 1u;\n",
                            indent, (unsigned)didx, (unsigned)i, (unsigned)didx, (unsigned)(didx + 1u), (unsigned)i, (unsigned)(didx + 1u));
                } else {
                    fprintf(fp, "%s    d_%u = (uint32_t)fvd_%u; d_%u = (uint32_t)(fvd_%u >> 32);\n",
                            indent, (unsigned)didx, (unsigned)i, (unsigned)(didx + 1u), (unsigned)i);
                }
                continue;
            }
            if (op->op == C674X_OP_INTDP) {
                if (has_pred) fprintf(fp, "%s    if (fp_%u) {\n", indent, (unsigned)i);
                else fprintf(fp, "%s    {\n", indent);
                fprintf(fp, "%s        uint64_t fr = aot_f64_to_u64((double)(int32_t)", indent);
                emit_gpr(fp, op->src2, use_r);
                if (all_valid && !has_pred) {
                    fprintf(fp, ");\n%s        d_%u = (uint32_t)fr; d_%u = (uint32_t)(fr >> 32);\n%s    }\n",
                            indent, (unsigned)didx, (unsigned)(didx + 1u), indent);
                } else {
                    fprintf(fp, ");\n%s        d_%u = (uint32_t)fr; dv_%u = 1u; d_%u = (uint32_t)(fr >> 32); dv_%u = 1u;\n%s    }\n",
                            indent, (unsigned)didx, (unsigned)didx, (unsigned)(didx + 1u), (unsigned)(didx + 1u), indent);
                }
                continue;
            }
            (void)set_dv_fmt;
        }

        if (has_store) {
            fprintf(fp, "%s    if (AOT_UNLIKELY(slow_dirty != 0u)) {\n", indent);
            if (use_r) emit_sl_store_regs(fp, reg_mask, "                ");
            if ((uint8_t)(p + 1u) == ii) {
                fprintf(fp, "%s        ilc--; ilc_dirty = 1;\n", indent);
            }
            fprintf(fp, "%s        cyc++; t++;\n", indent);
            emit_sl_flush_live_ex(fp, del, ndel, (uint8_t)((p + 1u) % ii), ii, body_pc, "                ", 0, all_valid, 1, p);
            fprintf(fp, "%s        ph = %uu; goto L_DONE;\n%s    }\n", indent, (unsigned)((p + 1u) % ii), indent);
        }

        fprintf(fp, "%s}\n%scyc++; t++;\n", indent, indent);
    }
    fprintf(fp, "%silc--; ilc_dirty = 1;\n", indent);
}

static int emit_sploop_scalar_fast(FILE *fp, const struct c674x_sploop_tpl *tpl, uint32_t cold_base)
{
    struct c674x_op ph_ops[C674X_LOOP_MAX_II][C674X_LOOP_STEADY_CAP];
    uint8_t ph_cnt[C674X_LOOP_MAX_II];
    struct aot_sl_del del[64];
    uint16_t op_del_idx[C674X_LOOP_MAX_II][C674X_LOOP_STEADY_CAP];
    uint16_t op_base_del_idx[C674X_LOOP_MAX_II][C674X_LOOP_STEADY_CAP];
    unsigned ndel = 0u;
    uint64_t reg_mask = 0ULL;
    uint8_t p, i;
    uint8_t ii = tpl->ii;

    if (ii < 5u) return 0;

    for (p = 0u; p < ii; ++p) {
        ph_cnt[p] = flatten_sploop_phase(tpl, cold_base, p, ph_ops[p]);
        for (i = 0u; i < ph_cnt[p]; ++i) {
            const struct c674x_op *op = &ph_ops[p][i];
            int has_pred = (op->pred_reg != 0xffu);
            op_del_idx[p][i] = 0xffffu;
            op_base_del_idx[p][i] = 0xffffu;
            if (has_pred) sl_touch_reg(&reg_mask, op->pred_reg);
            if (op->op == C674X_OP_NOP || op->op == C674X_OP_END) continue;
            if (op->op == C674X_OP_COLD32 || op->op == C674X_OP_COLD16 ||
                op->op == C674X_OP_B_IMM || op->op == C674X_OP_B_REG || op->op == C674X_OP_CALLP) {
                return 0;
            }
            if (op->op >= C674X_OP_MV && op->op <= C674X_OP_LMBD_R) {
                if (ndel + 1u > 64u) return 0;
                sl_touch_reg(&reg_mask, op->dst);
                sl_touch_reg(&reg_mask, op->src1);
                sl_touch_reg(&reg_mask, op->src2);
                op_del_idx[p][i] = (uint16_t)ndel;
                del[ndel].prod_ph = p; del[ndel].lat = 1u;
                del[ndel].land_ph = (uint8_t)((p + 1u) % ii);
                del[ndel].wraps = (uint8_t)((p + 1u >= ii) ? 1u : 0u);
                del[ndel].dst = op->dst; del[ndel].is_pred = (uint8_t)has_pred;
                ndel++;
            } else if (op->op >= C674X_OP_LDW_IMM && op->op <= C674X_OP_STDW_IMM) {
                uint8_t amode = op->aux & 3u;
                int is_store = (op->op >= C674X_OP_STW_IMM);
                int is_dw = (op->op == C674X_OP_LDDW_IMM || op->op == C674X_OP_STDW_IMM);
                sl_touch_reg(&reg_mask, op->src2);
                sl_touch_reg(&reg_mask, op->dst);
                if (is_dw) sl_touch_reg(&reg_mask, (uint8_t)(op->dst + 1u));
                if (amode != 0u) {
                    if (ndel + 1u > 64u) return 0;
                    op_base_del_idx[p][i] = (uint16_t)ndel;
                    del[ndel].prod_ph = p; del[ndel].lat = 1u;
                    del[ndel].land_ph = (uint8_t)((p + 1u) % ii);
                    del[ndel].wraps = (uint8_t)((p + 1u >= ii) ? 1u : 0u);
                    del[ndel].dst = op->src2; del[ndel].is_pred = (uint8_t)has_pred;
                    ndel++;
                }
                if (!is_store) {
                    unsigned cnt = is_dw ? 2u : 1u;
                    if (ndel + cnt > 64u) return 0;
                    op_del_idx[p][i] = (uint16_t)ndel;
                    del[ndel].prod_ph = p; del[ndel].lat = 5u;
                    del[ndel].land_ph = (uint8_t)((p + 5u) % ii);
                    del[ndel].wraps = (uint8_t)((p + 5u >= ii) ? 1u : 0u);
                    del[ndel].dst = op->dst; del[ndel].is_pred = (uint8_t)has_pred;
                    ndel++;
                    if (is_dw) {
                        del[ndel].prod_ph = p; del[ndel].lat = 5u;
                        del[ndel].land_ph = (uint8_t)((p + 5u) % ii);
                        del[ndel].wraps = (uint8_t)((p + 5u >= ii) ? 1u : 0u);
                        del[ndel].dst = (uint8_t)(op->dst + 1u); del[ndel].is_pred = (uint8_t)has_pred;
                        ndel++;
                    }
                }
            } else if (op->op >= C674X_OP_MPY32 && op->op <= C674X_OP_MPYLH) {
                uint8_t lat = (op->op == C674X_OP_MPY32) ? 4u : 2u;
                if (ndel + 1u > 64u) return 0;
                sl_touch_reg(&reg_mask, op->src1); sl_touch_reg(&reg_mask, op->src2); sl_touch_reg(&reg_mask, op->dst);
                op_del_idx[p][i] = (uint16_t)ndel;
                del[ndel].prod_ph = p; del[ndel].lat = lat;
                del[ndel].land_ph = (uint8_t)((p + lat) % ii);
                del[ndel].wraps = (uint8_t)((p + lat >= ii) ? 1u : 0u);
                del[ndel].dst = op->dst; del[ndel].is_pred = (uint8_t)has_pred;
                ndel++;
            } else if (op->op >= C674X_OP_ADDSP && op->op <= C674X_OP_INTDP) {
                int is_dp_dst = (op->op == C674X_OP_MPYSP2DP || op->op == C674X_OP_SPDP || op->op == C674X_OP_INTDP);
                uint8_t lat_lo = (op->op == C674X_OP_SPDP) ? 1u : 4u;
                uint8_t lat_hi = (op->op == C674X_OP_SPDP) ? 2u : 5u;
                if (ndel + (is_dp_dst ? 2u : 1u) > 64u) return 0;
                sl_touch_reg(&reg_mask, op->src1); sl_touch_reg(&reg_mask, op->src2); sl_touch_reg(&reg_mask, op->dst);
                if (op->op == C674X_OP_DPSP) sl_touch_reg(&reg_mask, (uint8_t)(op->src2 + 1u));
                if (is_dp_dst) sl_touch_reg(&reg_mask, (uint8_t)(op->dst + 1u));
                op_del_idx[p][i] = (uint16_t)ndel;
                del[ndel].prod_ph = p; del[ndel].lat = lat_lo;
                del[ndel].land_ph = (uint8_t)((p + lat_lo) % ii);
                del[ndel].wraps = (uint8_t)((p + lat_lo >= ii) ? 1u : 0u);
                del[ndel].dst = op->dst; del[ndel].is_pred = (uint8_t)has_pred;
                ndel++;
                if (is_dp_dst) {
                    del[ndel].prod_ph = p; del[ndel].lat = lat_hi;
                    del[ndel].land_ph = (uint8_t)((p + lat_hi) % ii);
                    del[ndel].wraps = (uint8_t)((p + lat_hi >= ii) ? 1u : 0u);
                    del[ndel].dst = (uint8_t)(op->dst + 1u); del[ndel].is_pred = (uint8_t)has_pred;
                    ndel++;
                }
            } else {
                return 0;
            }
        }
    }

    fprintf(fp,
            "    if (AOT_LIKELY(ph == 0u && kind != 3u && (kind == 1u || t >= %d) && cyc + %uULL <= limit && ilc > 0u)) {\n",
            3 + (int)ii, (unsigned)ii);
    for (i = 0u; i < ndel; ++i) {
        fprintf(fp, "        uint32_t d_%u = 0u; uint8_t dv_%u = 0u;\n", (unsigned)i, (unsigned)i);
    }
    /* Unconditional 1-iter peel: drains prolog wbm -> 0 AND primes all wraps==1 scalars! */
    fprintf(fp, "        {\n");
    emit_sl_scalar_phases(fp, tpl, ph_ops, ph_cnt, del, ndel, op_del_idx, op_base_del_idx,
                          reg_mask, 0, 1, 0, "            ");
    fprintf(fp, "        }\n");
    /* Pure hardware-register inner loop (ZERO cpu->wb[], ZERO gpr[] memory ops, ZERO dv_k for uncond ops!) */
    fprintf(fp, "        if (AOT_LIKELY(wbm == 0u && cyc + %uULL <= limit && ilc > 0u)) {\n", (unsigned)ii);
    emit_sl_load_regs(fp, reg_mask, "            ");
    fprintf(fp, "            while (AOT_LIKELY(cyc + %uULL <= limit && ilc > 0u)) {\n", (unsigned)ii);
    emit_sl_scalar_phases(fp, tpl, ph_ops, ph_cnt, del, ndel, op_del_idx, op_base_del_idx,
                          reg_mask, 1, 0, 1, "                ");
    fprintf(fp, "            }\n");
    emit_sl_store_regs(fp, reg_mask, "            ");
    fprintf(fp, "        }\n");
    /* Spill cross-iteration live scalars back to cpu->wb[] */
    emit_sl_flush_live(fp, del, ndel, 0u, ii, tpl->body_start_pc, "        ", 0);
    fprintf(fp, "    }\nL_SCALAR_BAIL:\n");
    return 1;
}

static void emit_sploop_prolog(FILE *fp, const struct c674x_sploop_tpl *tpl, uint32_t cold_base)
{
    uint8_t ct;
    uint8_t ii = tpl->ii;
    uint8_t dynlen = tpl->dynlen;

    if (dynlen == 0u) return;
    if (dynlen > 32u) {
        fprintf(fp, "    if (AOT_UNLIKELY(t < %d)) return -1;\n", (int)dynlen);
        return;
    }
    for (ct = 0u; ct < dynlen; ++ct) {
        const struct c674x_loop_cycle *lc = &tpl->cycles[ct];
        uint8_t j;
        for (j = 0u; j < lc->count; ++j) {
            uint8_t o = lc->compiled[j].op;
            if (o == C674X_OP_B_IMM || o == C674X_OP_B_REG || o == C674X_OP_CALLP) {
                fprintf(fp, "    if (AOT_UNLIKELY(t < %d)) return -1;\n", (int)dynlen);
                return;
            }
        }
    }

    fprintf(fp, "    if (AOT_UNLIKELY(t < %d)) {\n        switch (t) {\n", (int)dynlen);
    for (ct = 0u; ct < dynlen; ++ct) {
        fprintf(fp, "        case %d: goto L_PRO_%u;\n", (int)ct, (unsigned)ct);
    }
    fprintf(fp, "        default: break;\n        }\n");

    for (ct = 0u; ct < dynlen; ++ct) {
        struct c674x_op flat[32];
        uint8_t flat_n = 0u;
        uint8_t s;
        int is_ii_end = ((uint8_t)((ct + 1u) % ii) == 0u);
        int has_slow = 0;
        int has_br_or_cold = 0;

        for (s = (uint8_t)(ct % ii); s <= ct && s < dynlen; s = (uint8_t)(s + ii)) {
            const struct c674x_loop_cycle *lc = &tpl->cycles[s];
            uint8_t j;
            for (j = 0u; j < lc->count && flat_n < 32u; ++j) {
                struct c674x_op op;
                if (s < ct) {
                    const struct c674x_insn *ci = &lc->ops[j];
                    if ((ci->unit_bit & lc->mask) != 0u || (ci->flags & C674X_IF_BNOP) != 0u) continue;
                }
                op = lc->compiled[j];
                if (op.op == C674X_OP_COLD32 || op.op == C674X_OP_COLD16) {
                    op.imm = cold_base + op.imm;
                    has_br_or_cold = 1;
                } else if (op.op == C674X_OP_B_IMM || op.op == C674X_OP_B_REG || op.op == C674X_OP_CALLP) {
                    has_br_or_cold = 1;
                }
                flat[flat_n++] = op;
            }
        }

        fprintf(fp, "    L_PRO_%u:\n", (unsigned)ct);
        fprintf(fp, "        if (AOT_UNLIKELY(cyc >= limit)) goto L_DONE;\n");
        fprintf(fp, "        AOT_COMMIT_WB_LOOP(cpu, rt, gpr, cyc, wbm, pending_wb, { (void)0; }, { goto L_DONE; });\n");
        if (has_br_or_cold) {
            fprintf(fp, "        if (AOT_UNLIKELY(CPU_F(cpu, uint8_t, OFF_BR_COUNT) != 0u)) goto L_DONE;\n");
        }
        fprintf(fp, "        {\n            uint8_t slow_dirty = 0u;\n");
        if (is_ii_end) {
            fprintf(fp,
                    "            int sploopw_cond = 1;\n"
                    "            if (AOT_UNLIKELY(kind == 3u)) {\n"
                    "                int8_t pr = CPU_F(cpu, int8_t, OFF_LOOP_PRED_REG);\n"
                    "                uint8_t pi = CPU_F(cpu, uint8_t, OFF_LOOP_PRED_INV);\n"
                    "                sploopw_cond = (pr < 0) ? 1 : (((gpr[(uint8_t)pr] != 0u) ^ pi) != 0u);\n"
                    "            }\n");
        }
        if (flat_n > 0u) {
            emit_ops_block(fp, flat, flat_n, tpl->body_start_pc, 1, 200u + (unsigned)ct,
                           "            ", "L_EXIT_STATUS", &has_slow, NULL, NULL);
        }
        if (is_ii_end) {
            fprintf(fp,
                    "            if (AOT_UNLIKELY(kind == 3u)) {\n"
                    "                if (!sploopw_cond) {\n"
                    "                    int32_t fi = t / %d, de = fi * %d + %d - 1;\n"
                    "                    CPU_F(cpu, int32_t, OFF_LOOP_FINAL_ITER) = fi;\n"
                    "                    CPU_F(cpu, int32_t, OFF_LOOP_DRAIN_END) = (de > t) ? de : t;\n"
                    "                    CPU_F(cpu, int32_t, OFF_LOOP_FIRST_POST) = t + 1 + %d;\n"
                    "                    ph = 0u; t++; cyc++; goto L_TERM;\n"
                    "                }\n"
                    "            } else if (kind == 1u || (kind == 2u && t >= 3)) {\n"
                    "                if (AOT_UNLIKELY(kind == 2u && t < %d)) ilc = CPU_F(cpu, uint32_t, OFF_PIPE_ILC);\n"
                    "                if (ilc > 0u) {\n"
                    "                    ilc--; ilc_dirty = 1;\n"
                    "                    CPU_P(cpu, uint32_t, OFF_CTRL)[CTRL_ILC] = ilc; CPU_F(cpu, uint32_t, OFF_PIPE_ILC) = ilc; ilc_dirty = 0;\n"
                    "                } else {\n"
                    "                    int32_t fi = t / %d, de = fi * %d + %d - 1;\n"
                    "                    CPU_F(cpu, int32_t, OFF_LOOP_FINAL_ITER) = fi;\n"
                    "                    CPU_F(cpu, int32_t, OFF_LOOP_DRAIN_END) = (de > t) ? de : t;\n"
                    "                    CPU_F(cpu, int32_t, OFF_LOOP_FIRST_POST) = t + 1 + %d;\n"
                    "                    ph = 0u; t++; cyc++; goto L_TERM;\n"
                    "                }\n"
                    "            }\n",
                    (int)ii, (int)ii, (int)dynlen, (int)tpl->fetch_delay,
                    3 + (int)ii,
                    (int)ii, (int)ii, (int)dynlen, (int)tpl->fetch_delay);
        }
        fprintf(fp, "            cyc++; t++; ph = %uu;\n", (unsigned)((ct + 1u) % ii));
        if (has_slow) {
            fprintf(fp, "            if (AOT_UNLIKELY(slow_dirty != 0u)) goto L_DONE;\n");
        } else {
            fprintf(fp, "            (void)slow_dirty;\n");
        }
        fprintf(fp, "        }\n");
    }
    fprintf(fp, "    }\n");
}

static void emit_sploop_fn(FILE *fp, uint32_t idx, const struct c674x_sploop_tpl *tpl,
                           uint32_t cold_base, int is_static)
{
    uint8_t ph, k;
    int has_cold = 0;

    for (ph = 0u; ph < tpl->ii; ++ph) {
        for (k = 0u; k < tpl->steady_count[ph]; ++k) {
            uint8_t o = tpl->steady_ops[ph][k].op;
            if (o == C674X_OP_COLD32 || o == C674X_OP_COLD16) {
                has_cold = 1;
            }
        }
    }

    if (!is_static) {
        fprintf(fp, "int aot_sploop_%u(void *cpu, const struct c674x_aot_rt *rt);\n", idx);
    }
    fprintf(fp,
            "%sAOT_NOINLINE int aot_sploop_%u(void *cpu, const struct c674x_aot_rt *rt)\n"
            "{\n"
            "    uint32_t *const restrict gpr = CPU_P(cpu, uint32_t, OFF_GPR);\n"
            "    uint8_t *const restrict l2 = CPU_F(cpu, uint8_t *, OFF_BUS_L2_RAM);\n"
            "    const uint64_t cyc0 = CPU_F(cpu, uint64_t, OFF_CYCLE);\n"
            "    const uint64_t active0 = CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES);\n"
            "    uint64_t cyc = cyc0;\n"
            "    uint64_t limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
            "    uint16_t wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
            "    uint32_t pending_wb = CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB);\n"
            "    int32_t t = CPU_F(cpu, int32_t, OFF_LOOP_T);\n"
            "    uint8_t ph = CPU_F(cpu, uint8_t, OFF_LOOP_PH);\n"
            "    uint8_t kind = CPU_F(cpu, uint8_t, OFF_LOOP_KIND);\n"
            "    uint32_t ilc = CPU_F(cpu, uint32_t, OFF_LOOP_ILC);\n"
            "    int ilc_dirty = 0;\n"
            "    uint32_t wlo, wlen;\n"
            "    aot_init_watch(cpu, &wlo, &wlen);\n"
            "    (void)gpr; (void)l2; (void)wlo; (void)wlen;\n",
            is_static ? "static " : "", idx);

    emit_sploop_prolog(fp, tpl, cold_base);

    if (!has_cold) {
        if (!emit_sploop_scalar_fast(fp, tpl, cold_base)) {
            /* Fallback hoisted fast loop for ii < 5 */
            fprintf(fp,
                    "    if (AOT_LIKELY(ph == 0u && kind != 3u && (kind == 1u || t >= %d))) {\n"
                    "        while (AOT_LIKELY(cyc + %uULL <= limit && ilc > 0u)) {\n",
                    3 + (int)tpl->ii, (unsigned)tpl->ii);
            {
                struct aot_e1_entry prev_e1[32];
                unsigned prev_e1_n = 0u;
                for (ph = 0u; ph < tpl->ii; ++ph) {
                    struct c674x_op flat[C674X_LOOP_STEADY_CAP];
                    struct aot_e1_entry cur_e1[32];
                    unsigned cur_e1_n = 0u;
                    uint8_t flat_n = flatten_sploop_phase(tpl, cold_base, ph, flat);
                    int has_slow = 0;
                    int defer = ((uint8_t)(ph + 1u) < tpl->ii);

                    fprintf(fp, "            AOT_COMMIT_WB_LOOP(cpu, rt, gpr, cyc, wbm, pending_wb, { ");
                    if (prev_e1_n > 0u) {
                        fprintf(fp, "\n");
                        emit_direct_e1(fp, prev_e1, prev_e1_n, "                ");
                        fprintf(fp, "            ");
                    } else {
                        fprintf(fp, "(void)0; ");
                    }
                    fprintf(fp, "}, { ph = %uu; goto L_DONE; });\n", (unsigned)ph);

                    if (flat_n > 0u) {
                        if (defer) {
                            fprintf(fp, "            uint8_t sd_%u = 0u;\n", (unsigned)ph);
                            fprintf(fp, "            #define slow_dirty sd_%u\n", (unsigned)ph);
                            emit_ops_block(fp, flat, flat_n, tpl->body_start_pc, 1, 100u + (unsigned)ph,
                                           "            ", "L_EXIT_STATUS", &has_slow, cur_e1, &cur_e1_n);
                            fprintf(fp, "            #undef slow_dirty\n");
                            if (has_slow) {
                                fprintf(fp, "            if (AOT_UNLIKELY(sd_%u != 0u)) {\n", (unsigned)ph);
                                emit_flush_e1(fp, cur_e1, cur_e1_n, "                ", tpl->body_start_pc, 1);
                                fprintf(fp, "                cyc++; t++; ph = %uu; goto L_DONE;\n            }\n",
                                        (unsigned)(ph + 1u));
                            } else {
                                fprintf(fp, "            (void)sd_%u;\n", (unsigned)ph);
                            }
                            memcpy(prev_e1, cur_e1, cur_e1_n * sizeof(cur_e1[0]));
                            prev_e1_n = cur_e1_n;
                        } else {
                            fprintf(fp, "            {\n                uint8_t slow_dirty = 0u;\n");
                            emit_ops_block(fp, flat, flat_n, tpl->body_start_pc, 1, 100u + (unsigned)ph,
                                           "                ", "L_EXIT_STATUS", &has_slow, NULL, NULL);
                            if (has_slow) {
                                fprintf(fp, "                if (AOT_UNLIKELY(slow_dirty != 0u)) { ilc--; ilc_dirty = 1; cyc++; t++; ph = 0u; goto L_DONE; }\n");
                            } else {
                                fprintf(fp, "                (void)slow_dirty;\n");
                            }
                            fprintf(fp, "            }\n");
                            prev_e1_n = 0u;
                        }
                    } else {
                        prev_e1_n = 0u;
                    }
                    fprintf(fp, "            cyc++; t++;\n");
                }
                fprintf(fp, "            ilc--; ilc_dirty = 1;\n");
            }
            fprintf(fp, "        }\n    }\n");
        }
    }

    if (tpl->ii > 1u) {
        fprintf(fp, "    if (ph != 0u) {\n        switch (ph) {\n");
        for (ph = 1u; ph < tpl->ii; ++ph) {
            fprintf(fp, "        case %uu: goto L_PH_%u;\n", (unsigned)ph, (unsigned)ph);
        }
        fprintf(fp, "        default: break;\n        }\n    }\n");
    }

    fprintf(fp, "    for (;;) {\n");
    for (ph = 0u; ph < tpl->ii; ++ph) {
        emit_sploop_phase(fp, tpl, cold_base, ph, has_cold);
    }
    fprintf(fp, "    }\n");

    fprintf(fp,
            "L_TERM:\n"
            "    if (t - 1 >= CPU_F(cpu, int32_t, OFF_LOOP_DRAIN_END)) {\n"
            "        if (!CPU_F(cpu, uint8_t, OFF_LOOP_POST_START)) {\n"
            "            CPU_F(cpu, uint32_t, OFF_PC) = CPU_F(cpu, uint32_t, OFF_LOOP_POST_PC);\n"
            "        } else {\n"
            "            CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) = CPU_F(cpu, uint32_t, OFF_LOOP_POST_NOP);\n"
            "        }\n"
            "        CPU_F(cpu, uint8_t, OFF_LOOP_ACTIVE) = 0u;\n"
            "    }\n"
            "L_DONE:\n"
            "    CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) = wbm;\n"
            "    CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB) = pending_wb;\n"
            "    if (ilc_dirty) { CPU_P(cpu, uint32_t, OFF_CTRL)[CTRL_ILC] = ilc; CPU_F(cpu, uint32_t, OFF_PIPE_ILC) = ilc; }\n"
            "    CPU_F(cpu, uint8_t, OFF_LOOP_PH) = ph;\n"
            "    CPU_F(cpu, int32_t, OFF_LOOP_T) = t;\n"
            "    CPU_F(cpu, uint32_t, OFF_LOOP_ILC) = ilc;\n"
            "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
            "    CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active0 + (cyc - cyc0);\n"
            "    return 0;\n"
            "L_EXIT_STATUS:\n"
            "    CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) = wbm;\n"
            "    CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB) = pending_wb;\n"
            "    if (ilc_dirty) { CPU_P(cpu, uint32_t, OFF_CTRL)[CTRL_ILC] = ilc; CPU_F(cpu, uint32_t, OFF_PIPE_ILC) = ilc; }\n"
            "    CPU_F(cpu, uint8_t, OFF_LOOP_PH) = ph;\n"
            "    CPU_F(cpu, int32_t, OFF_LOOP_T) = t;\n"
            "    CPU_F(cpu, uint32_t, OFF_LOOP_ILC) = ilc;\n"
            "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
            "    CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active0 + (cyc - cyc0);\n"
            "    return (int)CPU_F(cpu, uint8_t, OFF_STATUS);\n"
            "}\n\n");
}

static int find_pkt_in_range(const struct aot_pkt_rec *pkts, uint32_t start, uint32_t end, uint32_t pc)
{
    uint32_t lo = start, hi = end;
    while (lo < hi) {
        uint32_t mid = lo + ((hi - lo) >> 1);
        if (pkts[mid].pc == pc) return (int)mid;
        if (pkts[mid].pc < pc) lo = mid + 1u;
        else hi = mid;
    }
    return -1;
}

static int pkt_fast_span6_branch_idx(const struct aot_pkt_rec *p)
{
    int br_idx = -1;
    uint8_t k;
    if (p->span != 6u || p->has_ctrl != 0u || p->op_count == 0u) return -1;
    for (k = 0u; k < p->op_count; ++k) {
        uint8_t o = p->ops[k].op;
        if (o == C674X_OP_CALLP || o == C674X_OP_B_IMM || o == C674X_OP_B_REG) {
            if (br_idx >= 0) return -1;
            br_idx = (int)k;
        } else if (o == C674X_OP_NOP || o == C674X_OP_END ||
                   (o >= C674X_OP_MV && o <= C674X_OP_LMBD_R)) {
            /* Pure E1 op allowed in parallel with span==6 branch */
        } else {
            return -1;
        }
    }
    return br_idx;
}

struct aot_sb_wr {
    uint8_t pkt_idx;
    uint8_t t_prod;
    uint8_t t_land;
    uint8_t dst;
    uint8_t is_pred;
};

struct aot_sb_plan {
    uint32_t start;
    uint32_t count;
    uint32_t total_span;
    int br_pkt;
    int br_op;
    uint8_t pkt_t[16];
};

static int sb_pkt_ok(const struct aot_pkt_rec *p)
{
    uint8_t k;
    if (p->has_ctrl != 0u) return 0;
    for (k = 0u; k < p->op_count; ++k) {
        uint8_t o = p->ops[k].op;
        if (o == C674X_OP_COLD32 || o == C674X_OP_COLD16 ||
            (o >= C674X_OP_ADDSP && o <= C674X_OP_INTDP)) {
            return 0;
        }
    }
    return 1;
}

static int plan_superblock(const struct aot_pkt_rec *pkts,
                           const uint8_t *is_entry,
                           const uint8_t *no_sb,
                           uint32_t start,
                           uint32_t end,
                           uint32_t idx,
                           struct aot_sb_plan *out)
{
    uint32_t k, S = 0u;
    int br_pkt = -1, br_op = -1, br_land = -1;
    uint32_t last_good_count = 0u, last_good_S = 0u;
    unsigned wr_cnt = 0u;
    (void)start;

    memset(out, 0, sizeof(*out));
    out->start = idx;
    out->br_pkt = -1;
    out->br_op = -1;

    if ((no_sb != NULL && no_sb[idx] != 0u) || pkts[idx].op_count == 0u) return 0;

    for (k = 0u; k < 16u && idx + k < end; ++k) {
        const struct aot_pkt_rec *p = &pkts[idx + k];
        uint8_t o;
        int pkt_br_op = -1;
        unsigned pkt_wrs = 0u;

        if (!sb_pkt_ok(p)) break;
        if (k > 0u && (p->pc != pkts[idx + k - 1u].next_pc || is_entry[idx + k] != 0u ||
                       (no_sb != NULL && no_sb[idx + k] != 0u))) break;

        for (o = 0u; o < p->op_count; ++o) {
            uint8_t op = p->ops[o].op;
            if (op == C674X_OP_B_IMM || op == C674X_OP_B_REG || op == C674X_OP_CALLP) {
                if (pkt_br_op >= 0) { pkt_br_op = -2; break; }
                pkt_br_op = (int)o;
                if (op == C674X_OP_CALLP) pkt_wrs++;
            } else if (op >= C674X_OP_MV && op <= C674X_OP_LMBD_R) {
                pkt_wrs++;
            } else if (op >= C674X_OP_LDW_IMM && op <= C674X_OP_STDW_IMM) {
                if ((p->ops[o].aux & 3u) != 0u) pkt_wrs++;
                if (op == C674X_OP_LDDW_IMM) pkt_wrs += 2u;
                else if (op < C674X_OP_STW_IMM) pkt_wrs++;
            } else if (op >= C674X_OP_MPY32 && op <= C674X_OP_MPYLH) {
                pkt_wrs++;
            }
        }
        if (pkt_br_op == -2) break;
        if (wr_cnt + pkt_wrs > 96u) break;
        if (S + p->span > 32u) break;

        if (pkt_br_op >= 0) {
            if (br_pkt >= 0) break; /* second branch in delay slots */
            br_pkt = (int)k;
            br_op = pkt_br_op;
            br_land = (int)S + 6;
        }
        if (br_pkt >= 0 && (int)(S + p->span) > br_land) {
            break; /* NOP overshoots branch landing */
        }

        out->pkt_t[k] = (uint8_t)S;
        S += p->span;
        wr_cnt += pkt_wrs;

        if (br_pkt < 0) {
            last_good_count = k + 1u;
            last_good_S = S;
        } else if ((int)S == br_land) {
            out->count = k + 1u;
            out->total_span = S;
            out->br_pkt = br_pkt;
            out->br_op = br_op;
            return (out->count >= 2u) ? 1 : 0;
        }
    }

    if (last_good_count >= 2u) {
        out->count = last_good_count;
        out->total_span = last_good_S;
        out->br_pkt = -1;
        out->br_op = -1;
        return 1;
    }
    return 0;
}

static const struct aot_leaf_info *find_leaf_by_pc(const struct aot_leaf_info *leaves,
                                                   uint32_t num_leaves,
                                                   uint32_t pc)
{
    uint32_t i;
    for (i = 0u; i < num_leaves; ++i) {
        if (leaves[i].pc == pc) return &leaves[i];
    }
    return NULL;
}

static void emit_sb_jump(FILE *fp,
                         const struct aot_pkt_rec *pkts,
                         uint32_t total_pkts,
                         const uint8_t *has_label,
                         const uint16_t *pkt_cid,
                         uint32_t start,
                         uint32_t end,
                         uint32_t target_pc,
                         const char *indent)
{
    int tidx = find_pkt_in_range(pkts, start, end, target_pc);
    if (tidx >= 0 && has_label[tidx] != 0u) {
        fprintf(fp, "%sgoto L_%08x;\n", indent, target_pc);
    } else {
        int gidx = find_pkt_in_range(pkts, 0u, total_pkts, target_pc);
        if (gidx >= 0 && has_label[gidx] != 0u && pkt_cid != NULL && pkt_cid[gidx] != 0xffffu) {
            fprintf(fp, "%spc = 0x%08xu; next_cid = %d; goto L_RET_FAST;\n",
                    indent, target_pc, (int)pkt_cid[gidx]);
        } else {
            fprintf(fp, "%spc = 0x%08xu; goto L_RET_FAST;\n", indent, target_pc);
        }
    }
}

static void emit_leaf_dispatch(FILE *fp,
                               const struct aot_leaf_info *leaf,
                               int is_callp,
                               uint32_t callp_ret_pc,
                               const struct aot_pkt_rec *pkts,
                               uint32_t total_pkts,
                               const uint8_t *has_label,
                               const uint16_t *pkt_cid,
                               uint32_t start,
                               uint32_t end,
                               uint32_t min_pc,
                               uint32_t max_pc,
                               const char *indent)
{
    uint32_t leaf_min = pkts[leaf->pkt_idx].pc;
    uint32_t leaf_max = pkts[leaf->pkt_idx + leaf->count - 1u].pc;
    fprintf(fp,
            "%sif (AOT_LIKELY(cyc + %uULL < next_stop && CPU_F(cpu, uint16_t, OFF_WB_SLOW_MASK) == 0u && !has_trap && (ctx->gmax < 0x%08xu || ctx->gmin > 0x%08xu))) {\n"
            "%s    int _lr = aot_leaf_%08x(cpu, rt, cyc, active0 + (cyc - cyc0), pkts, wlo, wlen);\n"
            "%s    if (AOT_LIKELY(_lr >= 0)) {\n"
            "%s        wbm = (uint16_t)_lr; cyc += %uULL; pkts += %uULL;\n",
            indent, leaf->total_span, leaf_min, leaf_max,
            indent, leaf->pc,
            indent,
            indent, leaf->total_span, leaf->count);
    if (is_callp && leaf->preserves_breg && leaf->br_reg == C674X_REG_B(3u)) {
        char ind2[40];
        snprintf(ind2, sizeof(ind2), "%s        ", indent);
        emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, callp_ret_pc, ind2);
    } else {
        fprintf(fp,
                "%s        pc = CPU_F(cpu, uint32_t, OFF_PC);\n"
                "%s        if (pc >= 0x%08xu && pc <= 0x%08xu) goto L_DISPATCH;\n"
                "%s        goto L_RET_FAST;\n",
                indent, indent, min_pc, max_pc, indent);
    }
    fprintf(fp,
            "%s    }\n"
            "%s    if (_lr == -2) return AOT_RET_STATUS;\n"
            "%s    goto L_RET_CPU_SYNC;\n"
            "%s}\n",
            indent, indent, indent, indent);
}

static void emit_superblock(FILE *fp,
                            const struct aot_pkt_rec *pkts,
                            uint32_t total_pkts,
                            const uint8_t *has_label,
                            const uint16_t *pkt_cid,
                            const struct aot_leaf_info *leaves,
                            uint32_t num_leaves,
                            uint32_t start,
                            uint32_t end,
                            uint32_t min_pc,
                            uint32_t max_pc,
                            const struct aot_sb_plan *sb)
{
    struct aot_sb_wr wrs[96];
    uint16_t op_wr[16][16];
    uint16_t op_bwr[16][16];
    unsigned nwrs = 0u;
    uint32_t k, t;
    uint32_t S = sb->total_span;
    const struct aot_pkt_rec *p0 = &pkts[sb->start];
    const struct aot_pkt_rec *plast = &pkts[sb->start + sb->count - 1u];
    const struct c674x_op *bop = (sb->br_pkt >= 0) ? &pkts[sb->start + (uint32_t)sb->br_pkt].ops[sb->br_op] : NULL;
    int br_pred = (bop != NULL && bop->pred_reg != 0xffu);

    for (k = 0u; k < sb->count; ++k) {
        const struct aot_pkt_rec *p = &pkts[sb->start + k];
        uint8_t o;
        for (o = 0u; o < p->op_count; ++o) {
            const struct c674x_op *op = &p->ops[o];
            int hp = (op->pred_reg != 0xffu);
            op_wr[k][o] = 0xffffu;
            op_bwr[k][o] = 0xffffu;
            if (op->op >= C674X_OP_MV && op->op <= C674X_OP_LMBD_R) {
                op_wr[k][o] = (uint16_t)nwrs;
                wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 1u);
                wrs[nwrs].dst = op->dst; wrs[nwrs].is_pred = (uint8_t)hp;
                nwrs++;
            } else if (op->op == C674X_OP_CALLP) {
                op_wr[k][o] = (uint16_t)nwrs;
                wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 1u);
                wrs[nwrs].dst = op->dst; wrs[nwrs].is_pred = (uint8_t)hp;
                nwrs++;
            } else if (op->op >= C674X_OP_LDW_IMM && op->op <= C674X_OP_STDW_IMM) {
                if ((op->aux & 3u) != 0u) {
                    op_bwr[k][o] = (uint16_t)nwrs;
                    wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                    wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 1u);
                    wrs[nwrs].dst = op->src2; wrs[nwrs].is_pred = (uint8_t)hp;
                    nwrs++;
                }
                if (op->op < C674X_OP_STW_IMM) {
                    op_wr[k][o] = (uint16_t)nwrs;
                    wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                    wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 5u);
                    wrs[nwrs].dst = op->dst; wrs[nwrs].is_pred = (uint8_t)hp;
                    nwrs++;
                    if (op->op == C674X_OP_LDDW_IMM) {
                        wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                        wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 5u);
                        wrs[nwrs].dst = (uint8_t)(op->dst + 1u); wrs[nwrs].is_pred = (uint8_t)hp;
                        nwrs++;
                    }
                }
            } else if (op->op >= C674X_OP_MPY32 && op->op <= C674X_OP_MPYLH) {
                uint8_t lat = (op->op == C674X_OP_MPY32) ? 4u : 2u;
                op_wr[k][o] = (uint16_t)nwrs;
                wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + lat);
                wrs[nwrs].dst = op->dst; wrs[nwrs].is_pred = (uint8_t)hp;
                nwrs++;
            }
        }
    }

    fprintf(fp,
            "L_%08x:\n"
            "    if (AOT_UNLIKELY(cyc + %uULL >= next_stop || CPU_F(cpu, uint16_t, OFF_WB_SLOW_MASK) != 0u)) { pc = 0x%08xu; goto L_RET_FB; }\n"
            "    {\n",
            p0->pc, S, p0->pc);

    for (k = 0u; k < nwrs; ++k) {
        if (wrs[k].is_pred) {
            fprintf(fp, "        uint32_t wv_%u = 0u; uint8_t wp_%u = 0u;\n", k, k);
        } else {
            fprintf(fp, "        uint32_t wv_%u = 0u;\n", k);
        }
    }
    if (br_pred) fprintf(fp, "        int _btaken = 1;\n");
    if (bop != NULL && bop->op == C674X_OP_B_REG) fprintf(fp, "        uint32_t _btarget = 0u;\n");

    for (t = 0u; t <= S; ++t) {
        int cur_pkt = -1;
        unsigned w;

        for (k = 0u; k < sb->count; ++k) {
            if ((uint32_t)sb->pkt_t[k] == t) { cur_pkt = (int)k; break; }
        }

        /* A. Incoming WB from before superblock (OFF_WB_SLOW_MASK == 0 guarantees no CSR/IER/IFR/AMR/FADCR/FMCR;
         *    DP ops like ADDDP/SUBDP/MPYDP have latencies up to 10 cycles!) */
        if (t >= 1u && t <= 10u) {
            fprintf(fp,
                    "        if (AOT_UNLIKELY((wbm & (uint16_t)(1u << ((cyc + %uULL) & 15u))) != 0u)) wbm = (uint16_t)aot_wb_commit_fn(cpu, rt, cyc + %uULL);\n",
                    t, t);
        }

        /* B. Commit all in-block writes landing at cycle t */
        for (w = 0u; w < nwrs; ++w) {
            if ((uint32_t)wrs[w].t_land == t) {
                if (wrs[w].is_pred) fprintf(fp, "        if (wp_%u) gpr[%u] = wv_%u;\n", w, (unsigned)wrs[w].dst, w);
                else fprintf(fp, "        gpr[%u] = wv_%u;\n", (unsigned)wrs[w].dst, w);
            }
        }

        /* C. Execute packet starting at cycle t */
        if (t < S && cur_pkt >= 0) {
            const struct aot_pkt_rec *p = &pkts[sb->start + (uint32_t)cur_pkt];
            uint8_t o;
            int has_store = 0;

            for (o = 0u; o < p->op_count; ++o) {
                if (p->ops[o].op >= C674X_OP_STW_IMM && p->ops[o].op <= C674X_OP_STDW_IMM) has_store = 1;
            }
            if (p->op_count > 0u) {
                fprintf(fp, "        {\n");
                if (has_store) fprintf(fp, "            uint8_t sb_abort = 0u;\n");
                for (o = 0u; o < p->op_count; ++o) {
                    const struct c674x_op *op = &p->ops[o];
                    if (op->pred_reg != 0xffu) {
                        fprintf(fp, "            int sp_%u = (gpr[%u] %s 0u);\n",
                                (unsigned)o, (unsigned)op->pred_reg, op->pred_inv ? "==" : "!=");
                    }
                }
                for (o = 0u; o < p->op_count; ++o) {
                    const struct c674x_op *op = &p->ops[o];
                    int hp = (op->pred_reg != 0xffu);
                    uint16_t wi = op_wr[cur_pkt][o];
                    uint16_t bwi = op_bwr[cur_pkt][o];

                    if (op->op == C674X_OP_NOP || op->op == C674X_OP_END) continue;

                    if (op->op >= C674X_OP_MV && op->op <= C674X_OP_LMBD_R) {
                        if (hp) {
                            fprintf(fp, "            if (sp_%u) { wv_%u = ", (unsigned)o, (unsigned)wi);
                            emit_e1_rhs(fp, op);
                            fprintf(fp, "; wp_%u = 1u; }\n", (unsigned)wi);
                        } else {
                            fprintf(fp, "            wv_%u = ", (unsigned)wi);
                            emit_e1_rhs(fp, op);
                            fprintf(fp, ";\n");
                        }
                        continue;
                    }

                    if (op->op == C674X_OP_B_IMM) {
                        if (hp) fprintf(fp, "            _btaken = sp_%u;\n", (unsigned)o);
                        continue;
                    }
                    if (op->op == C674X_OP_B_REG) {
                        if (hp) fprintf(fp, "            _btaken = sp_%u; if (sp_%u) _btarget = gpr[%u];\n",
                                        (unsigned)o, (unsigned)o, (unsigned)op->src2);
                        else fprintf(fp, "            _btarget = gpr[%u];\n", (unsigned)op->src2);
                        continue;
                    }
                    if (op->op == C674X_OP_CALLP) {
                        if (hp) {
                            fprintf(fp, "            _btaken = sp_%u; if (sp_%u) { wv_%u = 0x%08xu; wp_%u = 1u; }\n",
                                    (unsigned)o, (unsigned)o, (unsigned)wi, op->addr, (unsigned)wi);
                        } else {
                            fprintf(fp, "            wv_%u = 0x%08xu;\n", (unsigned)wi, op->addr);
                        }
                        continue;
                    }

                    if (op->op >= C674X_OP_MPY32 && op->op <= C674X_OP_MPYLH) {
                        if (hp) fprintf(fp, "            if (sp_%u) { wv_%u = ", (unsigned)o, (unsigned)wi);
                        else fprintf(fp, "            wv_%u = ", (unsigned)wi);
                        switch (op->op) {
                        case C674X_OP_MPY32: fprintf(fp, "gpr[%u] * gpr[%u]", op->src1, op->src2); break;
                        case C674X_OP_MPY:   fprintf(fp, "(uint32_t)((int32_t)(int16_t)gpr[%u] * (int32_t)(int16_t)gpr[%u])", op->src1, op->src2); break;
                        case C674X_OP_MPYU:  fprintf(fp, "(gpr[%u] & 0xffffu) * (gpr[%u] & 0xffffu)", op->src1, op->src2); break;
                        case C674X_OP_MPYH:  fprintf(fp, "(uint32_t)(((int32_t)gpr[%u] >> 16) * ((int32_t)gpr[%u] >> 16))", op->src1, op->src2); break;
                        case C674X_OP_MPYHL: fprintf(fp, "(uint32_t)(((int32_t)gpr[%u] >> 16) * (int32_t)(int16_t)gpr[%u])", op->src1, op->src2); break;
                        case C674X_OP_MPYLH: fprintf(fp, "(uint32_t)((int32_t)(int16_t)gpr[%u] * ((int32_t)gpr[%u] >> 16))", op->src1, op->src2); break;
                        default: fprintf(fp, "0u"); break;
                        }
                        if (hp) fprintf(fp, "; wp_%u = 1u; }\n", (unsigned)wi);
                        else fprintf(fp, ";\n");
                        continue;
                    }

                    if (op->op >= C674X_OP_LDW_IMM && op->op <= C674X_OP_STDW_IMM) {
                        uint8_t amode = op->aux & 3u;
                        int is_store = (op->op >= C674X_OP_STW_IMM);
                        unsigned sz = 4u;
                        if (op->op == C674X_OP_LDH_IMM || op->op == C674X_OP_LDHU_IMM || op->op == C674X_OP_STH_IMM) sz = 2u;
                        else if (op->op == C674X_OP_LDB_IMM || op->op == C674X_OP_LDBU_IMM || op->op == C674X_OP_STB_IMM) sz = 1u;
                        else if (op->op == C674X_OP_LDDW_IMM || op->op == C674X_OP_STDW_IMM) sz = 8u;

                        if (hp) fprintf(fp, "            if (sp_%u) {\n", (unsigned)o);
                        else fprintf(fp, "            {\n");
                        fprintf(fp, "                uint32_t base = gpr[%u], eff = base + 0x%08xu, addr = %s, off = addr - AOT_L2_BASE;\n",
                                (unsigned)op->src2, op->imm, (amode == 2u) ? "base" : "eff");
                        if (amode != 0u) {
                            if (hp) fprintf(fp, "                wv_%u = eff; wp_%u = 1u;\n", (unsigned)bwi, (unsigned)bwi);
                            else fprintf(fp, "                wv_%u = eff;\n", (unsigned)bwi);
                        }
                        if (!is_store) {
                            if (sz == 8u) {
                                fprintf(fp,
                                        "                uint64_t dv = AOT_LIKELY(off <= AOT_L2_SIZE - 8u) ? aot_rd64(l2 + off) : aot_mmio_rd_fn(cpu, rt, addr, 8u, cyc + %uULL, active0 + (cyc + %uULL - cyc0), pkts + %uULL, 0x%08xu);\n"
                                        "                wv_%u = (uint32_t)dv; wv_%u = (uint32_t)(dv >> 32);\n",
                                        t, t, (unsigned)(cur_pkt + 1), p->pc, (unsigned)wi, (unsigned)(wi + 1u));
                                if (hp) fprintf(fp, "                wp_%u = 1u; wp_%u = 1u;\n", (unsigned)wi, (unsigned)(wi + 1u));
                            } else {
                                const char *rd_expr = (sz == 4u) ? "aot_rd32(l2 + off)"
                                                    : (sz == 2u) ? "aot_rd16(l2 + off)"
                                                                 : "(uint32_t)l2[off]";
                                fprintf(fp,
                                        "                uint32_t lv = AOT_LIKELY(off <= AOT_L2_SIZE - %uu) ? %s : (uint32_t)aot_mmio_rd_fn(cpu, rt, addr, %uu, cyc + %uULL, active0 + (cyc + %uULL - cyc0), pkts + %uULL, 0x%08xu);\n",
                                        sz, rd_expr, sz, t, t, (unsigned)(cur_pkt + 1), p->pc);
                                if (op->op == C674X_OP_LDH_IMM) fprintf(fp, "                lv = (uint32_t)(int32_t)(int16_t)lv;\n");
                                else if (op->op == C674X_OP_LDB_IMM) fprintf(fp, "                lv = (uint32_t)(int32_t)(int8_t)lv;\n");
                                if (hp) fprintf(fp, "                wv_%u = lv; wp_%u = 1u;\n", (unsigned)wi, (unsigned)wi);
                                else fprintf(fp, "                wv_%u = lv;\n", (unsigned)wi);
                            }
                        } else {
                            if (sz == 8u) {
                                fprintf(fp, "                uint64_t sv = ((uint64_t)gpr[%u] << 32) | (uint64_t)gpr[%u];\n",
                                        (unsigned)(op->dst + 1u), (unsigned)op->dst);
                            } else {
                                uint32_t mask = (sz == 4u) ? 0xffffffffu : (sz == 2u) ? 0xffffu : 0xffu;
                                fprintf(fp, "                uint32_t sv = gpr[%u] & 0x%08xu;\n", (unsigned)op->dst, mask);
                            }
                            fprintf(fp,
                                    "                if (AOT_LIKELY(off <= AOT_L2_SIZE - %uu && !aot_l2_store_needs_slow(cpu, addr, off, %uu, wlo, wlen))) {\n",
                                    sz, sz);
                            if (sz == 8u) fprintf(fp, "                    aot_wr64(l2 + off, sv);\n");
                            else if (sz == 4u) fprintf(fp, "                    aot_wr32(l2 + off, sv);\n");
                            else if (sz == 2u) fprintf(fp, "                    aot_wr16(l2 + off, sv);\n");
                            else fprintf(fp, "                    l2[off] = (uint8_t)sv;\n");
                            fprintf(fp,
                                    "                } else {\n"
                                    "                    int _sr = aot_store_cold_fn(cpu, rt, addr, %uu, (uint64_t)sv, cyc + %uULL, active0 + (cyc + %uULL - cyc0), pkts + %uULL, 0x%08xu);\n"
                                    "                    limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
                                    "                    irq_ready = (uint8_t)((_sr >> 1) & 1);\n"
                                    "                    next_stop = aot_calc_stop(limit, next_br, brc, irq_ready);\n"
                                    "                    if (AOT_UNLIKELY((_sr & 1) != 0)) { cyc += %uULL; pkts += %uULL; goto L_EXIT_STATUS; }\n"
                                    "                    if ((_sr & 6) != 0 || cyc + %uULL >= limit) sb_abort = 1u;\n"
                                    "                }\n",
                                    sz, t, t, (unsigned)(cur_pkt + 1), p->pc, t, (unsigned)(cur_pkt + 1), S);
                        }
                        fprintf(fp, "            }\n");
                    }
                }
                if (has_store) {
                    fprintf(fp, "            if (AOT_UNLIKELY(sb_abort != 0u)) {\n");
                    for (w = 0u; w < nwrs; ++w) {
                        if ((uint32_t)wrs[w].t_prod <= t && (uint32_t)wrs[w].t_land > t) {
                            if (wrs[w].is_pred) {
                                fprintf(fp, "                if (wp_%u) wbm = aot_sched_gpr_fn(cpu, rt, cyc + %uULL, %uu, wv_%u, 0x%08xu);\n",
                                        w, (unsigned)wrs[w].t_land, (unsigned)wrs[w].dst, w, p->pc);
                            } else {
                                fprintf(fp, "                wbm = aot_sched_gpr_fn(cpu, rt, cyc + %uULL, %uu, wv_%u, 0x%08xu);\n",
                                        (unsigned)wrs[w].t_land, (unsigned)wrs[w].dst, w, p->pc);
                            }
                        }
                    }
                    if (bop != NULL && sb->br_pkt <= cur_pkt) {
                        if (br_pred) fprintf(fp, "                if (_btaken) ");
                        else fprintf(fp, "                ");
                        if (bop->op == C674X_OP_B_REG) {
                            fprintf(fp, "{ brc = aot_sched_br_fn(cpu, rt, cyc + %uULL, _btarget, brc); next_br = cyc + %uULL; }\n", S, S);
                        } else {
                            fprintf(fp, "{ brc = aot_sched_br_fn(cpu, rt, cyc + %uULL, 0x%08xu, brc); next_br = cyc + %uULL; }\n", S, bop->imm, S);
                        }
                    }
                    fprintf(fp, "                cyc += %uULL; pkts += %uULL; pc = 0x%08xu;\n",
                            t + 1u, (unsigned)(cur_pkt + 1), p->next_pc);
                    if (p->span > 1u) {
                        fprintf(fp, "                CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) = %uu;\n", (unsigned)(p->span - 1u));
                    }
                    fprintf(fp, "                goto L_RET_SYNC;\n            }\n");
                }
                fprintf(fp, "        }\n");
            }
        }
    }

    /* D. Spill escaping writes (t_land > S) to cpu->wb[] and jump! */
    for (k = 0u; k < nwrs; ++k) {
        if ((uint32_t)wrs[k].t_land > S) {
            if (wrs[k].is_pred) {
                fprintf(fp, "        if (wp_%u) wbm = aot_sched_gpr_fn(cpu, rt, cyc + %uULL, %uu, wv_%u, 0x%08xu);\n",
                        k, (unsigned)wrs[k].t_land, (unsigned)wrs[k].dst, k, plast->pc);
            } else {
                fprintf(fp, "        wbm = aot_sched_gpr_fn(cpu, rt, cyc + %uULL, %uu, wv_%u, 0x%08xu);\n",
                        (unsigned)wrs[k].t_land, (unsigned)wrs[k].dst, k, plast->pc);
            }
        }
    }
    fprintf(fp, "        cyc += %uULL; pkts += %uULL;\n", S, sb->count);

    if (bop == NULL) {
        int next_is_fall = (sb->start + sb->count < end && pkts[sb->start + sb->count].pc == plast->next_pc);
        if (!next_is_fall) {
            emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, plast->next_pc, "        ");
        }
    } else if (bop->op == C674X_OP_B_REG) {
        if (br_pred) {
            fprintf(fp,
                    "        if (_btaken) { pc = _btarget; if (pc >= 0x%08xu && pc <= 0x%08xu) goto L_DISPATCH; goto L_RET_FAST; }\n",
                    min_pc, max_pc);
            emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, plast->next_pc, "        ");
        } else {
            fprintf(fp,
                    "        pc = _btarget; if (pc >= 0x%08xu && pc <= 0x%08xu) goto L_DISPATCH; goto L_RET_FAST;\n",
                    min_pc, max_pc);
        }
    } else {
        const struct aot_leaf_info *leaf = find_leaf_by_pc(leaves, num_leaves, bop->imm);
        if (br_pred) {
            fprintf(fp, "        if (_btaken) {\n");
            if (leaf != NULL) {
                emit_leaf_dispatch(fp, leaf, bop->op == C674X_OP_CALLP, bop->addr,
                                   pkts, total_pkts, has_label, pkt_cid, start, end, min_pc, max_pc, "            ");
            }
            emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, bop->imm, "            ");
            fprintf(fp, "        }\n");
            emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, plast->next_pc, "        ");
        } else {
            if (leaf != NULL) {
                emit_leaf_dispatch(fp, leaf, bop->op == C674X_OP_CALLP, bop->addr,
                                   pkts, total_pkts, has_label, pkt_cid, start, end, min_pc, max_pc, "        ");
            }
            emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, bop->imm, "        ");
        }
    }
    fprintf(fp, "    }\n");
}

static void emit_leaf_fn(FILE *fp,
                         const struct aot_pkt_rec *pkts,
                         const struct aot_leaf_info *leaf,
                         const struct aot_sb_plan *sb)
{
    struct aot_sb_wr wrs[96];
    uint16_t op_wr[16][16];
    uint16_t op_bwr[16][16];
    unsigned nwrs = 0u;
    uint32_t k, t;
    uint32_t S = sb->total_span;
    const struct c674x_op *bop = &pkts[sb->start + (uint32_t)sb->br_pkt].ops[sb->br_op];

    for (k = 0u; k < sb->count; ++k) {
        const struct aot_pkt_rec *p = &pkts[sb->start + k];
        uint8_t o;
        for (o = 0u; o < p->op_count; ++o) {
            const struct c674x_op *op = &p->ops[o];
            int hp = (op->pred_reg != 0xffu);
            op_wr[k][o] = 0xffffu;
            op_bwr[k][o] = 0xffffu;
            if (op->op >= C674X_OP_MV && op->op <= C674X_OP_LMBD_R) {
                op_wr[k][o] = (uint16_t)nwrs;
                wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 1u);
                wrs[nwrs].dst = op->dst; wrs[nwrs].is_pred = (uint8_t)hp;
                nwrs++;
            } else if (op->op >= C674X_OP_LDW_IMM && op->op <= C674X_OP_STDW_IMM) {
                if ((op->aux & 3u) != 0u) {
                    op_bwr[k][o] = (uint16_t)nwrs;
                    wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                    wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 1u);
                    wrs[nwrs].dst = op->src2; wrs[nwrs].is_pred = (uint8_t)hp;
                    nwrs++;
                }
                if (op->op < C674X_OP_STW_IMM) {
                    op_wr[k][o] = (uint16_t)nwrs;
                    wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                    wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 5u);
                    wrs[nwrs].dst = op->dst; wrs[nwrs].is_pred = (uint8_t)hp;
                    nwrs++;
                    if (op->op == C674X_OP_LDDW_IMM) {
                        wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                        wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + 5u);
                        wrs[nwrs].dst = (uint8_t)(op->dst + 1u); wrs[nwrs].is_pred = (uint8_t)hp;
                        nwrs++;
                    }
                }
            } else if (op->op >= C674X_OP_MPY32 && op->op <= C674X_OP_MPYLH) {
                uint8_t lat = (op->op == C674X_OP_MPY32) ? 4u : 2u;
                op_wr[k][o] = (uint16_t)nwrs;
                wrs[nwrs].pkt_idx = (uint8_t)k; wrs[nwrs].t_prod = sb->pkt_t[k];
                wrs[nwrs].t_land = (uint8_t)(sb->pkt_t[k] + lat);
                wrs[nwrs].dst = op->dst; wrs[nwrs].is_pred = (uint8_t)hp;
                nwrs++;
            }
        }
    }

    fprintf(fp,
            "AOT_NOINLINE int aot_leaf_%08x(void *cpu, const struct c674x_aot_rt *rt,\n"
            "                               uint64_t cyc, uint64_t active, uint64_t pkts,\n"
            "                               uint32_t wlo, uint32_t wlen)\n"
            "{\n"
            "    uint32_t *const restrict gpr = CPU_P(cpu, uint32_t, OFF_GPR);\n"
            "    uint8_t *const restrict l2 = CPU_F(cpu, uint8_t *, OFF_BUS_L2_RAM);\n"
            "    uint16_t wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
            "    uint32_t _btarget = 0u;\n"
            "    (void)gpr; (void)l2; (void)wlo; (void)wlen; (void)active; (void)pkts;\n",
            leaf->pc);
    for (k = 0u; k < nwrs; ++k) {
        if (wrs[k].is_pred) fprintf(fp, "    uint32_t wv_%u = 0u; uint8_t wp_%u = 0u;\n", k, k);
        else fprintf(fp, "    uint32_t wv_%u = 0u;\n", k);
    }

    for (t = 0u; t <= S; ++t) {
        int cur_pkt = -1;
        unsigned w;
        for (k = 0u; k < sb->count; ++k) {
            if ((uint32_t)sb->pkt_t[k] == t) { cur_pkt = (int)k; break; }
        }
        if (t >= 1u && t <= 10u) {
            fprintf(fp,
                    "    if (AOT_UNLIKELY((wbm & (uint16_t)(1u << ((cyc + %uULL) & 15u))) != 0u)) wbm = (uint16_t)aot_wb_commit_fn(cpu, rt, cyc + %uULL);\n",
                    t, t);
        }
        for (w = 0u; w < nwrs; ++w) {
            if ((uint32_t)wrs[w].t_land == t) {
                if (wrs[w].is_pred) fprintf(fp, "    if (wp_%u) gpr[%u] = wv_%u;\n", w, (unsigned)wrs[w].dst, w);
                else fprintf(fp, "    gpr[%u] = wv_%u;\n", (unsigned)wrs[w].dst, w);
            }
        }
        if (t < S && cur_pkt >= 0) {
            const struct aot_pkt_rec *p = &pkts[sb->start + (uint32_t)cur_pkt];
            uint8_t o;
            int has_store = 0;
            for (o = 0u; o < p->op_count; ++o) {
                if (p->ops[o].op >= C674X_OP_STW_IMM && p->ops[o].op <= C674X_OP_STDW_IMM) has_store = 1;
            }
            if (p->op_count > 0u) {
                fprintf(fp, "    {\n");
                if (has_store) fprintf(fp, "        uint8_t sb_abort = 0u;\n");
                for (o = 0u; o < p->op_count; ++o) {
                    const struct c674x_op *op = &p->ops[o];
                    if (op->pred_reg != 0xffu) {
                        fprintf(fp, "        int sp_%u = (gpr[%u] %s 0u);\n",
                                (unsigned)o, (unsigned)op->pred_reg, op->pred_inv ? "==" : "!=");
                    }
                }
                for (o = 0u; o < p->op_count; ++o) {
                    const struct c674x_op *op = &p->ops[o];
                    int hp = (op->pred_reg != 0xffu);
                    uint16_t wi = op_wr[cur_pkt][o];
                    uint16_t bwi = op_bwr[cur_pkt][o];
                    if (op->op == C674X_OP_NOP || op->op == C674X_OP_END) continue;
                    if (op->op >= C674X_OP_MV && op->op <= C674X_OP_LMBD_R) {
                        if (hp) { fprintf(fp, "        if (sp_%u) { wv_%u = ", (unsigned)o, (unsigned)wi); emit_e1_rhs(fp, op); fprintf(fp, "; wp_%u = 1u; }\n", (unsigned)wi); }
                        else { fprintf(fp, "        wv_%u = ", (unsigned)wi); emit_e1_rhs(fp, op); fprintf(fp, ";\n"); }
                    } else if (op->op == C674X_OP_B_REG) {
                        fprintf(fp, "        _btarget = gpr[%u];\n", (unsigned)op->src2);
                    } else if (op->op >= C674X_OP_MPY32 && op->op <= C674X_OP_MPYLH) {
                        if (hp) fprintf(fp, "        if (sp_%u) { wv_%u = ", (unsigned)o, (unsigned)wi);
                        else fprintf(fp, "        wv_%u = ", (unsigned)wi);
                        switch (op->op) {
                        case C674X_OP_MPY32: fprintf(fp, "gpr[%u] * gpr[%u]", op->src1, op->src2); break;
                        case C674X_OP_MPY:   fprintf(fp, "(uint32_t)((int32_t)(int16_t)gpr[%u] * (int32_t)(int16_t)gpr[%u])", op->src1, op->src2); break;
                        case C674X_OP_MPYU:  fprintf(fp, "(gpr[%u] & 0xffffu) * (gpr[%u] & 0xffffu)", op->src1, op->src2); break;
                        case C674X_OP_MPYH:  fprintf(fp, "(uint32_t)(((int32_t)gpr[%u] >> 16) * ((int32_t)gpr[%u] >> 16))", op->src1, op->src2); break;
                        case C674X_OP_MPYHL: fprintf(fp, "(uint32_t)(((int32_t)gpr[%u] >> 16) * (int32_t)(int16_t)gpr[%u])", op->src1, op->src2); break;
                        case C674X_OP_MPYLH: fprintf(fp, "(uint32_t)((int32_t)(int16_t)gpr[%u] * ((int32_t)gpr[%u] >> 16))", op->src1, op->src2); break;
                        default: fprintf(fp, "0u"); break;
                        }
                        if (hp) fprintf(fp, "; wp_%u = 1u; }\n", (unsigned)wi);
                        else fprintf(fp, ";\n");
                    } else if (op->op >= C674X_OP_LDW_IMM && op->op <= C674X_OP_STDW_IMM) {
                        uint8_t amode = op->aux & 3u;
                        int is_store = (op->op >= C674X_OP_STW_IMM);
                        unsigned sz = 4u;
                        if (op->op == C674X_OP_LDH_IMM || op->op == C674X_OP_LDHU_IMM || op->op == C674X_OP_STH_IMM) sz = 2u;
                        else if (op->op == C674X_OP_LDB_IMM || op->op == C674X_OP_LDBU_IMM || op->op == C674X_OP_STB_IMM) sz = 1u;
                        else if (op->op == C674X_OP_LDDW_IMM || op->op == C674X_OP_STDW_IMM) sz = 8u;
                        if (hp) fprintf(fp, "        if (sp_%u) {\n", (unsigned)o);
                        else fprintf(fp, "        {\n");
                        fprintf(fp, "            uint32_t base = gpr[%u], eff = base + 0x%08xu, addr = %s, off = addr - AOT_L2_BASE;\n",
                                (unsigned)op->src2, op->imm, (amode == 2u) ? "base" : "eff");
                        if (amode != 0u) {
                            if (hp) fprintf(fp, "            wv_%u = eff; wp_%u = 1u;\n", (unsigned)bwi, (unsigned)bwi);
                            else fprintf(fp, "            wv_%u = eff;\n", (unsigned)bwi);
                        }
                        if (!is_store) {
                            if (sz == 8u) {
                                fprintf(fp,
                                        "            uint64_t dv = AOT_LIKELY(off <= AOT_L2_SIZE - 8u) ? aot_rd64(l2 + off) : aot_mmio_rd_fn(cpu, rt, addr, 8u, cyc + %uULL, active + %uULL, pkts + %uULL, 0x%08xu);\n"
                                        "            wv_%u = (uint32_t)dv; wv_%u = (uint32_t)(dv >> 32);\n",
                                        t, t, (unsigned)(cur_pkt + 1), p->pc, (unsigned)wi, (unsigned)(wi + 1u));
                                if (hp) fprintf(fp, "            wp_%u = 1u; wp_%u = 1u;\n", (unsigned)wi, (unsigned)(wi + 1u));
                            } else {
                                const char *rd_expr = (sz == 4u) ? "aot_rd32(l2 + off)"
                                                    : (sz == 2u) ? "aot_rd16(l2 + off)"
                                                                 : "(uint32_t)l2[off]";
                                fprintf(fp,
                                        "            uint32_t lv = AOT_LIKELY(off <= AOT_L2_SIZE - %uu) ? %s : (uint32_t)aot_mmio_rd_fn(cpu, rt, addr, %uu, cyc + %uULL, active + %uULL, pkts + %uULL, 0x%08xu);\n",
                                        sz, rd_expr, sz, t, t, (unsigned)(cur_pkt + 1), p->pc);
                                if (op->op == C674X_OP_LDH_IMM) fprintf(fp, "            lv = (uint32_t)(int32_t)(int16_t)lv;\n");
                                else if (op->op == C674X_OP_LDB_IMM) fprintf(fp, "            lv = (uint32_t)(int32_t)(int8_t)lv;\n");
                                if (hp) fprintf(fp, "            wv_%u = lv; wp_%u = 1u;\n", (unsigned)wi, (unsigned)wi);
                                else fprintf(fp, "            wv_%u = lv;\n", (unsigned)wi);
                            }
                        } else {
                            if (sz == 8u) {
                                fprintf(fp, "            uint64_t sv = ((uint64_t)gpr[%u] << 32) | (uint64_t)gpr[%u];\n",
                                        (unsigned)(op->dst + 1u), (unsigned)op->dst);
                            } else {
                                uint32_t mask = (sz == 4u) ? 0xffffffffu : (sz == 2u) ? 0xffffu : 0xffu;
                                fprintf(fp, "            uint32_t sv = gpr[%u] & 0x%08xu;\n", (unsigned)op->dst, mask);
                            }
                            fprintf(fp,
                                    "            if (AOT_LIKELY(off <= AOT_L2_SIZE - %uu && !aot_l2_store_needs_slow(cpu, addr, off, %uu, wlo, wlen))) {\n",
                                    sz, sz);
                            if (sz == 8u) fprintf(fp, "                aot_wr64(l2 + off, sv);\n");
                            else if (sz == 4u) fprintf(fp, "                aot_wr32(l2 + off, sv);\n");
                            else if (sz == 2u) fprintf(fp, "                aot_wr16(l2 + off, sv);\n");
                            else fprintf(fp, "                l2[off] = (uint8_t)sv;\n");
                            fprintf(fp,
                                    "            } else {\n"
                                    "                int _sr = aot_store_cold_fn(cpu, rt, addr, %uu, (uint64_t)sv, cyc + %uULL, active + %uULL, pkts + %uULL, 0x%08xu);\n"
                                    "                if (AOT_UNLIKELY((_sr & 1) != 0)) { CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc + %uULL; CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active + %uULL; CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts + %uULL; return -2; }\n"
                                    "                if ((_sr & 6) != 0 || cyc + %uULL >= CPU_F(cpu, uint64_t, OFF_RUN_LIMIT)) sb_abort = 1u;\n"
                                    "            }\n",
                                    sz, t, t, (unsigned)(cur_pkt + 1), p->pc, t, t, (unsigned)(cur_pkt + 1), S);
                        }
                        fprintf(fp, "        }\n");
                    }
                }
                if (has_store) {
                    fprintf(fp, "        if (AOT_UNLIKELY(sb_abort != 0u)) {\n");
                    for (w = 0u; w < nwrs; ++w) {
                        if ((uint32_t)wrs[w].t_prod <= t && (uint32_t)wrs[w].t_land > t) {
                            if (wrs[w].is_pred) fprintf(fp, "            if (wp_%u) wbm = aot_sched_gpr_fn(cpu, rt, cyc + %uULL, %uu, wv_%u, 0x%08xu);\n", w, (unsigned)wrs[w].t_land, (unsigned)wrs[w].dst, w, p->pc);
                            else fprintf(fp, "            wbm = aot_sched_gpr_fn(cpu, rt, cyc + %uULL, %uu, wv_%u, 0x%08xu);\n", (unsigned)wrs[w].t_land, (unsigned)wrs[w].dst, w, p->pc);
                        }
                    }
                    if (sb->br_pkt <= cur_pkt) {
                        fprintf(fp, "            (void)aot_sched_br_fn(cpu, rt, cyc + %uULL, _btarget, CPU_F(cpu, uint8_t, OFF_BR_COUNT));\n", S);
                    }
                    fprintf(fp,
                            "            CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc + %uULL;\n"
                            "            CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active + %uULL;\n"
                            "            CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts + %uULL;\n"
                            "            CPU_F(cpu, uint32_t, OFF_PC) = 0x%08xu;\n",
                            t + 1u, t + 1u, (unsigned)(cur_pkt + 1), p->next_pc);
                    if (p->span > 1u) {
                        fprintf(fp, "            CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) = %uu;\n", (unsigned)(p->span - 1u));
                    }
                    fprintf(fp, "            return -1;\n        }\n");
                }
                fprintf(fp, "    }\n");
            }
        }
    }

    (void)bop;
    fprintf(fp,
            "    CPU_F(cpu, uint32_t, OFF_PC) = _btarget;\n"
            "    return (int)wbm;\n"
            "}\n\n");
}

static void emit_chunk_fn(FILE *fp,
                          uint32_t chunk_idx,
                          const struct aot_pkt_rec *pkts,
                          uint32_t total_pkts,
                          const uint8_t *is_entry,
                          const uint8_t *no_sb,
                          const uint8_t *has_label,
                          const uint16_t *pkt_cid,
                          const struct aot_leaf_info *leaves,
                          uint32_t num_leaves,
                          uint32_t start,
                          uint32_t end)
{
    uint32_t min_pc = pkts[start].pc;
    uint32_t max_pc = pkts[end - 1u].pc;
    uint32_t i;

    fprintf(fp,
            "int aot_chunk_%u(void *cpu, const struct c674x_aot_rt *rt, struct aot_exec_ctx *ctx);\n"
            "int aot_chunk_%u(void *cpu, const struct c674x_aot_rt *rt, struct aot_exec_ctx *ctx)\n"
            "{\n"
            "    uint32_t *const restrict gpr = CPU_P(cpu, uint32_t, OFF_GPR);\n"
            "    uint8_t *const restrict l2 = CPU_F(cpu, uint8_t *, OFF_BUS_L2_RAM);\n"
            "    const uint64_t cyc0 = ctx->cyc;\n"
            "    const uint64_t active0 = ctx->active;\n"
            "    uint64_t cyc = cyc0;\n"
            "    uint64_t pkts = ctx->pkts;\n"
            "    uint64_t limit = ctx->limit;\n"
            "    uint64_t next_br = ctx->next_br;\n"
            "    uint32_t pc = ctx->pc;\n"
            "    const uint32_t wlo = ctx->wlo, wlen = ctx->wlen;\n"
            "    const uint8_t has_trap = ctx->has_trap;\n"
            "    uint16_t wbm = ctx->wbm;\n"
            "    uint8_t brc = ctx->brc;\n"
            "    uint8_t irq_ready = ctx->irq_ready;\n"
            "    uint64_t next_stop = aot_calc_stop(limit, next_br, brc, irq_ready);\n"
            "    uint32_t nop_rem = 0u;\n"
            "    uint32_t wb_flags = 0u;\n"
            "    int next_cid = -1;\n"
            "    (void)gpr; (void)l2; (void)wlo; (void)wlen; (void)has_trap; (void)wb_flags; (void)nop_rem; (void)next_cid;\n"
            "L_DISPATCH:\n"
            "    switch (pc) {\n",
            chunk_idx, chunk_idx);

    for (i = start; i < end; ++i) {
        if (has_label[i] != 0u) {
            fprintf(fp, "    case 0x%08xu: goto L_%08x;\n", pkts[i].pc, pkts[i].pc);
        }
    }
    fprintf(fp, "    default: goto L_RET_FAST;\n    }\n\n");

    i = start;
    while (i < end) {
        struct aot_sb_plan sb;
        const struct aot_pkt_rec *p = &pkts[i];
        int has_slow = 0;
        int br6_idx;
        int next_is_fallthrough;
        int next_idx;

        if (plan_superblock(pkts, is_entry, no_sb, start, end, i, &sb)) {
            emit_superblock(fp, pkts, total_pkts, has_label, pkt_cid, leaves, num_leaves,
                            start, end, min_pc, max_pc, &sb);
            i += sb.count;
            continue;
        }

        br6_idx = pkt_fast_span6_branch_idx(p);
        next_is_fallthrough = (i + 1u < end && pkts[i + 1u].pc == p->next_pc && has_label[i + 1u] != 0u);
        next_idx = find_pkt_in_range(pkts, start, end, p->next_pc);
        if (next_idx >= 0 && has_label[next_idx] == 0u) next_idx = -1;

        fprintf(fp, "L_%08x:\n    pkts++;\n", p->pc);

        /* Fast-path specialization for span==6 branch (+ optional parallel E1 ops like CALLP || MV) */
        if (br6_idx >= 0) {
            const struct c674x_op *bop = &p->ops[br6_idx];
            int has_pred = (bop->pred_reg != 0xffu);
            const struct aot_leaf_info *leaf = (bop->op != C674X_OP_B_REG)
                                             ? find_leaf_by_pc(leaves, num_leaves, bop->imm)
                                             : NULL;
            uint8_t k;
            fprintf(fp, "    if (AOT_LIKELY(brc == 0u && cyc + 6ULL < next_stop && CPU_F(cpu, uint16_t, OFF_WB_SLOW_MASK) == 0u)) {\n");
            if (has_pred) {
                fprintf(fp, "        int _bp = (gpr[%u] %s 0u);\n",
                        (unsigned)bop->pred_reg, bop->pred_inv ? "==" : "!=");
            }
            if (bop->op == C674X_OP_B_REG) {
                fprintf(fp, "        uint32_t _bt = gpr[%u];\n", (unsigned)bop->src2);
            }
            for (k = 0u; k < p->op_count; ++k) {
                const struct c674x_op *op = &p->ops[k];
                if ((int)k == br6_idx || op->op == C674X_OP_NOP || op->op == C674X_OP_END) continue;
                if (op->pred_reg != 0xffu) {
                    fprintf(fp, "        int _fp%u = (gpr[%u] %s 0u); uint32_t _fv%u = 0u; if (_fp%u) _fv%u = ",
                            (unsigned)k, (unsigned)op->pred_reg, op->pred_inv ? "==" : "!=",
                            (unsigned)k, (unsigned)k, (unsigned)k);
                } else {
                    fprintf(fp, "        uint32_t _fv%u = ", (unsigned)k);
                }
                emit_e1_rhs(fp, op);
                fprintf(fp, ";\n");
            }
            fprintf(fp, "        if (AOT_UNLIKELY((wbm & (uint16_t)(1u << ((cyc + 1ULL) & 15u))) != 0u)) wbm = (uint16_t)aot_wb_commit_fn(cpu, rt, cyc + 1ULL);\n");
            for (k = 0u; k < p->op_count; ++k) {
                const struct c674x_op *op = &p->ops[k];
                if ((int)k == br6_idx || op->op == C674X_OP_NOP || op->op == C674X_OP_END) continue;
                if (op->pred_reg != 0xffu) {
                    fprintf(fp, "        if (_fp%u) gpr[%u] = _fv%u;\n", (unsigned)k, (unsigned)op->dst, (unsigned)k);
                } else {
                    fprintf(fp, "        gpr[%u] = _fv%u;\n", (unsigned)op->dst, (unsigned)k);
                }
            }
            if (bop->op == C674X_OP_CALLP) {
                if (has_pred) fprintf(fp, "        if (_bp) gpr[%u] = 0x%08xu;\n", (unsigned)bop->dst, bop->addr);
                else fprintf(fp, "        gpr[%u] = 0x%08xu;\n", (unsigned)bop->dst, bop->addr);
            }
            fprintf(fp,
                    "        if (AOT_UNLIKELY(wbm != 0u)) {\n"
                    "            uint64_t _t;\n"
                    "            for (_t = 2ULL; _t <= 6ULL; ++_t) {\n"
                    "                if ((wbm & (uint16_t)(1u << ((cyc + _t) & 15u))) != 0u) wbm = (uint16_t)aot_wb_commit_fn(cpu, rt, cyc + _t);\n"
                    "            }\n"
                    "        }\n"
                    "        cyc += 6ULL;\n");
            if (has_pred) fprintf(fp, "        if (_bp) {\n");
            if (bop->op == C674X_OP_B_REG) {
                fprintf(fp, "            pc = _bt; if (pc >= 0x%08xu && pc <= 0x%08xu) goto L_DISPATCH;\n            goto L_RET_FAST;\n",
                        min_pc, max_pc);
            } else {
                if (leaf != NULL) {
                    emit_leaf_dispatch(fp, leaf, bop->op == C674X_OP_CALLP, bop->addr,
                                       pkts, total_pkts, has_label, pkt_cid, start, end, min_pc, max_pc, "            ");
                }
                emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, bop->imm, "            ");
            }
            if (has_pred) {
                fprintf(fp, "        }\n");
                emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, p->next_pc, "        ");
            }
            fprintf(fp, "    }\n");
        }

        if (p->op_count > 0u) {
            fprintf(fp, "    {\n        uint8_t slow_dirty = 0u;\n");
            emit_ops_block(fp, p->ops, p->op_count, p->pc, 0, 0u, "        ",
                           "L_EXIT_STATUS", &has_slow, NULL, NULL);
            if (has_slow && p->has_ctrl == 0u) {
                if (p->span > 1u) {
                    fprintf(fp,
                            "        if (AOT_UNLIKELY(slow_dirty != 0u)) { cyc++; CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) = %uu; pc = 0x%08xu; goto L_RET_SYNC; }\n",
                            (unsigned)(p->span - 1u), p->next_pc);
                } else {
                    fprintf(fp,
                            "        if (AOT_UNLIKELY(slow_dirty != 0u)) { cyc++; pc = 0x%08xu; goto L_RET_SYNC; }\n",
                            p->next_pc);
                }
            } else {
                fprintf(fp, "        (void)slow_dirty;\n");
            }
            fprintf(fp, "    }\n");
        }

        if (p->has_ctrl != 0u) {
            fprintf(fp,
                    "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
                    "    CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active0 + (cyc - cyc0);\n"
                    "    CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts;\n"
                    "    CPU_F(cpu, uint32_t, OFF_PC) = 0x%08xu;\n"
                    "    {\n"
                    "        int _hc = rt->handle_ctrl(cpu, %uu, (const void *)aot_cold_words[%uu], 0x%08xu, %uu);\n"
                    "        ctx->cyc = CPU_F(cpu, uint64_t, OFF_CYCLE);\n"
                    "        ctx->active = CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES);\n"
                    "        ctx->pkts = pkts; ctx->limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
                    "        ctx->pc = CPU_F(cpu, uint32_t, OFF_PC);\n"
                    "        ctx->wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
                    "        ctx->brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
                    "        ctx->next_br = aot_calc_next_br(cpu, ctx->brc);\n"
                    "        ctx->irq_ready = aot_refresh_irq(cpu);\n"
                    "        return (_hc != 0) ? AOT_RET_STATUS : AOT_RET_SYNC;\n"
                    "    }\n",
                    p->pc, (unsigned)p->has_ctrl, p->ctrl_cold_idx, p->next_pc, (unsigned)p->span);
            i++;
            continue;
        }

        if (p->span == 1u) {
            fprintf(fp,
                    "    cyc++;\n"
                    "    if (AOT_UNLIKELY(cyc >= next_stop)) { pc = 0x%08xu; goto L_SLOW; }\n"
                    "    if (AOT_UNLIKELY((wbm & (uint16_t)(1u << (cyc & 15u))) != 0u)) {\n"
                    "        uint32_t _wr = aot_wb_commit_fn(cpu, rt, cyc);\n"
                    "        wbm = (uint16_t)_wr;\n"
                    "        if (AOT_UNLIKELY(_wr > 0xffffu)) { pc = 0x%08xu; wb_flags = _wr; goto L_WB_SLOW; }\n"
                    "    }\n",
                    p->next_pc, p->next_pc);
        } else {
            unsigned rem = (unsigned)(p->span - 1u);
            uint32_t rem_mask = (rem < 16u) ? ((1u << rem) - 1u) : 0xffffu;
            fprintf(fp,
                    "    {\n"
                    "        uint32_t _rot = (uint32_t)((cyc + 1ULL) & 15u);\n"
                    "        uint32_t _wm = ((uint32_t)wbm >> _rot) | (((uint32_t)wbm << (16u - _rot)) & 0xffffu);\n"
                    "        if (AOT_LIKELY((_wm & 0x%xu) == 0u && cyc + %uULL < next_stop)) {\n"
                    "            cyc += %uULL;\n"
                    "            if (AOT_UNLIKELY((wbm & (uint16_t)(1u << (cyc & 15u))) != 0u)) {\n"
                    "                uint32_t _wr = aot_wb_commit_fn(cpu, rt, cyc);\n"
                    "                wbm = (uint16_t)_wr;\n"
                    "                if (AOT_UNLIKELY(_wr > 0xffffu)) { pc = 0x%08xu; wb_flags = _wr; goto L_WB_SLOW; }\n"
                    "            }\n"
                    "        } else {\n"
                    "            cyc++; nop_rem = %uu; pc = 0x%08xu; goto L_NOP_SLOW;\n"
                    "        }\n"
                    "    }\n",
                    rem_mask, (unsigned)p->span, (unsigned)p->span,
                    p->next_pc, rem, p->next_pc);
        }

        if (next_is_fallthrough) {
            /* Fall straight through */
        } else if (next_idx >= 0) {
            fprintf(fp, "    goto L_%08x;\n", p->next_pc);
        } else {
            emit_sb_jump(fp, pkts, total_pkts, has_label, pkt_cid, start, end, p->next_pc, "    ");
        }
        i++;
    }

    fprintf(fp,
            "\nL_WB_SLOW:\n"
            "    irq_ready = (uint8_t)((wb_flags >> 17) & 1u);\n"
            "    next_stop = aot_calc_stop(limit, next_br, brc, irq_ready);\n"
            "    if ((wb_flags & 0x10000u) != 0u) goto L_RET_SYNC;\n"
            "    if (AOT_UNLIKELY(irq_ready && brc == 0u)) goto L_IRQ;\n"
            "    if (pc >= 0x%08xu && pc <= 0x%08xu) goto L_DISPATCH;\n"
            "    goto L_RET_FAST;\n"
            "L_NOP_SLOW:\n"
            "    {\n"
            "        uint32_t bt = 0xffffffffu;\n"
            "        int nr;\n"
            "        ctx->cyc = cyc; ctx->active = active0 + (cyc - cyc0); ctx->pkts = pkts; ctx->limit = limit;\n"
            "        ctx->next_br = next_br; ctx->pc = pc; ctx->wbm = wbm; ctx->brc = brc; ctx->irq_ready = irq_ready;\n"
            "        nr = aot_advance_nop_slow_fn(cpu, rt, ctx, nop_rem, &bt);\n"
            "        cyc = ctx->cyc; limit = ctx->limit; next_br = ctx->next_br;\n"
            "        wbm = ctx->wbm; brc = ctx->brc; irq_ready = ctx->irq_ready;\n"
            "        next_stop = aot_calc_stop(limit, next_br, brc, irq_ready);\n"
            "        if (AOT_UNLIKELY(nr != 0)) goto L_RET_SYNC;\n"
            "        if (AOT_UNLIKELY(bt != 0xffffffffu)) {\n"
            "            pc = bt;\n"
            "            if (AOT_UNLIKELY(irq_ready && brc == 0u)) goto L_IRQ;\n"
            "            if (pc >= 0x%08xu && pc <= 0x%08xu) goto L_DISPATCH;\n"
            "            goto L_RET_FAST;\n"
            "        }\n"
            "    }\n"
            "L_SLOW:\n"
            "    if (AOT_UNLIKELY(cyc >= limit)) goto L_RET_SYNC;\n"
            "    if (AOT_UNLIKELY((wbm & (uint16_t)(1u << (cyc & 15u))) != 0u)) {\n"
            "        uint32_t _wr = aot_wb_commit_fn(cpu, rt, cyc);\n"
            "        wbm = (uint16_t)_wr;\n"
            "        if (AOT_UNLIKELY(_wr > 0xffffu)) {\n"
            "            irq_ready = (uint8_t)((_wr >> 17) & 1u);\n"
            "            if ((_wr & 0x10000u) != 0u) goto L_RET_SYNC;\n"
            "        }\n"
            "    }\n"
            "    if (AOT_LIKELY(cyc >= next_br)) {\n"
            "        uint32_t bt = aot_check_br_fn(cpu, cyc);\n"
            "        brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
            "        next_br = aot_calc_next_br(cpu, brc);\n"
            "        if (bt != 0xffffffffu) pc = bt;\n"
            "    }\n"
            "    next_stop = aot_calc_stop(limit, next_br, brc, irq_ready);\n"
            "    if (AOT_UNLIKELY(irq_ready && brc == 0u)) goto L_IRQ;\n"
            "    if (pc >= 0x%08xu && pc <= 0x%08xu) goto L_DISPATCH;\n"
            "    goto L_RET_FAST;\n",
            min_pc, max_pc, min_pc, max_pc, min_pc, max_pc);
    fputs(
            "L_IRQ:\n"
            "    {\n"
            "        uint32_t *ctrl = CPU_P(cpu, uint32_t, OFF_CTRL);\n"
            "        uint32_t pending = ctrl[CTRL_IFR] & ctrl[CTRL_IER] & 0xfff0u;\n"
            "        CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
            "        CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active0 + (cyc - cyc0);\n"
            "        CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts;\n"
            "        CPU_F(cpu, uint32_t, OFF_PC) = pc;\n"
            "        if (AOT_LIKELY(pending != 0u)) rt->accept_irq(cpu, aot_ctz32(pending));\n"
            "        ctx->cyc = CPU_F(cpu, uint64_t, OFF_CYCLE);\n"
            "        ctx->active = CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES);\n"
            "        ctx->pkts = pkts;\n"
            "        ctx->limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
            "        ctx->pc = CPU_F(cpu, uint32_t, OFF_PC);\n"
            "        ctx->wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
            "        ctx->brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
            "        ctx->next_br = aot_calc_next_br(cpu, ctx->brc);\n"
            "        ctx->irq_ready = aot_refresh_irq(cpu);\n"
            "        return AOT_RET_SYNC;\n"
            "    }\n"
            "L_EXIT_STATUS:\n"
            "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
            "    CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active0 + (cyc - cyc0);\n"
            "    CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts;\n"
            "    return AOT_RET_STATUS;\n"
            "L_RET_CPU_SYNC:\n"
            "    ctx->cyc = CPU_F(cpu, uint64_t, OFF_CYCLE);\n"
            "    ctx->active = CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES);\n"
            "    ctx->pkts = CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED);\n"
            "    ctx->limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
            "    ctx->pc = CPU_F(cpu, uint32_t, OFF_PC);\n"
            "    ctx->wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
            "    ctx->brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
            "    ctx->next_br = aot_calc_next_br(cpu, ctx->brc);\n"
            "    ctx->irq_ready = aot_refresh_irq(cpu);\n"
            "    return AOT_RET_SYNC;\n"
            "L_RET_SYNC:\n"
            "    ctx->cyc = cyc; ctx->active = active0 + (cyc - cyc0); ctx->pkts = pkts; ctx->limit = limit;\n"
            "    ctx->next_br = next_br; ctx->pc = pc; ctx->wbm = wbm; ctx->brc = brc; ctx->irq_ready = irq_ready;\n"
            "    return AOT_RET_SYNC;\n"
            "L_RET_FB:\n"
            "    ctx->cyc = cyc; ctx->active = active0 + (cyc - cyc0); ctx->pkts = pkts; ctx->limit = limit;\n"
            "    ctx->next_br = next_br; ctx->pc = pc; ctx->wbm = wbm; ctx->brc = brc; ctx->irq_ready = irq_ready;\n"
            "    return AOT_RET_FALLBACK;\n"
            "L_RET_FAST:\n"
            "    ctx->cyc = cyc; ctx->active = active0 + (cyc - cyc0); ctx->pkts = pkts; ctx->limit = limit;\n"
            "    ctx->next_br = next_br; ctx->pc = pc; ctx->wbm = wbm; ctx->brc = brc; ctx->irq_ready = irq_ready;\n"
            "    return AOT_RET_DISPATCH | ((next_cid + 1) << 2);\n"
            "}\n\n",
            fp);
}

struct aot_chunk_range {
    uint32_t start;
    uint32_t end;
    uint32_t min_pc;
    uint32_t max_pc;
};

static void emit_outlined_helpers(FILE *fp)
{
    fputs(
        "AOT_NOINLINE int aot_commit_wb_slow_fn(void *cpu, const struct c674x_aot_rt *rt, uint64_t cyc) {\n"
        "    uint32_t ridx = (uint32_t)(cyc & 15u);\n"
        "    uint16_t bit = (uint16_t)(1u << ridx);\n"
        "    uint8_t *s = WB_SLOT(cpu, ridx);\n"
        "    uint8_t n = *(uint8_t *)(s + OFF_WB_COUNT);\n"
        "    uint8_t *regs = (uint8_t *)(s + OFF_WB_REG);\n"
        "    uint32_t *vals = (uint32_t *)(s + OFF_WB_VAL);\n"
        "    uint32_t *masks = (uint32_t *)(s + OFF_WB_MASK);\n"
        "    uint32_t *gpr = CPU_P(cpu, uint32_t, OFF_GPR);\n"
        "    uint8_t i;\n"
        "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
        "    for (i = 0u; i < n; ++i) {\n"
        "        uint8_t r = regs[i];\n"
        "        uint32_t m = masks[i];\n"
        "        if (AOT_LIKELY(r < 64u && m == 0xffffffffu)) gpr[r] = vals[i];\n"
        "        else rt->write_reg32(cpu, r, vals[i], m);\n"
        "    }\n"
        "    *(uint8_t *)(s + OFF_WB_HAS_SLOW) = 0u;\n"
        "    *(uint8_t *)(s + OFF_WB_COUNT) = 0u;\n"
        "    CPU_F(cpu, uint16_t, OFF_WB_SLOW_MASK) &= (uint16_t)~bit;\n"
        "    CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) &= (uint16_t)~bit;\n"
        "    CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB) -= n;\n"
        "    return (aot_state_slow(cpu) ? 1 : 0) | ((int)aot_refresh_irq(cpu) << 1);\n"
        "}\n\n"
        "AOT_NOINLINE uint16_t aot_wb_fast_fn(void *cpu, uint64_t cyc) {\n"
        "    uint32_t ridx = (uint32_t)(cyc & 15u);\n"
        "    uint8_t *s = WB_SLOT(cpu, ridx);\n"
        "    uint8_t n = *(uint8_t *)(s + OFF_WB_COUNT);\n"
        "    uint32_t *gpr = CPU_P(cpu, uint32_t, OFF_GPR);\n"
        "    const uint8_t *rr = (const uint8_t *)(s + OFF_WB_REG);\n"
        "    const uint32_t *vv = (const uint32_t *)(s + OFF_WB_VAL);\n"
        "    uint16_t nwbm;\n"
        "    if (AOT_LIKELY(n == 1u)) {\n"
        "        gpr[rr[0]] = vv[0];\n"
        "    } else {\n"
        "        uint8_t k;\n"
        "        for (k = 0u; k < n; ++k) gpr[rr[k]] = vv[k];\n"
        "    }\n"
        "    *(uint8_t *)(s + OFF_WB_COUNT) = 0u;\n"
        "    nwbm = (uint16_t)(CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) & (uint16_t)~(1u << ridx));\n"
        "    CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) = nwbm;\n"
        "    CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB) -= n;\n"
        "    return nwbm;\n"
        "}\n\n",
        fp);
    fputs(
        "AOT_NOINLINE uint32_t aot_wb_commit_fn(void *cpu, const struct c674x_aot_rt *rt, uint64_t cyc) {\n"
        "    uint32_t ridx = (uint32_t)(cyc & 15u);\n"
        "    uint8_t *s = WB_SLOT(cpu, ridx);\n"
        "    if (AOT_LIKELY(*(uint8_t *)(s + OFF_WB_HAS_SLOW) == 0u)) {\n"
        "        uint8_t n = *(uint8_t *)(s + OFF_WB_COUNT);\n"
        "        uint32_t *gpr = CPU_P(cpu, uint32_t, OFF_GPR);\n"
        "        const uint8_t *rr = (const uint8_t *)(s + OFF_WB_REG);\n"
        "        const uint32_t *vv = (const uint32_t *)(s + OFF_WB_VAL);\n"
        "        uint16_t nwbm;\n"
        "        if (AOT_LIKELY(n == 1u)) {\n"
        "            gpr[rr[0]] = vv[0];\n"
        "        } else {\n"
        "            uint8_t k;\n"
        "            for (k = 0u; k < n; ++k) gpr[rr[k]] = vv[k];\n"
        "        }\n"
        "        *(uint8_t *)(s + OFF_WB_COUNT) = 0u;\n"
        "        nwbm = (uint16_t)(CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) & (uint16_t)~(1u << ridx));\n"
        "        CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) = nwbm;\n"
        "        CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB) -= n;\n"
        "        return (uint32_t)nwbm;\n"
        "    } else {\n"
        "        int sr = aot_commit_wb_slow_fn(cpu, rt, cyc);\n"
        "        uint32_t nwbm = (uint32_t)CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
        "        return nwbm | 0x40000u | ((sr & 1) ? 0x10000u : 0u) | ((sr & 2) ? 0x20000u : 0u);\n"
        "    }\n"
        "}\n\n",
        fp);
    fputs(
        "AOT_NOINLINE uint16_t aot_sched_gpr_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                       uint64_t target_cyc, uint32_t slot, uint32_t val, uint32_t pc) {\n"
        "    uint32_t ridx = (uint32_t)(target_cyc & 15u);\n"
        "    uint8_t *s = WB_SLOT(cpu, ridx);\n"
        "    uint8_t cnt = *(uint8_t *)(s + OFF_WB_COUNT);\n"
        "    uint16_t nwbm;\n"
        "    if (AOT_UNLIKELY(cnt >= AOT_WB_SLOT_CAP)) { aot_pipe_fault_fn(cpu, rt, pc); return CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS); }\n"
        "    ((uint8_t *)(s + OFF_WB_REG))[cnt] = (uint8_t)slot;\n"
        "    ((uint32_t *)(s + OFF_WB_VAL))[cnt] = val;\n"
        "    if (AOT_UNLIKELY(*(uint8_t *)(s + OFF_WB_HAS_SLOW) != 0u)) {\n"
        "        ((uint32_t *)(s + OFF_WB_MASK))[cnt] = 0xffffffffu;\n"
        "    }\n"
        "    *(uint8_t *)(s + OFF_WB_COUNT) = (uint8_t)(cnt + 1u);\n"
        "    nwbm = (uint16_t)(CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) | (uint16_t)(1u << ridx));\n"
        "    CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS) = nwbm;\n"
        "    CPU_F(cpu, uint32_t, OFF_TOTAL_PENDING_WB)++;\n"
        "    return nwbm;\n"
        "}\n\n"
        "AOT_NOINLINE uint8_t aot_sched_br_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                     uint64_t target_cyc, uint32_t target_pc, uint8_t brc) {\n"
        "    if (AOT_UNLIKELY(brc >= AOT_BR_QUEUE_CAP)) { aot_pipe_fault_fn(cpu, rt, target_pc); return brc; }\n"
        "    CPU_P(cpu, uint64_t, OFF_BR_CYCLE)[brc] = target_cyc;\n"
        "    CPU_P(cpu, uint32_t, OFF_BR_TARGET)[brc] = target_pc;\n"
        "    brc = (uint8_t)(brc + 1u);\n"
        "    CPU_F(cpu, uint8_t, OFF_BR_COUNT) = brc;\n"
        "    return brc;\n"
        "}\n\n"
        "AOT_NOINLINE uint32_t aot_check_br_fn(void *cpu, uint64_t cyc) {\n"
        "    uint8_t cnt = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
        "    uint64_t *bc = CPU_P(cpu, uint64_t, OFF_BR_CYCLE);\n"
        "    uint32_t *bt = CPU_P(cpu, uint32_t, OFF_BR_TARGET);\n"
        "    uint32_t landed = 0xffffffffu;\n"
        "    uint8_t k = 0u;\n"
        "    while (k < cnt) {\n"
        "        if (bc[k] == cyc) {\n"
        "            landed = bt[k];\n"
        "            cnt--;\n"
        "            bc[k] = bc[cnt];\n"
        "            bt[k] = bt[cnt];\n"
        "        } else k++;\n"
        "    }\n"
        "    if (landed != 0xffffffffu) {\n"
        "        CPU_F(cpu, uint8_t, OFF_BR_COUNT) = cnt;\n"
        "        CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) = 0u;\n"
        "    }\n"
        "    return landed;\n"
        "}\n\n",
        fp);

    fputs(
        "AOT_NOINLINE int aot_advance_nop_slow_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                         struct aot_exec_ctx *ctx, uint32_t rem_nop, uint32_t *landed_pc) {\n"
        "    uint64_t cyc = ctx->cyc;\n"
        "    uint64_t active = ctx->active;\n"
        "    uint64_t limit = ctx->limit;\n"
        "    uint64_t next_br = ctx->next_br;\n"
        "    uint16_t wbm = ctx->wbm;\n"
        "    uint8_t brc = ctx->brc;\n"
        "    uint8_t irq_ready = ctx->irq_ready;\n"
        "    *landed_pc = 0xffffffffu;\n"
        "    while (rem_nop > 0u) {\n"
        "        uint64_t skip, rem;\n"
        "        if (AOT_UNLIKELY(cyc >= limit)) {\n"
        "            CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) = rem_nop;\n"
        "            ctx->cyc = cyc; ctx->active = active; ctx->next_br = next_br; ctx->wbm = wbm; ctx->brc = brc; ctx->irq_ready = irq_ready;\n"
        "            return 1;\n"
        "        }\n"
        "        if (AOT_UNLIKELY((wbm & (uint16_t)(1u << (cyc & 15u))) != 0u)) {\n"
        "            uint32_t _wr = aot_wb_commit_fn(cpu, rt, cyc);\n"
        "            wbm = (uint16_t)_wr;\n"
        "            if (AOT_UNLIKELY(_wr > 0xffffu)) {\n"
        "                irq_ready = (uint8_t)((_wr >> 17) & 1u);\n"
        "                if ((_wr & 0x10000u) != 0u) {\n"
        "                    CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) = rem_nop;\n"
        "                    ctx->cyc = cyc; ctx->active = active; ctx->next_br = next_br; ctx->wbm = wbm; ctx->brc = brc; ctx->irq_ready = irq_ready;\n"
        "                    return 2;\n"
        "                }\n"
        "            }\n"
        "        }\n"
        "        if (AOT_UNLIKELY(cyc >= next_br)) {\n"
        "            uint32_t bt = aot_check_br_fn(cpu, cyc);\n"
        "            brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
        "            next_br = aot_calc_next_br(cpu, brc);\n"
        "            if (bt != 0xffffffffu) {\n"
        "                *landed_pc = bt;\n"
        "                ctx->cyc = cyc; ctx->active = active; ctx->next_br = next_br; ctx->wbm = wbm; ctx->brc = brc; ctx->irq_ready = irq_ready;\n"
        "                return 0;\n"
        "            }\n"
        "        }\n"
        "        skip = (uint64_t)rem_nop;\n"
        "        rem = limit - cyc;\n"
        "        if (skip > rem) skip = rem;\n"
        "        if (skip > 1u && wbm != 0u) {\n"
        "            uint32_t rot = (uint32_t)(cyc & 15u);\n"
        "            uint32_t m = ((uint32_t)wbm >> rot) | (((uint32_t)wbm << (16u - rot)) & 0xffffu);\n"
        "            if (m != 0u) {\n"
        "                uint64_t dist = (uint64_t)aot_ctz32(m);\n"
        "                if (dist < skip) skip = dist;\n"
        "            }\n"
        "        }\n"
        "        if (skip > 1u && next_br != ~(uint64_t)0ULL) {\n"
        "            if (next_br > cyc) {\n"
        "                uint64_t dist = next_br - cyc;\n"
        "                if (dist < skip) skip = dist;\n"
        "            } else skip = 1u;\n"
        "        }\n"
        "        rem_nop -= (uint32_t)skip;\n"
        "        cyc += skip;\n"
        "        active += skip;\n"
        "    }\n"
        "    CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) = 0u;\n"
        "    ctx->cyc = cyc; ctx->active = active; ctx->next_br = next_br; ctx->wbm = wbm; ctx->brc = brc; ctx->irq_ready = irq_ready;\n"
        "    return 0;\n"
        "}\n\n",
        fp);

    fputs(
        "AOT_NOINLINE uint64_t aot_mmio_rd_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                     uint32_t addr, unsigned size, uint64_t cyc,\n"
        "                                     uint64_t active, uint64_t pkts, uint32_t cur_pc) {\n"
        "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
        "    CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active;\n"
        "    CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts;\n"
        "    CPU_F(cpu, uint32_t, OFF_PC) = cur_pc;\n"
        "    return rt->mmio_read(cpu, addr, size);\n"
        "}\n\n"
        "AOT_NOINLINE int aot_store_cold_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                   uint32_t addr, unsigned size, uint64_t val, uint64_t cyc,\n"
        "                                   uint64_t active, uint64_t pkts, uint32_t cur_pc) {\n"
        "    uint32_t off = addr - AOT_L2_BASE;\n"
        "    if (off <= AOT_L2_SIZE - size) {\n"
        "        uint8_t *l2 = CPU_F(cpu, uint8_t *, OFF_BUS_L2_RAM);\n"
        "        void *on_w = CPU_F(cpu, void *, OFF_BUS_ON_L2_WRITE);\n"
        "        if (on_w != NULL) {\n"
        "            uint32_t wlo = CPU_F(cpu, uint32_t, OFF_BUS_WATCH_LO);\n"
        "            uint32_t whi = CPU_F(cpu, uint32_t, OFF_BUS_WATCH_HI);\n"
        "            uint32_t w2lo = CPU_F(cpu, uint32_t, OFF_BUS_WATCH2_LO);\n"
        "            uint32_t w2hi = CPU_F(cpu, uint32_t, OFF_BUS_WATCH2_HI);\n"
        "            int has1 = (whi > wlo), has2 = (w2hi > w2lo);\n"
        "            if ((!has1 && !has2) ||\n"
        "                (has1 && addr < whi && addr + (uint32_t)size > wlo) ||\n"
        "                (has2 && addr < w2hi && addr + (uint32_t)size > w2lo)) {\n"
        "                CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
        "                CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active;\n"
        "                CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts;\n"
        "                CPU_F(cpu, uint32_t, OFF_PC) = cur_pc;\n"
        "                rt->on_l2_write(cpu, addr, size, val);\n"
        "                if (CPU_F(cpu, uint8_t, OFF_STATUS) != STATUS_OK) return 1;\n"
        "            }\n"
        "        }\n"
        "        if (size == 4u) aot_wr32(l2 + off, (uint32_t)val);\n"
        "        else if (size == 2u) aot_wr16(l2 + off, (uint32_t)val);\n"
        "        else if (size == 1u) l2[off] = (uint8_t)val;\n"
        "        else if (size == 8u) aot_wr64(l2 + off, val);\n"
        "        rt->check_l2_write(cpu, off, (uint32_t)size);\n"
        "    } else {\n"
        "        CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
        "        CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active;\n"
        "        CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts;\n"
        "        CPU_F(cpu, uint32_t, OFF_PC) = cur_pc;\n"
        "        rt->mmio_write(cpu, addr, size, val);\n"
        "    }\n"
        "    return (CPU_F(cpu, uint8_t, OFF_STATUS) != STATUS_OK ? 1 : 0) |\n"
        "           ((int)aot_refresh_irq(cpu) << 1) |\n"
        "           (aot_state_slow(cpu) ? 4 : 0);\n"
        "}\n\n",
        fp);
    fputs(
        "AOT_NOINLINE int aot_exec_cold_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                  int is16, uint32_t cold_idx, uint64_t cyc,\n"
        "                                  uint64_t active, uint64_t pkts, uint32_t cur_pc) {\n"
        "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
        "    CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = active;\n"
        "    CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = pkts;\n"
        "    CPU_F(cpu, uint32_t, OFF_PC) = cur_pc;\n"
        "    if (is16) rt->exec_cold16(cpu, (const void *)aot_cold_words[cold_idx]);\n"
        "    else rt->exec_cold32(cpu, (const void *)aot_cold_words[cold_idx]);\n"
        "    return (CPU_F(cpu, uint8_t, OFF_STATUS) != STATUS_OK ? 1 : 0) |\n"
        "           ((int)aot_refresh_irq(cpu) << 1) |\n"
        "           (aot_state_slow(cpu) ? 4 : 0);\n"
        "}\n\n"
        "AOT_NOINLINE void aot_fp_slow_sp_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                    uint8_t op_kind, uint32_t a, uint32_t b, uint8_t dst, uint8_t aux,\n"
        "                                    uint64_t cyc, uint32_t cur_pc) {\n"
        "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
        "    CPU_F(cpu, uint32_t, OFF_PC) = cur_pc;\n"
        "    rt->fp_slow_sp(cpu, op_kind, a, b, dst, aux);\n"
        "}\n\n"
        "AOT_NOINLINE void aot_fp_slow_dpsp_fn(void *cpu, const struct c674x_aot_rt *rt,\n"
        "                                      uint64_t raw, uint8_t dst, uint8_t aux,\n"
        "                                      uint64_t cyc, uint32_t cur_pc) {\n"
        "    CPU_F(cpu, uint64_t, OFF_CYCLE) = cyc;\n"
        "    CPU_F(cpu, uint32_t, OFF_PC) = cur_pc;\n"
        "    rt->fp_slow_dpsp(cpu, raw, dst, aux);\n"
        "}\n\n"
        "AOT_NOINLINE void aot_pipe_fault_fn(void *cpu, const struct c674x_aot_rt *rt, uint32_t addr) {\n"
        "    rt->set_fault(cpu, FAULT_PIPE, addr);\n"
        "}\n\n",
        fp);
}

static void aot_mark_pc_entry(const struct aot_discover *d, uint8_t *is_entry, uint32_t pc)
{
    int idx = find_pkt_in_range(d->pkts, 0u, d->pkt_count, pc);
    if (idx >= 0) is_entry[idx] = 1u;
}

static void aot_compute_labels(const struct aot_discover *d,
                               const struct c674x_cpu *cpu,
                               uint32_t entry_pc,
                               const struct aot_chunk_range *chunks,
                               uint32_t num_chunks,
                               uint8_t *is_entry,
                               uint8_t *no_sb,
                               uint8_t *has_label,
                               uint16_t *pkt_cid,
                               struct aot_leaf_info *leaves,
                               struct aot_sb_plan *leaf_sbs,
                               uint32_t *num_leaves_out,
                               uint64_t pkt_hw_mask[AOT_HW_MASK_WORDS])
{
    uint32_t i, c, n;
    uint32_t *call_refs = (uint32_t *)calloc(d->pkt_count > 0u ? d->pkt_count : 1u, sizeof(uint32_t));
    uint32_t num_leaves = 0u;

    memset(is_entry, 0, d->pkt_count);
    memset(no_sb, 0, d->pkt_count);
    memset(has_label, 0, d->pkt_count);
    for (i = 0u; i < d->pkt_count; ++i) pkt_cid[i] = 0xffffu;
    memset(pkt_hw_mask, 0, AOT_HW_MASK_WORDS * sizeof(uint64_t));

    /* Seed every BFS-discovered target (branch/CALLP/ADDKPC/MVK+MVKH->B3/ISTP/SPLOOP post_body) */
    for (i = 0u; i < d->pkt_count; ++i) {
        uint32_t hw = (d->pkts[i].pc - cpu->bus.l2_base) >> 1;
        if (hw < C674X_L2_HW_COUNT && d->is_target[hw] != 0u) {
            is_entry[i] = 1u;
        }
    }

    aot_mark_pc_entry(d, is_entry, entry_pc);
    for (i = 0u; i < d->istp_count; ++i) {
        for (n = 0u; n < 16u; ++n) {
            aot_mark_pc_entry(d, is_entry, d->istp_bases[i] + n * 32u);
        }
    }
    for (c = 0u; c < num_chunks; ++c) {
        if (chunks[c].start < d->pkt_count) is_entry[chunks[c].start] = 1u;
    }
    for (i = 0u; i < d->sploop_count; ++i) {
        aot_mark_pc_entry(d, is_entry, d->sploops[i].post_body_pc);
    }

    for (i = 0u; i < d->pkt_count; ++i) {
        const struct aot_pkt_rec *p = &d->pkts[i];
        uint8_t k;
        int has_br = 0;
        int has_cold_br = 0;

        if (i == 0u || d->pkts[i - 1u].next_pc != p->pc) {
            is_entry[i] = 1u;
        }
        if (p->has_ctrl != 0u) {
            is_entry[i] = 1u;
            aot_mark_pc_entry(d, is_entry, p->next_pc);
        }
        for (k = 0u; k < p->op_count; ++k) {
            const struct c674x_op *op = &p->ops[k];
            if (op->op == C674X_OP_B_IMM) {
                int tidx = find_pkt_in_range(d->pkts, 0u, d->pkt_count, op->imm);
                if (tidx >= 0) {
                    is_entry[tidx] = 1u;
                    if (call_refs != NULL) call_refs[tidx]++;
                }
                has_br = 1;
            } else if (op->op == C674X_OP_CALLP) {
                int tidx = find_pkt_in_range(d->pkts, 0u, d->pkt_count, op->imm);
                if (tidx >= 0) {
                    is_entry[tidx] = 1u;
                    if (call_refs != NULL) call_refs[tidx]++;
                }
                aot_mark_pc_entry(d, is_entry, op->addr);
                aot_mark_pc_entry(d, is_entry, p->next_pc);
                has_br = 1;
            } else if (op->op == C674X_OP_B_REG) {
                has_br = 1;
            } else if (op->op == C674X_OP_MVK) {
                if (op->imm >= cpu->bus.l2_base &&
                    op->imm < cpu->bus.l2_base + cpu->bus.l2_size &&
                    (op->imm & 1u) == 0u) {
                    aot_mark_pc_entry(d, is_entry, op->imm);
                }
            } else if (op->op == C674X_OP_COLD32) {
                const struct c674x_insn *ci = &d->cold[op->imm];
                uint32_t w = ci->raw;
                if ((w & 0x00001ffcu) == 0x00001020u || (w & 0x00001ffcu) == 0x00000020u) {
                    uint32_t raw10 = (w >> 13) & 0x3ffu;
                    int32_t disp = (int32_t)(raw10 << 22) >> 22;
                    uint32_t tgt = (ci->addr & ~31u) + ((uint32_t)disp << 2);
                    aot_mark_pc_entry(d, is_entry, tgt);
                    has_br = 1;
                    has_cold_br = 1;
                } else if ((ci->flags & C674X_IF_BNOP) != 0u ||
                           (w & 0x00000ffcu) == 0x00000360u ||
                           (w & 0x00000ffcu) == 0x000000e0u ||
                           (w & 0x0000007cu) == 0x00000010u) {
                    has_br = 1;
                    has_cold_br = 1;
                }
            } else if (op->op == C674X_OP_COLD16) {
                const struct c674x_insn *ci = &d->cold[op->imm];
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
                        aot_mark_pc_entry(d, is_entry, pce1 + ((uint32_t)disp << 2));
                        aot_mark_pc_entry(d, is_entry, ci->packet_next);
                    } else if ((hw16 & 0xc000u) == 0xc000u) {
                        uint32_t disp = (hw16 >> 6) & 0xffu;
                        aot_mark_pc_entry(d, is_entry, pce1 + (disp << 1));
                    } else {
                        int32_t disp = (int32_t)(((uint32_t)(hw16 >> 6) & 0x7fu) << 25) >> 25;
                        aot_mark_pc_entry(d, is_entry, pce1 + ((uint32_t)disp << 1));
                    }
                    has_br = 1;
                    has_cold_br = 1;
                } else if ((hw16 & 0x187eu) == 0x006eu) {
                    has_br = 1;
                    has_cold_br = 1;
                }
            }
        }
        if (has_br) {
            uint32_t acc = p->span;
            uint32_t j = i + 1u;
            while (acc < 6u && j < d->pkt_count && d->pkts[j].pc == d->pkts[j - 1u].next_pc) {
                if (has_cold_br) no_sb[j] = 1u;
                acc += d->pkts[j].span;
                j++;
            }
            if (j < d->pkt_count) is_entry[j] = 1u;
        }
    }

    /* Second pass: mark delay slots of any branch that cannot form a superblock as no_sb */
    for (c = 0u; c < num_chunks; ++c) {
        uint32_t j = chunks[c].start;
        while (j < chunks[c].end) {
            struct aot_sb_plan sb;
            if (plan_superblock(d->pkts, is_entry, no_sb, chunks[c].start, chunks[c].end, j, &sb)) {
                j += sb.count;
            } else {
                const struct aot_pkt_rec *p = &d->pkts[j];
                uint8_t k;
                int has_br = 0;
                for (k = 0u; k < p->op_count; ++k) {
                    uint8_t o = p->ops[k].op;
                    if (o == C674X_OP_B_IMM || o == C674X_OP_B_REG || o == C674X_OP_CALLP) has_br = 1;
                }
                if (has_br && p->span < 6u) {
                    uint32_t acc = p->span;
                    uint32_t m = j + 1u;
                    while (acc < 6u && m < d->pkt_count && d->pkts[m].pc == d->pkts[m - 1u].next_pc) {
                        no_sb[m] = 1u;
                        acc += d->pkts[m].span;
                        m++;
                    }
                }
                j++;
            }
        }
    }

    /* Final label & chunk-ID pass + hot leaf stub discovery */
    for (c = 0u; c < num_chunks; ++c) {
        uint32_t j = chunks[c].start;
        while (j < chunks[c].end) {
            struct aot_sb_plan sb;
            uint32_t hw = (d->pkts[j].pc - cpu->bus.l2_base) >> 1;
            has_label[j] = 1u;
            pkt_cid[j] = (uint16_t)c;
            if (hw < C674X_L2_HW_COUNT) {
                pkt_hw_mask[hw >> 6] |= (1ULL << (hw & 63u));
            }
            if (plan_superblock(d->pkts, is_entry, no_sb, chunks[c].start, chunks[c].end, j, &sb)) {
                /* Check if this superblock is a hot leaf stub (e.g. __c6xabi_push_rts / __c6xabi_pop_rts) */
                if (num_leaves < AOT_MAX_LEAVES && call_refs != NULL && call_refs[j] >= 4u &&
                    sb.br_pkt >= 0 && sb.count <= 10u && sb.total_span <= 16u) {
                    const struct c674x_op *bop = &d->pkts[sb.start + (uint32_t)sb.br_pkt].ops[sb.br_op];
                    if (bop->op == C674X_OP_B_REG && bop->pred_reg == 0xffu) {
                        int no_escape = 1;
                        int preserves_breg = 1;
                        uint32_t kk;
                        for (kk = 0u; kk < sb.count && no_escape; ++kk) {
                            const struct aot_pkt_rec *pp = &d->pkts[sb.start + kk];
                            uint8_t oo;
                            for (oo = 0u; oo < pp->op_count; ++oo) {
                                const struct c674x_op *op = &pp->ops[oo];
                                if (op->op >= C674X_OP_MV && op->op <= C674X_OP_LMBD_R) {
                                    if (sb.pkt_t[kk] + 1u > sb.total_span) no_escape = 0;
                                    if (op->dst == bop->src2) preserves_breg = 0;
                                } else if (op->op >= C674X_OP_LDW_IMM && op->op <= C674X_OP_STDW_IMM) {
                                    if ((op->aux & 3u) != 0u) {
                                        if (sb.pkt_t[kk] + 1u > sb.total_span) no_escape = 0;
                                        if (op->src2 == bop->src2) preserves_breg = 0;
                                    }
                                    if (op->op < C674X_OP_STW_IMM) {
                                        if (sb.pkt_t[kk] + 5u > sb.total_span) no_escape = 0;
                                        if (op->dst == bop->src2 || (op->op == C674X_OP_LDDW_IMM && (uint8_t)(op->dst + 1u) == bop->src2)) {
                                            preserves_breg = 0;
                                        }
                                    }
                                } else if (op->op >= C674X_OP_MPY32 && op->op <= C674X_OP_MPYLH) {
                                    uint8_t lat = (op->op == C674X_OP_MPY32) ? 4u : 2u;
                                    if (sb.pkt_t[kk] + lat > sb.total_span) no_escape = 0;
                                    if (op->dst == bop->src2) preserves_breg = 0;
                                } else if (op->op == C674X_OP_CALLP) {
                                    no_escape = 0;
                                }
                            }
                        }
                        if (no_escape) {
                            leaves[num_leaves].pkt_idx = j;
                            leaves[num_leaves].pc = d->pkts[j].pc;
                            leaves[num_leaves].count = sb.count;
                            leaves[num_leaves].total_span = sb.total_span;
                            leaves[num_leaves].br_reg = bop->src2;
                            leaves[num_leaves].preserves_breg = (uint8_t)preserves_breg;
                            leaf_sbs[num_leaves] = sb;
                            num_leaves++;
                        }
                    }
                }
                j += sb.count;
            } else {
                j++;
            }
        }
    }

    free(call_refs);
    *num_leaves_out = num_leaves;
}

static int emit_driver_c(const char *path,
                         const struct aot_discover *d,
                         const struct aot_chunk_range *chunks,
                         uint32_t num_chunks,
                         const uint8_t *is_entry,
                         const uint8_t *no_sb,
                         const uint8_t *has_label,
                         const uint16_t *pkt_cid,
                         const struct aot_leaf_info *leaves,
                         const struct aot_sb_plan *leaf_sbs,
                         uint32_t num_leaves,
                         const uint64_t pkt_hw_mask[AOT_HW_MASK_WORDS],
                         const struct c674x_cpu *cpu,
                         int single_file)
{
    FILE *fp = fopen(path, "wb");
    uint32_t i, c, label_count = 0u;
    unsigned insn_u32s = (unsigned)((sizeof(struct c674x_insn) + 3u) / 4u);

    if (fp == NULL) return 0;

    for (i = 0u; i < d->pkt_count; ++i) {
        if (has_label[i] != 0u) label_count++;
    }

    fprintf(fp, "#include \"aot_common.h\"\n\n");

    fprintf(fp, "const uint32_t aot_cold_words[%u][AOT_INSN_U32S] = {\n",
            (d->cold_count > 0u) ? d->cold_count : 1u);
    if (d->cold_count == 0u) {
        fprintf(fp, "    { 0u }\n");
    } else {
        for (i = 0u; i < d->cold_count; ++i) {
            uint32_t words[16];
            unsigned w;
            memset(words, 0, sizeof(words));
            memcpy(words, &d->cold[i], sizeof(struct c674x_insn));
            fprintf(fp, "    {");
            for (w = 0u; w < insn_u32s; ++w) {
                fprintf(fp, "%s0x%08xu", (w > 0u) ? "," : "", words[w]);
            }
            fprintf(fp, "}%s\n", (i + 1u < d->cold_count) ? "," : "");
        }
    }
    fprintf(fp, "};\n\n");

    fprintf(fp, "static const uint64_t aot_code_hw_mask[AOT_HW_MASK_WORDS] = {\n");
    for (i = 0u; i < AOT_HW_MASK_WORDS; ++i) {
        fprintf(fp, "0x%" PRIx64 "ULL%s", d->code_hw_mask[i], (i + 1u < AOT_HW_MASK_WORDS) ? "," : "");
        if ((i & 7u) == 7u) fprintf(fp, "\n");
    }
    fprintf(fp, "};\n\n");

    fprintf(fp, "static const uint64_t aot_pkt_hw_mask[AOT_HW_MASK_WORDS] = {\n");
    for (i = 0u; i < AOT_HW_MASK_WORDS; ++i) {
        fprintf(fp, "0x%" PRIx64 "ULL%s", pkt_hw_mask[i], (i + 1u < AOT_HW_MASK_WORDS) ? "," : "");
        if ((i & 7u) == 7u) fprintf(fp, "\n");
    }
    fprintf(fp, "};\n\n");

    emit_outlined_helpers(fp);

    for (i = 0u; i < num_leaves; ++i) {
        emit_leaf_fn(fp, d->pkts, &leaves[i], &leaf_sbs[i]);
    }

    if (single_file) {
        for (c = 0u; c < num_chunks; ++c) {
            emit_chunk_fn(fp, c, d->pkts, d->pkt_count, is_entry, no_sb, has_label, pkt_cid,
                          leaves, num_leaves, chunks[c].start, chunks[c].end);
        }
        for (i = 0u; i < d->sploop_count; ++i) {
            emit_sploop_fn(fp, i, &d->sploops[i], d->sploop_cold_base[i], 1);
        }
    } else {
        for (c = 0u; c < num_chunks; ++c) {
            fprintf(fp, "extern int aot_chunk_%u(void *cpu, const struct c674x_aot_rt *rt, struct aot_exec_ctx *ctx);\n", c);
        }
        for (i = 0u; i < d->sploop_count; ++i) {
            fprintf(fp, "extern int aot_sploop_%u(void *cpu, const struct c674x_aot_rt *rt);\n", i);
        }
        fprintf(fp, "\n");
    }

    fprintf(fp, "typedef int (*aot_chunk_fn_t)(void *cpu, const struct c674x_aot_rt *rt, struct aot_exec_ctx *ctx);\n");
    fprintf(fp, "static const aot_chunk_fn_t aot_chunk_fns[%u] = {\n", (num_chunks > 0u) ? num_chunks : 1u);
    if (num_chunks == 0u) {
        fprintf(fp, "    NULL\n");
    } else {
        for (c = 0u; c < num_chunks; ++c) {
            fprintf(fp, "    aot_chunk_%u%s\n", c, (c + 1u < num_chunks) ? "," : "");
        }
    }
    fprintf(fp, "};\n\n");

    fprintf(fp, "static const uint32_t aot_chunk_min[%u] = {\n", (num_chunks > 0u) ? num_chunks : 1u);
    if (num_chunks == 0u) fprintf(fp, "    0u\n");
    else {
        for (c = 0u; c < num_chunks; ++c) {
            fprintf(fp, "    0x%08xu%s\n", chunks[c].min_pc, (c + 1u < num_chunks) ? "," : "");
        }
    }
    fprintf(fp, "};\n\n");

    fprintf(fp, "static const uint32_t aot_chunk_max[%u] = {\n", (num_chunks > 0u) ? num_chunks : 1u);
    if (num_chunks == 0u) fprintf(fp, "    0u\n");
    else {
        for (c = 0u; c < num_chunks; ++c) {
            fprintf(fp, "    0x%08xu%s\n", chunks[c].max_pc, (c + 1u < num_chunks) ? "," : "");
        }
    }
    fprintf(fp, "};\n\n");

    fprintf(fp, "static uint16_t aot_pc_chunk[AOT_L2_HW_COUNT];\n");
    fprintf(fp, "static int aot_tables_inited = 0;\n");
    fprintf(fp, "static const struct { uint32_t hw; uint16_t cid; } aot_pc_entries[%u] = {\n",
            (label_count > 0u) ? label_count : 1u);
    if (label_count == 0u) {
        fprintf(fp, "    { 0u, 0xffffu }\n");
    } else {
        uint32_t p_idx = 0u;
        for (c = 0u; c < num_chunks; ++c) {
            uint32_t j;
            for (j = chunks[c].start; j < chunks[c].end; ++j) {
                uint32_t hw;
                if (has_label[j] == 0u) continue;
                hw = (d->pkts[j].pc - cpu->bus.l2_base) >> 1;
                fprintf(fp, "    {%uu,%uu}%s", hw, c, (p_idx + 1u < label_count) ? "," : "");
                if ((p_idx & 7u) == 7u) fprintf(fp, "\n");
                p_idx++;
            }
        }
        fprintf(fp, "\n");
    }
    fprintf(fp, "};\n\n");

    fprintf(fp,
            "static void aot_init_tables(void)\n"
            "{\n"
            "    uint32_t i;\n"
            "    if (aot_tables_inited) return;\n"
            "    for (i = 0u; i < AOT_L2_HW_COUNT; ++i) aot_pc_chunk[i] = 0xffffu;\n"
            "    for (i = 0u; i < %uu; ++i) aot_pc_chunk[aot_pc_entries[i].hw] = aot_pc_entries[i].cid;\n"
            "    aot_tables_inited = 1;\n"
            "}\n\n",
            label_count);

    fprintf(fp,
            "#if defined(_WIN32)\n#define AOT_EXPORT __declspec(dllexport)\n#else\n#define AOT_EXPORT __attribute__((visibility(\"default\")))\n#endif\n\n"
            "AOT_EXPORT void aot_get_info(struct c674x_aot_module_info *out)\n"
            "{\n"
            "    aot_init_tables();\n"
            "    out->abi_magic = AOT_ABI_MAGIC;\n"
            "    out->packets_compiled = %uu;\n"
            "    out->sploops_compiled = %uu;\n"
            "    out->chunks_compiled = %uu;\n"
            "    out->cold_insns = %uu;\n"
            "    out->code_hw_mask = aot_code_hw_mask;\n"
            "    out->pkt_hw_mask = aot_pkt_hw_mask;\n",
            d->pkt_count, d->sploop_count, num_chunks, d->cold_count);
    for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
        fprintf(fp, "    out->code_page_mask[%u] = 0x%016" PRIx64 "ULL;\n", i, d->code_page_mask[i]);
    }
    fprintf(fp, "}\n\n");

    fprintf(fp,
            "AOT_EXPORT int aot_run_cycles(void *cpu, const struct c674x_aot_rt *rt)\n"
            "{\n"
            "    struct aot_exec_ctx ctx;\n"
            "    int has_trap;\n"
            "    if (AOT_UNLIKELY(aot_state_slow(cpu))) return -1;\n"
            "    ctx.cyc = CPU_F(cpu, uint64_t, OFF_CYCLE);\n"
            "    ctx.active = CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES);\n"
            "    ctx.pkts = CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED);\n"
            "    ctx.limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
            "    ctx.pc = CPU_F(cpu, uint32_t, OFF_PC);\n"
            "    ctx.wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
            "    ctx.brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
            "    ctx.next_br = aot_calc_next_br(cpu, ctx.brc);\n"
            "    ctx.irq_ready = aot_refresh_irq(cpu);\n"
            "    aot_init_watch(cpu, &ctx.wlo, &ctx.wlen);\n"
            "    if (CPU_F(cpu, uint8_t, OFF_GUARD_PC_COUNT) != 0u) {\n"
            "        ctx.gmin = CPU_F(cpu, uint32_t, OFF_GUARD_PC_MIN);\n"
            "        ctx.gmax = CPU_F(cpu, uint32_t, OFF_GUARD_PC_MAX);\n"
            "    } else {\n"
            "        ctx.gmin = 0xffffffffu;\n"
            "        ctx.gmax = 0u;\n"
            "    }\n"
            "    has_trap = (CPU_F(cpu, uint8_t, OFF_STOP_ON_BP) != 0u) ||\n"
            "               (CPU_F(cpu, uint8_t, OFF_WATCH_PC_HIT) == 0u && CPU_F(cpu, uint32_t, OFF_WATCH_PC) != 0u);\n"
            "    ctx.has_trap = (uint8_t)has_trap;\n"
            "    while (ctx.cyc < ctx.limit) {\n"
            "        if (AOT_UNLIKELY(CPU_F(cpu, uint8_t, OFF_STATUS) != STATUS_OK)) {\n"
            "            goto L_SYNC_RET;\n"
            "        }\n"
            "        if (AOT_UNLIKELY(aot_state_slow(cpu))) { goto L_SYNC_FB; }\n"
            "        if (AOT_UNLIKELY(CPU_F(cpu, uint8_t, OFF_LOOP_ACTIVE) != 0u)) {\n"
            "            CPU_F(cpu, uint64_t, OFF_CYCLE) = ctx.cyc;\n"
            "            CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = ctx.active;\n"
            "            CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = ctx.pkts;\n"
            "            CPU_F(cpu, uint32_t, OFF_PC) = ctx.pc;\n"
            "            if (CPU_F(cpu, uint8_t, OFF_LOOP_STEADY_RDY) != 0u &&\n"
            "                CPU_F(cpu, int32_t, OFF_LOOP_FINAL_ITER) == 0x7fffffff &&\n"
            "                CPU_F(cpu, uint8_t, OFF_LOOP_INIT_ZERO) == 0u &&\n"
            "                CPU_F(cpu, uint8_t, OFF_LOOP_POST_START) == 0u &&\n"
            "                ctx.brc == 0u) {\n"
            "                const uint8_t *tpl = (const uint8_t *)CPU_F(cpu, const void *, OFF_LOOP_TPL);\n"
            "                uint32_t bpc = *(const uint32_t *)(tpl + OFF_TPL_BODY_PC);\n"
            "                uint8_t ii = CPU_F(cpu, uint8_t, OFF_LOOP_II);\n"
            "                int rc = -1;\n");

    if (d->sploop_count > 0u) {
        fprintf(fp, "                switch (bpc) {\n");
        for (i = 0u; i < d->sploop_count; ++i) {
            fprintf(fp,
                    "                case 0x%08xu: if (ii == %uu) rc = aot_sploop_%u(cpu, rt); break;\n",
                    d->sploops[i].body_start_pc, (unsigned)d->sploops[i].ii, i);
        }
        fprintf(fp, "                default: break;\n                }\n");
    } else {
        fprintf(fp, "                (void)bpc; (void)ii;\n");
    }

    fprintf(fp,
            "                if (rc == -1) return -1;\n"
            "                if (AOT_UNLIKELY(rc != 0)) return rc;\n"
            "                ctx.cyc = CPU_F(cpu, uint64_t, OFF_CYCLE);\n"
            "                ctx.active = CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES);\n"
            "                ctx.limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
            "                ctx.pc = CPU_F(cpu, uint32_t, OFF_PC);\n"
            "                ctx.wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
            "                ctx.brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
            "                ctx.next_br = aot_calc_next_br(cpu, ctx.brc);\n"
            "                ctx.irq_ready = aot_refresh_irq(cpu);\n"
            "                continue;\n"
            "            }\n"
            "            return -1;\n"
            "        }\n"
            "        if (AOT_UNLIKELY(CPU_F(cpu, uint32_t, OFF_NOP_REMAINING) != 0u)) {\n"
            "            uint32_t bt = 0xffffffffu;\n"
            "            int nr = aot_advance_nop_slow_fn(cpu, rt, &ctx, CPU_F(cpu, uint32_t, OFF_NOP_REMAINING), &bt);\n"
            "            if (nr == 1) goto L_SYNC_RET;\n"
            "            if (nr == 2) goto L_SYNC_FB;\n"
            "            if (bt != 0xffffffffu) { ctx.pc = bt; goto L_AFTER_START; }\n"
            "            if (ctx.cyc >= ctx.limit) goto L_SYNC_RET;\n"
            "        }\n"
            "        if (AOT_UNLIKELY((ctx.wbm & (uint16_t)(1u << (ctx.cyc & 15u))) != 0u)) {\n"
            "            uint32_t _wr = aot_wb_commit_fn(cpu, rt, ctx.cyc);\n"
            "            ctx.wbm = (uint16_t)_wr;\n"
            "            if (AOT_UNLIKELY(_wr > 0xffffu)) {\n"
            "                ctx.irq_ready = (uint8_t)((_wr >> 17) & 1u);\n"
            "                if ((_wr & 0x10000u) != 0u) goto L_SYNC_FB;\n"
            "            }\n"
            "        }\n"
            "        if (AOT_UNLIKELY(ctx.cyc >= ctx.next_br)) {\n"
            "            uint32_t bt = aot_check_br_fn(cpu, ctx.cyc);\n"
            "            ctx.brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
            "            ctx.next_br = aot_calc_next_br(cpu, ctx.brc);\n"
            "            if (bt != 0xffffffffu) ctx.pc = bt;\n"
            "        }\n"
            "    L_AFTER_START:\n"
            "        if (AOT_UNLIKELY(ctx.irq_ready && ctx.brc == 0u)) {\n"
            "            uint32_t *ctrl = CPU_P(cpu, uint32_t, OFF_CTRL);\n"
            "            uint32_t pending = ctrl[CTRL_IFR] & ctrl[CTRL_IER] & 0xfff0u;\n"
            "            if (pending != 0u) {\n"
            "                CPU_F(cpu, uint64_t, OFF_CYCLE) = ctx.cyc;\n"
            "                CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = ctx.active;\n"
            "                CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = ctx.pkts;\n"
            "                CPU_F(cpu, uint32_t, OFF_PC) = ctx.pc;\n"
            "                rt->accept_irq(cpu, aot_ctz32(pending));\n"
            "                ctx.cyc = CPU_F(cpu, uint64_t, OFF_CYCLE);\n"
            "                ctx.active = CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES);\n"
            "                ctx.limit = CPU_F(cpu, uint64_t, OFF_RUN_LIMIT);\n"
            "                ctx.pc = CPU_F(cpu, uint32_t, OFF_PC);\n"
            "                ctx.wbm = CPU_F(cpu, uint16_t, OFF_WB_MASK_BITS);\n"
            "                ctx.brc = CPU_F(cpu, uint8_t, OFF_BR_COUNT);\n"
            "                ctx.next_br = aot_calc_next_br(cpu, ctx.brc);\n"
            "                ctx.irq_ready = aot_refresh_irq(cpu);\n"
            "                continue;\n"
            "            }\n"
            "            ctx.irq_ready = 0u;\n"
            "        }\n");
    fprintf(fp,
            "        /* Tight cross-chunk dispatch loop (zero CPU state spills & packed target_cid!) */\n"
            "        {\n"
            "            uint16_t cid = 0xffffu;\n"
            "            for (;;) {\n"
            "                int rc;\n"
            "                if (AOT_UNLIKELY(cid == 0xffffu)) {\n"
            "                    uint32_t off = ctx.pc - AOT_L2_BASE;\n"
            "                    if (AOT_UNLIKELY(off >= AOT_L2_SIZE || (off & 1u) != 0u)) goto L_SYNC_FB;\n"
            "                    cid = aot_pc_chunk[off >> 1];\n"
            "                    if (AOT_UNLIKELY(cid == 0xffffu)) goto L_SYNC_FB;\n"
            "                }\n"
            "                if (AOT_UNLIKELY(ctx.gmax >= aot_chunk_min[cid] && ctx.gmin <= aot_chunk_max[cid])) {\n"
            "                    goto L_SYNC_FB;\n"
            "                }\n"
            "                if (AOT_UNLIKELY(has_trap)) {\n"
            "                    if ((CPU_F(cpu, uint8_t, OFF_WATCH_PC_HIT) == 0u &&\n"
            "                         CPU_F(cpu, uint32_t, OFF_WATCH_PC) >= aot_chunk_min[cid] &&\n"
            "                         CPU_F(cpu, uint32_t, OFF_WATCH_PC) <= aot_chunk_max[cid]) ||\n"
            "                        (CPU_F(cpu, uint8_t, OFF_STOP_ON_BP) != 0u &&\n"
            "                         CPU_F(cpu, uint32_t, OFF_BP_PC) >= aot_chunk_min[cid] &&\n"
            "                         CPU_F(cpu, uint32_t, OFF_BP_PC) <= aot_chunk_max[cid])) {\n"
            "                        goto L_SYNC_FB;\n"
            "                    }\n"
            "                }\n"
            "                rc = aot_chunk_fns[cid](cpu, rt, &ctx);\n"
            "                if (AOT_LIKELY((rc & 3) == AOT_RET_DISPATCH)) {\n"
            "                    int hint = rc >> 2;\n"
            "                    cid = (hint > 0) ? (uint16_t)(hint - 1) : 0xffffu;\n"
            "                    continue;\n"
            "                }\n"
            "                if (AOT_UNLIKELY(rc == AOT_RET_FALLBACK)) goto L_SYNC_FB;\n"
            "                if (AOT_UNLIKELY(rc == AOT_RET_STATUS)) return (int)CPU_F(cpu, uint8_t, OFF_STATUS);\n"
            "                break;\n"
            "            }\n"
            "        }\n"
            "    }\n"
            "L_SYNC_RET:\n"
            "    CPU_F(cpu, uint64_t, OFF_CYCLE) = ctx.cyc;\n"
            "    CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = ctx.active;\n"
            "    CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = ctx.pkts;\n"
            "    CPU_F(cpu, uint32_t, OFF_PC) = ctx.pc;\n"
            "    return (int)CPU_F(cpu, uint8_t, OFF_STATUS);\n"
            "L_SYNC_FB:\n"
            "    CPU_F(cpu, uint64_t, OFF_CYCLE) = ctx.cyc;\n"
            "    CPU_F(cpu, uint64_t, OFF_ACTIVE_CYCLES) = ctx.active;\n"
            "    CPU_F(cpu, uint64_t, OFF_PACKETS_EXECUTED) = ctx.pkts;\n"
            "    CPU_F(cpu, uint32_t, OFF_PC) = ctx.pc;\n"
            "    return -1;\n"
            "}\n");

    return fclose(fp) == 0;
}

static int emit_shard_c(const char *path,
                        const struct aot_discover *d,
                        const struct aot_chunk_range *chunks,
                        const uint8_t *is_entry,
                        const uint8_t *no_sb,
                        const uint8_t *has_label,
                        const uint16_t *pkt_cid,
                        const struct aot_leaf_info *leaves,
                        uint32_t num_leaves,
                        uint32_t chunk_start,
                        uint32_t chunk_end)
{
    FILE *fp = fopen(path, "wb");
    uint32_t c;
    if (fp == NULL) return 0;
    fprintf(fp, "#include \"aot_common.h\"\n\n");
    for (c = chunk_start; c < chunk_end; ++c) {
        emit_chunk_fn(fp, c, d->pkts, d->pkt_count, is_entry, no_sb, has_label, pkt_cid,
                      leaves, num_leaves, chunks[c].start, chunks[c].end);
    }
    return fclose(fp) == 0;
}

static int emit_sploop_shard_c(const char *path,
                               const struct aot_discover *d,
                               uint32_t sl_start,
                               uint32_t sl_end)
{
    FILE *fp = fopen(path, "wb");
    uint32_t i;
    if (fp == NULL) return 0;
    fprintf(fp, "#include \"aot_common.h\"\n\n");
    for (i = sl_start; i < sl_end; ++i) {
        emit_sploop_fn(fp, i, &d->sploops[i], d->sploop_cold_base[i], 0);
    }
    return fclose(fp) == 0;
}

static void aot_rmdir_one(const char *path)
{
#if defined(_WIN32)
    (void)_rmdir(path);
#else
    (void)rmdir(path);
#endif
}

static int aot_compile_module(const struct aot_compiler_spec *cc,
                              const char *dir,
                              const char *lib_path,
                              const struct c674x_cpu *cpu,
                              uint32_t entry_pc,
                              const struct aot_discover *d,
                              int verbose)
{
    static unsigned long build_seq = 0ul;
    uint32_t num_chunks = (d->pkt_count + AOT_CHUNK_MAX_PKTS - 1u) / AOT_CHUNK_MAX_PKTS;
    struct aot_chunk_range *chunks = NULL;
    uint8_t *is_entry = NULL;
    uint8_t *no_sb = NULL;
    uint8_t *has_label = NULL;
    uint16_t *pkt_cid = NULL;
    struct aot_leaf_info leaves[AOT_MAX_LEAVES];
    struct aot_sb_plan leaf_sbs[AOT_MAX_LEAVES];
    uint32_t num_leaves = 0u;
    uint64_t pkt_hw_mask[AOT_HW_MASK_WORDS];
    char build_dir[512];
    char hdr_path[560];
    char drv_c[560];
    char tmp_lib[560];
    uint32_t c;
    int single_file = (d->pkt_count < 256u || num_chunks <= 1u);
    int ok = 0;

    build_seq++;
#if defined(_WIN32)
    snprintf(build_dir, sizeof(build_dir), "%s%ctmp-%d-%lu", dir, AOT_PATH_SEP, (int)_getpid(), build_seq);
#else
    snprintf(build_dir, sizeof(build_dir), "%s%ctmp-%ld-%lu", dir, AOT_PATH_SEP, (long)getpid(), build_seq);
#endif
    if (!aot_mkdir_one(build_dir)) {
        return 0;
    }

    if (num_chunks > 0u) {
        chunks = (struct aot_chunk_range *)malloc((size_t)num_chunks * sizeof(*chunks));
        is_entry = (uint8_t *)malloc((size_t)d->pkt_count);
        no_sb = (uint8_t *)malloc((size_t)d->pkt_count);
        has_label = (uint8_t *)malloc((size_t)d->pkt_count);
        pkt_cid = (uint16_t *)malloc((size_t)d->pkt_count * sizeof(*pkt_cid));
        if (chunks == NULL || is_entry == NULL || no_sb == NULL || has_label == NULL || pkt_cid == NULL) {
            free(chunks); free(is_entry); free(no_sb); free(has_label); free(pkt_cid);
            aot_rmdir_one(build_dir);
            return 0;
        }
        for (c = 0u; c < num_chunks; ++c) {
            chunks[c].start = c * AOT_CHUNK_MAX_PKTS;
            chunks[c].end = chunks[c].start + AOT_CHUNK_MAX_PKTS;
            if (chunks[c].end > d->pkt_count) chunks[c].end = d->pkt_count;
            chunks[c].min_pc = d->pkts[chunks[c].start].pc;
            chunks[c].max_pc = d->pkts[chunks[c].end - 1u].pc;
        }
        aot_compute_labels(d, cpu, entry_pc, chunks, num_chunks, is_entry, no_sb, has_label,
                           pkt_cid, leaves, leaf_sbs, &num_leaves, pkt_hw_mask);
    } else {
        memset(pkt_hw_mask, 0, sizeof(pkt_hw_mask));
    }

    snprintf(hdr_path, sizeof(hdr_path), "%s%caot_common.h", build_dir, AOT_PATH_SEP);
    snprintf(drv_c, sizeof(drv_c), "%s%cdriver.c", build_dir, AOT_PATH_SEP);
    snprintf(tmp_lib, sizeof(tmp_lib), "%s%caot.tmp%s", build_dir, AOT_PATH_SEP, AOT_LIB_EXT);

    if (!emit_common_header(hdr_path, cpu, d->max_code_off, d->code_page_mask, leaves, num_leaves) ||
        !emit_driver_c(drv_c, d, chunks, num_chunks, is_entry, no_sb, has_label, pkt_cid,
                       leaves, leaf_sbs, num_leaves, pkt_hw_mask, cpu, single_file)) {
        (void)remove(hdr_path);
        (void)remove(drv_c);
        aot_rmdir_one(build_dir);
        free(chunks); free(is_entry); free(no_sb); free(has_label); free(pkt_cid);
        return 0;
    }

    if (single_file) {
        char *argv[24];
        int ac = 0;
        argv[ac++] = (char *)cc->cmd;
        if (cc->subcmd[0] != '\0') argv[ac++] = (char *)cc->subcmd;
        argv[ac++] = (char *)"-std=c99";
        argv[ac++] = (char *)"-O2";
        argv[ac++] = (char *)"-fno-fast-math";
        argv[ac++] = (char *)"-ffp-contract=off";
#if !defined(_WIN32)
        argv[ac++] = (char *)"-fPIC";
#endif
        argv[ac++] = (char *)"-shared";
        argv[ac++] = (char *)"-I";
        argv[ac++] = build_dir;
        argv[ac++] = drv_c;
        argv[ac++] = (char *)"-o";
        argv[ac++] = tmp_lib;
        argv[ac] = NULL;
        ok = aot_run_proc(argv, verbose);
    } else {
        uint32_t nshards = AOT_MAX_SHARDS;
        uint32_t nsl_shards = (d->sploop_count > 0u) ? AOT_MAX_SPLOOP_SHARDS : 0u;
        uint32_t total_units;
        char shard_c[AOT_MAX_SHARDS + AOT_MAX_SPLOOP_SHARDS + 1u][560];
        char shard_o[AOT_MAX_SHARDS + AOT_MAX_SPLOOP_SHARDS + 1u][560];
        int shard_o2[AOT_MAX_SHARDS + AOT_MAX_SPLOOP_SHARDS + 1u];
        uint32_t s, idx = 0u;
        if (nshards > num_chunks) nshards = num_chunks;
        if (nsl_shards > d->sploop_count) nsl_shards = d->sploop_count;

        snprintf(shard_c[idx], sizeof(shard_c[idx]), "%s", drv_c);
        snprintf(shard_o[idx], sizeof(shard_o[idx]), "%s%cdriver.o", build_dir, AOT_PATH_SEP);
        shard_o2[idx] = 1;
        idx++;
        ok = 1;
        for (s = 0u; s < nshards; ++s) {
            uint32_t c0 = (s * num_chunks) / nshards;
            uint32_t c1 = ((s + 1u) * num_chunks) / nshards;
            snprintf(shard_c[idx], sizeof(shard_c[idx]), "%s%cshard%u.c", build_dir, AOT_PATH_SEP, s);
            snprintf(shard_o[idx], sizeof(shard_o[idx]), "%s%cshard%u.o", build_dir, AOT_PATH_SEP, s);
            shard_o2[idx] = 0;
            if (!emit_shard_c(shard_c[idx], d, chunks, is_entry, no_sb, has_label, pkt_cid,
                              leaves, num_leaves, c0, c1)) {
                ok = 0;
                break;
            }
            idx++;
        }
        if (ok) {
            for (s = 0u; s < nsl_shards; ++s) {
                uint32_t s0 = (s * d->sploop_count) / nsl_shards;
                uint32_t s1 = ((s + 1u) * d->sploop_count) / nsl_shards;
                snprintf(shard_c[idx], sizeof(shard_c[idx]), "%s%csploop%u.c", build_dir, AOT_PATH_SEP, s);
                snprintf(shard_o[idx], sizeof(shard_o[idx]), "%s%csploop%u.o", build_dir, AOT_PATH_SEP, s);
                shard_o2[idx] = 1;
                if (!emit_sploop_shard_c(shard_c[idx], d, s0, s1)) {
                    ok = 0;
                    break;
                }
                idx++;
            }
        }
        total_units = idx;

        if (ok) {
#if defined(_WIN32)
            for (s = 0u; s < total_units; ++s) {
                char *argv[20];
                int ac = 0;
                argv[ac++] = (char *)cc->cmd;
                if (cc->subcmd[0] != '\0') argv[ac++] = (char *)cc->subcmd;
                argv[ac++] = (char *)"-std=c99";
                argv[ac++] = (char *)(shard_o2[s] ? "-O2" : "-O1");
                argv[ac++] = (char *)"-fno-fast-math";
                argv[ac++] = (char *)"-ffp-contract=off";
                argv[ac++] = (char *)"-I";
                argv[ac++] = build_dir;
                argv[ac++] = (char *)"-c";
                argv[ac++] = shard_c[s];
                argv[ac++] = (char *)"-o";
                argv[ac++] = shard_o[s];
                argv[ac] = NULL;
                if (!aot_run_proc(argv, verbose)) { ok = 0; break; }
            }
#else
            {
                pid_t pids[AOT_MAX_SHARDS + AOT_MAX_SPLOOP_SHARDS + 1u];
                for (s = 0u; s < total_units; ++s) {
                    pid_t pid = fork();
                    if (pid < 0) {
                        pids[s] = -1;
                        ok = 0;
                    } else if (pid == 0) {
                        char *argv[20];
                        int ac = 0;
                        if (!verbose) {
                            FILE *devnull = fopen("/dev/null", "wb");
                            if (devnull != NULL) {
                                (void)dup2(fileno(devnull), STDERR_FILENO);
                                (void)dup2(fileno(devnull), STDOUT_FILENO);
                                fclose(devnull);
                            }
                        }
                        argv[ac++] = (char *)cc->cmd;
                        if (cc->subcmd[0] != '\0') argv[ac++] = (char *)cc->subcmd;
                        argv[ac++] = (char *)"-std=c99";
                        argv[ac++] = (char *)(shard_o2[s] ? "-O2" : "-O1");
                        argv[ac++] = (char *)"-fno-fast-math";
                        argv[ac++] = (char *)"-ffp-contract=off";
                        argv[ac++] = (char *)"-fPIC";
                        argv[ac++] = (char *)"-I";
                        argv[ac++] = build_dir;
                        argv[ac++] = (char *)"-c";
                        argv[ac++] = shard_c[s];
                        argv[ac++] = (char *)"-o";
                        argv[ac++] = shard_o[s];
                        argv[ac] = NULL;
                        execvp(argv[0], argv);
                        _exit(127);
                    } else {
                        pids[s] = pid;
                    }
                }
                for (s = 0u; s < total_units; ++s) {
                    int st = 0;
                    if (pids[s] > 0) {
                        while (waitpid(pids[s], &st, 0) < 0) {
                            if (errno != EINTR) break;
                        }
                        if (!(WIFEXITED(st) && WEXITSTATUS(st) == 0)) ok = 0;
                    }
                }
            }
#endif
        }
        if (ok) {
            char *argv[32];
            int ac = 0;
            argv[ac++] = (char *)cc->cmd;
            if (cc->subcmd[0] != '\0') argv[ac++] = (char *)cc->subcmd;
            argv[ac++] = (char *)"-shared";
            for (s = 0u; s < total_units; ++s) argv[ac++] = shard_o[s];
            argv[ac++] = (char *)"-o";
            argv[ac++] = tmp_lib;
            argv[ac] = NULL;
            ok = aot_run_proc(argv, verbose);
        }
        for (s = 0u; s < total_units; ++s) {
            (void)remove(shard_o[s]);
            if (s > 0u) (void)remove(shard_c[s]);
        }
    }

    free(chunks);
    free(is_entry);
    free(no_sb);
    free(has_label);
    free(pkt_cid);
    if (ok) {
        if (rename(tmp_lib, lib_path) != 0) {
            (void)remove(tmp_lib);
            if (!aot_file_exists(lib_path)) ok = 0;
        }
    } else {
        (void)remove(tmp_lib);
    }
    (void)remove(hdr_path);
    (void)remove(drv_c);
    aot_rmdir_one(build_dir);
    return ok;
}

/* ---- Dynamic Library Loading ---- */

static void *aot_dl_open(const char *path)
{
#if defined(_WIN32)
    return (void *)LoadLibraryA(path);
#else
    return dlopen(path, RTLD_NOW | RTLD_LOCAL);
#endif
}

static void *aot_dl_sym(void *handle, const char *name)
{
#if defined(_WIN32)
    FARPROC p = GetProcAddress((HMODULE)handle, name);
    void *res = NULL;
    memcpy(&res, &p, sizeof(res));
    return res;
#else
    return dlsym(handle, name);
#endif
}

static void aot_dl_close(void *handle)
{
    if (handle == NULL) return;
#if defined(_WIN32)
    FreeLibrary((HMODULE)handle);
#else
    dlclose(handle);
#endif
}

/* ---- Public API ---- */

int c674x_aot_supported(void)
{
    return 1;
}

struct c674x_aot *c674x_aot_attach(struct c674x_cpu *cpu,
                                   const struct c674x_aot_options *opts)
{
    struct aot_compiler_spec cc;
    struct aot_sha256 sha;
    struct c674x_aot *aot;
    struct c674x_aot_module_info mod_info;
    char cache_root[384];
    char entry_dir[480];
    char lib_path[512];
    char key_hex[65];
    uint32_t entry_pc;
    int verbose = (opts != NULL && opts->verbose != 0);
    int cache_hit = 0;
    void *handle = NULL;
    void *sym_info = NULL;
    void *sym_run = NULL;
    aot_get_info_fn fn_info = NULL;
    aot_run_fn fn_run = NULL;
    uint32_t i;

    if (cpu == NULL || cpu->bus.l2_ram == NULL || cpu->bus.l2_size == 0u) {
        return NULL;
    }
    if (!aot_detect_compiler(opts, &cc)) {
        if (verbose) fprintf(stderr, "c674x_aot: no host C compiler found, using interpreter\n");
        return NULL;
    }

    entry_pc = (opts != NULL && opts->entry_pc != 0u) ? opts->entry_pc : cpu->pc;

    sha_init(&sha);
    sha_update(&sha, AOT_TRANSPILER_VERSION, strlen(AOT_TRANSPILER_VERSION));
    sha_update_u32(&sha, (uint32_t)sizeof(struct c674x_cpu));
    sha_update_u32(&sha, (uint32_t)sizeof(struct c674x_insn));
    sha_update_u32(&sha, (uint32_t)sizeof(struct c674x_wb_slot));
    sha_update_u32(&sha, (uint32_t)offsetof(struct c674x_cpu, loop));
    sha_update_u32(&sha, (uint32_t)offsetof(struct c674x_cpu, bus));
    sha_update_u32(&sha, (uint32_t)sizeof(void *));
    sha_update(&sha, cc.cmd, strlen(cc.cmd));
    sha_update(&sha, cc.subcmd, strlen(cc.subcmd));
    sha_update_u32(&sha, entry_pc);
    sha_update_u32(&sha, cpu->bus.l2_base);
    sha_update_u32(&sha, cpu->bus.l2_size);
    sha_update_u32(&sha, cpu->ctrl[C674X_CTRL_ISTP]);
    sha_update(&sha, cpu->bus.l2_ram, cpu->bus.l2_size);
    sha_final_hex(&sha, key_hex);

    aot_resolve_cache_root(opts, cache_root);
    snprintf(entry_dir, sizeof(entry_dir), "%s%c%s", cache_root, AOT_PATH_SEP, key_hex);
    snprintf(lib_path, sizeof(lib_path), "%s%caot%s", entry_dir, AOT_PATH_SEP, AOT_LIB_EXT);

    if (aot_file_exists(lib_path)) {
        cache_hit = 1;
    } else {
        struct aot_discover disc;
        if (!aot_mkdir_p(entry_dir)) {
            if (verbose) fprintf(stderr, "c674x_aot: failed to create cache dir %s\n", entry_dir);
            return NULL;
        }
        if (!aot_discover_code(cpu, entry_pc, &disc)) {
            aot_discover_free(&disc);
            return NULL;
        }
        if (verbose) {
            fprintf(stderr, "c674x_aot: compiling %u packets, %u SPLOOPs (%u cold) -> %s\n",
                    disc.pkt_count, disc.sploop_count, disc.cold_count, lib_path);
        }
        if (!aot_compile_module(&cc, entry_dir, lib_path, cpu, entry_pc, &disc, verbose)) {
            if (verbose) fprintf(stderr, "c674x_aot: compilation failed, falling back to interpreter\n");
            aot_discover_free(&disc);
            return NULL;
        }
        aot_discover_free(&disc);
    }

    handle = aot_dl_open(lib_path);
    if (handle == NULL) {
        if (verbose) fprintf(stderr, "c674x_aot: dlopen failed for %s\n", lib_path);
        return NULL;
    }
    sym_info = aot_dl_sym(handle, "aot_get_info");
    sym_run = aot_dl_sym(handle, "aot_run_cycles");
    if (sym_info == NULL || sym_run == NULL) {
        aot_dl_close(handle);
        return NULL;
    }
    memcpy(&fn_info, &sym_info, sizeof(fn_info));
    memcpy(&fn_run, &sym_run, sizeof(fn_run));

    memset(&mod_info, 0, sizeof(mod_info));
    fn_info(&mod_info);
    if (mod_info.abi_magic != AOT_ABI_MAGIC) {
        aot_dl_close(handle);
        return NULL;
    }

    aot = (struct c674x_aot *)calloc(1u, sizeof(*aot));
    if (aot == NULL) {
        aot_dl_close(handle);
        return NULL;
    }

    aot->cpu = cpu;
    aot->dl_handle = handle;
    aot->mod_run = fn_run;
    aot->code_hw_mask = mod_info.code_hw_mask;
    aot->rt.exec_cold32 = rt_exec_cold32;
    aot->rt.exec_cold16 = rt_exec_cold16;
    aot->rt.handle_ctrl = rt_handle_ctrl;
    aot->rt.accept_irq = rt_accept_irq;
    aot->rt.mmio_read = rt_mmio_read;
    aot->rt.mmio_write = rt_mmio_write;
    aot->rt.on_l2_write = rt_on_l2_write;
    aot->rt.write_reg32 = rt_write_reg32;
    aot->rt.set_fault = rt_set_fault;
    aot->rt.fp_slow_sp = rt_fp_slow_sp;
    aot->rt.fp_slow_dpsp = rt_fp_slow_dpsp;
    aot->rt.check_l2_write = rt_check_l2_write;

    aot->stats.packets_compiled = mod_info.packets_compiled;
    aot->stats.sploops_compiled = mod_info.sploops_compiled;
    aot->stats.chunks_compiled = mod_info.chunks_compiled;
    aot->stats.cold_insns = mod_info.cold_insns;
    aot->stats.cache_hit = cache_hit;
    aot->stats.dirty = 0;
    memcpy(aot->stats.cache_key, key_hex, 65u);
    snprintf(aot->stats.lib_path, sizeof(aot->stats.lib_path), "%s", lib_path);

    for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
        cpu->aot_code_page_mask[i] = mod_info.code_page_mask[i];
    }
    cpu->aot_ctx = aot;
    cpu->aot_run = aot_cpu_run;
    cpu->aot_invalidate = aot_cpu_invalidate;
    cpu->aot_check_l2_write = aot_cpu_check_l2_write;
    cpu->aot_pkt_hw_mask = mod_info.pkt_hw_mask;
    return aot;
}

void c674x_aot_destroy(struct c674x_aot *aot)
{
    uint32_t i;
    if (aot == NULL) return;
    if (aot->cpu != NULL && aot->cpu->aot_ctx == aot) {
        aot->cpu->aot_ctx = NULL;
        aot->cpu->aot_run = NULL;
        aot->cpu->aot_invalidate = NULL;
        aot->cpu->aot_check_l2_write = NULL;
        aot->cpu->aot_pkt_hw_mask = NULL;
        for (i = 0u; i < C674X_CODE_PG_WORDS; ++i) {
            aot->cpu->aot_code_page_mask[i] = 0ULL;
        }
    }
    aot_dl_close(aot->dl_handle);
    free(aot);
}

void c674x_aot_get_stats(const struct c674x_aot *aot, struct c674x_aot_stats *out)
{
    if (out == NULL) return;
    if (aot == NULL) {
        memset(out, 0, sizeof(*out));
        return;
    }
    *out = aot->stats;
}

#endif /* !defined(__wasm__) */
