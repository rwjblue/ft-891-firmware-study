/* Native zero-Java CLI runner for the FT-891 TMS320C6746 DSP system emulator.
 *
 * Loads a decoded 256 KiB DSP L2 RAM binary, runs the freestanding C99 C674x
 * CPU + peripheral board model, and emits the exact JSON metrics schema of
 * tests/ghidra/C674xSysEmu.java.
 *
 * Build:
 *   cc -std=c99 -Wall -Wextra -Werror -pedantic -O2 -Isim/core \
 *       sim/c674x_run.c sim/core/c674x.c sim/core/c674x_aot.c \
 *       sim/core/ft891_dsp_board.c -o c674x_run
 */
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "c674x_aot.h"
#include "ft891_dsp_board.h"

#define MAX_PATCH_NAMES 32

static void json_print_escaped(FILE *fp, const char *s)
{
    fputc('"', fp);
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '\\') {
            fputs("\\\\", fp);
        } else if (c == '"') {
            fputs("\\\"", fp);
        } else if (c == '\n') {
            fputs("\\n", fp);
        } else if (c == '\r') {
            fputs("\\r", fp);
        } else if (c == '\t') {
            fputs("\\t", fp);
        } else if (c < 0x20u) {
            fprintf(fp, "\\u%04x", (unsigned)c);
        } else {
            fputc((int)c, fp);
        }
    }
    fputc('"', fp);
}

static void json_print_hex_bytes(FILE *fp, const uint8_t *buf, size_t len)
{
    static const char hex[] = "0123456789abcdef";
    fputc('"', fp);
    for (size_t i = 0; i < len; i++) {
        fputc(hex[(buf[i] >> 4) & 0xfu], fp);
        fputc(hex[buf[i] & 0xfu], fp);
    }
    fputc('"', fp);
}

static const char *status_name(int status)
{
    switch (status) {
    case C674X_OK: return "ok";
    case C674X_IDLE: return "idle";
    case C674X_FAULT_UNIMPL: return "fault_unimpl";
    case C674X_FAULT_BUS: return "fault_bus";
    case C674X_FAULT_IDLE_DEADLOCK: return "fault_idle_deadlock";
    case C674X_FAULT_PRIVILEGE: return "fault_privilege";
    case C674X_FAULT_FLASH_WRITE: return "fault_flash_write";
    case C674X_FAULT_DECODE: return "fault_decode";
    case C674X_FAULT_PIPELINE: return "fault_pipeline";
    default: return "fault_unknown";
    }
}

static void write_json_report(FILE *fp,
                              const struct ft891_dsp_board *b,
                              uint32_t entry_pc,
                              const char *const *patch_names,
                              int patch_count)
{
    const struct c674x_cpu *c = &b->cpu;
    double sim_ms = ((double)c->cycle * 1000.0) / (double)FT891_DSP_CPU_HZ;
    double spi_rate_hz = 0.0;
    if (b->spi1_steady_transfers > 1u &&
        b->spi1_last_steady_cycle > b->spi1_first_steady_cycle) {
        spi_rate_hz = ((double)(b->spi1_steady_transfers - 1u) * (double)FT891_DSP_CPU_HZ) /
                      (double)(b->spi1_last_steady_cycle - b->spi1_first_steady_cycle);
    }

    int target_met = (b->target_min_int5 <= 0)
                     || ((int64_t)b->int5_frames >= b->target_min_int5
                         && b->active_uart_cmd < 0
                         && b->next_uart_cmd >= b->uart_cmd_count
                         && (!b->tx_toggle_enabled || b->rx_return_observed));
    const char *report_status = (c->status == C674X_OK && !target_met)
                                    ? "budget_exhausted"
                                    : status_name(c->status);

    fprintf(fp, "{\n");
    fprintf(fp, "  \"status\": \"%s\",\n", report_status);
    fprintf(fp, "  \"target_reached\": %s,\n", target_met ? "true" : "false");
    fprintf(fp, "  \"entry_pc\": \"0x%08" PRIx32 "\",\n", entry_pc);
    fprintf(fp, "  \"final_pc\": \"0x%08" PRIx32 "\",\n", c->pc);
    fprintf(fp, "  \"reached_dsp_main\": %s,\n", b->reached_main ? "true" : "false");
    fprintf(fp, "  \"reached_dsp_main_cycle\": %" PRId64 ",\n", b->reached_main_cycle);
    int64_t gie_cycle = (c->gie_enabled_cycle == UINT64_MAX)
                            ? (int64_t)-1
                            : (int64_t)c->gie_enabled_cycle;
    fprintf(fp, "  \"gie_enabled_cycle\": %" PRId64 ",\n", gie_cycle);
    fprintf(fp, "  \"total_cycles\": %" PRIu64 ",\n", c->cycle);
    fprintf(fp, "  \"active_cycles\": %" PRIu64 ",\n", c->active_cycles);
    fprintf(fp, "  \"idle_cycles\": %" PRIu64 ",\n", c->idle_cycles);
    fprintf(fp, "  \"megpd_sleep_cycles\": %" PRIu64 ",\n", b->megpd_sleep_cycles);
    fprintf(fp, "  \"idle_entries\": %" PRIu64 ",\n", b->idle_entries);
    fprintf(fp, "  \"megpd_idle_entries\": %" PRIu64 ",\n", b->megpd_idle_entries);
    fprintf(fp, "  \"packets_executed\": %" PRIu64 ",\n", c->packets_executed);
    fprintf(fp, "  \"simulated_ms\": %.3f,\n", sim_ms);
    fprintf(fp, "  \"wakeups\": {\n");
    for (int n = 4; n <= 8; n++) {
        fprintf(fp, "    \"%d\": %" PRIu64 "%s\n", n, b->wakeups[n], (n < 8) ? "," : "");
    }
    fprintf(fp, "  },\n");
    fprintf(fp, "  \"int5_frames\": %" PRIu64 ",\n", b->int5_frames);
    fprintf(fp, "  \"audio_frames_published\": %" PRIu64 ",\n", b->audio_frames_published);
    fprintf(fp, "  \"audio_frames_consumed\": %" PRIu64 ",\n", b->audio_frames_consumed);
    fprintf(fp, "  \"audio_frame_overruns\": %" PRIu64 ",\n", b->audio_frame_overruns);
    fprintf(fp, "  \"tx_audio_blocks\": %" PRIu64 ",\n", b->tx_audio_blocks);
    fprintf(fp, "  \"tx_audio_checksum\": \"0x%016" PRIx64 "\",\n", b->tx_audio_checksum);
    fprintf(fp, "  \"spi1_transfers\": %" PRIu64 ",\n", b->spi1_transfers);
    fprintf(fp, "  \"spi1_rate_hz\": %.1f,\n", spi_rate_hz);
    fprintf(fp, "  \"int7_wakeups\": %" PRIu64 ",\n", b->int7_wakeups);
    fprintf(fp, "  \"epwm1_cmpb_writes\": %" PRIu64 ",\n", b->epwm_cmpb_writes);
    fprintf(fp, "  \"epwm1_cmpb_last\": %u,\n", (unsigned)b->epwm_cmpb_last);
    fprintf(fp, "  \"uart0_tx_count\": %" PRIu64 ",\n", b->uart_tx_count);
    fprintf(fp, "  \"uart0_rx_count\": %" PRIu64 ",\n", b->uart_rx_count);
    fprintf(fp, "  \"uart0_max_reply_latency_cycles\": %" PRIu64 ",\n", b->uart_max_reply_latency_cycles);
    fprintf(fp, "  \"uart0_max_reply_latency_us\": %.2f,\n",
            ((double)b->uart_max_reply_latency_cycles * 1000000.0) / (double)FT891_DSP_CPU_HZ);
    fprintf(fp, "  \"uart0_replies\": [\n");
    for (uint8_t i = 0; i < b->uart_cmd_count; i++) {
        const struct ft891_dsp_uart_cmd *cmd = &b->uart_cmds[i];
        int64_t lat = (cmd->sent_cycle >= 0 && cmd->last_reply_cycle >= 0)
                          ? (cmd->last_reply_cycle - cmd->sent_cycle)
                          : -1;
        double lat_us = (lat >= 0) ? (((double)lat * 1000000.0) / (double)FT891_DSP_CPU_HZ) : -1.0;
        fprintf(fp, "    {\"label\": ");
        json_print_escaped(fp, cmd->label);
        fprintf(fp, ", \"cmd\": ");
        json_print_hex_bytes(fp, cmd->tx, cmd->tx_len);
        fprintf(fp, ", \"reply\": ");
        json_print_hex_bytes(fp, cmd->reply, cmd->reply_len);
        fprintf(fp, ", \"latency_cycles\": %" PRId64 ", \"latency_us\": %.2f}%s\n",
                lat, lat_us, (i + 1u < b->uart_cmd_count) ? "," : "");
    }
    fprintf(fp, "  ],\n");
    fprintf(fp, "  \"tx_toggle_tested\": %s,\n", b->tx_toggle_enabled ? "true" : "false");
    fprintf(fp, "  \"tx_active_observed\": %s,\n", b->tx_active_observed ? "true" : "false");
    fprintf(fp, "  \"rx_return_observed\": %s,\n", b->rx_return_observed ? "true" : "false");
    fprintf(fp, "  \"emifa_writes\": %" PRIu64 ",\n", b->emifa_writes);
    fprintf(fp, "  \"emifa_sbl_faults\": %" PRIu64 ",\n", b->emifa_sbl_faults);
    fprintf(fp, "  \"patches_applied\": [");
    for (int i = 0; i < patch_count; i++) {
        if (i > 0) fputs(", ", fp);
        json_print_escaped(fp, patch_names[i]);
    }
    fprintf(fp, "]\n");
    fprintf(fp, "}\n");
}

static void usage(const char *prog)
{
    fprintf(stderr,
            "Usage: %s --image <decoded_l2.bin> [options]\n"
            "  --entry <hex>           Entry PC (default 0x11816f00)\n"
            "  --min-int5 <N>          Minimum INT5 frames (default 40)\n"
            "  --max-cycles <N>        Maximum CPU cycles (default 12000000)\n"
            "  --timer2-prescale <N>   Timer64P2 prescale (default 100)\n"
            "  --tx-toggle <A:B>       INT5 window for GPIO TX toggle (empty disables)\n"
            "  --no-uart-script        Disable default 3-command UART0 script\n"
            "  --aot                   Enable Tier 3 static AOT accelerator (default on native)\n"
            "  --no-aot                Disable static AOT accelerator (use C99 interpreter)\n"
            "  --aot-cache-dir <dir>   Override AOT shared-library cache directory\n"
            "  --aot-cc <cc>           Override C compiler for AOT compilation (e.g. 'zig cc')\n"
            "  --aot-verbose           Log AOT compilation & cache status to stderr\n"
            "  --patch-name <id>       Record applied patch ID in JSON report (repeatable)\n"
            "  --out-json <path>       Write JSON metrics report to path (default stdout)\n",
            prog);
}

int main(int argc, char **argv)
{
    const char *image_path = NULL;
    const char *out_json_path = NULL;
    uint32_t entry_pc = FT891_DSP_ADDR_ENTRY;
    int64_t min_int5 = 40;
    uint64_t max_cycles = 12000000ULL;
    uint64_t timer2_prescale = 100ULL;
    int tx_toggle_set = 0;
    int64_t tx_start = 32;
    int64_t tx_end = 36;
    int use_uart_script = 1;
    int use_aot = c674x_aot_supported();
    const char *aot_cache_dir = NULL;
    const char *aot_cc = NULL;
    int aot_verbose = 0;
    const char *patch_names[MAX_PATCH_NAMES];
    int patch_count = 0;

    for (int i = 1; i < argc; i++) {
        const char *a = argv[i];
        if (strcmp(a, "--image") == 0 && i + 1 < argc) {
            image_path = argv[++i];
        } else if (strcmp(a, "--entry") == 0 && i + 1 < argc) {
            entry_pc = (uint32_t)strtoul(argv[++i], NULL, 0);
        } else if (strcmp(a, "--min-int5") == 0 && i + 1 < argc) {
            min_int5 = (int64_t)strtoll(argv[++i], NULL, 0);
        } else if (strcmp(a, "--max-cycles") == 0 && i + 1 < argc) {
            max_cycles = (uint64_t)strtoull(argv[++i], NULL, 0);
        } else if (strcmp(a, "--timer2-prescale") == 0 && i + 1 < argc) {
            timer2_prescale = (uint64_t)strtoull(argv[++i], NULL, 0);
        } else if (strcmp(a, "--tx-toggle") == 0 && i + 1 < argc) {
            const char *val = argv[++i];
            if (val[0] == '\0') {
                tx_toggle_set = -1;
            } else {
                const char *colon = strchr(val, ':');
                if (!colon) {
                    fprintf(stderr, "invalid --tx-toggle value: %s\n", val);
                    return 2;
                }
                tx_start = (int64_t)strtoll(val, NULL, 10);
                tx_end = (int64_t)strtoll(colon + 1, NULL, 10);
                tx_toggle_set = 1;
            }
        } else if (strcmp(a, "--no-uart-script") == 0) {
            use_uart_script = 0;
        } else if (strcmp(a, "--aot") == 0) {
            use_aot = 1;
        } else if (strcmp(a, "--no-aot") == 0) {
            use_aot = 0;
        } else if (strcmp(a, "--aot-cache-dir") == 0 && i + 1 < argc) {
            aot_cache_dir = argv[++i];
        } else if (strcmp(a, "--aot-cc") == 0 && i + 1 < argc) {
            aot_cc = argv[++i];
        } else if (strcmp(a, "--aot-verbose") == 0) {
            aot_verbose = 1;
        } else if (strcmp(a, "--patch-name") == 0 && i + 1 < argc) {
            if (patch_count < MAX_PATCH_NAMES) {
                patch_names[patch_count++] = argv[++i];
            } else {
                ++i;
            }
        } else if (strcmp(a, "--out-json") == 0 && i + 1 < argc) {
            out_json_path = argv[++i];
        } else if (strcmp(a, "--help") == 0 || strcmp(a, "-h") == 0) {
            usage(argv[0]);
            return 0;
        } else {
            fprintf(stderr, "unknown or incomplete argument: %s\n", a);
            usage(argv[0]);
            return 2;
        }
    }

    if (!image_path) {
        fprintf(stderr, "missing required --image <path>\n");
        usage(argv[0]);
        return 2;
    }

    FILE *img_fp = fopen(image_path, "rb");
    if (!img_fp) {
        fprintf(stderr, "failed to open image: %s\n", image_path);
        return 1;
    }
    uint8_t *img_buf = (uint8_t *)calloc(1, FT891_DSP_L2_SIZE);
    if (!img_buf) {
        fclose(img_fp);
        fprintf(stderr, "out of memory\n");
        return 1;
    }
    size_t nread = fread(img_buf, 1, FT891_DSP_L2_SIZE, img_fp);
    fclose(img_fp);
    if (nread == 0) {
        free(img_buf);
        fprintf(stderr, "empty image: %s\n", image_path);
        return 1;
    }

    struct ft891_dsp_board *board =
        (struct ft891_dsp_board *)calloc(1, sizeof(struct ft891_dsp_board));
    if (!board) {
        free(img_buf);
        fprintf(stderr, "out of memory\n");
        return 1;
    }

    ft891_dsp_board_init(board);
    ft891_dsp_board_load_l2(board, img_buf, nread);
    free(img_buf);

    board->cpu.pc = entry_pc;
    board->max_cycles = max_cycles;
    board->target_min_int5 = min_int5;
    board->timer2_prescale = timer2_prescale ? timer2_prescale : 1ULL;
    if (use_uart_script) {
        ft891_dsp_board_add_default_uart_script(board);
    }
    if (tx_toggle_set == 1) {
        ft891_dsp_board_set_tx_toggle(board, tx_start, tx_end);
    }

    struct c674x_aot *aot = NULL;
    if (use_aot) {
        struct c674x_aot_options aopts;
        memset(&aopts, 0, sizeof(aopts));
        aopts.cache_dir = aot_cache_dir;
        aopts.cc_path = aot_cc;
        aopts.entry_pc = entry_pc;
        aopts.verbose = aot_verbose;
        aot = c674x_aot_attach(&board->cpu, &aopts);
        if (aot_verbose && aot != NULL) {
            struct c674x_aot_stats st;
            c674x_aot_get_stats(aot, &st);
            fprintf(stderr,
                    "c674x_aot: attached (%s, pkts=%u, sploops=%u, chunks=%u, key=%.12s)\n",
                    st.cache_hit ? "cache-hit" : "compiled",
                    st.packets_compiled, st.sploops_compiled, st.chunks_compiled, st.cache_key);
        }
    }

    int rc = ft891_dsp_board_run(board);
    if (aot_verbose && aot != NULL) {
        struct c674x_aot_stats st;
        c674x_aot_get_stats(aot, &st);
        fprintf(stderr,
                "c674x_aot: done (entries=%" PRIu64 ", fallbacks=%" PRIu64 ", dirty=%d)\n",
                st.aot_entries, st.fallbacks, st.dirty);
    }
    if (rc != C674X_OK) {
        fprintf(stderr,
                "c674x fault: status=%s (%d) pc=0x%08" PRIx32 " fault_pc=0x%08" PRIx32
                " fault_addr=0x%08" PRIx32 " fault_opcode=0x%08" PRIx32
                " cycle=%" PRIu64 " packets=%" PRIu64 " int5=%" PRIu64 "\n",
                status_name(rc), rc, board->cpu.pc, board->cpu.fault_pc,
                board->cpu.fault_addr, board->cpu.fault_opcode,
                board->cpu.cycle, board->cpu.packets_executed, board->int5_frames);
        c674x_aot_destroy(aot);
        free(board);
        return 1;
    }

    FILE *out_fp = stdout;
    if (out_json_path) {
        out_fp = fopen(out_json_path, "wb");
        if (!out_fp) {
            fprintf(stderr, "failed to open output JSON: %s\n", out_json_path);
            c674x_aot_destroy(aot);
            free(board);
            return 1;
        }
    }
    write_json_report(out_fp, board, entry_pc, patch_names, patch_count);
    if (out_json_path) {
        fclose(out_fp);
    }

    c674x_aot_destroy(aot);
    free(board);
    return 0;
}
