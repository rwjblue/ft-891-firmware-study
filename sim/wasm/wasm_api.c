/*
 * Freestanding WebAssembly (wasm32) entry points for the client-side FT-891
 * virtual radio simulator web demo.
 *
 * Hosts 2 independent dual-MCU radio slots (0 = Stock, 1 = Patched) in static
 * linear memory with zero libc runtime dependencies.
 *
 * Clean-room MIT C99 implementation.
 */
#include <stddef.h>
#include <stdint.h>

#include "ft891_board.h"

#if defined(__wasm__)
#  define WASM_EXPORT __attribute__((visibility("default")))
#else
#  define WASM_EXPORT
#endif

#define WASM_NUM_SLOTS 2u

static struct ft891_board g_boards[WASM_NUM_SLOTS];
static struct ft891_dsp_board g_wasm_dsp;
static uint8_t g_wasm_dsp_dat_buf[FT891_DSP_L2_SIZE];
static uint8_t g_wasm_dsp_inited = 0u;

struct ft891_dsp_board *ft891_wasm_dsp_board(void);

struct ft891_dsp_board *ft891_wasm_dsp_board(void)
{
    if (!g_wasm_dsp_inited) {
        ft891_dsp_board_init(&g_wasm_dsp);
        g_wasm_dsp_inited = 1u;
    }
    return &g_wasm_dsp;
}

static struct ft891_board *slot_board(uint32_t slot)
{
    if (slot >= WASM_NUM_SLOTS) {
        return NULL;
    }
    return &g_boards[slot];
}

WASM_EXPORT uint32_t wasm_slot_count(void)
{
    return WASM_NUM_SLOTS;
}

WASM_EXPORT void wasm_init(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_init(b);
    }
}

WASM_EXPORT uint8_t *wasm_main_flash_ptr(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? b->main_mcu.flash : NULL;
}

WASM_EXPORT uint8_t *wasm_panel_flash_ptr(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? b->panel_mcu.flash : NULL;
}

WASM_EXPORT uint8_t *wasm_fram_ptr(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? b->fram.data : NULL;
}

WASM_EXPORT const uint8_t *wasm_lcd_ptr(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? ft891_board_lcd_framebuffer(b) : NULL;
}

WASM_EXPORT uint32_t wasm_flash_size(void)
{
    return FT891_FLASH_SIZE;
}

WASM_EXPORT uint32_t wasm_fram_size(void)
{
    return FT891_FRAM_SIZE;
}

WASM_EXPORT uint32_t wasm_lcd_size(void)
{
    return FT891_LCD_FB_SIZE;
}

WASM_EXPORT uint32_t wasm_dsp_l2_size(void)
{
    return FT891_DSP_L2_SIZE;
}

WASM_EXPORT uint32_t wasm_board_sizeof(void)
{
    return (uint32_t)sizeof(struct ft891_board);
}

WASM_EXPORT uint32_t wasm_dsp_board_sizeof(void)
{
    return (uint32_t)sizeof(struct ft891_dsp_board);
}

WASM_EXPORT uint8_t *wasm_dsp_l2_ptr(void)
{
    return ft891_wasm_dsp_board()->l2_ram;
}

WASM_EXPORT uint8_t *wasm_dsp_dat_ptr(void)
{
    return g_wasm_dsp_dat_buf;
}

static void detach_dsp_from_other_slots(uint32_t keep_slot)
{
    uint32_t i;
    for (i = 0u; i < WASM_NUM_SLOTS; ++i) {
        if (i != keep_slot && g_boards[i].dsp == &g_wasm_dsp) {
            ft891_board_detach_dsp(&g_boards[i]);
        }
    }
}

WASM_EXPORT int32_t wasm_load_dsp_bin(uint32_t slot, uint32_t len, uint32_t entry_pc)
{
    struct ft891_board *b = slot_board(slot);
    struct ft891_dsp_board *d;
    if (b == NULL || len == 0u || len > FT891_DSP_L2_SIZE) {
        return 0;
    }
    d = ft891_wasm_dsp_board();
    detach_dsp_from_other_slots(slot);
    ft891_board_attach_dsp(b, d);
    return ft891_board_load_dsp_bin(b, d->l2_ram, (size_t)len, entry_pc);
}

WASM_EXPORT int32_t wasm_load_dsp_dat(uint32_t slot, uint32_t len)
{
    struct ft891_board *b = slot_board(slot);
    struct ft891_dsp_board *d;
    int ok;
    if (b == NULL || len == 0u || len > sizeof(g_wasm_dsp_dat_buf)) {
        return 0;
    }
    d = ft891_wasm_dsp_board();
    detach_dsp_from_other_slots(slot);
    ft891_board_attach_dsp(b, d);
    ok = ft891_board_load_dsp_dat(b, g_wasm_dsp_dat_buf, (size_t)len);
    if (!ok) {
        ft891_board_detach_dsp(b);
    }
    return ok;
}

WASM_EXPORT void wasm_detach_dsp(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_detach_dsp(b);
    }
}

WASM_EXPORT void wasm_dsp_set_dvs_flash_guard(uint32_t slot, int32_t enabled)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL && b->dsp != NULL) {
        ft891_dsp_board_set_dvs_flash_guard(b->dsp, enabled ? 1 : 0);
    }
}

WASM_EXPORT uint32_t wasm_read_dsp_l2(uint32_t slot, uint32_t addr)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? (uint32_t)ft891_board_read_dsp_l2(b, addr) : 0u;
}

WASM_EXPORT void wasm_reset(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_reset(b);
    }
}

WASM_EXPORT void wasm_power_cycle(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_fram_seed_power_on(&b->fram);
        ft891_board_reset(b);
    }
}

WASM_EXPORT void wasm_seed_fram_power_on(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_fram_seed_power_on(&b->fram);
    }
}

WASM_EXPORT int32_t wasm_step_ms(uint32_t slot, uint32_t ms)
{
    struct ft891_board *b = slot_board(slot);
    if (b == NULL) {
        return -1;
    }
    return (int32_t)ft891_board_step_ms(b, ms);
}

WASM_EXPORT void wasm_set_key(uint32_t slot, uint32_t key_id, int32_t pressed)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_key(b, key_id, pressed ? 1 : 0);
    }
}

WASM_EXPORT void wasm_turn_main_dial(uint32_t slot, int32_t delta)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_turn_main_dial(b, delta);
    }
}

WASM_EXPORT void wasm_turn_multi(uint32_t slot, int32_t delta)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_turn_multi(b, delta);
    }
}

WASM_EXPORT void wasm_turn_enc3(uint32_t slot, int32_t delta)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_turn_enc3(b, delta);
    }
}

WASM_EXPORT void wasm_set_af_pot(uint32_t slot, uint32_t val)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_af_pot(b, (uint8_t)(val & 0xffu));
    }
}

WASM_EXPORT void wasm_set_ptt(uint32_t slot, int32_t mic_ptt, int32_t data_ptt)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_ptt(b, mic_ptt ? 1 : 0, data_ptt ? 1 : 0);
    }
}

WASM_EXPORT void wasm_set_cw_key(uint32_t slot, int32_t dot, int32_t dash, int32_t tx_req)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_cw_key(b, dot ? 1 : 0, dash ? 1 : 0, tx_req ? 1 : 0);
    }
}

WASM_EXPORT void wasm_set_fc50(uint32_t slot, int32_t attached, uint32_t wait_ms)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_fc50(b, attached ? 1 : 0, wait_ms);
    }
}

WASM_EXPORT void wasm_set_fc50_load(uint32_t slot,
                                    uint32_t antenna_swr10,
                                    uint32_t matched_swr10,
                                    uint32_t tune_ms)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_fc50_load(b,
                                  (uint8_t)(antenna_swr10 & 0xffu),
                                  (uint8_t)(matched_swr10 & 0xffu),
                                  tune_ms);
    }
}

WASM_EXPORT void wasm_set_atas(uint32_t slot,
                               int32_t attached,
                               int32_t pos_um,
                               uint32_t min_swr10,
                               uint32_t coast_ms,
                               int32_t overcurrent)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_atas(b,
                             attached ? 1 : 0,
                             pos_um,
                             (uint8_t)(min_swr10 & 0xffu),
                             coast_ms,
                             overcurrent ? 1 : 0);
    }
}

WASM_EXPORT void wasm_set_rf_scope(uint32_t slot, int32_t enabled)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_rf_scope(b, enabled ? 1 : 0);
    }
}

WASM_EXPORT void wasm_set_wdt_timeout(uint32_t slot,
                                      uint32_t main_timeout_ms,
                                      uint32_t panel_timeout_ms)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_wdt_timeout(b, main_timeout_ms, panel_timeout_ms);
    }
}

WASM_EXPORT void wasm_set_meters(uint32_t slot,
                                 uint32_t smeter,
                                 uint32_t vdd_adc,
                                 uint32_t fwd_power,
                                 uint32_t rev_power,
                                 uint32_t alc,
                                 uint32_t id_cur,
                                 uint32_t tx_comp)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_meters(b,
                               (uint8_t)smeter,
                               (uint8_t)vdd_adc,
                               (uint8_t)fwd_power,
                               (uint8_t)rev_power,
                               (uint8_t)alc,
                               (uint8_t)id_cur,
                               (uint8_t)tx_comp);
    }
}

WASM_EXPORT void wasm_set_dvs_playback(uint32_t slot,
                                       uint32_t duration_ms,
                                       uint32_t empty_mask)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_dvs_playback(b, duration_ms, (uint8_t)(empty_mask & 0x1fu));
    }
}

WASM_EXPORT void wasm_set_dvs_channel(uint32_t slot,
                                      uint32_t ch,
                                      uint32_t duration_ms,
                                      int32_t empty)
{
    struct ft891_board *b = slot_board(slot);
    if (b != NULL) {
        ft891_board_set_dvs_channel(b, (uint8_t)(ch & 0xffu), duration_ms, empty ? 1 : 0);
    }
}

WASM_EXPORT int32_t wasm_cat_write_byte(uint32_t slot, uint32_t byte_val)
{
    struct ft891_board *b = slot_board(slot);
    uint8_t c = (uint8_t)(byte_val & 0xffu);
    if (b == NULL) {
        return 0;
    }
    return (int32_t)ft891_board_cat_write(b, &c, 1u);
}

WASM_EXPORT int32_t wasm_cat_read_byte(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    uint8_t c = 0u;
    if (b == NULL) {
        return -1;
    }
    if (ft891_board_cat_read(b, &c, 1u) == 0u) {
        return -1;
    }
    return (int32_t)c;
}

WASM_EXPORT uint32_t wasm_get_sim_ms(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? (uint32_t)b->sim_ms : 0u;
}

WASM_EXPORT uint32_t wasm_get_leds(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? (uint32_t)ft891_board_panel_leds(b) : 0u;
}

WASM_EXPORT uint32_t wasm_get_vdd_dv(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? (uint32_t)ft891_board_read_main_ram(b, 0xff2449u) : 0u;
}

WASM_EXPORT uint32_t wasm_get_lcd_writes(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? b->lcd_write_count : 0u;
}

WASM_EXPORT uint32_t wasm_get_main_status(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? (uint32_t)b->main_mcu.cpu.status : 0u;
}

WASM_EXPORT uint32_t wasm_get_panel_status(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? (uint32_t)b->panel_mcu.cpu.status : 0u;
}

WASM_EXPORT uint32_t wasm_get_main_fault_pc(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? b->main_mcu.cpu.fault_pc : 0u;
}

WASM_EXPORT uint32_t wasm_get_panel_fault_pc(uint32_t slot)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? b->panel_mcu.cpu.fault_pc : 0u;
}

WASM_EXPORT uint32_t wasm_read_main_ram(uint32_t slot, uint32_t addr)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? (uint32_t)ft891_board_read_main_ram(b, addr) : 0u;
}

WASM_EXPORT uint32_t wasm_read_panel_ram(uint32_t slot, uint32_t addr)
{
    struct ft891_board *b = slot_board(slot);
    return (b != NULL) ? (uint32_t)ft891_board_read_panel_ram(b, addr) : 0u;
}

/*
 * Compact DSP state field getter for JS telemetry:
 *  0=ver_major, 1=ver_minor, 2=link_ready, 3=tx_active, 4=rx_mode, 5=tx_mode,
 *  6=agc_enable, 7=agc_mode, 8=rx_if_shift, 9=cw_pitch_10hz, 10=dnr_level,
 *  11=auto_notch, 12=manual_notch, 13=contour_freq, 14=apf, 15=nb_cfg,
 *  16=nb_level, 17=cmd_count, 18=poll_count, 20..26=width_code[0..6],
 *  27=dvs_mode, 28=dvs_active_ch, 29=dvs_elapsed_ms, 30=dvs_remaining_ms,
 *  31=dvs_empty_mask, 32=dvs_event_seq, 33..37=dvs_duration_ms[0..4]
 */
WASM_EXPORT uint32_t wasm_get_dsp_field(uint32_t slot, uint32_t field_id)
{
    struct ft891_board *b = slot_board(slot);
    const struct ft891_dsp_state *s;
    if (b == NULL) {
        return 0u;
    }
    s = &b->dsp_mock.state;
    switch (field_id) {
    case 0u:  return s->version_major;
    case 1u:  return s->version_minor;
    case 2u:  return s->link_ready;
    case 3u:  return s->tx_active;
    case 4u:  return s->rx_mode;
    case 5u:  return s->tx_mode;
    case 6u:  return s->agc_enable;
    case 7u:  return s->agc_mode;
    case 8u:  return s->rx_if_shift;
    case 9u:  return s->cw_pitch_10hz;
    case 10u: return s->dnr_level;
    case 11u: return s->auto_notch;
    case 12u: return s->manual_notch;
    case 13u: return s->contour_freq;
    case 14u: return s->apf;
    case 15u: return s->nb_cfg;
    case 16u: return s->nb_level;
    case 17u: return s->cmd_count;
    case 18u: return s->poll_count;
    case 27u: return b->dsp_mock.dvs_mode;
    case 28u: return b->dsp_mock.dvs_active_ch;
    case 29u: return b->dsp_mock.dvs_elapsed_ms;
    case 30u: return b->dsp_mock.dvs_remaining_ms;
    case 31u: return b->dsp_mock.dvs_empty_mask;
    case 32u: return b->dsp_mock.dvs_event_seq;
    default:
        if (field_id >= 20u && field_id <= 26u) {
            return s->width_code[field_id - 20u];
        }
        if (field_id >= 33u && field_id <= 37u) {
            return b->dsp_mock.dvs_duration_ms[field_id - 33u];
        }
        return 0u;
    }
}

/*
 * Compact real C6746 DSP runtime/profiler/guard telemetry getter for JS:
 *  0=attached, 1=in_reset, 2=cpu_status, 3=reached_main, 4=aot_active,
 *  5=dvs_flash_guard, 6=dvs_guard_trip, 7=pc, 8=fault_pc, 9=fault_addr,
 *  10=dvs_guard_pc, 11=dvs_guard_addr, 12=total_cycles_lo, 13=total_cycles_hi,
 *  14=active_cycles_lo, 15=active_cycles_hi, 16=idle_cycles_lo, 17=idle_cycles_hi,
 *  18=megpd_sleep_cycles_lo, 19=megpd_sleep_cycles_hi, 20=int5_frames,
 *  21=audio_frames_published, 22=audio_frames_consumed, 23=audio_frame_overruns,
 *  24=emifa_writes, 25=emifa_sbl_faults, 26=uart_rx_count, 27=uart_tx_count,
 *  28=spi1_transfers, 29=int5_overruns, 30=frame4ms_overruns,
 *  31=tx_audio_blocks, 32=tx_audio_checksum_lo, 33=tx_audio_checksum_hi,
 *  34=pkt_cache_count, 35=gp1_1_high_cycles_lo, 36=gp1_1_high_cycles_hi,
 *  37=int5_cycles_max, 38=frame4ms_active_max, 39=gp1_0_high_cycles_lo,
 *  40=gp1_0_high_cycles_hi
 */
WASM_EXPORT uint32_t wasm_get_dsp_rt_field(uint32_t slot, uint32_t field_id)
{
    struct ft891_board *b = slot_board(slot);
    const struct ft891_dsp_board *d;
    if (b == NULL || b->dsp == NULL) {
        return 0u;
    }
    d = b->dsp;
    switch (field_id) {
    case 0u:  return 1u;
    case 1u:  return b->dsp_in_reset;
    case 2u:  return d->cpu.status;
    case 3u:  return d->reached_main;
    case 4u:  return (d->cpu.aot_run != NULL) ? 1u : 0u;
    case 5u:  return d->dvs_flash_guard;
    case 6u:  return d->dvs_guard_trip;
    case 7u:  return d->cpu.pc;
    case 8u:  return d->cpu.fault_pc;
    case 9u:  return d->cpu.fault_addr;
    case 10u: return d->dvs_guard_pc;
    case 11u: return d->dvs_guard_addr;
    case 12u: return (uint32_t)d->cpu.cycle;
    case 13u: return (uint32_t)(d->cpu.cycle >> 32);
    case 14u: return (uint32_t)d->cpu.active_cycles;
    case 15u: return (uint32_t)(d->cpu.active_cycles >> 32);
    case 16u: return (uint32_t)d->cpu.idle_cycles;
    case 17u: return (uint32_t)(d->cpu.idle_cycles >> 32);
    case 18u: return (uint32_t)d->megpd_sleep_cycles;
    case 19u: return (uint32_t)(d->megpd_sleep_cycles >> 32);
    case 20u: return (uint32_t)d->int5_frames;
    case 21u: return (uint32_t)d->audio_frames_published;
    case 22u: return (uint32_t)d->audio_frames_consumed;
    case 23u: return (uint32_t)d->audio_frame_overruns;
    case 24u: return (uint32_t)d->emifa_writes;
    case 25u: return (uint32_t)d->emifa_sbl_faults;
    case 26u: return (uint32_t)d->uart_rx_count;
    case 27u: return (uint32_t)d->uart_tx_count;
    case 28u: return (uint32_t)d->spi1_transfers;
    case 29u: return (uint32_t)d->profile.int5_overruns;
    case 30u: return (uint32_t)d->profile.frame4ms_overruns;
    case 31u: return (uint32_t)d->tx_audio_blocks;
    case 32u: return (uint32_t)d->tx_audio_checksum;
    case 33u: return (uint32_t)(d->tx_audio_checksum >> 32);
    case 34u: return d->pkt_cache.pkt_count;
    case 35u: return (uint32_t)d->profile.gp1_1_high_cycles;
    case 36u: return (uint32_t)(d->profile.gp1_1_high_cycles >> 32);
    case 37u: return (uint32_t)d->profile.int5_cycles_max;
    case 38u: return (uint32_t)d->profile.frame4ms_active_max;
    case 39u: return (uint32_t)d->profile.gp1_0_high_cycles;
    case 40u: return (uint32_t)(d->profile.gp1_0_high_cycles >> 32);
    default:  return 0u;
    }
}

/*
 * Compact board peripheral/watchdog/performance telemetry getter for JS:
 *   0=main_wdt_kicks, 1=panel_wdt_kicks, 2=main_wdt_max_gap_ms,
 *   3=panel_wdt_max_gap_ms, 4=main_wdt_overflows, 5=panel_wdt_overflows,
 *   6=main_wdt_enabled, 7=panel_wdt_enabled, 8=fc50_attached,
 *   9=fc50_wait_active, 10=fc50_cmd_count, 11=main_kinsns,
 *   12=panel_kinsns, 13=panel_adc_an0, 14=sidetone_hz, 15=rf_scope_enabled,
 *   16=fc50_matched, 17=fc50_bypassed, 18=fc50_swr10, 19=fc50_mem_count,
 *   20=fc50_tune_count, 21=atas_attached, 22=atas_motor_dir, 23=atas_pos_um,
 *   24=atas_target_um, 25=atas_swr10, 26=atas_overcurrent, 27=atas_move_ms
 */
WASM_EXPORT uint32_t wasm_get_board_field(uint32_t slot, uint32_t field_id)
{
    struct ft891_board *b = slot_board(slot);
    if (b == NULL) {
        return 0u;
    }
    switch (field_id) {
    case 0u:  return b->main_mcu.wdt.kick_count;
    case 1u:  return b->panel_mcu.wdt.kick_count;
    case 2u:  return b->main_mcu.wdt.max_gap_ms;
    case 3u:  return b->panel_mcu.wdt.max_gap_ms;
    case 4u:  return b->main_mcu.wdt.overflow_count;
    case 5u:  return b->panel_mcu.wdt.overflow_count;
    case 6u:  return (b->main_mcu.wdt.tcsr & 0x20u) ? 1u : 0u;
    case 7u:  return (b->panel_mcu.wdt.tcsr & 0x20u) ? 1u : 0u;
    case 8u:  return b->fc50.attached;
    case 9u:  return b->fc50.wait_active;
    case 10u: return b->fc50.cmd_count;
    case 11u: return (uint32_t)(b->main_mcu.cpu.insns / 1000u);
    case 12u: return (uint32_t)(b->panel_mcu.cpu.insns / 1000u);
    case 13u: return b->panel_adc_an0;
    case 14u: return ft891_board_sidetone_hz(b);
    case 15u: return b->rf_scope_enabled;
    case 16u: return b->fc50.matched;
    case 17u: return b->fc50.bypassed;
    case 18u: return b->fc50.swr10;
    case 19u: return b->fc50.mem_count;
    case 20u: return b->fc50.tune_count;
    case 21u: return b->atas.attached;
    case 22u: return b->atas.motor_dir;
    case 23u: return (uint32_t)b->atas.pos_um;
    case 24u: return (uint32_t)b->atas.target_um;
    case 25u: return b->atas.swr10;
    case 26u: return b->atas.overcurrent;
    case 27u: return b->atas.move_ms;
    default:  return 0u;
    }
}
