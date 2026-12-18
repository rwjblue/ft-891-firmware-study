/* Clean-room MIT C99 H8SX/1653 CPU core for FT-891 firmware simulation.
 *
 * Zero OS/libc runtime dependencies (freestanding C99) so the same core builds
 * natively for interactive TUI / scripted testing and compiles to WebAssembly.
 */
#ifndef FT891SIM_H8SX_H
#define FT891SIM_H8SX_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Condition Code Register (CCR) bitmasks */
#define H8SX_CCR_C 0x01u
#define H8SX_CCR_V 0x02u
#define H8SX_CCR_Z 0x04u
#define H8SX_CCR_N 0x08u
#define H8SX_CCR_U 0x10u
#define H8SX_CCR_H 0x20u
#define H8SX_CCR_UI 0x40u
#define H8SX_CCR_I 0x80u

/* Extended Control Register (EXR) bitmasks */
#define H8SX_EXR_I_MASK 0x07u
#define H8SX_EXR_T 0x80u

/* Step / run return status codes */
enum h8sx_status {
    H8SX_OK = 0,
    H8SX_SLEEP = 1,
    H8SX_TRAPA = 2,
    H8SX_FAULT_UNIMPL = 3,
    H8SX_FAULT_BUS = 4,
    H8SX_FAULT_WDT = 5
};

struct h8sx_cpu;

struct h8sx_bus {
    void *ctx;
    uint8_t (*read8)(void *ctx, uint32_t addr);
    void (*write8)(void *ctx, uint32_t addr, uint8_t val);
    /* Optional 16-bit fast paths (NULL falls back to two big-endian 8-bit ops). */
    uint16_t (*read16)(void *ctx, uint32_t addr);
    void (*write16)(void *ctx, uint32_t addr, uint16_t val);
    /* Optional trap/sleep hooks (return 0 to proceed normally, non-zero to stop). */
    int (*on_trapa)(struct h8sx_cpu *cpu, uint8_t vec);
    int (*on_sleep)(struct h8sx_cpu *cpu);
    /* Optional direct backing pointers for side-effect-free flash reads and
     * RAM reads/writes (NULL/0 disables). RAM writes intersecting
     * [fast_ram_watch_lo, fast_ram_watch_hi) fall back to write8/write16. */
    const uint8_t *fast_flash;
    uint32_t fast_flash_size;
    uint8_t *fast_ram;
    uint32_t fast_ram_base;
    uint32_t fast_ram_size;
    uint32_t fast_ram_watch_lo;
    uint32_t fast_ram_watch_hi;
};

struct h8sx_cpu {
    uint32_t er[8];       /* ER0..ER7 (ER7 = SP) */
    uint32_t pc;          /* 24-bit Program Counter */
    uint32_t vbr;         /* Vector Base Register (default 0) */
    uint32_t sbr;         /* Short Address Base Register (default 0xffffff00) */
    uint32_t mach;        /* Multiply-Accumulate High (10-bit signed) */
    uint32_t macl;        /* Multiply-Accumulate Low */
    uint8_t ccr;          /* Condition Code Register */
    uint8_t exr;          /* Extended Control Register */
    uint8_t intm;         /* Interrupt control mode: 0 (CCR.I) or 2 (EXR.I2..0) */
    uint8_t sleeping;     /* Non-zero when halted by SLEEP awaiting IRQ */
    uint8_t status;       /* Last enum h8sx_status */
    uint8_t last_trapa;   /* Last TRAPA vector (0..3) */
    uint32_t fault_pc;    /* PC of unimplemented/faulting instruction */
    uint16_t fault_word;  /* First 16-bit word of faulting instruction */
    uint64_t cycles;      /* Approximate cycle counter */
    uint64_t insns;       /* Executed instruction counter */
    struct h8sx_bus bus;  /* 24-bit memory/IO bus */
};

/* Register view helpers matching H8SX 4-bit register index encoding:
 *   8-bit:  0..7 = R0H..R7H, 8..15 = R0L..R7L
 *   16-bit: 0..7 = R0..R7,   8..15 = E0..E7
 */
static inline uint8_t h8sx_get_r8(const struct h8sx_cpu *c, unsigned reg)
{
    uint32_t v = c->er[reg & 7u];
    return (reg & 8u) ? (uint8_t)(v & 0xffu) : (uint8_t)((v >> 8) & 0xffu);
}

static inline void h8sx_set_r8(struct h8sx_cpu *c, unsigned reg, uint8_t val)
{
    uint32_t *p = &c->er[reg & 7u];
    if (reg & 8u) {
        *p = (*p & 0xffffff00u) | (uint32_t)val;
    } else {
        *p = (*p & 0xffff00ffu) | ((uint32_t)val << 8);
    }
}

static inline uint16_t h8sx_get_r16(const struct h8sx_cpu *c, unsigned reg)
{
    uint32_t v = c->er[reg & 7u];
    return (reg & 8u) ? (uint16_t)((v >> 16) & 0xffffu) : (uint16_t)(v & 0xffffu);
}

static inline void h8sx_set_r16(struct h8sx_cpu *c, unsigned reg, uint16_t val)
{
    uint32_t *p = &c->er[reg & 7u];
    if (reg & 8u) {
        *p = (*p & 0x0000ffffu) | ((uint32_t)val << 16);
    } else {
        *p = (*p & 0xffff0000u) | (uint32_t)val;
    }
}

static inline uint32_t h8sx_get_r32(const struct h8sx_cpu *c, unsigned reg)
{
    return c->er[reg & 7u];
}

static inline void h8sx_set_r32(struct h8sx_cpu *c, unsigned reg, uint32_t val)
{
    c->er[reg & 7u] = val;
}

/* Bus access helpers (24-bit masked, big-endian). */
uint8_t h8sx_read8(struct h8sx_cpu *c, uint32_t addr);
void h8sx_write8(struct h8sx_cpu *c, uint32_t addr, uint8_t val);
uint16_t h8sx_read16(struct h8sx_cpu *c, uint32_t addr);
void h8sx_write16(struct h8sx_cpu *c, uint32_t addr, uint16_t val);
uint32_t h8sx_read32(struct h8sx_cpu *c, uint32_t addr);
void h8sx_write32(struct h8sx_cpu *c, uint32_t addr, uint32_t val);

/* Lifecycle & execution */
void h8sx_init(struct h8sx_cpu *c, struct h8sx_bus bus);
void h8sx_reset(struct h8sx_cpu *c);
int h8sx_step(struct h8sx_cpu *c);
uint64_t h8sx_run(struct h8sx_cpu *c, uint64_t max_insns);

/* Deliver an interrupt vector (0..255) at priority (1..7, or 8 for NMI).
 * Returns 1 if accepted and dispatched, 0 if masked by CCR.I / EXR.I2..0. */
int h8sx_irq(struct h8sx_cpu *c, uint8_t vector_num, uint8_t priority);

#ifdef __cplusplus
}
#endif

#endif /* FT891SIM_H8SX_H */
