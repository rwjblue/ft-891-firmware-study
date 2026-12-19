/*
 * Stable flat C ABI wrapper over sim/core/ft891_board.h for shared-library
 * bindings (Python ctypes TUI, scripted multi-tick test runners, and native
 * frontends).
 *
 * Clean-room MIT C99 implementation.
 */
#ifndef FT891_SIM_API_H
#define FT891_SIM_API_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#if defined(_WIN32)
#  define FT891_API __declspec(dllexport)
#elif defined(__GNUC__) || defined(__clang__)
#  define FT891_API __attribute__((visibility("default")))
#else
#  define FT891_API
#endif

struct ft891_sim;

struct ft891_sim_status {
    uint64_t sim_ms;
    uint32_t main_pc;
    uint32_t panel_pc;
    uint32_t main_fault_pc;
    uint32_t panel_fault_pc;
    uint16_t main_fault_word;
    uint16_t panel_fault_word;
    uint8_t main_status;
    uint8_t panel_status;
    uint8_t panel_leds;
    uint8_t vdd_decivolts;
    uint32_t lcd_write_count;
    uint32_t fram_read_count;
    uint32_t fram_write_count;
    uint32_t sci5_tx_total;
    uint32_t sci4_panel_tx_total;
    uint64_t main_insns;
    uint64_t panel_insns;
    uint32_t main_wdt_kicks;
    uint32_t panel_wdt_kicks;
    uint32_t main_wdt_max_gap_ms;
    uint32_t panel_wdt_max_gap_ms;
    uint32_t main_wdt_overflows;
    uint32_t panel_wdt_overflows;
    uint32_t fc50_cmd_count;
    uint8_t main_wdt_enabled;
    uint8_t panel_wdt_enabled;
    uint8_t fc50_attached;
    uint8_t fc50_wait_active;
    uint16_t sidetone_hz;
    uint8_t rf_scope_enabled;
    uint8_t fc50_matched;
    uint8_t fc50_bypassed;
    uint8_t fc50_swr10;
    uint8_t fc50_mem_count;
    uint8_t atas_attached;
    uint8_t atas_motor_dir;
    uint8_t atas_swr10;
    uint8_t atas_overcurrent;
    uint8_t _pad_tail;
    uint32_t fc50_tune_count;
    int32_t atas_pos_um;
    int32_t atas_target_um;
    uint32_t atas_move_ms;
};

struct ft891_sim_dsp_summary {
    uint8_t version_major;
    uint8_t version_minor;
    uint8_t link_ready;
    uint8_t tx_active;
    uint8_t rx_mode;
    uint8_t tx_mode;
    uint8_t agc_enable;
    uint8_t agc_mode;
    uint16_t width_code[7];
    uint16_t rx_if_shift;
    uint16_t tx_if_shift;
    uint16_t cw_pitch_10hz;
    uint16_t dnr_level;
    uint16_t auto_notch;
    uint16_t manual_notch;
    uint16_t contour_freq;
    uint16_t contour_level;
    uint16_t contour_width;
    uint16_t apf;
    uint16_t nb_cfg;
    uint16_t nb_level;
    uint16_t tx_proc_level;
    uint32_t cmd_count;
    uint32_t poll_count;
};

/* Kept separate so existing DSP summary buffers retain their original size. */
struct ft891_sim_rx_filter {
    uint32_t rebuilds;
    uint16_t width_op; /* zero if the command stream does not establish a width */
    uint16_t width_code;
};

struct ft891_sim_dvs_state {
    uint8_t mode;          /* FT891_DSP_DVS_MODE_* */
    uint8_t active_ch;     /* 0..4, or 15 for erase-all */
    uint8_t empty_mask;    /* 5-bit mask: bit ch = 1 if empty */
    uint8_t _pad;
    uint32_t elapsed_ms;
    uint32_t remaining_ms;
    uint32_t event_seq;
    uint32_t duration_ms[5];
};

struct ft891_sim_dsp_cmd {
    uint8_t op;
    uint8_t lo;
    uint8_t hi;
    uint8_t _pad;
    uint16_t arg;
    uint16_t _pad2;
};

FT891_API struct ft891_sim *ft891_sim_create(void);
FT891_API void ft891_sim_destroy(struct ft891_sim *sim);

FT891_API void ft891_sim_load_main(struct ft891_sim *sim, const uint8_t *buf, size_t len);
FT891_API void ft891_sim_load_panel(struct ft891_sim *sim, const uint8_t *buf, size_t len);
FT891_API void ft891_sim_reset(struct ft891_sim *sim);
FT891_API int ft891_sim_step_ms(struct ft891_sim *sim, uint32_t ms);

FT891_API void ft891_sim_set_key(struct ft891_sim *sim, uint32_t key_id, int pressed);
FT891_API void ft891_sim_turn_main_dial(struct ft891_sim *sim, int32_t delta);
FT891_API void ft891_sim_turn_multi(struct ft891_sim *sim, int32_t delta);
FT891_API void ft891_sim_turn_enc3(struct ft891_sim *sim, int32_t delta);
FT891_API void ft891_sim_set_af_pot(struct ft891_sim *sim, uint8_t val);
FT891_API void ft891_sim_set_ptt(struct ft891_sim *sim, int mic_ptt, int data_ptt);
FT891_API void ft891_sim_set_cw_key(struct ft891_sim *sim, int dot, int dash, int tx_req);
FT891_API void ft891_sim_set_fc50(struct ft891_sim *sim, int attached, uint32_t wait_ms);
FT891_API void ft891_sim_set_fc50_load(struct ft891_sim *sim,
                                       uint8_t antenna_swr10,
                                       uint8_t matched_swr10,
                                       uint32_t tune_ms);
FT891_API void ft891_sim_set_atas(struct ft891_sim *sim,
                                  int attached,
                                  int32_t pos_um,
                                  uint8_t min_swr10,
                                  uint32_t coast_ms,
                                  int overcurrent);
FT891_API void ft891_sim_set_rf_scope(struct ft891_sim *sim, int enabled);
FT891_API void ft891_sim_set_wdt_timeout(struct ft891_sim *sim,
                                         uint32_t main_timeout_ms,
                                         uint32_t panel_timeout_ms);
FT891_API void ft891_sim_set_meters(struct ft891_sim *sim,
                                    uint8_t smeter_raw,
                                    uint8_t vdd_adc,
                                    uint8_t fwd_power_adc,
                                    uint8_t rev_power_adc,
                                    uint8_t alc_adc,
                                    uint8_t id_adc,
                                    uint8_t tx_comp_raw);
FT891_API void ft891_sim_set_dvs_playback(struct ft891_sim *sim,
                                          uint32_t duration_ms,
                                          uint8_t empty_mask);
FT891_API void ft891_sim_set_dvs_channel(struct ft891_sim *sim,
                                         uint8_t ch,
                                         uint32_t duration_ms,
                                         int empty);

FT891_API size_t ft891_sim_cat_write(struct ft891_sim *sim, const uint8_t *data, size_t len);
FT891_API size_t ft891_sim_cat_read(struct ft891_sim *sim, uint8_t *out, size_t max_len);

/* Copy 960-byte LCD framebuffer (6 pages x 160 cols, LSB top) into `out`. */
FT891_API size_t ft891_sim_get_lcd(const struct ft891_sim *sim, uint8_t *out, size_t len);

/* Read/write 32 KiB persistent FRAM buffer. */
FT891_API size_t ft891_sim_get_fram(const struct ft891_sim *sim, uint8_t *out, size_t len);
FT891_API void ft891_sim_set_fram(struct ft891_sim *sim, const uint8_t *buf, size_t len);
FT891_API void ft891_sim_seed_fram_power_on(struct ft891_sim *sim);

/* RAM inspection */
FT891_API uint8_t ft891_sim_read_main_ram(const struct ft891_sim *sim, uint32_t addr);
FT891_API uint8_t ft891_sim_read_panel_ram(const struct ft891_sim *sim, uint32_t addr);

/* Raw MAIN I/O backing byte, not a bus read or a pin level. Returns zero
 * outside the two backing arrays and need not reflect modeled peripherals. */
FT891_API uint8_t ft891_sim_main_io_shadow(const struct ft891_sim *sim, uint32_t addr);

/* Telemetry snapshots */
FT891_API void ft891_sim_get_status(const struct ft891_sim *sim, struct ft891_sim_status *out);
FT891_API void ft891_sim_get_dsp_summary(const struct ft891_sim *sim, struct ft891_sim_dsp_summary *out);
FT891_API void ft891_sim_get_dvs_state(const struct ft891_sim *sim, struct ft891_sim_dvs_state *out);
FT891_API void ft891_sim_get_rx_filter(const struct ft891_sim *sim, struct ft891_sim_rx_filter *out);
FT891_API size_t ft891_sim_get_dsp_log(const struct ft891_sim *sim,
                                       struct ft891_sim_dsp_cmd *out,
                                       size_t max_entries);

/* Full board state snapshot/restore for fast isolated test resets. */
FT891_API size_t ft891_sim_state_size(void);
FT891_API size_t ft891_sim_snapshot(const struct ft891_sim *sim, uint8_t *out, size_t len);
FT891_API int ft891_sim_restore(struct ft891_sim *sim, const uint8_t *buf, size_t len);

#ifdef __cplusplus
}
#endif

#endif /* FT891_SIM_API_H */
