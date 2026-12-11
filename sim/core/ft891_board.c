/*
 * Dual-MCU virtual Yaesu FT-891 board (MAIN 01-10 + PANEL 01-01).
 * Clean-room freestanding MIT C99 implementation.
 */
#include "ft891_board.h"

/* H8SX/1653 I/O register addresses */
#define IO_INTCR       0xffff32u
#define IO_PORT1       0xffff40u
#define IO_PORT2       0xffff41u
#define IO_PORTB       0xffff4au
#define IO_PORTF       0xffff4eu
#define IO_PFDR        0xffff5eu
#define IO_PORTI       0xfffba1u
#define IO_ADDRA       0xffff90u
#define IO_ADDRH_LO    0xffff9fu
#define IO_ADCSR       0xffffa0u
#define IO_WDT_WRITE   0xffffa4u
#define IO_WDT_TCSR    0xffffa4u
#define IO_WDT_TCNT    0xffffa5u
#define IO_WDT_RSTCSR  0xffffa6u
#define IO_WDT_RSTCSR_R 0xffffa7u
#define IO_TSTR        0xffffbcu
#define IO_TIER_0      0xffffc4u
#define IO_TPU_TCNT_1  0xffffd6u
#define IO_TPU_TCNT_2  0xffffe6u
#define IO_TIER_3      0xfffff4u

#define IO_PANEL_ENC3  0xfffb26u
#define IO_PANEL_P2    0xfffba2u
#define IO_PANEL_KEYS0 0xfffba3u
#define IO_PANEL_LEDS  0xfffba6u

/* Interrupt vectors & IPR offsets (relative to 0xfff000) */
#define VEC_TGI0A      88u
#define VEC_TGI3A      101u
#define VEC_ERI2       152u
#define VEC_RXI2       153u
#define VEC_TXI2       154u
#define VEC_ERI4       160u
#define VEC_RXI4       161u
#define VEC_TXI4       162u
#define VEC_ERI5       222u
#define VEC_RXI5       220u
#define VEC_TXI5       221u
#define VEC_RXI6       224u
#define VEC_TXI6       225u
#define VEC_ERI6       226u

#define IPR_OFF_TPU0   0x0d4bu /* 0xfffd4b high nibble */
#define IPR_OFF_TPU3   0x0d4cu /* 0xfffd4c low nibble */
#define IPR_OFF_SCI2   0x0d56u /* 0xfffd56 high nibble */
#define IPR_OFF_SCI4   0x0d57u /* 0xfffd57 high nibble */
#define IPR_OFF_SCI5   0x0d61u /* 0xfffd61 low nibble */
#define IPR_OFF_SCI6   0x0d62u /* 0xfffd62 high nibble */

/* SCI register offsets from base */
#define SCI_SMR        0u
#define SCI_BRR        1u
#define SCI_SCR        2u
#define SCI_TDR        3u
#define SCI_SSR        4u
#define SCI_RDR        5u
#define SCI_SCMR       6u

#define SCI_SCR_TIE    0x80u
#define SCI_SCR_RIE    0x40u
#define SCI_SCR_TE     0x20u
#define SCI_SCR_RE     0x10u

#define SCI_SSR_TDRE   0x80u
#define SCI_SSR_RDRF   0x40u
#define SCI_SSR_TEND   0x04u

static void zero_mem(void *p, size_t n)
{
    uint8_t *b = (uint8_t *)p;
    size_t i;
    for (i = 0; i < n; ++i) {
        b[i] = 0u;
    }
}

static void wdt_reset_runtime(struct ft891_wdt *w)
{
    uint32_t timeout = w->timeout_ms;
    zero_mem(w, sizeof(*w));
    w->timeout_ms = timeout;
}

static int wdt_write16(struct ft891_mcu *m, uint32_t addr, uint16_t val)
{
    uint8_t hi = (uint8_t)(val >> 8);
    uint8_t lo = (uint8_t)(val & 0xffu);
    struct ft891_wdt *w = &m->wdt;

    if (addr == IO_WDT_WRITE) {
        if (hi == 0xa5u) {
            if ((lo & 0x20u) != 0u && (w->tcsr & 0x20u) == 0u) {
                w->ms_since_kick = 0u;
            }
            w->tcsr = lo;
            m->io[IO_WDT_TCSR - FT891_IO_BASE] = lo;
        } else if (hi == 0x5au) {
            w->tcnt = lo;
            w->kick_count++;
            w->ms_since_kick = 0u;
            m->io[IO_WDT_TCNT - FT891_IO_BASE] = lo;
        }
        return 1;
    }
    if (addr == IO_WDT_RSTCSR) {
        if (hi == 0xa5u) {
            if ((lo & 0x80u) == 0u) {
                w->rstcsr &= 0x7fu;
            }
        } else if (hi == 0x5au) {
            w->rstcsr = (uint8_t)((w->rstcsr & 0x80u) | (lo & 0x60u));
        }
        m->io[IO_WDT_RSTCSR_R - FT891_IO_BASE] = w->rstcsr;
        return 1;
    }
    return 0;
}

static int wdt_tick_ms(struct ft891_mcu *m)
{
    struct ft891_wdt *w = &m->wdt;
    if ((w->tcsr & 0x20u) == 0u) {
        return 0;
    }
    w->ms_since_kick++;
    if (w->ms_since_kick > w->max_gap_ms) {
        w->max_gap_ms = w->ms_since_kick;
    }
    if (w->timeout_ms > 0u && w->ms_since_kick >= w->timeout_ms) {
        w->overflow_count++;
        m->cpu.status = H8SX_FAULT_WDT;
        m->cpu.fault_pc = m->cpu.pc;
        m->cpu.fault_word = 0u;
        return -1;
    }
    return 0;
}

static void fc50_reset_runtime(struct ft891_fc50 *f)
{
    uint8_t attached = f->attached;
    uint32_t wait_ms = f->wait_ms;
    zero_mem(f, sizeof(*f));
    f->attached = attached;
    f->wait_ms = wait_ms;
}

static void fc50_push_tx(struct ft891_fc50 *f, uint8_t b)
{
    if (f->tx_count >= FT891_FC50_FIFO_SIZE) {
        return;
    }
    f->tx_fifo[f->tx_tail] = b;
    f->tx_tail = (uint16_t)((f->tx_tail + 1u) % FT891_FC50_FIFO_SIZE);
    f->tx_count++;
}

static int fc50_pop_tx(struct ft891_fc50 *f, uint8_t *out)
{
    if (f->tx_count == 0u) {
        return 0;
    }
    *out = f->tx_fifo[f->tx_head];
    f->tx_head = (uint16_t)((f->tx_head + 1u) % FT891_FC50_FIFO_SIZE);
    f->tx_count--;
    return 1;
}

static void fc50_rx_byte(struct ft891_fc50 *f, uint8_t b)
{
    if (!f->attached) {
        return;
    }
    if (f->rx_len == 0u) {
        if (b == 0xffu) {
            return; /* wake byte */
        }
        if (b != 0xe0u && (b & 0xf0u) != 0xf0u) {
            return;
        }
    }
    f->rx_buf[f->rx_len++] = b;
    if (f->rx_len < 3u) {
        return;
    }

    f->rx_len = 0u;
    f->last_cmd = f->rx_buf[0];
    f->cmd_count++;

    switch (f->last_cmd) {
    case 0xf0u:
    case 0xf2u:
    case 0xf4u:
    case 0xf5u:
        /* Busy / WAIT ack (0xa0) followed after wait_ms by ready/done (0xa1) */
        fc50_push_tx(f, 0xa0u);
        if (f->wait_ms == 0u) {
            f->wait_active = 0u;
            f->pending_done_ms = 0u;
            fc50_push_tx(f, 0xa1u);
        } else {
            f->wait_active = 1u;
            f->pending_done_ms = f->wait_ms;
        }
        break;
    case 0xf1u:
    case 0xf3u:
        f->wait_active = 0u;
        f->pending_done_ms = 0u;
        fc50_push_tx(f, 0xa1u);
        break;
    case 0xe0u:
        /* Boot handshake config frame (MAIN state 6 does not expect a reply) */
        break;
    default:
        break;
    }
}

static void fc50_tick_ms(struct ft891_fc50 *f)
{
    if (!f->attached || !f->wait_active) {
        return;
    }
    if (f->pending_done_ms > 0u) {
        f->pending_done_ms--;
    }
    if (f->pending_done_ms == 0u) {
        f->wait_active = 0u;
        fc50_push_tx(f, 0xa1u);
    }
}

static void sci_init(struct ft891_sci *s, uint32_t base_addr,
                     uint8_t vec_eri, uint8_t vec_rxi, uint8_t vec_txi,
                     uint16_t ipr_offset, uint8_t ipr_shift)
{
    zero_mem(s, sizeof(*s));
    s->base_addr = base_addr;
    s->vec_eri = vec_eri;
    s->vec_rxi = vec_rxi;
    s->vec_txi = vec_txi;
    s->ipr_offset = ipr_offset;
    s->ipr_shift = ipr_shift;
    s->ssr = (uint8_t)(SCI_SSR_TDRE | SCI_SSR_TEND);
    s->tdr = 0xffu;
    s->scmr = 0xf2u;
}

static void sci_reset(struct ft891_sci *s)
{
    uint32_t base = s->base_addr;
    uint8_t ve = s->vec_eri, vr = s->vec_rxi, vt = s->vec_txi;
    uint16_t ioff = s->ipr_offset;
    uint8_t ishift = s->ipr_shift;
    sci_init(s, base, ve, vr, vt, ioff, ishift);
}

static int sci_push_rx(struct ft891_sci *s, uint8_t b)
{
    if (s->rx_count >= FT891_SCI_FIFO_SIZE) {
        return 0;
    }
    s->rx_fifo[s->rx_tail] = b;
    s->rx_tail = (uint16_t)((s->rx_tail + 1u) % FT891_SCI_FIFO_SIZE);
    s->rx_count++;
    return 1;
}

static int sci_pop_tx(struct ft891_sci *s, uint8_t *out)
{
    if (s->tx_count == 0u) {
        return 0;
    }
    *out = s->tx_fifo[s->tx_head];
    s->tx_head = (uint16_t)((s->tx_head + 1u) % FT891_SCI_FIFO_SIZE);
    s->tx_count--;
    return 1;
}

static void sci_push_tx(struct ft891_sci *s, uint8_t b)
{
    if (s->tx_count >= FT891_SCI_FIFO_SIZE) {
        return;
    }
    s->tx_fifo[s->tx_tail] = b;
    s->tx_tail = (uint16_t)((s->tx_tail + 1u) % FT891_SCI_FIFO_SIZE);
    s->tx_count++;
    s->tx_total++;
}

static uint8_t sci_read(struct ft891_sci *s, uint32_t off)
{
    switch (off) {
    case SCI_SMR:  return s->smr;
    case SCI_BRR:  return s->brr;
    case SCI_SCR:  return s->scr;
    case SCI_TDR:  return s->tdr;
    case SCI_SSR:  return s->ssr;
    case SCI_RDR:  return s->rdr;
    case SCI_SCMR: return s->scmr;
    default:       return 0u;
    }
}

static void sci_write(struct ft891_sci *s, uint32_t off, uint8_t val)
{
    switch (off) {
    case SCI_SMR:
        s->smr = val;
        break;
    case SCI_BRR:
        s->brr = val;
        break;
    case SCI_SCR:
        s->scr = val;
        if ((val & SCI_SCR_TE) == 0u) {
            s->ssr |= (uint8_t)(SCI_SSR_TDRE | SCI_SSR_TEND);
            s->tdr_written = 0u;
            s->tx_busy = 0u;
        }
        break;
    case SCI_TDR:
        s->tdr = val;
        s->tdr_written = 1u;
        break;
    case SCI_SSR:
        /* H8SX hardware rules:
         * - TDRE (bit 7) is only cleared to 0 after TDR was written; an init
         *   write of `io_ssr = 0` leaves TDRE=1 so enabling TIE triggers TXI.
         * - RDRF (bit 6) and error flags (bits 5..3) clear when written as 0.
         */
        if ((val & SCI_SSR_TDRE) == 0u && s->tdr_written != 0u) {
            s->tdr_written = 0u;
            s->ssr &= (uint8_t)~(SCI_SSR_TDRE | SCI_SSR_TEND);
            s->tx_busy = 1u;
            if ((s->scr & SCI_SCR_TE) != 0u) {
                sci_push_tx(s, s->tdr);
            }
        }
        if ((val & SCI_SSR_RDRF) == 0u) {
            s->ssr &= (uint8_t)~SCI_SSR_RDRF;
        }
        /* Clear ORER/FER/PER (bits 5..3) if written 0 */
        s->ssr &= (uint8_t)(val | 0xc7u);
        break;
    case SCI_SCMR:
        s->scmr = val;
        break;
    default:
        break;
    }
}

static uint8_t mcu_irq_prio(const struct ft891_mcu *m, uint16_t ipr_off, uint8_t shift)
{
    uint8_t p = (uint8_t)((m->io[ipr_off & 0x0fffu] >> shift) & 0x07u);
    if (m->cpu.intm != 2u) {
        return 1u;
    }
    return p;
}

/* Step a few instructions if a slice boundary landed inside a short atomic
 * critical section (e.g., PANEL's `ldc #0x7f, exr; mov.l @tick, er0; ldc #0x78, exr`),
 * preventing a fixed slice length from stroboscopically phase-locking on the
 * masked instruction and starving timers/SCI indefinitely. */
#define IRQ_UNMASK_RETRY_STEPS 8u

static int cpu_faulted(const struct h8sx_cpu *c)
{
    return (c->status != H8SX_OK && c->status != H8SX_SLEEP) ? 1 : 0;
}

static void sci_service(struct ft891_mcu *m, struct ft891_sci *s)
{
    uint8_t prio;
    if (cpu_faulted(&m->cpu)) {
        return;
    }
    prio = mcu_irq_prio(m, s->ipr_offset, s->ipr_shift);

    /* Complete in-flight TX byte shift-out -> set TDRE=1 and TEND=1 */
    if (s->tx_busy != 0u) {
        s->tx_busy = 0u;
        s->ssr |= (uint8_t)(SCI_SSR_TDRE | SCI_SSR_TEND);
    }

    /* Pull next incoming byte into RDR if RDRF is clear and RE is enabled */
    if ((s->scr & SCI_SCR_RE) != 0u
        && (s->ssr & SCI_SSR_RDRF) == 0u
        && s->rx_count > 0u) {
        s->rdr = s->rx_fifo[s->rx_head];
        s->rx_head = (uint16_t)((s->rx_head + 1u) % FT891_SCI_FIFO_SIZE);
        s->rx_count--;
        s->rx_total++;
        s->ssr |= SCI_SSR_RDRF;
    }

    /* Raise RXI if enabled and RDRF is set */
    if ((s->scr & SCI_SCR_RIE) != 0u && (s->ssr & SCI_SSR_RDRF) != 0u) {
        if (h8sx_irq(&m->cpu, s->vec_rxi, prio)) {
            return;
        }
        if (m->cpu.status == H8SX_OK) {
            uint32_t i;
            for (i = 0u; i < IRQ_UNMASK_RETRY_STEPS; ++i) {
                if (h8sx_step(&m->cpu) != H8SX_OK) {
                    return;
                }
                if ((s->scr & SCI_SCR_RIE) == 0u || (s->ssr & SCI_SSR_RDRF) == 0u) {
                    break;
                }
                prio = mcu_irq_prio(m, s->ipr_offset, s->ipr_shift);
                if (h8sx_irq(&m->cpu, s->vec_rxi, prio)) {
                    return;
                }
            }
        }
    }

    /* Raise TXI if enabled and TDRE is set */
    if ((s->scr & SCI_SCR_TIE) != 0u && (s->ssr & SCI_SSR_TDRE) != 0u) {
        prio = mcu_irq_prio(m, s->ipr_offset, s->ipr_shift);
        if (h8sx_irq(&m->cpu, s->vec_txi, prio)) {
            return;
        }
        if (m->cpu.status == H8SX_OK) {
            uint32_t i;
            for (i = 0u; i < IRQ_UNMASK_RETRY_STEPS; ++i) {
                if (h8sx_step(&m->cpu) != H8SX_OK) {
                    return;
                }
                if ((s->scr & SCI_SCR_TIE) == 0u || (s->ssr & SCI_SSR_TDRE) == 0u) {
                    break;
                }
                prio = mcu_irq_prio(m, s->ipr_offset, s->ipr_shift);
                if (h8sx_irq(&m->cpu, s->vec_txi, prio)) {
                    return;
                }
            }
        }
    }
}

static struct ft891_sci *find_main_sci(struct ft891_board *b, uint32_t addr, uint32_t *off)
{
    if (addr >= b->main_sci5.base_addr && addr < b->main_sci5.base_addr + 7u) {
        *off = addr - b->main_sci5.base_addr;
        return &b->main_sci5;
    }
    if (addr >= b->main_sci2.base_addr && addr < b->main_sci2.base_addr + 7u) {
        *off = addr - b->main_sci2.base_addr;
        return &b->main_sci2;
    }
    if (addr >= b->main_sci4.base_addr && addr < b->main_sci4.base_addr + 7u) {
        *off = addr - b->main_sci4.base_addr;
        return &b->main_sci4;
    }
    if (addr >= b->main_sci6.base_addr && addr < b->main_sci6.base_addr + 7u) {
        *off = addr - b->main_sci6.base_addr;
        return &b->main_sci6;
    }
    return NULL;
}

static struct ft891_sci *find_panel_sci(struct ft891_board *b, uint32_t addr, uint32_t *off)
{
    if (addr >= b->panel_sci4.base_addr && addr < b->panel_sci4.base_addr + 7u) {
        *off = addr - b->panel_sci4.base_addr;
        return &b->panel_sci4;
    }
    return NULL;
}

struct rf_beacon {
    uint32_t freq_hz;
    uint32_t half_width_hz;
    uint8_t strength;
};

static uint8_t smeter_strength_to_dsp_raw(uint8_t strength)
{
    /* MAIN meter_interp_smeter uses a descending curve (254=S0 .. 4=S9+60). */
    return (uint8_t)(254u - ((uint32_t)strength * 250u) / 255u);
}

static uint8_t synthetic_rf_scope_adc(uint32_t freq_hz, uint64_t sim_ms)
{
    static const struct rf_beacon beacons[] = {
        /* 80m */
        {  3530000u,  800u, 150u },
        {  3573000u, 2200u, 195u },
        {  3850000u, 2600u, 145u },
        /* 40m */
        {  7000000u,  900u, 165u },
        {  7028000u,  700u, 185u },
        {  7040000u,  650u, 140u },
        {  7074000u, 2400u, 215u },
        {  7185000u, 2800u, 175u },
        {  7200000u, 2600u, 160u },
        /* 30m */
        { 10106000u,  700u, 155u },
        { 10136000u, 2200u, 200u },
        /* 20m */
        { 14028000u,  700u, 180u },
        { 14060000u,  650u, 190u },
        { 14074000u, 2500u, 225u },
        { 14200000u, 2800u, 175u },
        { 14230000u, 2600u, 155u },
        { 14285000u, 2800u, 195u },
        /* 17m */
        { 18080000u,  700u, 150u },
        { 18100000u, 2200u, 185u },
        { 18130000u, 2500u, 145u },
        /* 15m */
        { 21028000u,  700u, 165u },
        { 21074000u, 2400u, 205u },
        { 21300000u, 2800u, 165u },
        /* 10m & 6m */
        { 28028000u,  700u, 155u },
        { 28074000u, 2400u, 195u },
        { 28400000u, 2800u, 180u },
        { 50125000u, 2600u, 150u },
        { 50313000u, 2400u, 200u },
    };
    uint32_t hash = (freq_hz >> 7) ^ (uint32_t)(sim_ms >> 6);
    uint32_t level;
    size_t i;

    hash ^= hash >> 16;
    hash *= 0x45d9f3bu;
    hash ^= hash >> 16;
    level = 26u + (hash & 0x0fu);

    for (i = 0; i < sizeof(beacons) / sizeof(beacons[0]); ++i) {
        uint32_t dist = (freq_hz >= beacons[i].freq_hz)
                            ? (freq_hz - beacons[i].freq_hz)
                            : (beacons[i].freq_hz - freq_hz);
        uint32_t w = beacons[i].half_width_hz;
        if (dist < w) {
            /* Smooth triangular peak + subtle QSB shimmer */
            uint32_t sig = ((uint32_t)beacons[i].strength * (w - dist)) / w;
            uint32_t qsb = ((uint32_t)(sim_ms >> 7) + (uint32_t)i * 7u) & 0x0fu;
            if (sig > qsb) {
                sig -= qsb;
            }
            if (sig > level) {
                level = sig;
            }
        }
    }
    return (level > 255u) ? 255u : (uint8_t)level;
}

static void handle_adc_start(struct ft891_board *b, struct ft891_mcu *m, uint8_t adcsr)
{
    /* Instant conversion: populate ADDRA..ADDRH (high byte = 8-bit sample),
     * clear ADST (bit 5), and set ADF (bit 7). */
    uint8_t ch[8];
    unsigned i;
    for (i = 0; i < 8u; ++i) {
        ch[i] = 0u;
    }
    if (m->is_panel) {
        ch[0] = b->panel_adc_an0;
    } else {
        uint8_t tx_active = (m->ram[0x2011u] & 0x80u) ? 1u : 0u; /* wait_display_flags */
        uint8_t scope_active = m->ram[0x8a57u];                  /* scope_sweep_state */
        ch[0] = b->adc_alc;
        ch[1] = b->adc_rev_power;
        ch[2] = tx_active ? b->adc_fwd_power : b->adc_fm_smeter;
        if (b->rf_scope_enabled && !tx_active && scope_active != 0u) {
            uint32_t freq_hz = ((uint32_t)m->ram[0x8a3cu] << 24)
                               | ((uint32_t)m->ram[0x8a3du] << 16)
                               | ((uint32_t)m->ram[0x8a3eu] << 8)
                               | (uint32_t)m->ram[0x8a3fu];
            ch[3] = synthetic_rf_scope_adc(freq_hz, b->sim_ms);
        } else {
            ch[3] = b->adc_id_current;
        }
        ch[4] = b->adc_vdd;
    }
    for (i = 0; i < 8u; ++i) {
        uint32_t reg_off = (IO_ADDRA - FT891_IO_BASE) + i * 2u;
        m->io[reg_off] = ch[i];
        m->io[reg_off + 1u] = 0u;
    }
    m->io[IO_ADCSR - FT891_IO_BASE] = (uint8_t)((adcsr & 0xdfu) | 0x80u);
}

static uint8_t main_read8(void *ctx, uint32_t addr)
{
    struct ft891_board *b = (struct ft891_board *)ctx;
    struct ft891_mcu *m = &b->main_mcu;
    addr &= 0x00ffffffu;

    if (addr < FT891_FLASH_SIZE) {
        return m->flash[addr];
    }
    if (addr >= FT891_RAM_BASE && addr < FT891_RAM_BASE + FT891_RAM_SIZE) {
        return m->ram[addr - FT891_RAM_BASE];
    }
    if (addr >= FT891_IO_EXT_BASE && addr < FT891_IO_EXT_BASE + FT891_IO_EXT_SIZE) {
        return m->io_ext[addr - FT891_IO_EXT_BASE];
    }
    if (addr >= FT891_IO_BASE) {
        uint32_t sci_off = 0;
        struct ft891_sci *sci = find_main_sci(b, addr, &sci_off);
        if (sci != NULL) {
            return sci_read(sci, sci_off);
        }
        switch (addr) {
        case IO_PORT1: {
            /* Bit 7 = CAT RTS input (active-low: 0 = host ready to receive),
             * Bit 2 = DC power good (1), bit 3 = PWR/LOCK button (active-low). */
            uint8_t v = 0x7fu;
            if (!b->dc_power_good) {
                v &= (uint8_t)~0x04u;
            }
            if ((b->key_mask & (1u << FT891_KEY_POWER)) != 0u) {
                v &= (uint8_t)~0x08u;
            }
            return v;
        }
        case IO_PORT2: {
            /* Active-low MIC PTT (bit 7), TX-REQ (bit 6), DATA PTT (bit 4),
             * CW dot / straight key (bit 3), CW dash (bit 2). */
            uint8_t v = 0xffu;
            if (b->mic_ptt) {
                v &= (uint8_t)~0x80u;
            }
            if (b->tx_req) {
                v &= (uint8_t)~0x40u;
            }
            if (b->data_ptt) {
                v &= (uint8_t)~0x10u;
            }
            if (b->cw_dot) {
                v &= (uint8_t)~0x08u;
            }
            if (b->cw_dash) {
                v &= (uint8_t)~0x04u;
            }
            return v;
        }
        case IO_PORTB:
            return 0xffu; /* active-low keypad/strap bits idle high */
        case IO_PORTI:
            /* Bit 0=1 (no SWR/thermal fault), bit 1=0 (VOX idle),
             * bit 2=0 when external FC-50 tuner is attached (1 = none). */
            return b->fc50.attached ? 0xf9u : 0xfdu;
        case IO_PORTF: {
            uint8_t pfdr = m->io[IO_PFDR - FT891_IO_BASE];
            uint8_t v = (uint8_t)((pfdr & (uint8_t)~FT891_FRAM_PIN_MISO)
                                  | (b->fram.miso ? FT891_FRAM_PIN_MISO : 0u));
            return v;
        }
        default:
            return m->io[addr - FT891_IO_BASE];
        }
    }
    return 0xffu;
}

static void main_write8(void *ctx, uint32_t addr, uint8_t val)
{
    struct ft891_board *b = (struct ft891_board *)ctx;
    struct ft891_mcu *m = &b->main_mcu;
    addr &= 0x00ffffffu;

    if (addr < FT891_FLASH_SIZE) {
        return; /* Flash is read-only */
    }
    if (addr >= FT891_RAM_BASE && addr < FT891_RAM_BASE + FT891_RAM_SIZE) {
        m->ram[addr - FT891_RAM_BASE] = val;
        return;
    }
    if (addr >= FT891_IO_EXT_BASE && addr < FT891_IO_EXT_BASE + FT891_IO_EXT_SIZE) {
        m->io_ext[addr - FT891_IO_EXT_BASE] = val;
        return;
    }
    if (addr >= FT891_IO_BASE) {
        uint32_t sci_off = 0;
        struct ft891_sci *sci = find_main_sci(b, addr, &sci_off);
        if (sci != NULL) {
            sci_write(sci, sci_off, val);
            return;
        }
        m->io[addr - FT891_IO_BASE] = val;
        switch (addr) {
        case IO_INTCR:
            m->cpu.intm = (uint8_t)((val >> 4) & 0x03u);
            break;
        case IO_PFDR:
            (void)ft891_fram_update_pins(
                &b->fram,
                (uint8_t)((val & FT891_FRAM_PIN_CS) != 0u),
                (uint8_t)((val & FT891_FRAM_PIN_SCK) != 0u),
                (uint8_t)((val & FT891_FRAM_PIN_MOSI) != 0u),
                (uint8_t)((val & FT891_FRAM_PIN_WP) != 0u));
            break;
        case IO_ADCSR:
            if ((val & 0x20u) != 0u) {
                handle_adc_start(b, m, val);
            }
            break;
        default:
            break;
        }
    }
}

static void main_write16(void *ctx, uint32_t addr, uint16_t val)
{
    struct ft891_board *b = (struct ft891_board *)ctx;
    addr &= 0x00ffffffu;
    if (wdt_write16(&b->main_mcu, addr, val)) {
        return;
    }
    main_write8(ctx, addr, (uint8_t)(val >> 8));
    main_write8(ctx, (addr + 1u) & 0x00ffffffu, (uint8_t)(val & 0xffu));
}

static uint8_t panel_read8(void *ctx, uint32_t addr)
{
    struct ft891_board *b = (struct ft891_board *)ctx;
    struct ft891_mcu *m = &b->panel_mcu;
    addr &= 0x00ffffffu;

    if (addr < FT891_FLASH_SIZE) {
        return m->flash[addr];
    }
    if (addr >= FT891_RAM_BASE && addr < FT891_RAM_BASE + FT891_RAM_SIZE) {
        return m->ram[addr - FT891_RAM_BASE];
    }
    if (addr >= FT891_IO_EXT_BASE && addr < FT891_IO_EXT_BASE + FT891_IO_EXT_SIZE) {
        return m->io_ext[addr - FT891_IO_EXT_BASE];
    }
    if (addr >= FT891_IO_BASE) {
        uint32_t sci_off = 0;
        struct ft891_sci *sci = find_panel_sci(b, addr, &sci_off);
        if (sci != NULL) {
            return sci_read(sci, sci_off);
        }
        switch (addr) {
        case IO_PORT1:
            /* Bit 0 = power-good (high = powered; low triggers IRQ0 shutdown) */
            return b->dc_power_good ? 0xffu : 0xfeu;
        case IO_PANEL_KEYS0:
            /* Active-low keys 0..7 */
            return (uint8_t)(~(b->key_mask & 0xffu));
        case IO_PORTF:
            /* Active-low keys 8..12 in bits 0..4; bits 5..7 idle high */
            return (uint8_t)(~((b->key_mask >> 8) & 0x1fu));
        case IO_PANEL_P2:
            return 0xffu; /* bit 4 idle high */
        case IO_TPU_TCNT_1:
            return (uint8_t)(b->enc1_count >> 8);
        case IO_TPU_TCNT_1 + 1u:
            return (uint8_t)(b->enc1_count & 0xffu);
        case IO_TPU_TCNT_2:
            return (uint8_t)(b->enc2_count >> 8);
        case IO_TPU_TCNT_2 + 1u:
            return (uint8_t)(b->enc2_count & 0xffu);
        case IO_PANEL_ENC3:
            return (uint8_t)(b->enc3_count >> 8);
        case IO_PANEL_ENC3 + 1u:
            return (uint8_t)(b->enc3_count & 0xffu);
        default:
            return m->io[addr - FT891_IO_BASE];
        }
    }
    return 0xffu;
}

static void panel_write8(void *ctx, uint32_t addr, uint8_t val)
{
    struct ft891_board *b = (struct ft891_board *)ctx;
    struct ft891_mcu *m = &b->panel_mcu;
    addr &= 0x00ffffffu;

    if (addr < FT891_FLASH_SIZE) {
        return; /* Flash is read-only */
    }
    if (addr >= FT891_RAM_BASE && addr < FT891_RAM_BASE + FT891_RAM_SIZE) {
        m->ram[addr - FT891_RAM_BASE] = val;
        if (addr >= FT891_LCD_FB_ADDR && addr < FT891_LCD_FB_ADDR + FT891_LCD_FB_SIZE) {
            b->lcd_write_count++;
        }
        return;
    }
    if (addr >= FT891_IO_EXT_BASE && addr < FT891_IO_EXT_BASE + FT891_IO_EXT_SIZE) {
        m->io_ext[addr - FT891_IO_EXT_BASE] = val;
        return;
    }
    if (addr >= FT891_IO_BASE) {
        uint32_t sci_off = 0;
        struct ft891_sci *sci = find_panel_sci(b, addr, &sci_off);
        if (sci != NULL) {
            sci_write(sci, sci_off, val);
            return;
        }
        m->io[addr - FT891_IO_BASE] = val;
        switch (addr) {
        case IO_INTCR:
            m->cpu.intm = (uint8_t)((val >> 4) & 0x03u);
            break;
        case IO_ADCSR:
            if ((val & 0x20u) != 0u) {
                handle_adc_start(b, m, val);
            }
            break;
        case IO_TPU_TCNT_1:
            b->enc1_count = (uint16_t)((b->enc1_count & 0x00ffu) | ((uint16_t)val << 8));
            break;
        case IO_TPU_TCNT_1 + 1u:
            b->enc1_count = (uint16_t)((b->enc1_count & 0xff00u) | val);
            break;
        case IO_TPU_TCNT_2:
            b->enc2_count = (uint16_t)((b->enc2_count & 0x00ffu) | ((uint16_t)val << 8));
            break;
        case IO_TPU_TCNT_2 + 1u:
            b->enc2_count = (uint16_t)((b->enc2_count & 0xff00u) | val);
            break;
        case IO_PANEL_ENC3:
            b->enc3_count = (uint16_t)((b->enc3_count & 0x00ffu) | ((uint16_t)val << 8));
            break;
        case IO_PANEL_ENC3 + 1u:
            b->enc3_count = (uint16_t)((b->enc3_count & 0xff00u) | val);
            break;
        default:
            break;
        }
    }
}

static void panel_write16(void *ctx, uint32_t addr, uint16_t val)
{
    struct ft891_board *b = (struct ft891_board *)ctx;
    addr &= 0x00ffffffu;
    if (wdt_write16(&b->panel_mcu, addr, val)) {
        return;
    }
    panel_write8(ctx, addr, (uint8_t)(val >> 8));
    panel_write8(ctx, (addr + 1u) & 0x00ffffffu, (uint8_t)(val & 0xffu));
}

void ft891_board_init(struct ft891_board *b)
{
    size_t i;
    zero_mem(b, sizeof(*b));

    for (i = 0; i < FT891_FLASH_SIZE; ++i) {
        b->main_mcu.flash[i] = 0xffu;
        b->panel_mcu.flash[i] = 0xffu;
    }
    b->main_mcu.is_panel = 0u;
    b->panel_mcu.is_panel = 1u;

    ft891_fram_init(&b->fram);
    ft891_fram_seed_power_on(&b->fram);
    ft891_dsp_init(&b->dsp);

    sci_init(&b->main_sci5, 0xfff600u, VEC_ERI5, VEC_RXI5, VEC_TXI5, IPR_OFF_SCI5, 0u);
    sci_init(&b->panel_sci4, 0xfffe90u, VEC_ERI4, VEC_RXI4, VEC_TXI4, IPR_OFF_SCI4, 4u);
    sci_init(&b->main_sci2, 0xffff60u, VEC_ERI2, VEC_RXI2, VEC_TXI2, IPR_OFF_SCI2, 4u);
    sci_init(&b->main_sci4, 0xfffe90u, VEC_ERI4, VEC_RXI4, VEC_TXI4, IPR_OFF_SCI4, 4u);
    sci_init(&b->main_sci6, 0xfff610u, VEC_ERI6, VEC_RXI6, VEC_TXI6, IPR_OFF_SCI6, 4u);

    b->fc50.attached = 0u;
    b->fc50.wait_ms = 250u;
    b->rf_scope_enabled = 1u;

    b->dc_power_good = 1u;
    b->adc_vdd = 0x8au;       /* ~13.8V with factory default calibration */
    b->adc_fwd_power = 0x80u; /* moderate TX forward power */
    b->adc_rev_power = 0x08u; /* low reflected power (~1.1:1 SWR) */
    b->adc_alc = 0x40u;
    b->adc_id_current = 0x50u;
    b->adc_fm_smeter = 53u; /* ~S3 idle noise floor */
    b->dsp.state.smeter_raw = smeter_strength_to_dsp_raw(53u);
    b->panel_adc_an0 = 0x80u;

    b->slices_per_ms = 16u;
    b->main_insns_per_slice = 2003u;
    b->panel_insns_per_slice = 2003u;

    {
        struct h8sx_bus mbus;
        struct h8sx_bus pbus;
        zero_mem(&mbus, sizeof(mbus));
        zero_mem(&pbus, sizeof(pbus));
        mbus.ctx = b;
        mbus.read8 = main_read8;
        mbus.write8 = main_write8;
        mbus.write16 = main_write16;
        pbus.ctx = b;
        pbus.read8 = panel_read8;
        pbus.write8 = panel_write8;
        pbus.write16 = panel_write16;
        h8sx_init(&b->main_mcu.cpu, mbus);
        h8sx_init(&b->panel_mcu.cpu, pbus);
    }
}

void ft891_board_rewire_bus(struct ft891_board *b)
{
    if (b == NULL) {
        return;
    }
    zero_mem(&b->main_mcu.cpu.bus, sizeof(b->main_mcu.cpu.bus));
    zero_mem(&b->panel_mcu.cpu.bus, sizeof(b->panel_mcu.cpu.bus));
    b->main_mcu.cpu.bus.ctx = b;
    b->main_mcu.cpu.bus.read8 = main_read8;
    b->main_mcu.cpu.bus.write8 = main_write8;
    b->main_mcu.cpu.bus.write16 = main_write16;
    b->panel_mcu.cpu.bus.ctx = b;
    b->panel_mcu.cpu.bus.read8 = panel_read8;
    b->panel_mcu.cpu.bus.write8 = panel_write8;
    b->panel_mcu.cpu.bus.write16 = panel_write16;
}

void ft891_board_load_main_flash(struct ft891_board *b, const uint8_t *buf, size_t len)
{
    size_t i;
    size_t n = (buf != NULL && len < FT891_FLASH_SIZE) ? len : (buf != NULL ? FT891_FLASH_SIZE : 0u);
    for (i = 0; i < n; ++i) {
        b->main_mcu.flash[i] = buf[i];
    }
    for (; i < FT891_FLASH_SIZE; ++i) {
        b->main_mcu.flash[i] = 0xffu;
    }
}

void ft891_board_load_panel_flash(struct ft891_board *b, const uint8_t *buf, size_t len)
{
    size_t i;
    size_t n = (buf != NULL && len < FT891_FLASH_SIZE) ? len : (buf != NULL ? FT891_FLASH_SIZE : 0u);
    for (i = 0; i < n; ++i) {
        b->panel_mcu.flash[i] = buf[i];
    }
    for (; i < FT891_FLASH_SIZE; ++i) {
        b->panel_mcu.flash[i] = 0xffu;
    }
}

void ft891_board_reset(struct ft891_board *b)
{
    zero_mem(b->main_mcu.ram, sizeof(b->main_mcu.ram));
    zero_mem(b->main_mcu.io_ext, sizeof(b->main_mcu.io_ext));
    zero_mem(b->main_mcu.io, sizeof(b->main_mcu.io));
    zero_mem(b->panel_mcu.ram, sizeof(b->panel_mcu.ram));
    zero_mem(b->panel_mcu.io_ext, sizeof(b->panel_mcu.io_ext));
    zero_mem(b->panel_mcu.io, sizeof(b->panel_mcu.io));

    /* Idle SPI Port F lines high (CS=1, SCK=1) */
    b->main_mcu.io[IO_PFDR - FT891_IO_BASE] = (uint8_t)(FT891_FRAM_PIN_CS | FT891_FRAM_PIN_SCK);
    ft891_fram_reset_bus(&b->fram);
    ft891_dsp_init(&b->dsp);

    sci_reset(&b->main_sci5);
    sci_reset(&b->panel_sci4);
    sci_reset(&b->main_sci2);
    sci_reset(&b->main_sci4);
    sci_reset(&b->main_sci6);
    wdt_reset_runtime(&b->main_mcu.wdt);
    wdt_reset_runtime(&b->panel_mcu.wdt);
    fc50_reset_runtime(&b->fc50);

    b->cat_out_head = 0u;
    b->cat_out_tail = 0u;
    b->cat_out_count = 0u;
    b->sim_ms = 0u;
    b->lcd_write_count = 0u;
    b->main_tpu0_pending = 0u;
    b->panel_tpu3_pending = 0u;

    {
        struct h8sx_bus mbus;
        struct h8sx_bus pbus;
        zero_mem(&mbus, sizeof(mbus));
        zero_mem(&pbus, sizeof(pbus));
        mbus.ctx = b;
        mbus.read8 = main_read8;
        mbus.write8 = main_write8;
        mbus.write16 = main_write16;
        pbus.ctx = b;
        pbus.read8 = panel_read8;
        pbus.write8 = panel_write8;
        pbus.write16 = panel_write16;
        h8sx_init(&b->main_mcu.cpu, mbus);
        h8sx_init(&b->panel_mcu.cpu, pbus);
    }
    h8sx_reset(&b->main_mcu.cpu);
    h8sx_reset(&b->panel_mcu.cpu);
}

static void pump_wires(struct ft891_board *b)
{
    uint8_t byte_val = 0u;

    /* MAIN SCI5 -> PANEL SCI4 */
    while (sci_pop_tx(&b->main_sci5, &byte_val)) {
        (void)sci_push_rx(&b->panel_sci4, byte_val);
    }
    /* PANEL SCI4 -> MAIN SCI5 */
    while (sci_pop_tx(&b->panel_sci4, &byte_val)) {
        (void)sci_push_rx(&b->main_sci5, byte_val);
    }
    /* MAIN SCI2 <-> DSP mock */
    while (sci_pop_tx(&b->main_sci2, &byte_val)) {
        ft891_dsp_rx_byte(&b->dsp, byte_val);
    }
    while (ft891_dsp_pop_tx(&b->dsp, &byte_val)) {
        (void)sci_push_rx(&b->main_sci2, byte_val);
    }
    /* MAIN SCI4 -> Host CAT ring */
    while (sci_pop_tx(&b->main_sci4, &byte_val)) {
        if (b->cat_out_count < FT891_CAT_FIFO_SIZE) {
            b->cat_out[b->cat_out_tail] = byte_val;
            b->cat_out_tail = (uint16_t)((b->cat_out_tail + 1u) % FT891_CAT_FIFO_SIZE);
            b->cat_out_count++;
        }
    }
    /* MAIN SCI6 <-> Virtual FC-50 external tuner */
    if (b->fc50.attached && !b->fc50.announced && (b->main_sci6.scr & SCI_SCR_RE) != 0u) {
        b->fc50.announced = 1u;
        fc50_push_tx(&b->fc50, 0xa1u);
    }
    while (sci_pop_tx(&b->main_sci6, &byte_val)) {
        fc50_rx_byte(&b->fc50, byte_val);
    }
    while (fc50_pop_tx(&b->fc50, &byte_val)) {
        (void)sci_push_rx(&b->main_sci6, byte_val);
    }
}

static void latch_1ms_timers(struct ft891_board *b)
{
    /* MAIN TPU0 TGI0A (vector 88) */
    if ((b->main_mcu.io[IO_TSTR - FT891_IO_BASE] & 0x01u) != 0u
        && (b->main_mcu.io[IO_TIER_0 - FT891_IO_BASE] & 0x01u) != 0u) {
        b->main_tpu0_pending = 1u;
    } else {
        b->main_tpu0_pending = 0u;
    }

    /* PANEL TPU3 TGI3A (vector 101) */
    if ((b->panel_mcu.io[IO_TSTR - FT891_IO_BASE] & 0x08u) != 0u
        && (b->panel_mcu.io[IO_TIER_3 - FT891_IO_BASE] & 0x01u) != 0u) {
        b->panel_tpu3_pending = 1u;
    } else {
        b->panel_tpu3_pending = 0u;
    }
}

static void service_pending_timers(struct ft891_board *b)
{
    if (b->main_tpu0_pending != 0u) {
        if ((b->main_mcu.io[IO_TSTR - FT891_IO_BASE] & 0x01u) == 0u
            || (b->main_mcu.io[IO_TIER_0 - FT891_IO_BASE] & 0x01u) == 0u) {
            b->main_tpu0_pending = 0u;
        } else {
            uint8_t prio = mcu_irq_prio(&b->main_mcu, IPR_OFF_TPU0, 4u);
            if (h8sx_irq(&b->main_mcu.cpu, VEC_TGI0A, prio)) {
                b->main_tpu0_pending = 0u;
            } else if (b->main_mcu.cpu.status == H8SX_OK) {
                uint32_t i;
                for (i = 0u; i < IRQ_UNMASK_RETRY_STEPS; ++i) {
                    if (h8sx_step(&b->main_mcu.cpu) != H8SX_OK) {
                        break;
                    }
                    if ((b->main_mcu.io[IO_TSTR - FT891_IO_BASE] & 0x01u) == 0u
                        || (b->main_mcu.io[IO_TIER_0 - FT891_IO_BASE] & 0x01u) == 0u) {
                        b->main_tpu0_pending = 0u;
                        break;
                    }
                    prio = mcu_irq_prio(&b->main_mcu, IPR_OFF_TPU0, 4u);
                    if (h8sx_irq(&b->main_mcu.cpu, VEC_TGI0A, prio)) {
                        b->main_tpu0_pending = 0u;
                        break;
                    }
                }
            }
        }
    }

    if (b->panel_tpu3_pending != 0u) {
        if ((b->panel_mcu.io[IO_TSTR - FT891_IO_BASE] & 0x08u) == 0u
            || (b->panel_mcu.io[IO_TIER_3 - FT891_IO_BASE] & 0x01u) == 0u) {
            b->panel_tpu3_pending = 0u;
        } else {
            uint8_t prio = mcu_irq_prio(&b->panel_mcu, IPR_OFF_TPU3, 0u);
            if (h8sx_irq(&b->panel_mcu.cpu, VEC_TGI3A, prio)) {
                b->panel_tpu3_pending = 0u;
            } else if (b->panel_mcu.cpu.status == H8SX_OK) {
                uint32_t i;
                for (i = 0u; i < IRQ_UNMASK_RETRY_STEPS; ++i) {
                    if (h8sx_step(&b->panel_mcu.cpu) != H8SX_OK) {
                        break;
                    }
                    if ((b->panel_mcu.io[IO_TSTR - FT891_IO_BASE] & 0x08u) == 0u
                        || (b->panel_mcu.io[IO_TIER_3 - FT891_IO_BASE] & 0x01u) == 0u) {
                        b->panel_tpu3_pending = 0u;
                        break;
                    }
                    prio = mcu_irq_prio(&b->panel_mcu, IPR_OFF_TPU3, 0u);
                    if (h8sx_irq(&b->panel_mcu.cpu, VEC_TGI3A, prio)) {
                        b->panel_tpu3_pending = 0u;
                        break;
                    }
                }
            }
        }
    }
}

int ft891_board_step_ms(struct ft891_board *b, uint32_t ms)
{
    uint32_t t;
    uint32_t slices = b->slices_per_ms ? b->slices_per_ms : 16u;
    uint32_t m_insns = b->main_insns_per_slice ? b->main_insns_per_slice : 2003u;
    uint32_t p_insns = b->panel_insns_per_slice ? b->panel_insns_per_slice : 2003u;

    for (t = 0; t < ms; ++t) {
        uint32_t s;
        latch_1ms_timers(b);

        for (s = 0; s < slices; ++s) {
            service_pending_timers(b);
            if (cpu_faulted(&b->main_mcu.cpu) || cpu_faulted(&b->panel_mcu.cpu)) {
                return -1;
            }
            (void)h8sx_run(&b->main_mcu.cpu, m_insns);
            (void)h8sx_run(&b->panel_mcu.cpu, p_insns);
            if (cpu_faulted(&b->main_mcu.cpu) || cpu_faulted(&b->panel_mcu.cpu)) {
                return -1;
            }

            pump_wires(b);
            sci_service(&b->main_mcu, &b->main_sci5);
            sci_service(&b->main_mcu, &b->main_sci2);
            sci_service(&b->main_mcu, &b->main_sci4);
            sci_service(&b->main_mcu, &b->main_sci6);
            sci_service(&b->panel_mcu, &b->panel_sci4);
            if (cpu_faulted(&b->main_mcu.cpu) || cpu_faulted(&b->panel_mcu.cpu)) {
                return -1;
            }
        }

        b->sim_ms++;
        fc50_tick_ms(&b->fc50);
        {
            int main_wdt_fault = wdt_tick_ms(&b->main_mcu);
            int panel_wdt_fault = wdt_tick_ms(&b->panel_mcu);
            if (main_wdt_fault != 0 || panel_wdt_fault != 0) {
                return -1;
            }
        }
    }

    return 0;
}

void ft891_board_set_key(struct ft891_board *b, uint32_t key_id, int pressed)
{
    if (key_id >= FT891_KEY_COUNT) {
        return;
    }
    if (pressed) {
        b->key_mask |= (1u << key_id);
    } else {
        b->key_mask &= ~(1u << key_id);
    }
}

void ft891_board_turn_main_dial(struct ft891_board *b, int32_t delta)
{
    b->enc1_count = (uint16_t)(b->enc1_count + (uint16_t)(uint32_t)delta);
}

void ft891_board_turn_multi(struct ft891_board *b, int32_t delta)
{
    /* On PANEL 01-01, clockwise MULTI rotation decrements TPU2 TCNT (4 counts/detent);
     * expose positive delta = clockwise / increment / scroll-down. */
    b->enc2_count = (uint16_t)(b->enc2_count - (uint16_t)((uint32_t)delta * 4u));
}

void ft891_board_turn_enc3(struct ft891_board *b, int32_t delta)
{
    b->enc3_count = (uint16_t)(b->enc3_count + (uint16_t)(uint32_t)delta);
}

void ft891_board_set_af_pot(struct ft891_board *b, uint8_t val)
{
    b->panel_adc_an0 = val;
}

void ft891_board_set_ptt(struct ft891_board *b, int mic_ptt, int data_ptt)
{
    b->mic_ptt = mic_ptt ? 1u : 0u;
    b->data_ptt = data_ptt ? 1u : 0u;
}

void ft891_board_set_cw_key(struct ft891_board *b, int dot, int dash, int tx_req)
{
    b->cw_dot = dot ? 1u : 0u;
    b->cw_dash = dash ? 1u : 0u;
    b->tx_req = tx_req ? 1u : 0u;
}

void ft891_board_set_fc50(struct ft891_board *b, int attached, uint32_t wait_ms)
{
    uint8_t prev = b->fc50.attached;
    b->fc50.attached = attached ? 1u : 0u;
    b->fc50.wait_ms = wait_ms;
    if (!b->fc50.attached) {
        b->fc50.rx_len = 0u;
        b->fc50.wait_active = 0u;
        b->fc50.announced = 0u;
        b->fc50.pending_done_ms = 0u;
        b->fc50.tx_head = 0u;
        b->fc50.tx_tail = 0u;
        b->fc50.tx_count = 0u;
    } else if (!prev) {
        b->fc50.announced = 0u;
    }
}

void ft891_board_set_rf_scope(struct ft891_board *b, int enabled)
{
    b->rf_scope_enabled = enabled ? 1u : 0u;
}

void ft891_board_set_wdt_timeout(struct ft891_board *b,
                                 uint32_t main_timeout_ms,
                                 uint32_t panel_timeout_ms)
{
    b->main_mcu.wdt.timeout_ms = main_timeout_ms;
    b->panel_mcu.wdt.timeout_ms = panel_timeout_ms;
}

void ft891_board_set_meters(struct ft891_board *b,
                            uint8_t smeter_raw,
                            uint8_t vdd_adc,
                            uint8_t fwd_power_adc,
                            uint8_t rev_power_adc,
                            uint8_t alc_adc,
                            uint8_t id_adc,
                            uint8_t tx_comp_raw)
{
    b->dsp.state.smeter_raw = smeter_strength_to_dsp_raw(smeter_raw);
    b->dsp.state.tx_comp_raw = tx_comp_raw;
    b->adc_fm_smeter = smeter_raw;
    b->adc_vdd = vdd_adc;
    b->adc_fwd_power = fwd_power_adc;
    b->adc_rev_power = rev_power_adc;
    b->adc_alc = alc_adc;
    b->adc_id_current = id_adc;
}

size_t ft891_board_cat_write(struct ft891_board *b, const uint8_t *data, size_t len)
{
    size_t i;
    if (data == NULL) {
        return 0u;
    }
    for (i = 0; i < len; ++i) {
        if (!sci_push_rx(&b->main_sci4, data[i])) {
            break;
        }
    }
    return i;
}

size_t ft891_board_cat_read(struct ft891_board *b, uint8_t *out, size_t max_len)
{
    size_t n = 0;
    if (out == NULL) {
        return 0u;
    }
    while (n < max_len && b->cat_out_count > 0u) {
        out[n++] = b->cat_out[b->cat_out_head];
        b->cat_out_head = (uint16_t)((b->cat_out_head + 1u) % FT891_CAT_FIFO_SIZE);
        b->cat_out_count--;
    }
    return n;
}

const uint8_t *ft891_board_lcd_framebuffer(const struct ft891_board *b)
{
    return &b->panel_mcu.ram[FT891_LCD_FB_ADDR - FT891_RAM_BASE];
}

uint8_t ft891_board_panel_leds(const struct ft891_board *b)
{
    return b->panel_mcu.io[IO_PANEL_LEDS - FT891_IO_BASE];
}

uint16_t ft891_board_sidetone_hz(const struct ft891_board *b)
{
    const struct ft891_mcu *m = &b->main_mcu;
    uint16_t step;
    if ((m->io[IO_TIER_3 - FT891_IO_BASE] & 0x01u) == 0u) {
        return 0u;
    }
    if (m->ram[0x2471u] == 2u) { /* sidetone_env_state == decay/stopped */
        return 0u;
    }
    step = (uint16_t)(((uint16_t)m->ram[0x2462u] << 8) | m->ram[0x2463u]);
    if (step == 0u) {
        return 0u;
    }
    return (uint16_t)(((uint32_t)step * 10840u + 32768u) >> 16);
}

uint8_t ft891_board_read_main_ram(const struct ft891_board *b, uint32_t addr)
{
    if (addr < FT891_RAM_BASE || addr >= FT891_RAM_BASE + FT891_RAM_SIZE) {
        return 0u;
    }
    return b->main_mcu.ram[addr - FT891_RAM_BASE];
}

uint8_t ft891_board_read_panel_ram(const struct ft891_board *b, uint32_t addr)
{
    if (addr < FT891_RAM_BASE || addr >= FT891_RAM_BASE + FT891_RAM_SIZE) {
        return 0u;
    }
    return b->panel_mcu.ram[addr - FT891_RAM_BASE];
}
