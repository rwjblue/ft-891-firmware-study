#ifndef FT891_KEY_DISPATCH_H
#define FT891_KEY_DISPATCH_H

#include <stddef.h>

/*
 * Behavioral C model of MAIN 01-10's front-panel key state machine
 * (key_dispatch_hook at 0x00ce82..0x00d013).
 *
 * Original model written from static analysis and verified differentially
 * against the stock H8SX binary in GNU sim (h8300-elf-run).
 */

/* Observed RAM bitmasks */
#define KEY_TICK_5MS_BIT          0x02u /* dial_motion_flags (0xff200d) bit 1 */
#define KEY_BOOT_READY_BIT        0x08u /* boot_link_ready_flags (0xff200e) bit 3 */
#define KEY_LOCKOUT_BIT           0x80u /* quick_dial_rounding_flags (0xff201c) bit 7 */
#define KEY_QUICK_TEARDOWN_BIT    0x10u /* quick_dial_rounding_flags (0xff201c) bit 4 */

#define KEY_EVF_SUPPRESS          0x01u /* key_event_flags (0xff200f) bit 0 */
#define KEY_EVF_MULTI             0x02u /* key_event_flags (0xff200f) bit 1 */
#define KEY_EVF_ALL_RELEASED      0x04u /* key_event_flags (0xff200f) bit 2 */
#define KEY_EVF_EDGE              0x08u /* key_event_flags (0xff200f) bit 3 */
#define KEY_EVF_TEARDOWN_BIT6     0x40u /* key_event_flags (0xff200f) bit 6 */
#define KEY_EVF_RELEASE_BIT7      0x80u /* key_event_flags (0xff200f) bit 7 */

#define KEY_RX_MUTE_TEARDOWN_MASK 0x0cu /* rx_audio_mute_flags (0xff2015) bits 3..2 */
#define KEY_TX_1750_TEARDOWN_BIT  0x02u /* tx_band_and_1750_flags (0xff201b) bit 1 */

#define KEY_BEACON_LATCH_OUT_BIT  0x01u /* cw_beacon_and_ui_flags (0xff201d) bit 0 */
#define KEY_BEACON_ACTIVE_BIT     0x02u /* cw_beacon_and_ui_flags (0xff201d) bit 1 */

#define KEY_HOLD_INITIAL_TICKS    200u  /* 0xc8 ticks (nominal 1.0 s at 5 ms tick) */

/* Simulated hook side-effect bitmask (for testing hook interactions) */
#define KEY_HOOK_SUPPRESS_ON_SHORT_RELEASE 0x01u
#define KEY_HOOK_SUPPRESS_ON_PRESS         0x02u
#define KEY_HOOK_SUPPRESS_ON_MULTI_PRESS   0x04u

/* Ordered callee event IDs observed from key_dispatch_hook */
enum key_dispatch_event {
    KEY_EV_DEBOUNCE = 1,          /* key_debounce (0x00d014) */
    KEY_EV_EDGE_SCAN = 2,         /* key_edge_scan (0x00d0bc) */
    KEY_EV_CW_SPOT_STOP = 3,      /* cw_spot_stop_if_active (0x00a5e6) */
    KEY_EV_CLEAR_TEMP_TOAST = 4,  /* multi_knob_clear_temp_toast (0x00be0a) */
    KEY_EV_CW_BEACON_STOP = 5,    /* cw_beacon_stop (0x02ac44) */
    KEY_EV_PRESS = 6,             /* key_press_dispatch (0x00d23c, hook 0x00cf28) */
    KEY_EV_LONG_HOLD = 7,         /* key_long_hold_dispatch (0x00d354, hook 0x00cf72) */
    KEY_EV_REPEAT_HOLD = 8,       /* key_repeat_hold_dispatch (0x00d3e0) */
    KEY_EV_MULTI_PRESS = 9,       /* key_multi_press_dispatch (0x00d46c, hook 0x00cf8c) */
    KEY_EV_SHORT_RELEASE = 10,    /* key_short_release_dispatch (0x00d2c8, hook 0x00cfa2) */
    KEY_EV_FINAL_RELEASE = 11,    /* key_final_release_dispatch (0x00d4f8) */
    KEY_EV_ATAS_STOP = 12,        /* atas_manual_drive_stop (0x01e566) */
    KEY_EV_APO_RESET = 13,        /* apo_timer_reset (0x02afd8) */
    KEY_EV_TXW_CLEAR = 14         /* txw_clear_if_active (0x00a182) */
};

struct key_dispatch_state {
    unsigned char dial_motion_flags;         /* 0xff200d */
    unsigned char boot_link_ready_flags;     /* 0xff200e */
    unsigned char key_event_flags;           /* 0xff200f */
    unsigned char rx_audio_mute_flags;       /* 0xff2015 */
    unsigned char tx_band_and_1750_flags;    /* 0xff201b */
    unsigned char quick_dial_rounding_flags; /* 0xff201c */
    unsigned char cw_beacon_and_ui_flags;    /* 0xff201d */
    unsigned char dispatch_state;            /* 0xff2408 */
    unsigned char active_key_code;           /* 0xff2409 */
    unsigned char key_scan_code;             /* 0xff240a */
    unsigned char key_hold_timer;            /* 0xff240b */
};

/*
 * Execute one pass of key_dispatch_hook starting from *state.
 * Writes up to max_events ordered callee IDs into events and returns the
 * total number of callee invocations emitted.
 */
size_t key_dispatch_step(struct key_dispatch_state *state,
                         unsigned char hook_flags,
                         unsigned char *events,
                         size_t max_events);

#endif
