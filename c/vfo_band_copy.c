/* Original C99 behavioral model of MAIN 01-10 VFO loaders/copiers & band select. */
#include "vfo_band_copy.h"

#include <string.h>

static void rec_call(struct vbc_result *out, uint8_t id)
{
    if (out->call_count < VBC_MAX_CALLS) {
        out->calls[out->call_count++] = id;
    }
}

static uint8_t cycle_stack_slot(uint8_t byte_val, uint8_t band)
{
    uint8_t shift = (uint8_t)((band & 0x03u) * 2u);
    uint8_t mask = (uint8_t)(0x03u << shift);
    uint8_t slot = (uint8_t)((byte_val & mask) >> shift);
    slot = (uint8_t)((slot + 1u) & 0x03u);
    if (slot == 3u) {
        slot = 0u;
    }
    return (uint8_t)((byte_val & (uint8_t)~mask) | (uint8_t)(slot << shift));
}

static void do_copy_a_to_b(const struct vbc_input *in, struct vbc_result *out)
{
    if ((in->quick_dial_rounding_flags & 0x40u) ||
        (in->vfo_temp_and_tx_flags & 0x01u)) {
        out->key_event_flags |= 0x01u;
        return;
    }
    rec_call(out, VBC_CALL_BAND_STEP_READY);
    if (in->cond_flags & VBC_COND_STEP_BLOCKED) {
        out->key_event_flags |= 0x01u;
        return;
    }
    if (in->atas_active_and_tx_flags & 0x20u) {
        out->key_event_flags |= 0x01u;
        return;
    }
    if (in->scan_status_flags & 0x80u) {
        rec_call(out, VBC_CALL_SCAN_STOP);
        out->key_event_flags |= 0x01u;
        return;
    }

    /* vfo_copy_a_to_b_commit (0x00714e) */
    rec_call(out, VBC_CALL_MEM_RESTORE_TEMP);
    /* Real vfo_load_a (0x003a74): clears bit 3 & loads A into working buffer */
    out->vfo_synth_flags &= (uint8_t)~0x08u;
    out->work_matches = 1u;
    rec_call(out, VBC_CALL_VFO_FLUSH);
    out->vfo_synth_flags &= (uint8_t)~0x08u;
    rec_call(out, VBC_CALL_VFO_LOAD_BAND_QMB);
    out->vfo_synth_flags |= 0x08u;
    rec_call(out, VBC_CALL_VFO_UPDATE_BAND);

    /* vfo_refresh_after_copy_a_to_b (0x007186) */
    rec_call(out, VBC_CALL_VFO_IS_PLAIN);
    if ((in->cond_flags & VBC_COND_IS_PLAIN_C) != 0u &&
        (in->proc_eq_and_split_flags & 0x80u) != 0u) {
        rec_call(out, VBC_CALL_VFO_APPLY);
        rec_call(out, VBC_CALL_VFO_MARK_REFRESH);
    } else if ((in->proc_eq_and_split_flags & 0x80u) == 0u) {
        rec_call(out, VBC_CALL_VFO_RESET_FILTERS);
        rec_call(out, VBC_CALL_VFO_MARK_REFRESH);
    }

    rec_call(out, VBC_CALL_TUNER_SYNC);
    rec_call(out, VBC_CALL_VFO_MARK_DIRTY);
    rec_call(out, VBC_CALL_BEEP_CLICK);
}

static void do_copy_b_to_a(const struct vbc_input *in, struct vbc_result *out)
{
    if ((in->quick_dial_rounding_flags & 0x40u) ||
        (in->vfo_temp_and_tx_flags & 0x01u)) {
        return;
    }
    rec_call(out, VBC_CALL_BAND_STEP_READY);
    if (in->cond_flags & VBC_COND_STEP_BLOCKED) {
        return;
    }
    if (in->atas_active_and_tx_flags & 0x20u) {
        return;
    }
    if (in->scan_status_flags & 0x80u) {
        rec_call(out, VBC_CALL_SCAN_STOP);
        return;
    }

    /* vfo_copy_b_to_a_commit (0x0071fa) */
    rec_call(out, VBC_CALL_MEM_RESTORE_TEMP);
    out->vfo_synth_flags |= 0x08u;
    rec_call(out, VBC_CALL_VFO_LOAD_BAND_QMB);
    out->vfo_synth_flags &= (uint8_t)~0x08u;
    rec_call(out, VBC_CALL_VFO_UPDATE_BAND);

    /* vfo_refresh_after_copy_b_to_a (0x00722a) */
    rec_call(out, VBC_CALL_VFO_IS_PLAIN);
    if ((in->cond_flags & VBC_COND_IS_PLAIN_C) != 0u &&
        (in->proc_eq_and_split_flags & 0x80u) == 0u) {
        rec_call(out, VBC_CALL_VFO_APPLY);
        rec_call(out, VBC_CALL_VFO_MARK_REFRESH);
    } else if ((in->proc_eq_and_split_flags & 0x80u) != 0u) {
        rec_call(out, VBC_CALL_VFO_RESET_FILTERS);
        rec_call(out, VBC_CALL_VFO_MARK_REFRESH);
    }

    rec_call(out, VBC_CALL_TUNER_SYNC);
    rec_call(out, VBC_CALL_VFO_MARK_DIRTY);
    rec_call(out, VBC_CALL_BEEP_CLICK);
}

static void do_select_band(const struct vbc_input *in, struct vbc_result *out)
{
    uint8_t target = (uint8_t)(in->target_band & 0xFFu);

    if (out->vfo_memory_mode_flags & 0x02u) {
        rec_call(out, VBC_CALL_VFO_MARK_B_BAND);
    } else if (out->vfo_memory_mode_flags & 0x04u) {
        rec_call(out, VBC_CALL_VFO_ENTER_MT);
        rec_call(out, VBC_CALL_VFO_MARK_B_BAND);
    } else if (out->vfo_memory_mode_flags & 0x08u) {
        out->vfo_memory_mode_flags &= (uint8_t)~0x08u;
        rec_call(out, VBC_CALL_GET_ACTIVE_MEM);
        if ((in->cond_flags & VBC_COND_GET_MEM_C) == 0u) {
            return;
        }
        rec_call(out, VBC_CALL_VFO_ENTER_HOME);
        rec_call(out, VBC_CALL_VFO_MARK_B_BAND);
    } else if (out->vfo_memory_mode_flags & 0x10u) {
        rec_call(out, VBC_CALL_VFO_EXIT_HOME);
    } else if (out->vfo_memory_mode_flags & 0x20u) {
        rec_call(out, VBC_CALL_VFO_MARK_B_BAND);
    } else if (out->vfo_memory_mode_flags & 0x40u) {
        rec_call(out, VBC_CALL_GET_ACTIVE_MEM);
        if ((in->cond_flags & VBC_COND_GET_MEM_C) == 0u) {
            return;
        }
        rec_call(out, VBC_CALL_VFO_ENTER_HOME);
        rec_call(out, VBC_CALL_VFO_MARK_B_BAND);
    }

    if ((out->vfo_synth_flags & 0x08u) == 0u) {
        uint8_t cur = (uint8_t)(out->vfo_band_indices & 0x0Fu);
        if (target == cur) {
            uint8_t byte_idx = (uint8_t)(cur >> 2);
            out->band_stack[byte_idx] =
                cycle_stack_slot(out->band_stack[byte_idx], cur);
            rec_call(out, (byte_idx < 2u) ? VBC_CALL_FRAM_SAVE_15C
                                          : VBC_CALL_FRAM_SAVE_15E);
        } else {
            out->vfo_band_indices =
                (uint8_t)((out->vfo_band_indices & 0xF0u) | target);
            rec_call(out, VBC_CALL_FRAM_SAVE_15A);
        }
    } else {
        uint8_t shifted = (uint8_t)(target << 4);
        uint8_t cur_hi = (uint8_t)(out->vfo_band_indices & 0xF0u);
        if (shifted == cur_hi) {
            uint8_t cur = (uint8_t)(cur_hi >> 4);
            uint8_t byte_idx = (uint8_t)(cur >> 2);
            out->band_stack[4u + byte_idx] =
                cycle_stack_slot(out->band_stack[4u + byte_idx], cur);
            rec_call(out, (byte_idx < 2u) ? VBC_CALL_FRAM_SAVE_160
                                          : VBC_CALL_FRAM_SAVE_162);
        } else {
            out->vfo_band_indices =
                (uint8_t)((out->vfo_band_indices & 0x0Fu) | shifted);
            rec_call(out, VBC_CALL_FRAM_SAVE_15A);
        }
    }

    rec_call(out, VBC_CALL_VFO_APPLY_REFRESH);
    rec_call(out, VBC_CALL_VFO_MARK_FRAM_DIRTY);
}

void vfo_band_copy_step(const struct vbc_input *in, struct vbc_result *out)
{
    memset(out, 0, sizeof(*out));
    out->key_event_flags = in->key_event_flags;
    out->vfo_synth_flags = in->vfo_synth_flags;
    out->vfo_memory_mode_flags = in->vfo_memory_mode_flags;
    out->vfo_band_indices = in->vfo_band_indices;
    memcpy(out->band_stack, in->band_stack, sizeof(out->band_stack));
    out->saved_regs_ok = 1u;

    switch (in->op) {
    case VBC_OP_LOAD_RX:
        if (in->proc_eq_and_split_flags & 0x80u) {
            out->vfo_synth_flags |= 0x08u;
            out->work_matches = 2u;
        } else {
            out->vfo_synth_flags &= (uint8_t)~0x08u;
            out->work_matches = 1u;
        }
        break;
    case VBC_OP_LOAD_OPP:
        if (in->proc_eq_and_split_flags & 0x80u) {
            out->vfo_synth_flags &= (uint8_t)~0x08u;
            out->work_matches = 1u;
        } else {
            out->vfo_synth_flags |= 0x08u;
            out->work_matches = 2u;
        }
        break;
    case VBC_OP_LOAD_A:
        out->vfo_synth_flags &= (uint8_t)~0x08u;
        out->work_matches = 1u;
        break;
    case VBC_OP_LOAD_B:
        out->vfo_synth_flags |= 0x08u;
        out->work_matches = 2u;
        break;
    case VBC_OP_COPY_RAW_A_TO_B:
        out->copy_state = 1u;
        break;
    case VBC_OP_COPY_RAW_B_TO_A:
        out->copy_state = 2u;
        break;
    case VBC_OP_COPY_A_TO_B:
        do_copy_a_to_b(in, out);
        break;
    case VBC_OP_COPY_B_TO_A:
        do_copy_b_to_a(in, out);
        break;
    case VBC_OP_SELECT_BAND:
        do_select_band(in, out);
        break;
    default:
        break;
    }
}
