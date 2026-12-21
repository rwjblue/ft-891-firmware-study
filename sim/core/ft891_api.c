/*
 * Flat C ABI wrapper over sim/core/ft891_board.h for shared-library frontends.
 * Clean-room MIT C99 implementation.
 */
#include "ft891_api.h"

#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#include "c674x_aot.h"
#include "ft891_board.h"

struct ft891_sim_hash128 {
    uint64_t h1;
    uint64_t h2;
};

struct ft891_sim_dsp_pcm {
    int32_t *rx_pairs;
    size_t rx_count;
    size_t rx_pos;
    int32_t *tx_pairs;
    size_t tx_count;
    size_t tx_cap;
    uint8_t tx_capture_enabled;
    uint8_t tx_oom;
};

struct ft891_sim {
    struct ft891_board board;
    struct ft891_dsp_board *dsp_board; /* Lazily allocated when DSP firmware is loaded */
    uint8_t *dsp_dvs_nor;              /* Lazily allocated 2.5 MiB DVS NOR backing (allow_dvs_flash) */
    struct c674x_aot *dsp_aot;         /* Native Tier 3 AOT handle (auto-attached unless no_aot) */
    struct ft891_sim_dsp_pcm dsp_pcm;
    uint8_t dsp_no_aot;
    uint8_t dsp_allow_dvs_flash;
    uint8_t dsp_fail_on_overrun;
    uint8_t has_executed;
    uint8_t obs_enabled;
    uint8_t obs_fram_enabled;
    uint8_t obs_overflow;
    uint8_t obs_has_last_snap;
    uint8_t obs_stepped_since_snap;
    uint32_t obs_epoch;
    struct ft891_sim_hash128 *obs_ckpt_hashes;
    size_t obs_ckpt_count;
    size_t obs_ckpt_capacity;
    struct ft891_sim_hash128 obs_last_nonram_hash;
    struct h8sx_obs_rule main_rules[FT891_SIM_OBS_MAX_RULES];
    size_t main_rule_count;
    struct h8sx_obs_rule panel_rules[FT891_SIM_OBS_MAX_RULES];
    size_t panel_rule_count;
    struct h8sx_observer main_obs;
    struct h8sx_observer panel_obs;
    struct ft891_fram_observer fram_obs;
    struct ft891_sim_obs_event *obs_events;
    size_t obs_capacity;
    size_t obs_count;
    uint64_t obs_emitted;
    uint64_t obs_total_matched;
    uint64_t obs_dropped;
};

static struct ft891_sim_hash128 sim_hash_range(const uint8_t *buf,
                                               size_t len,
                                               size_t skip_off,
                                               size_t skip_len)
{
    uint64_t h1 = 0xcbf29ce484222325ULL;
    uint64_t h2 = 0x84222325cbf29ce4ULL;
    size_t i;
    for (i = 0u; i < len; ++i) {
        if (skip_len > 0u && i >= skip_off && i < skip_off + skip_len) {
            continue;
        }
        h1 ^= (uint64_t)buf[i];
        h1 *= 0x100000001b3ULL;
        h2 ^= (uint64_t)buf[i] + (uint64_t)(i & 0xffu);
        h2 *= 0x9e3779b97f4a7c15ULL;
        h2 ^= h2 >> 29;
    }
    struct ft891_sim_hash128 out = { h1, h2 };
    return out;
}

static int sim_hash_eq(struct ft891_sim_hash128 a, struct ft891_sim_hash128 b)
{
    return a.h1 == b.h1 && a.h2 == b.h2;
}

static void sim_obs_append(struct ft891_sim *sim, struct ft891_sim_obs_event *ev)
{
    ev->seq = sim->obs_total_matched;
    ev->sim_ms = sim->board.sim_ms;
    ev->epoch = sim->obs_epoch;
    sim->obs_total_matched++;
    if (sim->obs_events == NULL || sim->obs_count >= sim->obs_capacity) {
        sim->obs_dropped++;
        sim->obs_overflow = 1u;
        return;
    }
    sim->obs_events[sim->obs_count++] = *ev;
    sim->obs_emitted++;
}

static void sim_on_cpu_event(void *ctx, const struct h8sx_obs_event *src, size_t count)
{
    struct ft891_sim *sim = (struct ft891_sim *)ctx;
    size_t i;
    if (sim == NULL || !sim->obs_enabled) {
        return;
    }
    for (i = 0u; i < count; ++i) {
        struct ft891_sim_obs_event ev;
        unsigned r;
        memset(&ev, 0, sizeof(ev));
        ev.insn = src[i].insn;
        ev.fg_insn = src[i].fg_insn;
        ev.pc = src[i].pc;
        ev.addr = src[i].addr;
        ev.value = src[i].value;
        for (r = 0u; r < 8u; ++r) {
            ev.er[r] = src[i].er[r];
        }
        ev.irq_depth = src[i].irq_depth;
        ev.aux = src[i].aux;
        ev.board = src[i].board;
        ev.kind = src[i].kind;
        ev.width = src[i].width;
        ev.ccr = src[i].ccr;
        ev.exr = src[i].exr;
        ev.flags = src[i].flags;
        sim_obs_append(sim, &ev);
    }
}

static void sim_on_fram_event(void *ctx, const struct ft891_fram_event *src)
{
    struct ft891_sim *sim = (struct ft891_sim *)ctx;
    struct ft891_sim_obs_event ev;
    if (sim == NULL || !sim->obs_enabled || !sim->obs_fram_enabled) {
        return;
    }
    memset(&ev, 0, sizeof(ev));
    ev.insn = src->insn;
    ev.fg_insn = src->fg_insn;
    ev.pc = src->pc;
    ev.addr = (uint32_t)src->fram_addr;
    ev.value = (uint32_t)src->value;
    ev.old_value = (uint32_t)src->old_value;
    ev.initiator_pc = src->initiator_pc;
    ev.tx_id = src->tx_id;
    ev.irq_depth = src->irq_depth;
    ev.board = FT891_SIM_OBS_BOARD_FRAM;
    ev.kind = (uint8_t)(100u + src->kind);
    ev.width = 1u;
    ev.flags = src->flags;
    sim_obs_append(sim, &ev);
}

struct ft891_sim *ft891_sim_create(void)
{
    struct ft891_sim *sim = (struct ft891_sim *)calloc(1, sizeof(*sim));
    if (sim != NULL) {
        ft891_board_init(&sim->board);
    }
    return sim;
}

static int32_t sim_clamp_s24(int32_t v)
{
    if (v > 8388607) return 8388607;
    if (v < -8388608) return -8388608;
    return v;
}

static void sim_dsp_audio_rx_cb(void *ctx, int32_t *slot0, int32_t *slot1)
{
    struct ft891_sim *sim = (struct ft891_sim *)ctx;
    if (sim->dsp_pcm.rx_pairs != NULL && sim->dsp_pcm.rx_pos < sim->dsp_pcm.rx_count) {
        size_t idx = sim->dsp_pcm.rx_pos++;
        *slot0 = sim->dsp_pcm.rx_pairs[idx * 2u];
        *slot1 = sim->dsp_pcm.rx_pairs[idx * 2u + 1u];
    } else {
        *slot0 = 0;
        *slot1 = 0;
    }
}

static void sim_dsp_audio_tx_cb(void *ctx, int32_t slot0, int32_t slot1)
{
    struct ft891_sim *sim = (struct ft891_sim *)ctx;
    if (!sim->dsp_pcm.tx_capture_enabled || sim->dsp_pcm.tx_oom) {
        return;
    }
    if (sim->dsp_pcm.tx_count >= sim->dsp_pcm.tx_cap) {
        size_t new_cap = (sim->dsp_pcm.tx_cap == 0u) ? 4096u : (sim->dsp_pcm.tx_cap * 2u);
        int32_t *grown;
        if (new_cap < sim->dsp_pcm.tx_cap || new_cap > SIZE_MAX / (2u * sizeof(int32_t))) {
            sim->dsp_pcm.tx_oom = 1u;
            return;
        }
        grown = (int32_t *)realloc(sim->dsp_pcm.tx_pairs, new_cap * 2u * sizeof(int32_t));
        if (grown == NULL) {
            sim->dsp_pcm.tx_oom = 1u;
            return;
        }
        sim->dsp_pcm.tx_pairs = grown;
        sim->dsp_pcm.tx_cap = new_cap;
    }
    sim->dsp_pcm.tx_pairs[sim->dsp_pcm.tx_count * 2u] = sim_clamp_s24(slot0);
    sim->dsp_pcm.tx_pairs[sim->dsp_pcm.tx_count * 2u + 1u] = sim_clamp_s24(slot1);
    sim->dsp_pcm.tx_count++;
}

static void sim_sync_dsp_audio_callbacks(struct ft891_sim *sim)
{
    if (sim == NULL || sim->board.dsp == NULL) {
        return;
    }
    ft891_dsp_board_set_audio_callbacks(
        sim->board.dsp,
        sim,
        sim->dsp_pcm.rx_pairs != NULL ? sim_dsp_audio_rx_cb : NULL,
        sim->dsp_pcm.tx_capture_enabled ? sim_dsp_audio_tx_cb : NULL);
}

static int sim_ensure_dsp_attached(struct ft891_sim *sim)
{
    if (sim->dsp_board == NULL) {
        sim->dsp_board = (struct ft891_dsp_board *)calloc(1u, sizeof(*sim->dsp_board));
        if (sim->dsp_board == NULL) {
            return 0;
        }
        ft891_dsp_board_init(sim->dsp_board);
    }
    if (sim->board.dsp != sim->dsp_board) {
        ft891_board_attach_dsp(&sim->board, sim->dsp_board);
    }
    return 1;
}

static void sim_sync_dsp_dvs_nor(struct ft891_sim *sim)
{
    if (sim == NULL || sim->board.dsp == NULL) {
        return;
    }
    ft891_dsp_board_set_dvs_flash_guard(sim->board.dsp, sim->dsp_allow_dvs_flash ? 0 : 1);
    if (sim->dsp_allow_dvs_flash) {
        if (sim->dsp_dvs_nor == NULL) {
            sim->dsp_dvs_nor = (uint8_t *)malloc(FT891_DSP_DVS_NOR_SIZE);
            if (sim->dsp_dvs_nor != NULL) {
                memset(sim->dsp_dvs_nor, 0xff, FT891_DSP_DVS_NOR_SIZE);
            }
        }
        if (sim->dsp_dvs_nor != NULL) {
            ft891_dsp_board_attach_dvs_nor(sim->board.dsp,
                                           sim->dsp_dvs_nor,
                                           FT891_DSP_DVS_NOR_SIZE);
            ft891_dsp_board_set_dvs_cfi(sim->board.dsp, 1);
        }
    } else {
        ft891_dsp_board_set_dvs_cfi(sim->board.dsp, 0);
    }
}

static void sim_refresh_dsp_aot(struct ft891_sim *sim)
{
    if (sim->dsp_aot != NULL) {
        c674x_aot_destroy(sim->dsp_aot);
        sim->dsp_aot = NULL;
    }
    if (sim->board.dsp == NULL) {
        return;
    }
    sim_sync_dsp_dvs_nor(sim);
    sim_sync_dsp_audio_callbacks(sim);
    if (!sim->dsp_no_aot && c674x_aot_supported()) {
        struct c674x_aot_options opts;
        memset(&opts, 0, sizeof(opts));
        opts.entry_pc = sim->board.dsp_entry_pc;
        sim->dsp_aot = c674x_aot_attach(&sim->board.dsp->cpu, &opts);
    }
}

void ft891_sim_destroy(struct ft891_sim *sim)
{
    if (sim != NULL) {
        ft891_sim_observer_disable(sim);
        if (sim->dsp_aot != NULL) {
            c674x_aot_destroy(sim->dsp_aot);
            sim->dsp_aot = NULL;
        }
        free(sim->dsp_board);
        sim->dsp_board = NULL;
        free(sim->dsp_dvs_nor);
        sim->dsp_dvs_nor = NULL;
        free(sim->dsp_pcm.rx_pairs);
        free(sim->dsp_pcm.tx_pairs);
        free(sim);
    }
}

void ft891_sim_load_main(struct ft891_sim *sim, const uint8_t *buf, size_t len)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_load_main_flash(&sim->board, buf, len);
}

void ft891_sim_load_panel(struct ft891_sim *sim, const uint8_t *buf, size_t len)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_load_panel_flash(&sim->board, buf, len);
}

int ft891_sim_load_dsp_bin(struct ft891_sim *sim,
                           const uint8_t *buf,
                           size_t len,
                           uint32_t entry_pc)
{
    if (sim == NULL || buf == NULL || len == 0u) {
        return 0;
    }
    if (!sim_ensure_dsp_attached(sim)) {
        return 0;
    }
    if (sim->dsp_aot != NULL) {
        c674x_aot_destroy(sim->dsp_aot);
        sim->dsp_aot = NULL;
    }
    if (!ft891_board_load_dsp_bin(&sim->board, buf, len, entry_pc)) {
        return 0;
    }
    sim_refresh_dsp_aot(sim);
    return 1;
}

int ft891_sim_load_dsp_dat(struct ft891_sim *sim, const uint8_t *dat, size_t len)
{
    if (sim == NULL || dat == NULL || len == 0u) {
        return 0;
    }
    if (!sim_ensure_dsp_attached(sim)) {
        return 0;
    }
    if (sim->dsp_aot != NULL) {
        c674x_aot_destroy(sim->dsp_aot);
        sim->dsp_aot = NULL;
    }
    if (!ft891_board_load_dsp_dat(&sim->board, dat, len)) {
        return 0;
    }
    sim_refresh_dsp_aot(sim);
    return 1;
}

void ft891_sim_detach_dsp(struct ft891_sim *sim)
{
    if (sim == NULL) {
        return;
    }
    if (sim->dsp_aot != NULL) {
        c674x_aot_destroy(sim->dsp_aot);
        sim->dsp_aot = NULL;
    }
    ft891_board_detach_dsp(&sim->board);
}

void ft891_sim_set_dsp_options(struct ft891_sim *sim,
                               int enable_aot,
                               int allow_dvs_flash,
                               int fail_on_overrun)
{
    uint8_t next_no_aot;
    if (sim == NULL) {
        return;
    }
    next_no_aot = enable_aot ? 0u : 1u;
    sim->dsp_allow_dvs_flash = allow_dvs_flash ? 1u : 0u;
    sim->dsp_fail_on_overrun = fail_on_overrun ? 1u : 0u;
    if (sim->board.dsp != NULL) {
        sim_sync_dsp_dvs_nor(sim);
        if (next_no_aot != sim->dsp_no_aot) {
            sim->dsp_no_aot = next_no_aot;
            sim_refresh_dsp_aot(sim);
        }
    } else {
        sim->dsp_no_aot = next_no_aot;
    }
}

int ft891_sim_set_dsp_audio_rx_pcm(struct ft891_sim *sim,
                                   const int32_t *interleaved_pairs,
                                   size_t frame_count)
{
    if (sim == NULL) {
        return 0;
    }
    free(sim->dsp_pcm.rx_pairs);
    sim->dsp_pcm.rx_pairs = NULL;
    sim->dsp_pcm.rx_count = 0u;
    sim->dsp_pcm.rx_pos = 0u;
    if (interleaved_pairs != NULL && frame_count > 0u) {
        int32_t *copy;
        if (frame_count > SIZE_MAX / (2u * sizeof(int32_t))) {
            return 0;
        }
        copy = (int32_t *)malloc(frame_count * 2u * sizeof(int32_t));
        if (copy == NULL) {
            return 0;
        }
        memcpy(copy, interleaved_pairs, frame_count * 2u * sizeof(int32_t));
        sim->dsp_pcm.rx_pairs = copy;
        sim->dsp_pcm.rx_count = frame_count;
    }
    sim_sync_dsp_audio_callbacks(sim);
    return 1;
}

void ft891_sim_set_dsp_audio_tx_capture(struct ft891_sim *sim, int enable)
{
    if (sim == NULL) {
        return;
    }
    sim->dsp_pcm.tx_capture_enabled = enable ? 1u : 0u;
    if (!enable) {
        sim->dsp_pcm.tx_count = 0u;
        sim->dsp_pcm.tx_oom = 0u;
    }
    sim_sync_dsp_audio_callbacks(sim);
}

size_t ft891_sim_drain_dsp_audio_tx_pcm(struct ft891_sim *sim,
                                        int32_t *out_pairs,
                                        size_t max_frames)
{
    size_t n;
    if (sim == NULL || sim->dsp_pcm.tx_count == 0u) {
        return 0u;
    }
    if (out_pairs == NULL || max_frames == 0u) {
        return sim->dsp_pcm.tx_count;
    }
    n = (sim->dsp_pcm.tx_count < max_frames) ? sim->dsp_pcm.tx_count : max_frames;
    memcpy(out_pairs, sim->dsp_pcm.tx_pairs, n * 2u * sizeof(int32_t));
    if (n < sim->dsp_pcm.tx_count) {
        memmove(sim->dsp_pcm.tx_pairs,
                sim->dsp_pcm.tx_pairs + n * 2u,
                (sim->dsp_pcm.tx_count - n) * 2u * sizeof(int32_t));
    }
    sim->dsp_pcm.tx_count -= n;
    return n;
}

void ft891_sim_reset(struct ft891_sim *sim)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_reset(&sim->board);
    sim->has_executed = 0u;
    sim->obs_stepped_since_snap = 1u;
    if (sim->obs_enabled) {
        sim->obs_epoch++;
        h8sx_set_observer(&sim->board.main_mcu.cpu,
                          sim->main_rule_count > 0u ? &sim->main_obs : NULL);
        h8sx_set_observer(&sim->board.panel_mcu.cpu,
                          sim->panel_rule_count > 0u ? &sim->panel_obs : NULL);
        sim->board.fram.observer = sim->obs_fram_enabled ? &sim->fram_obs : NULL;
    }
}

int ft891_sim_step_ms(struct ft891_sim *sim, uint32_t ms)
{
    int rc;
    if (sim == NULL) {
        return FT891_SIM_STEP_FAULT;
    }
    if (ms > 0u) {
        sim->has_executed = 1u;
        sim->obs_stepped_since_snap = 1u;
    }
    rc = ft891_board_step_ms(&sim->board, ms);
    if (rc != 0) {
        return FT891_SIM_STEP_FAULT;
    }
    if (sim->dsp_fail_on_overrun && sim->board.dsp != NULL) {
        const struct ft891_dsp_board *d = sim->board.dsp;
        if (d->audio_frame_overruns > 0ULL
            || d->profile.int5_overruns > 0ULL
            || d->profile.frame4ms_overruns > 0ULL) {
            return FT891_SIM_STEP_FAULT;
        }
    }
    if (sim->obs_enabled && sim->obs_overflow) {
        return FT891_SIM_STEP_OBS_ERROR;
    }
    return FT891_SIM_STEP_OK;
}

void ft891_sim_set_key(struct ft891_sim *sim, uint32_t key_id, int pressed)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_key(&sim->board, key_id, pressed);
}

void ft891_sim_turn_main_dial(struct ft891_sim *sim, int32_t delta)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_turn_main_dial(&sim->board, delta);
}

void ft891_sim_turn_multi(struct ft891_sim *sim, int32_t delta)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_turn_multi(&sim->board, delta);
}

void ft891_sim_turn_enc3(struct ft891_sim *sim, int32_t delta)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_turn_enc3(&sim->board, delta);
}

void ft891_sim_set_af_pot(struct ft891_sim *sim, uint8_t val)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_af_pot(&sim->board, val);
}

void ft891_sim_set_ptt(struct ft891_sim *sim, int mic_ptt, int data_ptt)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_ptt(&sim->board, mic_ptt, data_ptt);
}

void ft891_sim_set_cw_key(struct ft891_sim *sim, int dot, int dash, int tx_req)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_cw_key(&sim->board, dot, dash, tx_req);
}

void ft891_sim_set_fc50(struct ft891_sim *sim, int attached, uint32_t wait_ms)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_fc50(&sim->board, attached, wait_ms);
}

void ft891_sim_set_fc50_load(struct ft891_sim *sim,
                             uint8_t antenna_swr10,
                             uint8_t matched_swr10,
                             uint32_t tune_ms)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_fc50_load(&sim->board, antenna_swr10, matched_swr10, tune_ms);
}

void ft891_sim_set_atas(struct ft891_sim *sim,
                        int attached,
                        int32_t pos_um,
                        uint8_t min_swr10,
                        uint32_t coast_ms,
                        int overcurrent)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_atas(&sim->board, attached, pos_um, min_swr10, coast_ms, overcurrent);
}

void ft891_sim_set_rf_scope(struct ft891_sim *sim, int enabled)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_rf_scope(&sim->board, enabled);
}

void ft891_sim_set_wdt_timeout(struct ft891_sim *sim,
                               uint32_t main_timeout_ms,
                               uint32_t panel_timeout_ms)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_wdt_timeout(&sim->board, main_timeout_ms, panel_timeout_ms);
}

void ft891_sim_set_meters(struct ft891_sim *sim,
                          uint8_t smeter_raw,
                          uint8_t vdd_adc,
                          uint8_t fwd_power_adc,
                          uint8_t rev_power_adc,
                          uint8_t alc_adc,
                          uint8_t id_adc,
                          uint8_t tx_comp_raw)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_meters(&sim->board, smeter_raw, vdd_adc, fwd_power_adc,
                           rev_power_adc, alc_adc, id_adc, tx_comp_raw);
}

void ft891_sim_set_dvs_playback(struct ft891_sim *sim,
                                uint32_t duration_ms,
                                uint8_t empty_mask)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_dvs_playback(&sim->board, duration_ms, empty_mask);
}

void ft891_sim_set_dvs_channel(struct ft891_sim *sim,
                               uint8_t ch,
                               uint32_t duration_ms,
                               int empty)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_set_dvs_channel(&sim->board, ch, duration_ms, empty);
}

size_t ft891_sim_cat_write(struct ft891_sim *sim, const uint8_t *data, size_t len)
{
    if (sim == NULL) {
        return 0u;
    }
    return ft891_board_cat_write(&sim->board, data, len);
}

size_t ft891_sim_cat_read(struct ft891_sim *sim, uint8_t *out, size_t max_len)
{
    if (sim == NULL) {
        return 0u;
    }
    return ft891_board_cat_read(&sim->board, out, max_len);
}

size_t ft891_sim_get_lcd(const struct ft891_sim *sim, uint8_t *out, size_t len)
{
    size_t n;
    if (sim == NULL || out == NULL || len == 0u) {
        return 0u;
    }
    n = (len < FT891_LCD_FB_SIZE) ? len : FT891_LCD_FB_SIZE;
    memcpy(out, ft891_board_lcd_framebuffer(&sim->board), n);
    return n;
}

size_t ft891_sim_get_fram(const struct ft891_sim *sim, uint8_t *out, size_t len)
{
    size_t n;
    if (sim == NULL || out == NULL || len == 0u) {
        return 0u;
    }
    n = (len < FT891_FRAM_SIZE) ? len : FT891_FRAM_SIZE;
    ft891_fram_save(&sim->board.fram, out, n);
    return n;
}

void ft891_sim_set_fram(struct ft891_sim *sim, const uint8_t *buf, size_t len)
{
    if (sim == NULL) {
        return;
    }
    ft891_fram_load(&sim->board.fram, buf, len);
}

void ft891_sim_seed_fram_power_on(struct ft891_sim *sim)
{
    if (sim == NULL) {
        return;
    }
    ft891_fram_seed_power_on(&sim->board.fram);
}

uint8_t ft891_sim_read_main_ram(const struct ft891_sim *sim, uint32_t addr)
{
    if (sim == NULL) {
        return 0u;
    }
    return ft891_board_read_main_ram(&sim->board, addr);
}

uint8_t ft891_sim_read_panel_ram(const struct ft891_sim *sim, uint32_t addr)
{
    if (sim == NULL) {
        return 0u;
    }
    return ft891_board_read_panel_ram(&sim->board, addr);
}

uint8_t ft891_sim_read_dsp_l2(const struct ft891_sim *sim, uint32_t addr)
{
    if (sim == NULL) {
        return 0u;
    }
    return ft891_board_read_dsp_l2(&sim->board, addr);
}

size_t ft891_sim_read_dsp_dvs_nor(const struct ft891_sim *sim,
                                  uint32_t addr,
                                  uint8_t *out,
                                  size_t len)
{
    if (sim == NULL || sim->board.dsp == NULL) {
        return 0u;
    }
    return ft891_dsp_board_read_dvs_nor(sim->board.dsp, addr, out, len);
}

uint8_t ft891_sim_main_io_shadow(const struct ft891_sim *sim, uint32_t addr)
{
    if (sim == NULL) {
        return 0u;
    }
    if (addr >= FT891_IO_BASE && addr < FT891_IO_BASE + FT891_IO_SIZE) {
        return sim->board.main_mcu.io[addr - FT891_IO_BASE];
    }
    if (addr >= FT891_IO_EXT_BASE && addr < FT891_IO_EXT_BASE + FT891_IO_EXT_SIZE) {
        return sim->board.main_mcu.io_ext[addr - FT891_IO_EXT_BASE];
    }
    return 0u;
}

void ft891_sim_get_status(const struct ft891_sim *sim, struct ft891_sim_status *out)
{
    const struct ft891_board *b;
    if (sim == NULL || out == NULL) {
        return;
    }
    b = &sim->board;
    memset(out, 0, sizeof(*out));
    out->sim_ms = b->sim_ms;
    out->main_pc = b->main_mcu.cpu.pc;
    out->panel_pc = b->panel_mcu.cpu.pc;
    out->main_fault_pc = b->main_mcu.cpu.fault_pc;
    out->panel_fault_pc = b->panel_mcu.cpu.fault_pc;
    out->main_fault_word = b->main_mcu.cpu.fault_word;
    out->panel_fault_word = b->panel_mcu.cpu.fault_word;
    out->main_status = b->main_mcu.cpu.status;
    out->panel_status = b->panel_mcu.cpu.status;
    out->panel_leds = ft891_board_panel_leds(b);
    out->vdd_decivolts = ft891_board_read_main_ram(b, 0xff2449u);
    out->lcd_write_count = b->lcd_write_count;
    out->fram_read_count = b->fram.read_count;
    out->fram_write_count = b->fram.write_count;
    out->sci5_tx_total = b->main_sci5.tx_total;
    out->sci4_panel_tx_total = b->panel_sci4.tx_total;
    out->main_insns = b->main_mcu.cpu.insns;
    out->panel_insns = b->panel_mcu.cpu.insns;
    out->main_wdt_kicks = b->main_mcu.wdt.kick_count;
    out->panel_wdt_kicks = b->panel_mcu.wdt.kick_count;
    out->main_wdt_max_gap_ms = b->main_mcu.wdt.max_gap_ms;
    out->panel_wdt_max_gap_ms = b->panel_mcu.wdt.max_gap_ms;
    out->main_wdt_overflows = b->main_mcu.wdt.overflow_count;
    out->panel_wdt_overflows = b->panel_mcu.wdt.overflow_count;
    out->fc50_cmd_count = b->fc50.cmd_count;
    out->main_wdt_enabled = (b->main_mcu.wdt.tcsr & 0x20u) ? 1u : 0u;
    out->panel_wdt_enabled = (b->panel_mcu.wdt.tcsr & 0x20u) ? 1u : 0u;
    out->fc50_attached = b->fc50.attached;
    out->fc50_wait_active = b->fc50.wait_active;
    out->sidetone_hz = ft891_board_sidetone_hz(b);
    out->rf_scope_enabled = b->rf_scope_enabled;
    out->fc50_matched = b->fc50.matched;
    out->fc50_bypassed = b->fc50.bypassed;
    out->fc50_swr10 = b->fc50.swr10;
    out->fc50_mem_count = b->fc50.mem_count;
    out->fc50_tune_count = b->fc50.tune_count;
    out->atas_attached = b->atas.attached;
    out->atas_motor_dir = b->atas.motor_dir;
    out->atas_swr10 = b->atas.swr10;
    out->atas_overcurrent = b->atas.overcurrent;
    out->atas_pos_um = b->atas.pos_um;
    out->atas_target_um = b->atas.target_um;
    out->atas_move_ms = b->atas.move_ms;
}

void ft891_sim_get_dsp_summary(const struct ft891_sim *sim, struct ft891_sim_dsp_summary *out)
{
    const struct ft891_dsp_state *s;
    size_t i;
    if (sim == NULL || out == NULL) {
        return;
    }
    s = &sim->board.dsp_mock.state;
    memset(out, 0, sizeof(*out));
    out->version_major = s->version_major;
    out->version_minor = s->version_minor;
    out->link_ready = s->link_ready;
    out->tx_active = s->tx_active;
    out->rx_mode = s->rx_mode;
    out->tx_mode = s->tx_mode;
    out->agc_enable = s->agc_enable;
    out->agc_mode = s->agc_mode;
    for (i = 0; i < 7u; ++i) {
        out->width_code[i] = s->width_code[i];
    }
    out->rx_if_shift = s->rx_if_shift;
    out->tx_if_shift = s->tx_if_shift;
    out->cw_pitch_10hz = s->cw_pitch_10hz;
    out->dnr_level = s->dnr_level;
    out->auto_notch = s->auto_notch;
    out->manual_notch = s->manual_notch;
    out->contour_freq = s->contour_freq;
    out->contour_level = s->contour_level;
    out->contour_width = s->contour_width;
    out->apf = s->apf;
    out->nb_cfg = s->nb_cfg;
    out->nb_level = s->nb_level;
    out->tx_proc_level = s->tx_proc_level;
    out->cmd_count = s->cmd_count;
    out->poll_count = s->poll_count;
}

void ft891_sim_get_dsp_rt_status(const struct ft891_sim *sim,
                                 struct ft891_sim_dsp_rt_status *out)
{
    const struct ft891_dsp_board *d;
    if (out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    if (sim == NULL || sim->board.dsp == NULL) {
        return;
    }
    d = sim->board.dsp;
    out->attached = 1u;
    out->in_reset = sim->board.dsp_in_reset;
    out->cpu_status = d->cpu.status;
    out->reached_main = d->reached_main;
    out->aot_active = (d->cpu.aot_run != NULL) ? 1u : 0u;
    if (sim->dsp_aot != NULL) {
        struct c674x_aot_stats st;
        c674x_aot_get_stats(sim->dsp_aot, &st);
        out->aot_cache_hit = st.cache_hit ? 1u : 0u;
    }
    out->dvs_flash_guard = d->dvs_flash_guard;
    out->dvs_guard_trip = d->dvs_guard_trip;
    out->pc = d->cpu.pc;
    out->fault_pc = d->cpu.fault_pc;
    out->fault_addr = d->cpu.fault_addr;
    out->dvs_guard_pc = d->dvs_guard_pc;
    out->dvs_guard_addr = d->dvs_guard_addr;
    out->total_cycles = d->cpu.cycle;
    out->active_cycles = d->cpu.active_cycles;
    out->idle_cycles = d->cpu.idle_cycles;
    out->megpd_sleep_cycles = d->megpd_sleep_cycles;
    out->packets_executed = d->cpu.packets_executed;
    out->int5_frames = d->int5_frames;
    out->audio_frames_published = d->audio_frames_published;
    out->audio_frames_consumed = d->audio_frames_consumed;
    out->audio_frame_overruns = d->audio_frame_overruns;
    out->emifa_writes = d->emifa_writes;
    out->emifa_sbl_faults = d->emifa_sbl_faults;
    out->uart_rx_count = d->uart_rx_count;
    out->uart_tx_count = d->uart_tx_count;
    out->spi1_transfers = d->spi1_transfers;
    out->int5_count = d->profile.int5_count;
    out->int5_cycles_min = d->profile.int5_cycles_min;
    out->int5_cycles_max = d->profile.int5_cycles_max;
    out->int5_cycles_sum = d->profile.int5_cycles_sum;
    out->int5_overruns = d->profile.int5_overruns;
    out->frame4ms_count = d->profile.frame4ms_count;
    out->frame4ms_active_min = d->profile.frame4ms_active_min;
    out->frame4ms_active_max = d->profile.frame4ms_active_max;
    out->frame4ms_active_sum = d->profile.frame4ms_active_sum;
    out->frame4ms_overruns = d->profile.frame4ms_overruns;
    out->gp1_0_high_cycles = d->profile.gp1_0_high_cycles;
    out->gp1_1_high_cycles = d->profile.gp1_1_high_cycles;
    out->tx_audio_blocks = d->tx_audio_blocks;
    out->tx_audio_checksum = d->tx_audio_checksum;
}

void ft891_sim_get_rx_filter(const struct ft891_sim *sim, struct ft891_sim_rx_filter *out)
{
    const struct ft891_dsp_mock *d;
    if (sim == NULL || out == NULL) {
        return;
    }
    d = &sim->board.dsp_mock;
    out->rebuilds = d->filter_rebuilds;
    out->width_op = d->filter_op;
    out->width_code = d->filter_op ? d->filter_code : 0u;
}

void ft891_sim_get_dvs_state(const struct ft891_sim *sim, struct ft891_sim_dvs_state *out)
{
    const struct ft891_dsp_mock *d;
    unsigned i;
    if (sim == NULL || out == NULL) {
        return;
    }
    d = &sim->board.dsp_mock;
    out->mode = d->dvs_mode;
    out->active_ch = d->dvs_active_ch;
    out->empty_mask = d->dvs_empty_mask;
    out->_pad = 0u;
    out->elapsed_ms = d->dvs_elapsed_ms;
    out->remaining_ms = d->dvs_remaining_ms;
    out->event_seq = d->dvs_event_seq;
    for (i = 0u; i < FT891_DSP_DVS_CHANNELS; ++i) {
        out->duration_ms[i] = d->dvs_duration_ms[i];
    }
}

size_t ft891_sim_get_dsp_log(const struct ft891_sim *sim,
                             struct ft891_sim_dsp_cmd *out,
                             size_t max_entries)
{
    const struct ft891_dsp_mock *d;
    size_t total;
    size_t count;
    size_t start;
    size_t i;

    if (sim == NULL || out == NULL || max_entries == 0u) {
        return 0u;
    }
    d = &sim->board.dsp_mock;
    total = d->log_total;
    count = (total < FT891_DSP_LOG_SIZE) ? total : FT891_DSP_LOG_SIZE;
    if (count > max_entries) {
        count = max_entries;
    }
    /* Return the most recent `count` commands in chronological order. */
    start = (d->log_head + FT891_DSP_LOG_SIZE - count) % FT891_DSP_LOG_SIZE;
    for (i = 0; i < count; ++i) {
        const struct ft891_dsp_cmd_entry *src = &d->log[(start + i) % FT891_DSP_LOG_SIZE];
        out[i].op = src->op;
        out[i].lo = src->lo;
        out[i].hi = src->hi;
        out[i]._pad = 0u;
        out[i].arg = src->arg;
        out[i]._pad2 = 0u;
    }
    return count;
}

size_t ft891_sim_state_size(void)
{
    return sizeof(struct ft891_board);
}

size_t ft891_sim_snapshot(const struct ft891_sim *sim, uint8_t *out, size_t len)
{
    size_t main_bus_off;
    size_t panel_bus_off;
    size_t main_obs_off;
    size_t panel_obs_off;
    size_t fram_obs_off;
    size_t dsp_ptr_off;
    if (sim == NULL || out == NULL || len < sizeof(sim->board)) {
        return 0u;
    }
    if (sim->board.dsp != NULL) {
        /* Snapshot only covers struct ft891_board (dual-MCU); reject Tri-MCU until DSP state is serialized. */
        return 0u;
    }
    memcpy(out, &sim->board, sizeof(sim->board));
    /* Scrub all host-specific pointers in the serialized snapshot. */
    main_bus_off = offsetof(struct ft891_board, main_mcu) + offsetof(struct ft891_mcu, cpu) +
                   offsetof(struct h8sx_cpu, bus);
    panel_bus_off = offsetof(struct ft891_board, panel_mcu) + offsetof(struct ft891_mcu, cpu) +
                    offsetof(struct h8sx_cpu, bus);
    main_obs_off = offsetof(struct ft891_board, main_mcu) + offsetof(struct ft891_mcu, cpu) +
                   offsetof(struct h8sx_cpu, observer);
    panel_obs_off = offsetof(struct ft891_board, panel_mcu) + offsetof(struct ft891_mcu, cpu) +
                    offsetof(struct h8sx_cpu, observer);
    fram_obs_off = offsetof(struct ft891_board, fram) + offsetof(struct ft891_fram, observer);
    dsp_ptr_off = offsetof(struct ft891_board, dsp);
    memset(out + main_bus_off, 0, sizeof(struct h8sx_bus));
    memset(out + panel_bus_off, 0, sizeof(struct h8sx_bus));
    memset(out + main_obs_off, 0, sizeof(struct h8sx_observer *));
    memset(out + panel_obs_off, 0, sizeof(struct h8sx_observer *));
    memset(out + fram_obs_off, 0, sizeof(struct ft891_fram_observer *));
    memset(out + dsp_ptr_off, 0, sizeof(struct ft891_dsp_board *));
    return sizeof(sim->board);
}

int ft891_sim_restore(struct ft891_sim *sim, const uint8_t *buf, size_t len)
{
    if (sim == NULL || buf == NULL || len != sizeof(sim->board)) {
        return -1;
    }
    if (sim->board.dsp != NULL) {
        /* Reject restoring a dual-MCU board snapshot into a Tri-MCU session with an attached DSP. */
        return -1;
    }
    if (sim->obs_enabled) {
        /* Reject observed restore until epoch, image, and observer state can be restored consistently. */
        return FT891_SIM_STEP_OBS_ERROR;
    }
    memcpy(&sim->board, buf, sizeof(sim->board));
    sim->board.dsp = NULL;
    sim->board.main_mcu.cpu.observer = NULL;
    sim->board.panel_mcu.cpu.observer = NULL;
    sim->board.fram.observer = NULL;
    ft891_board_rewire_bus(&sim->board);
    sim->has_executed = 1u;
    return 0;
}

int ft891_sim_observer_enable(struct ft891_sim *sim,
                              const struct ft891_sim_obs_rule *rules,
                              size_t rule_count,
                              size_t max_events,
                              int observe_fram)
{
    size_t i;
    size_t m_cnt = 0u;
    size_t p_cnt = 0u;
    struct ft891_sim_obs_event *buf = NULL;

    if (sim == NULL) {
        return -1;
    }
    /* Observed sessions must start from cold boot before any execution or snapshot restore. */
    if (sim->has_executed) {
        return -1;
    }
    if (rule_count > FT891_SIM_OBS_MAX_RULES || max_events > FT891_SIM_OBS_HARD_MAX_EVENTS) {
        return -1;
    }
    if (rule_count > 0u && rules == NULL) {
        return -1;
    }

    for (i = 0u; i < rule_count; ++i) {
        const struct ft891_sim_obs_rule *r = &rules[i];
        uint32_t valid_flags = H8SX_OBS_WATCH_READ | H8SX_OBS_WATCH_WRITE | H8SX_OBS_WATCH_EXC
                               | H8SX_OBS_WATCH_VECTOR | H8SX_OBS_WATCH_DEST | H8SX_OBS_WATCH_ORIGIN
                               | H8SX_OBS_WATCH_CONTROL | H8SX_OBS_WATCH_CONTROL_ALL;
        uint32_t mem_kinds = H8SX_OBS_WATCH_READ | H8SX_OBS_WATCH_WRITE
                             | H8SX_OBS_WATCH_EXC | H8SX_OBS_WATCH_VECTOR;
        uint32_t mem_dirs = H8SX_OBS_WATCH_DEST | H8SX_OBS_WATCH_ORIGIN;
        int needs_range = (r->flags != H8SX_OBS_WATCH_CONTROL_ALL);
        if (r->board != FT891_SIM_OBS_BOARD_MAIN && r->board != FT891_SIM_OBS_BOARD_PANEL) {
            return -1;
        }
        if (r->flags == 0u || (r->flags & ~valid_flags) != 0u) {
            return -1;
        }
        if (((r->flags & mem_kinds) != 0u) != ((r->flags & mem_dirs) != 0u)) {
            return -1;
        }
        if (needs_range && (r->lo >= r->hi || r->hi > 0x01000000u)) {
            return -1;
        }
        if (r->board == FT891_SIM_OBS_BOARD_MAIN) {
            m_cnt++;
        } else {
            p_cnt++;
        }
    }

    if (max_events > 0u) {
        buf = (struct ft891_sim_obs_event *)calloc(max_events, sizeof(*buf));
        if (buf == NULL) {
            return -1;
        }
    }

    ft891_sim_observer_disable(sim);
    sim->main_rule_count = 0u;
    sim->panel_rule_count = 0u;
    for (i = 0u; i < rule_count; ++i) {
        struct h8sx_obs_rule hr;
        hr.lo = rules[i].lo;
        hr.hi = rules[i].hi;
        hr.flags = rules[i].flags;
        if (rules[i].board == FT891_SIM_OBS_BOARD_MAIN) {
            sim->main_rules[sim->main_rule_count++] = hr;
        } else {
            sim->panel_rules[sim->panel_rule_count++] = hr;
        }
    }
    (void)m_cnt;
    (void)p_cnt;

    sim->obs_events = buf;
    sim->obs_capacity = max_events;
    sim->obs_count = 0u;
    sim->obs_emitted = 0u;
    sim->obs_total_matched = 0u;
    sim->obs_dropped = 0u;
    sim->obs_overflow = 0u;
    sim->obs_epoch = 1u;
    sim->obs_enabled = 1u;
    sim->obs_fram_enabled = observe_fram ? 1u : 0u;
    free(sim->obs_ckpt_hashes);
    sim->obs_ckpt_hashes = NULL;
    sim->obs_ckpt_count = 0u;
    sim->obs_ckpt_capacity = 0u;
    sim->obs_has_last_snap = 0u;
    sim->obs_stepped_since_snap = 1u;

    h8sx_obs_init(&sim->main_obs,
                  H8SX_OBS_BOARD_MAIN,
                  sim->main_rules,
                  sim->main_rule_count,
                  NULL,
                  0u,
                  ~(uint64_t)0u);
    sim->main_obs.on_flush = sim_on_cpu_event;
    sim->main_obs.on_flush_ctx = sim;
    h8sx_set_observer(&sim->board.main_mcu.cpu,
                      sim->main_rule_count > 0u ? &sim->main_obs : NULL);

    h8sx_obs_init(&sim->panel_obs,
                  H8SX_OBS_BOARD_PANEL,
                  sim->panel_rules,
                  sim->panel_rule_count,
                  NULL,
                  0u,
                  ~(uint64_t)0u);
    sim->panel_obs.on_flush = sim_on_cpu_event;
    sim->panel_obs.on_flush_ctx = sim;
    h8sx_set_observer(&sim->board.panel_mcu.cpu,
                      sim->panel_rule_count > 0u ? &sim->panel_obs : NULL);

    sim->fram_obs.on_event = sim_on_fram_event;
    sim->fram_obs.ctx = sim;
    sim->board.fram.observer = sim->obs_fram_enabled ? &sim->fram_obs : NULL;
    return 0;
}

void ft891_sim_observer_disable(struct ft891_sim *sim)
{
    if (sim == NULL) {
        return;
    }
    h8sx_set_observer(&sim->board.main_mcu.cpu, NULL);
    h8sx_set_observer(&sim->board.panel_mcu.cpu, NULL);
    sim->board.fram.observer = NULL;
    free(sim->obs_events);
    sim->obs_events = NULL;
    sim->obs_capacity = 0u;
    sim->obs_count = 0u;
    sim->obs_enabled = 0u;
    sim->obs_fram_enabled = 0u;
    sim->obs_overflow = 0u;
    sim->main_rule_count = 0u;
    sim->panel_rule_count = 0u;
    free(sim->obs_ckpt_hashes);
    sim->obs_ckpt_hashes = NULL;
    sim->obs_ckpt_count = 0u;
    sim->obs_ckpt_capacity = 0u;
    sim->obs_has_last_snap = 0u;
    sim->obs_stepped_since_snap = 1u;
}

void ft891_sim_observer_status(const struct ft891_sim *sim,
                               struct ft891_sim_obs_status *out)
{
    if (out == NULL) {
        return;
    }
    memset(out, 0, sizeof(*out));
    out->version = FT891_SIM_OBS_ABI_VERSION;
    if (sim == NULL) {
        return;
    }
    out->epoch = sim->obs_epoch;
    out->capacity = (uint64_t)sim->obs_capacity;
    out->buffered = (uint64_t)sim->obs_count;
    out->emitted = sim->obs_emitted;
    out->total_matched = sim->obs_total_matched;
    out->dropped = sim->obs_dropped;
    out->enabled = sim->obs_enabled;
    out->overflow = sim->obs_overflow;
    out->fram_enabled = sim->obs_fram_enabled;
}

size_t ft891_sim_observer_drain(struct ft891_sim *sim,
                                struct ft891_sim_obs_event *out,
                                size_t max_entries)
{
    size_t n;
    if (sim == NULL || out == NULL || max_entries == 0u || sim->obs_count == 0u) {
        return 0u;
    }
    n = sim->obs_count < max_entries ? sim->obs_count : max_entries;
    memcpy(out, sim->obs_events, n * sizeof(*out));
    if (n < sim->obs_count) {
        memmove(sim->obs_events,
                sim->obs_events + n,
                (sim->obs_count - n) * sizeof(*out));
    }
    sim->obs_count -= n;
    return n;
}

size_t ft891_sim_observer_snapshot_checkpoint(struct ft891_sim *sim,
                                              uint8_t *out,
                                              size_t len)
{
    size_t written;
    size_t ram_off;
    size_t ram_len;
    size_t i;
    int seen = 0;
    struct ft891_sim_hash128 full_hash;
    if (sim == NULL || !sim->obs_enabled) {
        return 0u;
    }
    written = ft891_sim_snapshot(sim, out, len);
    if (written == 0u) {
        return 0u;
    }
    full_hash = sim_hash_range(out, written, 0u, 0u);
    for (i = 0u; i < sim->obs_ckpt_count; ++i) {
        if (sim_hash_eq(sim->obs_ckpt_hashes[i], full_hash)) {
            seen = 1;
            break;
        }
    }
    if (!seen) {
        if (sim->obs_ckpt_count == sim->obs_ckpt_capacity) {
            size_t new_cap = sim->obs_ckpt_capacity == 0u ? 64u : sim->obs_ckpt_capacity * 2u;
            struct ft891_sim_hash128 *grown;
            if (new_cap < sim->obs_ckpt_capacity || new_cap > SIZE_MAX / sizeof(*grown)) {
                return 0u;
            }
            grown = (struct ft891_sim_hash128 *)realloc(
                sim->obs_ckpt_hashes, new_cap * sizeof(*grown));
            if (grown == NULL) {
                return 0u;
            }
            sim->obs_ckpt_hashes = grown;
            sim->obs_ckpt_capacity = new_cap;
        }
        sim->obs_ckpt_hashes[sim->obs_ckpt_count++] = full_hash;
    }
    ram_off = offsetof(struct ft891_board, main_mcu.ram);
    ram_len = sizeof(sim->board.main_mcu.ram);
    sim->obs_last_nonram_hash = sim_hash_range(out, written, ram_off, ram_len);
    sim->obs_has_last_snap = 1u;
    sim->obs_stepped_since_snap = 0u;
    return written;
}

int ft891_sim_observer_restore_checkpoint(struct ft891_sim *sim,
                                          const uint8_t *buf,
                                          size_t len)
{
    struct ft891_sim_hash128 full_hash;
    size_t i;
    int proven = 0;
    if (sim == NULL || buf == NULL || len != sizeof(sim->board)) {
        return -1;
    }
    if (!sim->obs_enabled || sim->board.dsp != NULL) {
        return -1;
    }
    /* Only restore checkpoints captured from identical MAIN and PANEL flash images. */
    if (memcmp(sim->board.main_mcu.flash,
               buf + offsetof(struct ft891_board, main_mcu.flash),
               sizeof(sim->board.main_mcu.flash)) != 0 ||
        memcmp(sim->board.panel_mcu.flash,
               buf + offsetof(struct ft891_board, panel_mcu.flash),
               sizeof(sim->board.panel_mcu.flash)) != 0) {
        return FT891_SIM_STEP_OBS_ERROR;
    }
    /* Verify checkpoint provenance: must have been captured during this observed session
     * (or be an immediate in-place MAIN RAM edit of the most recent checkpoint). */
    full_hash = sim_hash_range(buf, len, 0u, 0u);
    for (i = 0u; i < sim->obs_ckpt_count; ++i) {
        if (sim_hash_eq(sim->obs_ckpt_hashes[i], full_hash)) {
            proven = 1;
            break;
        }
    }
    if (!proven && sim->obs_has_last_snap && !sim->obs_stepped_since_snap) {
        size_t ram_off = offsetof(struct ft891_board, main_mcu.ram);
        size_t ram_len = sizeof(sim->board.main_mcu.ram);
        struct ft891_sim_hash128 nonram = sim_hash_range(buf, len, ram_off, ram_len);
        if (sim_hash_eq(nonram, sim->obs_last_nonram_hash)) {
            proven = 1;
        }
    }
    if (!proven) {
        return FT891_SIM_STEP_OBS_ERROR;
    }
    memcpy(&sim->board, buf, sizeof(sim->board));
    sim->board.dsp = NULL;
    sim->board.main_mcu.cpu.observer = NULL;
    sim->board.panel_mcu.cpu.observer = NULL;
    sim->board.fram.observer = NULL;
    ft891_board_rewire_bus(&sim->board);

    sim->obs_count = 0u;
    sim->obs_overflow = 0u;
    sim->obs_epoch++;
    sim->obs_stepped_since_snap = 0u;
    h8sx_set_observer(&sim->board.main_mcu.cpu,
                      sim->main_rule_count > 0u ? &sim->main_obs : NULL);
    h8sx_set_observer(&sim->board.panel_mcu.cpu,
                      sim->panel_rule_count > 0u ? &sim->panel_obs : NULL);
    sim->board.fram.observer = sim->obs_fram_enabled ? &sim->fram_obs : NULL;
    sim->has_executed = 1u;
    return 0;
}
