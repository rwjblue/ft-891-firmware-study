/*
 * Flat C ABI wrapper over sim/core/ft891_board.h for shared-library frontends.
 * Clean-room MIT C99 implementation.
 */
#include "ft891_api.h"

#include <stddef.h>
#include <stdlib.h>
#include <string.h>

#include "ft891_board.h"

struct ft891_sim {
    struct ft891_board board;
};

struct ft891_sim *ft891_sim_create(void)
{
    struct ft891_sim *sim = (struct ft891_sim *)calloc(1, sizeof(*sim));
    if (sim != NULL) {
        ft891_board_init(&sim->board);
    }
    return sim;
}

void ft891_sim_destroy(struct ft891_sim *sim)
{
    free(sim);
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

void ft891_sim_reset(struct ft891_sim *sim)
{
    if (sim == NULL) {
        return;
    }
    ft891_board_reset(&sim->board);
}

int ft891_sim_step_ms(struct ft891_sim *sim, uint32_t ms)
{
    if (sim == NULL) {
        return -1;
    }
    return ft891_board_step_ms(&sim->board, ms);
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
    s = &sim->board.dsp.state;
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

void ft891_sim_get_rx_filter(const struct ft891_sim *sim, struct ft891_sim_rx_filter *out)
{
    const struct ft891_dsp_mock *d;
    if (sim == NULL || out == NULL) {
        return;
    }
    d = &sim->board.dsp;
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
    d = &sim->board.dsp;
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
    d = &sim->board.dsp;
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
    if (sim == NULL || out == NULL || len < sizeof(sim->board)) {
        return 0u;
    }
    memcpy(out, &sim->board, sizeof(sim->board));
    /* Scrub host-specific bus pointers in the serialized snapshot. */
    main_bus_off = offsetof(struct ft891_board, main_mcu) + offsetof(struct ft891_mcu, cpu) +
                   offsetof(struct h8sx_cpu, bus);
    panel_bus_off = offsetof(struct ft891_board, panel_mcu) + offsetof(struct ft891_mcu, cpu) +
                    offsetof(struct h8sx_cpu, bus);
    memset(out + main_bus_off, 0, sizeof(struct h8sx_bus));
    memset(out + panel_bus_off, 0, sizeof(struct h8sx_bus));
    return sizeof(sim->board);
}

int ft891_sim_restore(struct ft891_sim *sim, const uint8_t *buf, size_t len)
{
    if (sim == NULL || buf == NULL || len != sizeof(sim->board)) {
        return -1;
    }
    memcpy(&sim->board, buf, sizeof(sim->board));
    ft891_board_rewire_bus(&sim->board);
    return 0;
}
