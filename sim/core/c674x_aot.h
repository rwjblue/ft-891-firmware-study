/* Clean-room MIT C99 Tier 3 Static AOT C674x-to-C99 accelerator.
 *
 * Compiles reachable C674x L2 execute packets and steady-state SPLOOP kernels
 * into freestanding C99 shards cached by SHA-256 on disk, then loads the
 * compiled native shared library (.dylib / .so / .dll) behind
 * c674x_run_cycles(). Compiles to a clean no-op stub on __wasm__.
 */
#ifndef FT891SIM_C674X_AOT_H
#define FT891SIM_C674X_AOT_H

#include <stddef.h>
#include <stdint.h>

#include "c674x.h"

#ifdef __cplusplus
extern "C" {
#endif

struct c674x_aot;

struct c674x_aot_stats {
    uint32_t packets_compiled;
    uint32_t sploops_compiled;
    uint32_t chunks_compiled;
    uint32_t cold_insns;
    int cache_hit;           /* 1 if loaded from existing disk cache, 0 if freshly compiled */
    int dirty;               /* 1 if invalidated by L2 self-modifying write */
    uint64_t aot_entries;    /* Number of calls into compiled AOT engine */
    uint64_t fallbacks;      /* Number of fallbacks to interpreter */
    char cache_key[65];      /* SHA-256 hex digest of transpiler + L2 image */
    char lib_path[512];      /* Loaded shared library path (empty if unavailable) */
};

struct c674x_aot_options {
    const char *cache_dir;   /* Optional cache root override; NULL uses XDG_CACHE_HOME/TMPDIR */
    const char *cc_path;     /* Optional compiler override ("cc", "clang", "zig cc", etc.) */
    uint32_t entry_pc;       /* Primary entry PC seed (0 uses cpu->pc) */
    int verbose;             /* Non-zero logs compile/cache diagnostics to stderr */
};

/* Returns 1 if native AOT compilation is supported on this build target, 0 on __wasm__. */
int c674x_aot_supported(void);

/* Compile (or load from SHA-256 cache) an AOT shared library for cpu's L2 image
 * and attach it to cpu->aot_run. Returns handle on success, or NULL if AOT is
 * unsupported or compilation fails (caller falls back seamlessly to interpreter). */
struct c674x_aot *c674x_aot_attach(struct c674x_cpu *cpu,
                                   const struct c674x_aot_options *opts);

/* Detach from cpu (if attached), unload shared library, and free handle. */
void c674x_aot_destroy(struct c674x_aot *aot);

/* Copy compilation and runtime counters into *out. */
void c674x_aot_get_stats(const struct c674x_aot *aot, struct c674x_aot_stats *out);

#ifdef __cplusplus
}
#endif

#endif /* FT891SIM_C674X_AOT_H */
