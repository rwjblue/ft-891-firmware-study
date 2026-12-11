/* Original C99 cross-board model of MAIN 0x20 TX and PANEL 0x20 RX/render. */
#include "panel_frame20.h"

#include <string.h>

void pf20_build_payload(uint8_t seed,
                        uint8_t payload19,
                        uint8_t aux168,
                        uint8_t aux169,
                        uint8_t aux180,
                        uint8_t aux181,
                        uint8_t out_payload[PF20_PAYLOAD_BYTES])
{
    uint16_t i;
    for (i = 0; i < PF20_PAYLOAD_BYTES; ++i) {
        out_payload[i] = (uint8_t)(seed + (uint8_t)i);
    }
    out_payload[19] = payload19;
    out_payload[PF20_OFF_DUAL_METER_0] = aux168;
    out_payload[PF20_OFF_DUAL_METER_1] = aux169;
    out_payload[PF20_OFF_VOLTMETER_0] = aux180;
    out_payload[PF20_OFF_VOLTMETER_1] = aux181;
}

uint16_t pf20_expected_cmd_length(uint8_t cmd_id)
{
    switch (cmd_id) {
    case 0x20u: return 182u;
    case 0x21u: return 366u;
    case 0x40u: return 384u;
    case 0x42u: return 378u;
    case 0x70u: return 379u;
    case 0x71u: return 100u;
    case 0x72u: return 240u;
    case 0x74u: return 1u;
    case 0x31u: return 1u;
    case 0x76u: return 1u;
    case 0x43u: return 291u;
    default:    return 0u;
    }
}

void pf20_main_step(const struct pf20_main_input *in,
                    struct pf20_main_result *out)
{
    uint8_t stage[PF20_FRAME_BYTES];
    uint8_t shadow[PF20_FRAME_BYTES];
    uint16_t i;
    uint8_t sum = 0u;
    int changed = 0;

    memset(out, 0, sizeof(*out));
    out->trigger_flags = in->trigger_flags;
    out->tx_flags = in->tx_flags;
    out->sci5_scr = in->sci5_scr;
    out->saved_regs_ok = 1u;

    stage[0] = 0x20u;
    pf20_build_payload(in->seed, (uint8_t)(in->seed + 19u), in->aux168,
                       in->aux169, in->aux180, in->aux181, stage + 1);
    memcpy(shadow, stage, sizeof(shadow));
    if (!in->same_as_prev && in->diff_offset < PF20_PAYLOAD_BYTES) {
        shadow[1u + in->diff_offset] ^= 0x01u;
    }

    if (in->pace_timer != 0u && (in->pace_force_flags & 0x80u) == 0u) {
        out->shadow_aux168 = shadow[1u + PF20_OFF_DUAL_METER_0];
        out->shadow_aux169 = shadow[1u + PF20_OFF_DUAL_METER_1];
        out->shadow_aux180 = shadow[1u + PF20_OFF_VOLTMETER_0];
        out->shadow_aux181 = shadow[1u + PF20_OFF_VOLTMETER_1];
        return;
    }

    out->stage_called = 1u;
    if (memcmp(stage, shadow, sizeof(stage)) != 0) {
        memcpy(shadow, stage, sizeof(shadow));
        changed = 1;
    }

    out->shadow_aux168 = shadow[1u + PF20_OFF_DUAL_METER_0];
    out->shadow_aux169 = shadow[1u + PF20_OFF_DUAL_METER_1];
    out->shadow_aux180 = shadow[1u + PF20_OFF_VOLTMETER_0];
    out->shadow_aux181 = shadow[1u + PF20_OFF_VOLTMETER_1];

    if (!changed && (out->trigger_flags & 0x01u) == 0u) {
        return;
    }

    out->trigger_flags &= (uint8_t)~0x01u;
    out->tx_started = 1u;
    out->tx_len = PF20_WIRE_BYTES;
    out->tx_retries = 3u;
    out->tx_flags |= 0x40u;
    out->sci5_scr |= 0x80u;
    for (i = 0; i < PF20_FRAME_BYTES; ++i) {
        sum = (uint8_t)(sum + shadow[i]);
    }
    out->checksum = sum;
}

static void rec_panel_call(struct pf20_panel_result *out, uint8_t id)
{
    if (out->call_count < PF20_PANEL_MAX_CALLS) {
        out->calls[out->call_count++] = id;
    }
}

void pf20_panel_step(const struct pf20_panel_input *in,
                     struct pf20_panel_result *out)
{
    uint16_t start_off = (uint16_t)(in->ring_start_off % PF20_RING_SIZE);

    memset(out, 0, sizeof(*out));
    out->next_ring_off = start_off;
    out->status_flags = 0x08u; /* runner seeds bit 3 = 1 before dispatch */
    out->saved_regs_ok = 1u;

    if (in->ring_empty) {
        return;
    }

    /* Advance past 2-byte big-endian length + 183-byte frame, wrapping at 400. */
    out->next_ring_off = (uint16_t)((start_off + 2u + PF20_FRAME_BYTES) % PF20_RING_SIZE);
    rec_panel_call(out, PF20_PCALL_SEND_ACK_NAK);
    out->status_flags &= (uint8_t)~0x08u;

    if ((in->splash_hold & 0x01u) != 0u) {
        return;
    }

    /* Stock 0x20 handler copies 182 payload bytes from 0xff2346 -> 0xff295b. */
    out->payload_ok = 1u;
    out->rx_aux168 = in->aux168;
    out->rx_aux169 = in->aux169;
    out->rx_aux180 = in->aux180;
    out->rx_aux181 = in->aux181;

    if (in->startup_timer != 0u) {
        return;
    }

    out->screen_id = 1u;
    rec_panel_call(out, PF20_PCALL_LCD_CLEAR);
    rec_panel_call(out, PF20_PCALL_DRAW_4B9C);
    rec_panel_call(out, PF20_PCALL_DRAW_4D84);
    rec_panel_call(out, PF20_PCALL_DRAW_4DF6);
    rec_panel_call(out, PF20_PCALL_DRAW_4820);
    rec_panel_call(out, PF20_PCALL_DRAW_49C8);
    if ((in->payload19 & 0x01u) == 0u) {
        rec_panel_call(out, PF20_PCALL_DRAW_4AA4);
    } else {
        rec_panel_call(out, PF20_PCALL_DRAW_4A0E);
    }
    rec_panel_call(out, PF20_PCALL_DRAW_METER);
    rec_panel_call(out, PF20_PCALL_DRAW_SUB);
    rec_panel_call(out, PF20_PCALL_DRAW_24E4);
    rec_panel_call(out, PF20_PCALL_DRAW_27B0);
    rec_panel_call(out, PF20_PCALL_DRAW_OVERLAYS);
    rec_panel_call(out, PF20_PCALL_LCD_FLUSH);
    out->status_flags |= 0x02u;
}
