/* Clean-room MIT C99 TMS320C6746 / FT-891 DSP peripheral board emulator.
 *
 * Ports the exact peripheral, DMA, interrupt, power-down (PDCCMD), dynamic SPI1,
 * UART0, Timer64P2, GPIO, ePWM1, McASP0+EDMA3CC 3 kHz audio, and EMIFA CS2
 * write-guard semantics from tests/ghidra/C674xSysEmu.java.
 *
 * Zero OS/libc runtime dependencies (freestanding C99).
 */
#ifndef FT891SIM_DSP_BOARD_H
#define FT891SIM_DSP_BOARD_H

#include <stddef.h>
#include <stdint.h>

#include "c674x.h"

#ifdef __cplusplus
extern "C" {
#endif

/* Architectural memory map (TMS320C6746 / FT-891 DSP 02-05) */
#define FT891_DSP_L2_BASE        0x11800000u
#define FT891_DSP_L2_SIZE        (256u * 1024u)
#define FT891_DSP_L2_END         (FT891_DSP_L2_BASE + FT891_DSP_L2_SIZE)

#define FT891_DSP_INTC_BASE      0x01800000u
#define FT891_DSP_PDCCMD_ADDR    0x01810000u
#define FT891_DSP_EDMA_BASE      0x01c00000u
#define FT891_DSP_PSC0_BASE      0x01c10000u
#define FT891_DSP_PLLC0_BASE     0x01c11000u
#define FT891_DSP_SYSCFG0_BASE   0x01c14000u
#define FT891_DSP_UART0_BASE     0x01c42000u
#define FT891_DSP_MCASP0_BASE    0x01d00000u
#define FT891_DSP_GPIO_BASE      0x01e26000u
#define FT891_DSP_PSC1_BASE      0x01e27000u
#define FT891_DSP_EPWM1_BASE     0x01f02000u
#define FT891_DSP_TIMER2_BASE    0x01f0c000u
#define FT891_DSP_SPI1_BASE      0x01f0e000u
#define FT891_DSP_EMIFA_CS2_BASE 0x60000000u
#define FT891_DSP_EMIFA_SBL_END  0x60180000u
#define FT891_DSP_EMIFA_CS2_END  0x60400000u

#define FT891_DSP_CPU_HZ         368640000ULL
#define FT891_DSP_SYSCLK2_HZ     (FT891_DSP_CPU_HZ / 2ULL)
#define FT891_DSP_AUDIO_PERIOD   122880ULL /* 3 kHz @ 368.64 MHz */

/* Public FT-891 DSP 02-05 RAM observation addresses (data/map/DSP-02-05/) */
#define FT891_DSP_ADDR_TX_ACTIVE         0x11825c86u
#define FT891_DSP_ADDR_AUDIO_FRAME_READY 0x11825c9cu
#define FT891_DSP_ADDR_MAIN              0x11815000u
#define FT891_DSP_ADDR_ENTRY             0x11816f00u

#define FT891_DSP_UART_FIFO_CAP  16u
#define FT891_DSP_UART_MAX_CMDS  16u
#define FT891_DSP_UART_CMD_BYTES 16u
#define FT891_DSP_DVS_STORE_CAP  256u

struct ft891_dsp_fifo {
    uint8_t buf[FT891_DSP_UART_FIFO_CAP];
    uint8_t head;
    uint8_t tail;
    uint8_t count;
};

struct ft891_dsp_uart_cmd {
    char label[32];
    uint8_t tx[FT891_DSP_UART_CMD_BYTES];
    uint8_t tx_len;
    uint8_t expected_reply;
    uint8_t reply[FT891_DSP_UART_CMD_BYTES];
    uint8_t reply_len;
    int64_t sent_cycle;
    int64_t first_reply_cycle;
    int64_t last_reply_cycle;
};

struct ft891_dsp_dvs_byte {
    uint32_t addr;
    uint8_t val;
    uint8_t valid;
};

struct ft891_dsp_board {
    struct c674x_cpu cpu;

    /* Pre-decoded halfword-indexed execute-packet cache (zero-malloc freestanding) */
    struct c674x_pkt_cache pkt_cache;

    /* 256 KiB L2 RAM (0x11800000..0x1183ffff) */
    uint8_t l2_ram[FT891_DSP_L2_SIZE];

    /* C64x+ INTC (0x01800000) */
    uint32_t intc_evtflag[4];
    uint32_t intc_evtmask[4];
    uint32_t intc_mux[4];
    uint64_t wakeups[16];

    /* PDC (0x01810000) */
    uint32_t pdccmd;
    uint64_t megpd_sleep_cycles;
    uint64_t idle_entries;
    uint64_t megpd_idle_entries;

    /* EDMA3CC (0x01c00000) */
    uint32_t edma_regs[0x1000];
    uint32_t edma_param[128u * 8u];
    uint32_t edma_eer;
    uint32_t edma_ier;
    uint32_t edma_ipr;
    uint32_t edma_emr;

    /* PSC0 / PSC1 / PLLC0 / SYSCFG0 */
    uint32_t psc0_mdctl[32];
    uint32_t psc0_mdstat[32];
    uint32_t psc1_mdctl[32];
    uint32_t psc1_mdstat[32];
    uint32_t pllc0_regs[128];
    uint32_t syscfg0_regs[128];

    /* UART0 (0x01c42000) */
    struct ft891_dsp_fifo uart_rx;
    struct ft891_dsp_fifo uart_tx;
    uint32_t uart_ier;
    uint32_t uart_fcr;
    uint32_t uart_lcr;
    uint32_t uart_mcr;
    uint32_t uart_dll;
    uint32_t uart_dlh;
    uint32_t uart_pwremu;
    uint32_t uart_mdr;
    uint8_t uart_tx_busy;
    uint8_t uart_tx_int_pending;
    uint64_t next_uart_tx_done_cycle;
    uint64_t uart_tx_count;
    uint64_t uart_rx_count;
    struct ft891_dsp_uart_cmd uart_cmds[FT891_DSP_UART_MAX_CMDS];
    uint8_t uart_cmd_count;
    int8_t active_uart_cmd;
    uint8_t next_uart_cmd;
    uint64_t next_uart_cmd_inject_cycle;
    uint64_t uart_max_reply_latency_cycles;

    /* McASP0 (0x01d00000) + 3 kHz ping-pong audio */
    uint32_t mcasp_regs[0x500];
    uint32_t mcasp_gblctl;
    uint32_t mcasp_rstat;
    uint32_t mcasp_xstat;
    uint8_t audio_stream_started;
    uint64_t next_audio_cycle;
    uint64_t int5_frames;
    uint64_t audio_frames_published;
    uint64_t audio_frames_consumed;
    uint64_t audio_frame_overruns;
    uint64_t tx_audio_blocks;
    uint64_t tx_audio_checksum;
    uint64_t rx_sample_counter;

    /* GPIO (0x01e26000) */
    uint32_t gpio_regs[64];
    uint32_t gpio_out01;
    uint32_t gpio_in01;
    uint32_t gpio_out67;
    uint32_t gpio_in67;
    uint8_t tx_toggle_enabled;
    int64_t tx_toggle_start_int5;
    int64_t tx_toggle_end_int5;
    uint8_t tx_active_observed;
    uint8_t rx_return_observed;

    /* ePWM1 (0x01f02000) */
    uint16_t epwm_regs[64];
    uint64_t epwm_cmpb_writes;
    uint16_t epwm_cmpb_last;

    /* Timer64P2 (0x01f0c000) */
    uint32_t timer2_regs[32];
    uint64_t timer2_prescale;
    uint64_t next_timer2_cycle;

    /* SPI1 (0x01f0e000) + ADC101S021 */
    uint32_t spi1_regs[32];
    uint32_t spi1_buf;
    uint32_t spi1_intvec1;
    uint64_t next_spi1_cycle;
    uint64_t spi1_transfers;
    uint64_t spi1_steady_transfers;
    int64_t spi1_first_steady_cycle;
    int64_t spi1_last_steady_cycle;
    uint64_t int7_wakeups;
    uint32_t mock_adc_sample;

    /* EMIFA CS2 (0x60000000..0x603fffff) write-guard & DVS backing */
    struct ft891_dsp_dvs_byte dvs_store[FT891_DSP_DVS_STORE_CAP];
    uint32_t dvs_store_count;
    uint64_t emifa_writes;
    uint64_t emifa_sbl_faults;

    /* Run bounds & observation */
    uint64_t max_cycles;
    int64_t target_min_int5;
    uint8_t reached_main;
    int64_t reached_main_cycle;
    uint8_t stop_on_breakpoint;
    uint32_t breakpoint_pc;
};

/* Initialize board, wire CPU bus, and set default peripheral reset state. */
void ft891_dsp_board_init(struct ft891_dsp_board *b);

/* Reset CPU & peripherals (preserving loaded L2 RAM). */
void ft891_dsp_board_reset(struct ft891_dsp_board *b);

/* Load flat decoded DSP L2 image (up to 256 KiB) into l2_ram[]. */
void ft891_dsp_board_load_l2(struct ft891_dsp_board *b, const uint8_t *buf, size_t len);

/* Add a scripted UART0 command to inject after DSP link startup. */
int ft891_dsp_board_add_uart_cmd(struct ft891_dsp_board *b,
                                 const char *label,
                                 const uint8_t *tx,
                                 uint8_t tx_len,
                                 uint8_t expected_reply);

/* Add the standard 3-command FT-891 DSP probe script (0xf0, 0x31 0x01 0x00, 0xa1). */
void ft891_dsp_board_add_default_uart_script(struct ft891_dsp_board *b);

/* Enable scripted GPIO bit-28 TX/RX toggle on [start_int5, end_int5). */
void ft891_dsp_board_set_tx_toggle(struct ft891_dsp_board *b, int64_t start_int5, int64_t end_int5);

/* Direct MMIO read/write (useful for unit tests & board setup). */
uint64_t ft891_dsp_board_mmio_read(struct ft891_dsp_board *b, uint32_t addr, unsigned size);
void ft891_dsp_board_mmio_write(struct ft891_dsp_board *b, uint32_t addr, unsigned size, uint64_t val);

/* Service timed peripheral events due at or before b->cpu.cycle. */
void ft891_dsp_board_service_peripherals(struct ft891_dsp_board *b);

/* Run until max_cycles, target_min_int5 + script completion, breakpoint, or fault.
 * Returns final b->cpu.status (C674X_OK on clean completion). */
int ft891_dsp_board_run(struct ft891_dsp_board *b);

#ifdef __cplusplus
}
#endif

#endif /* FT891SIM_DSP_BOARD_H */
