/* Original C99 behavioral model of MAIN 01-10 VFO A/B swap & FRAM persistence. */
#include "vfo_swap.h"

#include <string.h>

static void rec_call(struct vfo_swap_result *out, uint8_t id)
{
    if (out->call_count < VS_MAX_CALLS) {
        out->calls[out->call_count++] = id;
    }
}

static uint16_t calc_band_fram_addr(uint8_t synth_flags, uint8_t band_indices)
{
    uint8_t band;
    uint16_t base;

    if ((synth_flags & 0x08u) == 0u) {
        band = (uint8_t)(band_indices & 0x0Fu);
        base = VS_FRAM_VFO_A_BASE;
    } else {
        band = (uint8_t)((band_indices >> 4) & 0x0Fu);
        base = VS_FRAM_VFO_B_BASE;
    }
    return (uint16_t)(base + (uint16_t)band * VS_RECORD_SIZE);
}

static void save_mode_and_freq_to_fram(const struct vfo_swap_input *in,
                                       struct vfo_swap_result *out)
{
    int is_vfo_b = (out->vfo_synth_flags & 0x08u) != 0u;
    int is_split = (in->proc_eq_and_split_flags & 0x80u) != 0u;

    /* Non-matching split half always writes the band record via 0x002d16. */
    if (is_vfo_b != is_split) {
        rec_call(out, VS_CALL_VFO_UPDATE_BAND);
        return;
    }
    if (out->vfo_home_and_mt_flags & 0x20u) {
        rec_call(out, VS_CALL_VFO_UPDATE_BAND);
        return;
    }
    if (in->vfo_memory_mode_flags & 0x02u) {
        rec_call(out, VS_CALL_FRAM_SAVE_QMB_MT_MF);
        return;
    }
    if (in->vfo_memory_mode_flags & 0x04u) {
        return;
    }
    if ((in->vfo_memory_mode_flags & 0x08u) || (in->vfo_memory_mode_flags & 0x20u)) {
        rec_call(out, VS_CALL_FRAM_SAVE_MEM_CH);
        rec_call(out, VS_CALL_FRAM_SAVE_MT_MF);
        out->vfo_home_and_mt_flags |= 0x80u;
        rec_call(out, VS_CALL_FRAM_SAVE_VFO_MODE);
        return;
    }
    if (in->vfo_memory_mode_flags & 0x40u) {
        rec_call(out, VS_CALL_FRAM_SAVE_MEM_CH);
        return;
    }
    rec_call(out, VS_CALL_VFO_UPDATE_BAND);
}

static void save_mt_full_tail(struct vfo_swap_result *out)
{
    rec_call(out, VS_CALL_FRAM_SAVE_MT_REC);
    out->vfo_home_and_mt_flags |= 0xC0u;
    rec_call(out, VS_CALL_FRAM_SAVE_VFO_MODE);
}

static void flush_to_fram(const struct vfo_swap_input *in,
                          struct vfo_swap_result *out)
{
    int is_vfo_b = (out->vfo_synth_flags & 0x08u) != 0u;
    int is_split = (in->proc_eq_and_split_flags & 0x80u) != 0u;

    if (!is_vfo_b) {
        if ((out->dial_motion_flags & 0x80u) == 0u) {
            if ((out->dial_motion_flags & 0x40u) == 0u) {
                return;
            }
            /* Branch to 0x29a4 (vfo_flush_mode_and_freq_b): clears bits 7 & 6. */
            out->dial_motion_flags &= (uint8_t)~0xC0u;
            save_mode_and_freq_to_fram(in, out);
            return;
        }
    } else {
        if ((out->dial_motion_flags & 0x20u) == 0u) {
            if ((out->dial_motion_flags & 0x10u) == 0u) {
                return;
            }
            /* Branch to 0x2992 (vfo_flush_mode_and_freq_a): clears bits 5 & 4. */
            out->dial_motion_flags &= (uint8_t)~0x30u;
            save_mode_and_freq_to_fram(in, out);
            return;
        }
    }

    /* Full dirty flush clears BOTH bit 7 and bit 5 of dial_motion_flags. */
    out->dial_motion_flags &= (uint8_t)~0xA0u;

    if (is_vfo_b != is_split) {
        rec_call(out, VS_CALL_VFO_UPDATE_BAND);
        return;
    }
    if (out->vfo_home_and_mt_flags & 0x20u) {
        rec_call(out, VS_CALL_VFO_UPDATE_BAND);
        return;
    }
    if (in->vfo_memory_mode_flags & 0x02u) {
        rec_call(out, VS_CALL_FRAM_SAVE_QMB_MT_REC);
        return;
    }
    if (in->vfo_memory_mode_flags & 0x04u) {
        return;
    }
    if ((in->vfo_memory_mode_flags & 0x08u) != 0u) {
        save_mt_full_tail(out);
        return;
    }
    if ((in->vfo_memory_mode_flags & 0x10u) != 0u) {
        rec_call(out, VS_CALL_FRAM_SAVE_HOME_REC);
        return;
    }
    if ((in->vfo_memory_mode_flags & 0x20u) != 0u) {
        save_mt_full_tail(out);
        return;
    }
    if ((in->vfo_memory_mode_flags & 0x40u) != 0u) {
        rec_call(out, VS_CALL_FRAM_SAVE_MEM_CH);
        rec_call(out, VS_CALL_FRAM_SAVE_MEM_MARK);
        return;
    }
    rec_call(out, VS_CALL_VFO_UPDATE_BAND);
}

static void save_active_to_fram(const struct vfo_swap_input *in,
                                struct vfo_swap_result *out)
{
    uint16_t base = 0u;
    int use_band = 0;

    if ((out->vfo_synth_flags & 0x08u) != 0u ||
        (out->vfo_home_and_mt_flags & 0x20u) != 0u) {
        use_band = 1;
    } else if (in->vfo_memory_mode_flags & 0x02u) {
        base = VS_FRAM_QMB_MT_BASE;
    } else if (in->vfo_memory_mode_flags & 0x04u) {
        base = VS_FRAM_QMB_BASE;
    } else if ((in->vfo_memory_mode_flags & 0x08u) != 0u) {
        if ((out->vfo_home_and_mt_flags & 0xC0u) != 0xC0u) {
            save_mt_full_tail(out);
            return;
        }
        base = VS_FRAM_MT_BASE;
    } else if (in->vfo_memory_mode_flags & 0x10u) {
        rec_call(out, VS_CALL_FRAM_ADDR_HOME);
        base = in->home_fram_addr;
    } else if ((in->vfo_memory_mode_flags & 0x20u) != 0u) {
        if ((out->vfo_home_and_mt_flags & 0xC0u) != 0xC0u) {
            save_mt_full_tail(out);
            return;
        }
        base = VS_FRAM_MT_BASE;
    } else if (in->vfo_memory_mode_flags & 0x40u) {
        rec_call(out, VS_CALL_FRAM_ADDR_MEM);
        base = in->mem_fram_addr;
    } else {
        use_band = 1;
    }

    if (use_band) {
        rec_call(out, VS_CALL_VFO_RESOLVE_BAND);
        if ((in->cond_flags & VS_COND_RESOLVE_BAND_C) == 0u) {
            return;
        }
        base = calc_band_fram_addr(out->vfo_synth_flags, in->vfo_band_indices);
    }

    out->fram_write_addr = (uint16_t)(base + in->field_offset);
    out->fram_write_byte = in->data_byte;
    rec_call(out, VS_CALL_FRAM_WRITE_BYTE);
}

static void swap_a_b(const struct vfo_swap_input *in,
                     struct vfo_swap_result *out)
{
    rec_call(out, VS_CALL_BAND_STEP_READY);
    if (in->cond_flags & VS_COND_STEP_BLOCKED) {
        return;
    }
    if ((in->atas_active_and_tx_flags & 0x20u) ||
        (in->cw_edit_and_list_flags & 0x80u) ||
        (in->panel_list_screen_flags & 0x80u) ||
        (in->quick_dial_rounding_flags & 0x40u) ||
        (in->vfo_temp_and_tx_flags & 0x01u)) {
        return;
    }
    if (in->scan_status_flags & 0x80u) {
        rec_call(out, VS_CALL_SCAN_STOP);
        return;
    }

    rec_call(out, VS_CALL_MEM_RESTORE_TEMP);
    rec_call(out, VS_CALL_VFO_LOAD_OPP);
    if (in->proc_eq_and_split_flags & 0x80u) {
        out->vfo_synth_flags &= (uint8_t)~0x08u;
    } else {
        out->vfo_synth_flags |= 0x08u;
    }
    flush_to_fram(in, out);
    rec_call(out, VS_CALL_VFO_LOAD_RX);
    if (in->proc_eq_and_split_flags & 0x80u) {
        out->vfo_synth_flags |= 0x08u;
    } else {
        out->vfo_synth_flags &= (uint8_t)~0x08u;
    }
    flush_to_fram(in, out);

    out->vfo_synth_flags &= (uint8_t)~0x08u;
    rec_call(out, VS_CALL_VFO_LOAD_BAND_QMB);
    rec_call(out, VS_CALL_VFO_STORE_WORK);

    out->vfo_synth_flags |= 0x08u;
    rec_call(out, VS_CALL_VFO_LOAD_BAND_QMB);
    rec_call(out, VS_CALL_VFO_STORE_WORK);

    /* Real vfo_swap_records_raw (0x003ae0) swaps all 90 bytes in-place. */
    out->records_swapped = 1u;

    rec_call(out, VS_CALL_VFO_LOAD_A);
    out->vfo_synth_flags &= (uint8_t)~0x08u;
    rec_call(out, VS_CALL_VFO_UPDATE_BAND);
    rec_call(out, VS_CALL_VFO_LOAD_B);
    out->vfo_synth_flags |= 0x08u;
    rec_call(out, VS_CALL_VFO_UPDATE_BAND);
    rec_call(out, VS_CALL_VFO_APPLY);
    rec_call(out, VS_CALL_VFO_RESET_FILTERS);
    rec_call(out, VS_CALL_VFO_MARK_REFRESH);
    rec_call(out, VS_CALL_TUNER_SYNC);
    rec_call(out, VS_CALL_VFO_MARK_DIRTY);
}

void vfo_swap_step(const struct vfo_swap_input *in,
                   struct vfo_swap_result *out)
{
    memset(out, 0, sizeof(*out));
    out->dial_motion_flags = in->dial_motion_flags;
    out->vfo_synth_flags = in->vfo_synth_flags;
    out->vfo_home_and_mt_flags = in->vfo_home_and_mt_flags;
    out->saved_regs_ok = 1u;

    switch (in->op) {
    case VS_OP_CALC_BAND_FRAM_ADDR:
        out->ret_r4 = calc_band_fram_addr(out->vfo_synth_flags, in->vfo_band_indices);
        break;

    case VS_OP_SWAP_RECORDS_RAW:
        out->records_swapped = 1u;
        break;

    case VS_OP_SAVE_ACTIVE_TO_FRAM:
        save_active_to_fram(in, out);
        break;

    case VS_OP_FLUSH_TO_FRAM:
        flush_to_fram(in, out);
        break;

    case VS_OP_SWAP_A_B:
        swap_a_b(in, out);
        break;

    default:
        break;
    }
}
