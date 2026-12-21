/* Native zero-Java CLI runner for the FT-891 TMS320C6746 DSP system emulator.
 *
 * Loads a decoded 256 KiB DSP L2 RAM binary, runs the freestanding C99 C674x
 * CPU + peripheral board model, supports RIFF WAV audio injection/capture,
 * timed UART0 command injection, strict 368.64 MHz CPU-budget profiling, and
 * fail-loudly DVS NOR flash safety guards.
 *
 * Emits all 37 JSON metrics fields of tests/ghidra/C674xSysEmu.java plus a
 * structured `profile` object and `dvs_flash_guard` / `timed_cmds_injected`.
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
#define MAX_WAV_FILE_BYTES (256u * 1024u * 1024u)

/* ---- Portable Little-Endian & PCM Helpers (no -lm required) ---- */

static uint16_t rd_le16(const uint8_t *p)
{
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t rd_le32(const uint8_t *p)
{
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void wr_le16(uint8_t *p, uint16_t v)
{
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
}

static void wr_le32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8) & 0xffu);
    p[2] = (uint8_t)((v >> 16) & 0xffu);
    p[3] = (uint8_t)((v >> 24) & 0xffu);
}

static int32_t clamp_s24(int64_t v)
{
    if (v > 8388607LL) return 8388607;
    if (v < -8388608LL) return -8388608;
    return (int32_t)v;
}

static int16_t s24_to_s16(int32_t s)
{
    int64_t v = (int64_t)clamp_s24(s);
    int64_t q = (v >= 0) ? ((v + 128LL) / 256LL) : -(((-v) + 128LL) / 256LL);
    if (q > 32767LL) q = 32767LL;
    if (q < -32768LL) q = -32768LL;
    return (int16_t)q;
}

static int32_t pcm_decode_s24(const uint8_t *p, uint16_t fmt_tag, uint16_t bits)
{
    if (fmt_tag == 1u) {
        if (bits == 16u) {
            int16_t s16 = (int16_t)rd_le16(p);
            return (int32_t)s16 * 256;
        }
        if (bits == 24u) {
            uint32_t u = (uint32_t)p[0]
                       | ((uint32_t)p[1] << 8)
                       | ((uint32_t)p[2] << 16);
            if ((u & 0x00800000u) != 0u) u |= 0xff000000u;
            return (int32_t)u;
        }
        if (bits == 32u) {
            int32_t s32 = (int32_t)rd_le32(p);
            int64_t v = (int64_t)s32;
            int64_t q = (v >= 0) ? (v / 256LL) : -((-v) / 256LL);
            return clamp_s24(q);
        }
    } else if (fmt_tag == 3u && bits == 32u) {
        uint32_t raw = rd_le32(p);
        float f = 0.0f;
        double d;
        int64_t q;
        memcpy(&f, &raw, sizeof(f));
        if (!(f == f)) return 0; /* NaN -> 0 */
        d = (double)f;
        if (d > 1.0) d = 1.0;
        if (d < -1.0) d = -1.0;
        d *= 8388607.0;
        q = (d >= 0.0) ? (int64_t)(d + 0.5) : (int64_t)(d - 0.5);
        return clamp_s24(q);
    }
    return 0;
}

static int wav_sample_rate_supported(uint32_t sr)
{
    switch (sr) {
    case 8000u:
    case 12000u:
    case 16000u:
    case 24000u:
    case 32000u:
    case 44100u:
    case 48000u:
    case 96000u:
        return 1;
    default:
        return 0;
    }
}

/* ---- WAV Audio Buffer & McASP0 Callback Context ---- */

struct wav_audio_ctx {
    /* Input frames at native 96 kHz (interleaved stereo pairs: [slot0, slot1]) */
    int32_t *rx_pairs;
    size_t rx_frame_count;
    size_t rx_pos;

    /* Captured output frames at native 96 kHz */
    int32_t *tx_pairs;
    size_t tx_frame_count;
    size_t tx_frame_cap;
    int tx_capture_enabled;
    int tx_oom;
};

static void wav_rx_callback(void *vctx, int32_t *slot0, int32_t *slot1)
{
    struct wav_audio_ctx *ctx = (struct wav_audio_ctx *)vctx;
    if (ctx->rx_pos < ctx->rx_frame_count) {
        size_t idx = ctx->rx_pos++;
        *slot0 = ctx->rx_pairs[idx * 2u];
        *slot1 = ctx->rx_pairs[idx * 2u + 1u];
    } else {
        *slot0 = 0;
        *slot1 = 0;
    }
}

static void wav_tx_callback(void *vctx, int32_t slot0, int32_t slot1)
{
    struct wav_audio_ctx *ctx = (struct wav_audio_ctx *)vctx;
    if (!ctx->tx_capture_enabled || ctx->tx_oom) return;
    if (ctx->tx_frame_count >= ctx->tx_frame_cap) {
        size_t new_cap = (ctx->tx_frame_cap == 0u) ? 4096u : (ctx->tx_frame_cap * 2u);
        int32_t *grown = (int32_t *)realloc(ctx->tx_pairs, new_cap * 2u * sizeof(int32_t));
        if (!grown) {
            ctx->tx_oom = 1;
            return;
        }
        ctx->tx_pairs = grown;
        ctx->tx_frame_cap = new_cap;
    }
    ctx->tx_pairs[ctx->tx_frame_count * 2u] = clamp_s24(slot0);
    ctx->tx_pairs[ctx->tx_frame_count * 2u + 1u] = clamp_s24(slot1);
    ctx->tx_frame_count++;
}

static int wav_load_file(const char *path, struct wav_audio_ctx *ctx)
{
    static const uint8_t guid_pcm[16] = {
        0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00,
        0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71
    };
    static const uint8_t guid_float[16] = {
        0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00,
        0x80, 0x00, 0x00, 0xaa, 0x00, 0x38, 0x9b, 0x71
    };
    FILE *fp = fopen(path, "rb");
    long fsize_long;
    size_t fsize, pos;
    uint8_t *raw = NULL;
    int have_fmt = 0, have_data = 0;
    uint16_t audio_fmt = 0, channels = 0, block_align = 0, bits = 0;
    uint32_t sample_rate = 0;
    const uint8_t *data_ptr = NULL;
    size_t data_size = 0;
    size_t bytes_per_sample, in_frames, i;
    int32_t *in_pairs = NULL;

    if (!fp) {
        fprintf(stderr, "wav-in: failed to open %s\n", path);
        return 0;
    }
    if (fseek(fp, 0, SEEK_END) != 0) {
        fclose(fp);
        fprintf(stderr, "wav-in: failed to seek %s\n", path);
        return 0;
    }
    fsize_long = ftell(fp);
    if (fsize_long < 44L || (uint64_t)fsize_long > (uint64_t)MAX_WAV_FILE_BYTES) {
        fclose(fp);
        fprintf(stderr, "wav-in: invalid WAV file size (%ld bytes): %s\n", fsize_long, path);
        return 0;
    }
    fsize = (size_t)fsize_long;
    rewind(fp);
    raw = (uint8_t *)malloc(fsize);
    if (!raw) {
        fclose(fp);
        fprintf(stderr, "wav-in: out of memory\n");
        return 0;
    }
    if (fread(raw, 1, fsize, fp) != fsize) {
        free(raw);
        fclose(fp);
        fprintf(stderr, "wav-in: short read on %s\n", path);
        return 0;
    }
    fclose(fp);

    if (memcmp(raw, "RIFF", 4) != 0 || memcmp(raw + 8, "WAVE", 4) != 0) {
        free(raw);
        fprintf(stderr, "wav-in: invalid RIFF/WAVE header in %s\n", path);
        return 0;
    }

    pos = 12u;
    while (pos + 8u <= fsize) {
        const uint8_t *hdr = raw + pos;
        uint32_t chunk_sz = rd_le32(hdr + 4);
        size_t payload = pos + 8u;
        size_t next_pos;
        if (chunk_sz > fsize - payload) {
            fprintf(stderr, "wav-in: truncated chunk '%.4s' in %s\n", (const char *)hdr, path);
            free(raw);
            return 0;
        }
        if (memcmp(hdr, "fmt ", 4) == 0) {
            if (chunk_sz < 16u) {
                free(raw);
                fprintf(stderr, "wav-in: fmt chunk too small (%u bytes) in %s\n", chunk_sz, path);
                return 0;
            }
            audio_fmt = rd_le16(raw + payload);
            channels = rd_le16(raw + payload + 2u);
            sample_rate = rd_le32(raw + payload + 4u);
            block_align = rd_le16(raw + payload + 12u);
            bits = rd_le16(raw + payload + 14u);
            if (audio_fmt == 0xfffeu) {
                if (chunk_sz < 40u) {
                    free(raw);
                    fprintf(stderr, "wav-in: truncated WAVE_FORMAT_EXTENSIBLE chunk in %s\n", path);
                    return 0;
                }
                if (memcmp(raw + payload + 24u, guid_pcm, 16u) == 0) {
                    audio_fmt = 1u;
                } else if (memcmp(raw + payload + 24u, guid_float, 16u) == 0) {
                    audio_fmt = 3u;
                } else {
                    free(raw);
                    fprintf(stderr, "wav-in: unsupported WAVE_FORMAT_EXTENSIBLE SubFormat in %s\n", path);
                    return 0;
                }
            }
            have_fmt = 1;
        } else if (memcmp(hdr, "data", 4) == 0) {
            data_ptr = raw + payload;
            data_size = chunk_sz;
            have_data = 1;
        }
        next_pos = payload + (size_t)chunk_sz + ((size_t)chunk_sz & 1u);
        if (next_pos <= pos) break;
        pos = next_pos;
    }

    if (!have_fmt || !have_data) {
        free(raw);
        fprintf(stderr, "wav-in: missing required fmt/data chunks in %s\n", path);
        return 0;
    }
    if (channels != 1u && channels != 2u) {
        free(raw);
        fprintf(stderr, "wav-in: unsupported channel count %u (expected 1 or 2) in %s\n",
                (unsigned)channels, path);
        return 0;
    }
    if (!((audio_fmt == 1u && (bits == 16u || bits == 24u || bits == 32u))
          || (audio_fmt == 3u && bits == 32u))) {
        free(raw);
        fprintf(stderr, "wav-in: unsupported WAV format=%u bits=%u in %s\n",
                (unsigned)audio_fmt, (unsigned)bits, path);
        return 0;
    }
    if (!wav_sample_rate_supported(sample_rate)) {
        free(raw);
        fprintf(stderr,
                "wav-in: unsupported sample rate %u Hz in %s "
                "(supported: 8000, 12000, 16000, 24000, 32000, 44100, 48000, 96000 Hz)\n",
                sample_rate, path);
        return 0;
    }

    bytes_per_sample = (size_t)bits / 8u;
    if (block_align != (uint16_t)(channels * bytes_per_sample)) {
        free(raw);
        fprintf(stderr, "wav-in: invalid block_align %u in %s\n", (unsigned)block_align, path);
        return 0;
    }

    in_frames = data_size / (size_t)block_align;
    in_pairs = (int32_t *)calloc(in_frames > 0u ? in_frames * 2u : 2u, sizeof(int32_t));
    if (!in_pairs) {
        free(raw);
        fprintf(stderr, "wav-in: out of memory\n");
        return 0;
    }
    for (i = 0u; i < in_frames; ++i) {
        const uint8_t *frame = data_ptr + i * (size_t)block_align;
        in_pairs[i * 2u] = pcm_decode_s24(frame, audio_fmt, bits);
        in_pairs[i * 2u + 1u] = (channels == 2u)
                                    ? pcm_decode_s24(frame + bytes_per_sample, audio_fmt, bits)
                                    : 0;
    }
    free(raw);

    if (sample_rate == FT891_DSP_AUDIO_SAMPLE_RATE || in_frames == 0u) {
        ctx->rx_pairs = in_pairs;
        ctx->rx_frame_count = in_frames;
        ctx->rx_pos = 0u;
        return 1;
    }

    /* Clean linear interpolation to native 96 kHz McASP0 sample rate */
    {
        uint64_t out_u64 = ((uint64_t)in_frames * (uint64_t)FT891_DSP_AUDIO_SAMPLE_RATE
                            + (uint64_t)(sample_rate / 2u))
                           / (uint64_t)sample_rate;
        size_t out_frames = (size_t)out_u64;
        int32_t *out_pairs = (int32_t *)calloc(out_frames > 0u ? out_frames * 2u : 2u, sizeof(int32_t));
        size_t k;
        double step = (double)sample_rate / (double)FT891_DSP_AUDIO_SAMPLE_RATE;
        if (!out_pairs) {
            free(in_pairs);
            fprintf(stderr, "wav-in: out of memory during resample\n");
            return 0;
        }
        for (k = 0u; k < out_frames; ++k) {
            double src_pos = (double)k * step;
            size_t idx0 = (size_t)src_pos;
            size_t idx1;
            double frac;
            int ch;
            if (idx0 >= in_frames) idx0 = in_frames - 1u;
            idx1 = (idx0 + 1u < in_frames) ? (idx0 + 1u) : idx0;
            frac = src_pos - (double)idx0;
            for (ch = 0; ch < 2; ++ch) {
                double a = (double)in_pairs[idx0 * 2u + (size_t)ch];
                double b = (double)in_pairs[idx1 * 2u + (size_t)ch];
                double v = a + (b - a) * frac;
                int64_t q = (v >= 0.0) ? (int64_t)(v + 0.5) : (int64_t)(v - 0.5);
                out_pairs[k * 2u + (size_t)ch] = clamp_s24(q);
            }
        }
        free(in_pairs);
        ctx->rx_pairs = out_pairs;
        ctx->rx_frame_count = out_frames;
        ctx->rx_pos = 0u;
    }
    return 1;
}

static int wav_write_file(const char *path,
                          const struct wav_audio_ctx *ctx,
                          unsigned bits,
                          int stereo)
{
    FILE *fp;
    uint16_t channels = stereo ? 2u : 1u;
    uint16_t bytes_per_sample = (uint16_t)(bits / 8u);
    uint16_t block_align = (uint16_t)(channels * bytes_per_sample);
    uint32_t sample_rate = FT891_DSP_AUDIO_SAMPLE_RATE;
    uint32_t byte_rate = sample_rate * (uint32_t)block_align;
    uint64_t data_bytes_u64 = (uint64_t)ctx->tx_frame_count * (uint64_t)block_align;
    uint32_t data_bytes, riff_size;
    uint8_t hdr[44];
    size_t i;

    if (ctx->tx_oom) {
        fprintf(stderr, "wav-out: out of memory while capturing TX audio\n");
        return 0;
    }
    if (data_bytes_u64 > 0x7fffffffULL) {
        fprintf(stderr, "wav-out: captured audio exceeds RIFF WAV size limit\n");
        return 0;
    }
    data_bytes = (uint32_t)data_bytes_u64;
    riff_size = 36u + data_bytes;

    fp = fopen(path, "wb");
    if (!fp) {
        fprintf(stderr, "wav-out: failed to open %s\n", path);
        return 0;
    }

    memcpy(hdr + 0, "RIFF", 4);
    wr_le32(hdr + 4, riff_size);
    memcpy(hdr + 8, "WAVE", 4);
    memcpy(hdr + 12, "fmt ", 4);
    wr_le32(hdr + 16, 16u);
    wr_le16(hdr + 20, 1u); /* PCM */
    wr_le16(hdr + 22, channels);
    wr_le32(hdr + 24, sample_rate);
    wr_le32(hdr + 28, byte_rate);
    wr_le16(hdr + 32, block_align);
    wr_le16(hdr + 34, (uint16_t)bits);
    memcpy(hdr + 36, "data", 4);
    wr_le32(hdr + 40, data_bytes);

    if (fwrite(hdr, 1, sizeof(hdr), fp) != sizeof(hdr)) {
        fclose(fp);
        fprintf(stderr, "wav-out: failed to write WAV header to %s\n", path);
        return 0;
    }

    for (i = 0u; i < ctx->tx_frame_count; ++i) {
        unsigned ch;
        for (ch = 0u; ch < channels; ++ch) {
            int32_t s24 = ctx->tx_pairs[i * 2u + ch];
            if (bits == 16u) {
                uint8_t b2[2];
                wr_le16(b2, (uint16_t)s24_to_s16(s24));
                if (fwrite(b2, 1, 2, fp) != 2u) {
                    fclose(fp);
                    fprintf(stderr, "wav-out: write error on %s\n", path);
                    return 0;
                }
            } else {
                uint32_t u = (uint32_t)clamp_s24(s24);
                uint8_t b3[3];
                b3[0] = (uint8_t)(u & 0xffu);
                b3[1] = (uint8_t)((u >> 8) & 0xffu);
                b3[2] = (uint8_t)((u >> 16) & 0xffu);
                if (fwrite(b3, 1, 3, fp) != 3u) {
                    fclose(fp);
                    fprintf(stderr, "wav-out: write error on %s\n", path);
                    return 0;
                }
            }
        }
    }

    if (fclose(fp) != 0) {
        fprintf(stderr, "wav-out: failed to close %s\n", path);
        return 0;
    }
    return 1;
}

/* ---- Timed Command Parser (--cmd <ms>:<hex>) ---- */

struct cli_timed_cmd {
    uint64_t trigger_cycle;
    uint8_t bytes[FT891_DSP_UART_CMD_BYTES];
    uint8_t len;
};

static int hex_nibble(char c)
{
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

static int parse_timed_cmd(const char *arg, struct cli_timed_cmd *out)
{
    char *end = NULL;
    double ms = strtod(arg, &end);
    const char *p;
    uint8_t len = 0u;
    int hi = -1;

    if (end == arg || *end != ':' || !(ms == ms) || ms < 0.0 || ms > 1e9) {
        return 0;
    }
    p = end + 1;
    while (*p != '\0') {
        int nib;
        if (*p == ' ' || *p == '_' || *p == '\t') {
            p++;
            continue;
        }
        nib = hex_nibble(*p++);
        if (nib < 0) return 0;
        if (hi < 0) {
            hi = nib;
        } else {
            if (len >= FT891_DSP_UART_CMD_BYTES) return 0;
            out->bytes[len++] = (uint8_t)((hi << 4) | nib);
            hi = -1;
        }
    }
    if (hi >= 0 || len == 0u) return 0;
    out->trigger_cycle = (uint64_t)((ms * (double)FT891_DSP_CPU_HZ) / 1000.0 + 0.5);
    out->len = len;
    return 1;
}

/* ---- JSON Report Formatting ---- */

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
    const struct ft891_dsp_profile *p = &b->profile;
    double sim_ms = ((double)c->cycle * 1000.0) / (double)FT891_DSP_CPU_HZ;
    double spi_rate_hz = 0.0;
    double int5_avg = (p->int5_count > 0ULL) ? ((double)p->int5_cycles_sum / (double)p->int5_count) : 0.0;
    double f4_avg = (p->frame4ms_count > 0ULL) ? ((double)p->frame4ms_active_sum / (double)p->frame4ms_count) : 0.0;
    double gp1_0_duty = (c->cycle > 0ULL) ? (((double)p->gp1_0_high_cycles * 100.0) / (double)c->cycle) : 0.0;
    double gp1_1_duty = (c->cycle > 0ULL) ? (((double)p->gp1_1_high_cycles * 100.0) / (double)c->cycle) : 0.0;
    double gp1_0_avg = (p->gp1_0_pulse_count > 0ULL) ? ((double)p->gp1_0_cycles_sum / (double)p->gp1_0_pulse_count) : 0.0;
    double gp1_1_avg = (p->gp1_1_pulse_count > 0ULL) ? ((double)p->gp1_1_cycles_sum / (double)p->gp1_1_pulse_count) : 0.0;

    if (b->spi1_steady_transfers > 1u &&
        b->spi1_last_steady_cycle > b->spi1_first_steady_cycle) {
        spi_rate_hz = ((double)(b->spi1_steady_transfers - 1u) * (double)FT891_DSP_CPU_HZ) /
                      (double)(b->spi1_last_steady_cycle - b->spi1_first_steady_cycle);
    }

    int target_met = ft891_dsp_board_target_reached(b);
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
    fprintf(fp, "],\n");
    fprintf(fp, "  \"dvs_flash_guard\": %s,\n", b->dvs_flash_guard ? "true" : "false");
    fprintf(fp, "  \"dvs_state_init_writes\": %" PRIu64 ",\n", b->dvs_state_init_writes);
    fprintf(fp, "  \"dvs_state_unexpected_writes\": %" PRIu64 ",\n", b->dvs_state_unexpected_writes);
    fprintf(fp, "  \"timed_cmds_injected\": %" PRIu64 ",\n", b->timed_cmds_injected);
    fprintf(fp, "  \"profile\": {\n");
    fprintf(fp, "    \"cpu_hz\": %" PRIu64 ",\n", (uint64_t)FT891_DSP_CPU_HZ);
    fprintf(fp, "    \"int5_budget_cycles\": %" PRIu64 ",\n", (uint64_t)FT891_DSP_INT5_BUDGET_CYCLES);
    fprintf(fp, "    \"frame4ms_budget_cycles\": %" PRIu64 ",\n", (uint64_t)FT891_DSP_FRAME4MS_BUDGET_CYCLES);
    fprintf(fp, "    \"int5_count\": %" PRIu64 ",\n", p->int5_count);
    fprintf(fp, "    \"int5_cycles_min\": %" PRIu64 ",\n", p->int5_cycles_min);
    fprintf(fp, "    \"int5_cycles_avg\": %.1f,\n", int5_avg);
    fprintf(fp, "    \"int5_cycles_max\": %" PRIu64 ",\n", p->int5_cycles_max);
    fprintf(fp, "    \"int5_overruns\": %" PRIu64 ",\n", p->int5_overruns);
    fprintf(fp, "    \"frame4ms_count\": %" PRIu64 ",\n", p->frame4ms_count);
    fprintf(fp, "    \"frame4ms_active_min\": %" PRIu64 ",\n", p->frame4ms_active_min);
    fprintf(fp, "    \"frame4ms_active_avg\": %.1f,\n", f4_avg);
    fprintf(fp, "    \"frame4ms_active_max\": %" PRIu64 ",\n", p->frame4ms_active_max);
    fprintf(fp, "    \"frame4ms_overruns\": %" PRIu64 ",\n", p->frame4ms_overruns);
    fprintf(fp, "    \"gp1_0_high_cycles\": %" PRIu64 ",\n", p->gp1_0_high_cycles);
    fprintf(fp, "    \"gp1_0_duty_pct\": %.3f,\n", gp1_0_duty);
    fprintf(fp, "    \"gp1_0_pulse_count\": %" PRIu64 ",\n", p->gp1_0_pulse_count);
    fprintf(fp, "    \"gp1_0_cycles_min\": %" PRIu64 ",\n", p->gp1_0_cycles_min);
    fprintf(fp, "    \"gp1_0_cycles_avg\": %.1f,\n", gp1_0_avg);
    fprintf(fp, "    \"gp1_0_cycles_max\": %" PRIu64 ",\n", p->gp1_0_cycles_max);
    fprintf(fp, "    \"gp1_1_high_cycles\": %" PRIu64 ",\n", p->gp1_1_high_cycles);
    fprintf(fp, "    \"gp1_1_duty_pct\": %.3f,\n", gp1_1_duty);
    fprintf(fp, "    \"gp1_1_pulse_count\": %" PRIu64 ",\n", p->gp1_1_pulse_count);
    fprintf(fp, "    \"gp1_1_cycles_min\": %" PRIu64 ",\n", p->gp1_1_cycles_min);
    fprintf(fp, "    \"gp1_1_cycles_avg\": %.1f,\n", gp1_1_avg);
    fprintf(fp, "    \"gp1_1_cycles_max\": %" PRIu64 "\n", p->gp1_1_cycles_max);
    fprintf(fp, "  }\n");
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
            "  --wav-in <path.wav>     Inject PCM16/24/32 or float32 WAV into McASP0 RX (96 kHz)\n"
            "  --wav-out <path.wav>    Capture McASP0 TX AF samples to PCM WAV (96 kHz mono)\n"
            "  --wav-bits <16|24>      Bit depth for --wav-out PCM WAV (default 16)\n"
            "  --wav-out-stereo        Write stereo (slot0=AF, slot1=TX IF) to --wav-out\n"
            "  --cmd <ms>:<hex>        Inject UART0 DSP command bytes at <ms> simulated ms (repeatable)\n"
            "  --fail-on-overrun       Exit non-zero if audio_frame/int5/frame4ms overruns > 0\n"
            "  --budget-fail           Alias for --fail-on-overrun\n"
            "  --allow-dvs-flash       Disable DVS NOR/writer/state fail-loudly guards (SBL stays guarded)\n"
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
    const char *wav_in_path = NULL;
    const char *wav_out_path = NULL;
    unsigned wav_bits = 16u;
    int wav_out_stereo = 0;
    uint32_t entry_pc = FT891_DSP_ADDR_ENTRY;
    int64_t min_int5 = 40;
    uint64_t max_cycles = 12000000ULL;
    uint64_t timer2_prescale = 100ULL;
    int tx_toggle_set = 0;
    int64_t tx_start = 32;
    int64_t tx_end = 36;
    int use_uart_script = 1;
    int fail_on_overrun = 0;
    int allow_dvs_flash = 0;
    int use_aot = c674x_aot_supported();
    const char *aot_cache_dir = NULL;
    const char *aot_cc = NULL;
    int aot_verbose = 0;
    const char *patch_names[MAX_PATCH_NAMES];
    int patch_count = 0;
    struct cli_timed_cmd timed_cmds[FT891_DSP_TIMED_CMD_MAX];
    unsigned timed_cmd_count = 0u;
    struct wav_audio_ctx wav_ctx;

    memset(&wav_ctx, 0, sizeof(wav_ctx));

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
        } else if (strcmp(a, "--wav-in") == 0 && i + 1 < argc) {
            wav_in_path = argv[++i];
        } else if (strcmp(a, "--wav-out") == 0 && i + 1 < argc) {
            wav_out_path = argv[++i];
        } else if (strcmp(a, "--wav-bits") == 0 && i + 1 < argc) {
            unsigned long b = strtoul(argv[++i], NULL, 10);
            if (b != 16ul && b != 24ul) {
                fprintf(stderr, "invalid --wav-bits value: %lu (expected 16 or 24)\n", b);
                return 2;
            }
            wav_bits = (unsigned)b;
        } else if (strcmp(a, "--wav-out-stereo") == 0) {
            wav_out_stereo = 1;
        } else if (strcmp(a, "--cmd") == 0 && i + 1 < argc) {
            const char *spec = argv[++i];
            if (timed_cmd_count >= FT891_DSP_TIMED_CMD_MAX) {
                fprintf(stderr, "too many --cmd entries (max %u)\n", FT891_DSP_TIMED_CMD_MAX);
                return 2;
            }
            if (!parse_timed_cmd(spec, &timed_cmds[timed_cmd_count])) {
                fprintf(stderr, "invalid --cmd value (expected <ms>:<hex>): %s\n", spec);
                return 2;
            }
            timed_cmd_count++;
        } else if (strcmp(a, "--fail-on-overrun") == 0 || strcmp(a, "--budget-fail") == 0) {
            fail_on_overrun = 1;
        } else if (strcmp(a, "--allow-dvs-flash") == 0) {
            allow_dvs_flash = 1;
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

    if (wav_in_path != NULL) {
        if (!wav_load_file(wav_in_path, &wav_ctx)) {
            free(wav_ctx.rx_pairs);
            return 2;
        }
    }
    if (wav_out_path != NULL) {
        wav_ctx.tx_capture_enabled = 1;
    }

    FILE *img_fp = fopen(image_path, "rb");
    if (!img_fp) {
        fprintf(stderr, "failed to open image: %s\n", image_path);
        free(wav_ctx.rx_pairs);
        return 1;
    }
    uint8_t *img_buf = (uint8_t *)calloc(1, FT891_DSP_L2_SIZE);
    if (!img_buf) {
        fclose(img_fp);
        free(wav_ctx.rx_pairs);
        fprintf(stderr, "out of memory\n");
        return 1;
    }
    size_t nread = fread(img_buf, 1, FT891_DSP_L2_SIZE, img_fp);
    fclose(img_fp);
    if (nread == 0) {
        free(img_buf);
        free(wav_ctx.rx_pairs);
        fprintf(stderr, "empty image: %s\n", image_path);
        return 1;
    }

    struct ft891_dsp_board *board =
        (struct ft891_dsp_board *)calloc(1, sizeof(struct ft891_dsp_board));
    if (!board) {
        free(img_buf);
        free(wav_ctx.rx_pairs);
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
    uint8_t *dvs_nor_buf = NULL;
    if (allow_dvs_flash) {
        dvs_nor_buf = (uint8_t *)malloc(FT891_DSP_DVS_NOR_SIZE);
        if (!dvs_nor_buf) {
            free(wav_ctx.rx_pairs);
            free(board);
            fprintf(stderr, "out of memory\n");
            return 1;
        }
        memset(dvs_nor_buf, 0xff, FT891_DSP_DVS_NOR_SIZE);
        ft891_dsp_board_attach_dvs_nor(board, dvs_nor_buf, FT891_DSP_DVS_NOR_SIZE);
        ft891_dsp_board_set_dvs_flash_guard(board, 0);
        ft891_dsp_board_set_dvs_cfi(board, 1);
    }
    if (use_uart_script) {
        ft891_dsp_board_add_default_uart_script(board);
    }
    for (unsigned i = 0u; i < timed_cmd_count; ++i) {
        (void)ft891_dsp_board_add_timed_uart_cmd(board,
                                                 timed_cmds[i].trigger_cycle,
                                                 timed_cmds[i].bytes,
                                                 timed_cmds[i].len);
    }
    if (tx_toggle_set == 1) {
        ft891_dsp_board_set_tx_toggle(board, tx_start, tx_end);
    }
    if (wav_in_path != NULL || wav_out_path != NULL) {
        if (wav_in_path != NULL) {
            /* Pull GP0[9] high (unkeyed) so stock DSP-02-05 unmutes injected RX IF audio. */
            ft891_dsp_board_set_rx_unmuted(board, 1);
        }
        ft891_dsp_board_set_audio_callbacks(board,
                                            &wav_ctx,
                                            (wav_in_path != NULL) ? wav_rx_callback : NULL,
                                            (wav_out_path != NULL) ? wav_tx_callback : NULL);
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
        if (board->dvs_guard_trip != FT891_DSP_GUARD_NONE) {
            fprintf(stderr,
                    "dvs_flash_guard tripped: reason=%s pc=0x%08" PRIx32 " addr=0x%08" PRIx32
                    " cycle=%" PRIu64 " int5=%" PRIu64 "%s\n",
                    ft891_dsp_guard_trip_name(board->dvs_guard_trip),
                    board->dvs_guard_pc, board->dvs_guard_addr,
                    board->cpu.cycle, board->int5_frames,
                    (board->dvs_guard_trip != FT891_DSP_GUARD_EMIFA_SBL)
                        ? " (pass --allow-dvs-flash to opt out for explicit DVS tests)"
                        : " (SBL flash region is permanently protected)");
        }
        fprintf(stderr,
                "c674x fault: status=%s (%d) pc=0x%08" PRIx32 " fault_pc=0x%08" PRIx32
                " fault_addr=0x%08" PRIx32 " fault_opcode=0x%08" PRIx32
                " cycle=%" PRIu64 " packets=%" PRIu64 " int5=%" PRIu64 "\n",
                status_name(rc), rc, board->cpu.pc, board->cpu.fault_pc,
                board->cpu.fault_addr, board->cpu.fault_opcode,
                board->cpu.cycle, board->cpu.packets_executed, board->int5_frames);
        c674x_aot_destroy(aot);
        free(wav_ctx.rx_pairs);
        free(wav_ctx.tx_pairs);
        free(dvs_nor_buf);
        free(board);
        return 1;
    }

    if (wav_out_path != NULL) {
        if (!wav_write_file(wav_out_path, &wav_ctx, wav_bits, wav_out_stereo)) {
            c674x_aot_destroy(aot);
            free(wav_ctx.rx_pairs);
            free(wav_ctx.tx_pairs);
            free(dvs_nor_buf);
            free(board);
            return 1;
        }
    }

    FILE *out_fp = stdout;
    if (out_json_path) {
        out_fp = fopen(out_json_path, "wb");
        if (!out_fp) {
            fprintf(stderr, "failed to open output JSON: %s\n", out_json_path);
            c674x_aot_destroy(aot);
            free(wav_ctx.rx_pairs);
            free(wav_ctx.tx_pairs);
            free(dvs_nor_buf);
            free(board);
            return 1;
        }
    }
    write_json_report(out_fp, board, entry_pc, patch_names, patch_count);
    if (out_json_path) {
        fclose(out_fp);
    }

    int exit_code = 0;
    if (fail_on_overrun
        && (board->audio_frame_overruns > 0ULL
            || board->profile.int5_overruns > 0ULL
            || board->profile.frame4ms_overruns > 0ULL)) {
        fprintf(stderr,
                "c674x CPU budget overrun: audio_frame_overruns=%" PRIu64
                " int5_overruns=%" PRIu64 " (max=%" PRIu64 "/%" PRIu64 ")"
                " frame4ms_overruns=%" PRIu64 " (max=%" PRIu64 "/%" PRIu64 ")\n",
                board->audio_frame_overruns,
                board->profile.int5_overruns,
                board->profile.int5_cycles_max, (uint64_t)FT891_DSP_INT5_BUDGET_CYCLES,
                board->profile.frame4ms_overruns,
                board->profile.frame4ms_active_max, (uint64_t)FT891_DSP_FRAME4MS_BUDGET_CYCLES);
        exit_code = 3;
    }

    c674x_aot_destroy(aot);
    free(wav_ctx.rx_pairs);
    free(wav_ctx.tx_pairs);
    free(dvs_nor_buf);
    free(board);
    return exit_code;
}
