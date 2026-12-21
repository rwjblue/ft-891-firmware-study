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

/* Real C6746 DSP runtime, profiler, and DVS guard status (populated when DSP is loaded). */
struct ft891_sim_dsp_rt_status {
    uint8_t attached;
    uint8_t in_reset;
    uint8_t cpu_status;
    uint8_t reached_main;
    uint8_t aot_active;
    uint8_t aot_cache_hit;
    uint8_t dvs_flash_guard;
    uint8_t dvs_guard_trip;
    uint32_t pc;
    uint32_t fault_pc;
    uint32_t fault_addr;
    uint32_t dvs_guard_pc;
    uint32_t dvs_guard_addr;
    uint32_t _pad0;
    uint64_t total_cycles;
    uint64_t active_cycles;
    uint64_t idle_cycles;
    uint64_t megpd_sleep_cycles;
    uint64_t packets_executed;
    uint64_t int5_frames;
    uint64_t audio_frames_published;
    uint64_t audio_frames_consumed;
    uint64_t audio_frame_overruns;
    uint64_t emifa_writes;
    uint64_t emifa_sbl_faults;
    uint64_t uart_rx_count;
    uint64_t uart_tx_count;
    uint64_t spi1_transfers;
    uint64_t int5_count;
    uint64_t int5_cycles_min;
    uint64_t int5_cycles_max;
    uint64_t int5_cycles_sum;
    uint64_t int5_overruns;
    uint64_t frame4ms_count;
    uint64_t frame4ms_active_min;
    uint64_t frame4ms_active_max;
    uint64_t frame4ms_active_sum;
    uint64_t frame4ms_overruns;
    uint64_t gp1_0_high_cycles;
    uint64_t gp1_1_high_cycles;
    uint64_t tx_audio_blocks;
    uint64_t tx_audio_checksum;
};

FT891_API struct ft891_sim *ft891_sim_create(void);
FT891_API void ft891_sim_destroy(struct ft891_sim *sim);

FT891_API void ft891_sim_load_main(struct ft891_sim *sim, const uint8_t *buf, size_t len);
FT891_API void ft891_sim_load_panel(struct ft891_sim *sim, const uint8_t *buf, size_t len);
FT891_API int ft891_sim_load_dsp_bin(struct ft891_sim *sim,
                                     const uint8_t *buf,
                                     size_t len,
                                     uint32_t entry_pc);
FT891_API int ft891_sim_load_dsp_dat(struct ft891_sim *sim, const uint8_t *dat, size_t len);
FT891_API void ft891_sim_detach_dsp(struct ft891_sim *sim);
FT891_API void ft891_sim_set_dsp_options(struct ft891_sim *sim,
                                         int enable_aot,
                                         int allow_dvs_flash,
                                         int fail_on_overrun);
FT891_API int ft891_sim_set_dsp_audio_rx_pcm(struct ft891_sim *sim,
                                             const int32_t *interleaved_pairs,
                                             size_t frame_count);
FT891_API void ft891_sim_set_dsp_audio_tx_capture(struct ft891_sim *sim, int enable);
FT891_API size_t ft891_sim_drain_dsp_audio_tx_pcm(struct ft891_sim *sim,
                                                  int32_t *out_pairs,
                                                  size_t max_frames);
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
FT891_API uint8_t ft891_sim_read_dsp_l2(const struct ft891_sim *sim, uint32_t addr);
FT891_API size_t ft891_sim_read_dsp_dvs_nor(const struct ft891_sim *sim,
                                            uint32_t addr,
                                            uint8_t *out,
                                            size_t len);

/* Raw MAIN I/O backing byte, not a bus read or a pin level. Returns zero
 * outside the two backing arrays and need not reflect modeled peripherals. */
FT891_API uint8_t ft891_sim_main_io_shadow(const struct ft891_sim *sim, uint32_t addr);

/* Telemetry snapshots */
FT891_API void ft891_sim_get_status(const struct ft891_sim *sim, struct ft891_sim_status *out);
FT891_API void ft891_sim_get_dsp_summary(const struct ft891_sim *sim, struct ft891_sim_dsp_summary *out);
FT891_API void ft891_sim_get_dsp_rt_status(const struct ft891_sim *sim,
                                           struct ft891_sim_dsp_rt_status *out);
FT891_API void ft891_sim_get_dvs_state(const struct ft891_sim *sim, struct ft891_sim_dvs_state *out);
FT891_API void ft891_sim_get_rx_filter(const struct ft891_sim *sim, struct ft891_sim_rx_filter *out);
FT891_API size_t ft891_sim_get_dsp_log(const struct ft891_sim *sim,
                                       struct ft891_sim_dsp_cmd *out,
                                       size_t max_entries);

/* Full dual-MCU board state snapshot/restore for fast isolated test resets.
 * Tri-MCU sessions with an attached DSP board are not yet supported:
 * ft891_sim_snapshot returns 0 and ft891_sim_restore returns -1 when DSP is attached. */
FT891_API size_t ft891_sim_state_size(void);
FT891_API size_t ft891_sim_snapshot(const struct ft891_sim *sim, uint8_t *out, size_t len);
FT891_API int ft891_sim_restore(struct ft891_sim *sim, const uint8_t *buf, size_t len);

/* Native opt-in dual-MCU & FRAM execution observer (excluded from WASM builds). */
#define FT891_SIM_OBS_ABI_VERSION     1u
#define FT891_SIM_OBS_MAX_RULES       256u
#define FT891_SIM_OBS_HARD_MAX_EVENTS 1048576u

#define FT891_SIM_STEP_OK         0
#define FT891_SIM_STEP_FAULT      (-1)
#define FT891_SIM_STEP_OBS_ERROR  (-2)

#define FT891_SIM_OBS_BOARD_MAIN  1u
#define FT891_SIM_OBS_BOARD_PANEL 2u
#define FT891_SIM_OBS_BOARD_FRAM  3u

/* FRAM event kinds in struct ft891_sim_obs_event (board == FT891_SIM_OBS_BOARD_FRAM) */
#define FT891_SIM_OBS_FRAM_WREN        101u
#define FT891_SIM_OBS_FRAM_WRDI        102u
#define FT891_SIM_OBS_FRAM_RDSR        103u
#define FT891_SIM_OBS_FRAM_WRSR        104u
#define FT891_SIM_OBS_FRAM_READ        105u
#define FT891_SIM_OBS_FRAM_WRITE       106u
#define FT891_SIM_OBS_FRAM_UNKNOWN_CMD 107u
#define FT891_SIM_OBS_FRAM_INCOMPLETE  108u

struct ft891_sim_obs_rule {
    uint32_t lo;
    uint32_t hi;
    uint32_t flags; /* H8SX_OBS_WATCH_* bitmask */
    uint8_t board;  /* FT891_SIM_OBS_BOARD_MAIN or FT891_SIM_OBS_BOARD_PANEL */
    uint8_t _pad[3];
};

struct ft891_sim_obs_event {
    uint64_t seq;
    uint64_t sim_ms;
    uint64_t insn;
    uint64_t fg_insn;
    uint32_t epoch;
    uint32_t pc;
    uint32_t addr;         /* mem addr, control to_pc, or FRAM byte addr */
    uint32_t value;        /* data val, call ret_pc, bra_s delay_pc, irq vec, or FRAM byte */
    uint32_t old_value;    /* FRAM prior byte/SR or FRAM initiator_pc (see aux/tx_id) */
    uint32_t initiator_pc; /* FRAM SPI CS-fall initiator PC (0 for CPU events) */
    uint32_t tx_id;        /* FRAM SPI transaction ID (0 for CPU events) */
    uint32_t er[8];        /* ER0..ER7 at control boundaries */
    uint16_t irq_depth;    /* active IRQ/trap nesting depth */
    uint16_t aux;          /* trap vec, irq priority, syscall fd */
    uint8_t board;         /* MAIN / PANEL / FRAM */
    uint8_t kind;          /* enum h8sx_obs_event_kind or FT891_SIM_OBS_FRAM_* */
    uint8_t width;         /* 1, 2, 4 for memory/FRAM; 0 for control edges */
    uint8_t ccr;
    uint8_t exr;
    uint8_t flags;         /* H8SX_OBS_FLAG_* or FT891_FRAM_FLAG_* */
    uint8_t _pad[2];
};

struct ft891_sim_obs_status {
    uint32_t version;
    uint32_t epoch;
    uint64_t capacity;
    uint64_t buffered;
    uint64_t emitted;
    uint64_t total_matched;
    uint64_t dropped;
    uint8_t enabled;
    uint8_t overflow;
    uint8_t fram_enabled;
    uint8_t _pad;
};

FT891_API int ft891_sim_observer_enable(struct ft891_sim *sim,
                                        const struct ft891_sim_obs_rule *rules,
                                        size_t rule_count,
                                        size_t max_events,
                                        int observe_fram);
FT891_API void ft891_sim_observer_disable(struct ft891_sim *sim);
FT891_API void ft891_sim_observer_status(const struct ft891_sim *sim,
                                         struct ft891_sim_obs_status *out);
FT891_API size_t ft891_sim_observer_drain(struct ft891_sim *sim,
                                          struct ft891_sim_obs_event *out,
                                          size_t max_entries);
FT891_API size_t ft891_sim_observer_snapshot_checkpoint(struct ft891_sim *sim,
                                                        uint8_t *out,
                                                        size_t len);
FT891_API int ft891_sim_observer_restore_checkpoint(struct ft891_sim *sim,
                                                    const uint8_t *buf,
                                                    size_t len);

#ifdef __cplusplus
}
#endif

#endif /* FT891_SIM_API_H */
