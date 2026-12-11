/* Host unit tests for c/vfo_swap.c (no firmware required). */
#include "vfo_swap.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_band_fram_address_math(void)
{
    struct vfo_swap_input in;
    struct vfo_swap_result out;
    uint8_t b;

    memset(&in, 0, sizeof(in));
    in.op = VS_OP_CALC_BAND_FRAM_ADDR;
    for (b = 0; b < 13; ++b) {
        in.vfo_synth_flags = 0x00u; /* VFO-A */
        in.vfo_band_indices = b;
        vfo_swap_step(&in, &out);
        assert(out.ret_r4 == (uint16_t)(VS_FRAM_VFO_A_BASE + b * VS_RECORD_SIZE));

        in.vfo_synth_flags = 0x08u; /* VFO-B */
        in.vfo_band_indices = (uint8_t)(b << 4);
        vfo_swap_step(&in, &out);
        assert(out.ret_r4 == (uint16_t)(VS_FRAM_VFO_B_BASE + b * VS_RECORD_SIZE));
    }
}

static void test_save_active_and_flush_routing(void)
{
    struct vfo_swap_input in;
    struct vfo_swap_result out;

    /* VFO-A plain band record byte save */
    memset(&in, 0, sizeof(in));
    in.op = VS_OP_SAVE_ACTIVE_TO_FRAM;
    in.vfo_band_indices = 0x53u; /* A=3, B=5 */
    in.field_offset = 0x12u;
    in.data_byte = 0x7Eu;
    in.cond_flags = VS_COND_RESOLVE_BAND_C;
    vfo_swap_step(&in, &out);
    assert(out.fram_write_addr == (uint16_t)(VS_FRAM_VFO_A_BASE + 3u * 90u + 0x12u));
    assert(out.fram_write_byte == 0x7Eu);

    /* MT mode with bits 7..6 not both set saves full MT record instead of single byte */
    in.vfo_memory_mode_flags = 0x08u;
    in.vfo_home_and_mt_flags = 0x80u;
    vfo_swap_step(&in, &out);
    assert(out.vfo_home_and_mt_flags == 0xC0u);
    assert(out.call_count == 2u);
    assert(out.calls[0] == VS_CALL_FRAM_SAVE_MT_REC);
    assert(out.calls[1] == VS_CALL_FRAM_SAVE_VFO_MODE);
}

static void test_vfo_swap_a_b_orchestration(void)
{
    struct vfo_swap_input in;
    struct vfo_swap_result out;

    memset(&in, 0, sizeof(in));
    in.op = VS_OP_SWAP_A_B;
    in.dial_motion_flags = 0x80u; /* full dirty VFO-A -> flushed on first flush call */
    in.vfo_memory_mode_flags = 0x08u; /* MT record -> 2 calls inside flush */
    vfo_swap_step(&in, &out);
    assert(out.records_swapped == 1u);
    assert(out.vfo_synth_flags == 0x08u);
    assert(out.dial_motion_flags == 0x00u);
    assert(out.call_count == 19u);
    assert(out.calls[0] == VS_CALL_BAND_STEP_READY);
    /* Full 21-call worst-case path (split=0, dial=0xF0, mm=0x08):
     * pass 1 (opp = VFO-B) updates band record; pass 2 (rx = VFO-A) flushes MT mode/freq. */
    memset(&in, 0, sizeof(in));
    in.op = VS_OP_SWAP_A_B;
    in.dial_motion_flags = 0xF0u;
    in.vfo_memory_mode_flags = 0x08u;
    vfo_swap_step(&in, &out);
    assert(out.records_swapped == 1u);
    assert(out.vfo_synth_flags == 0x08u);
    assert(out.dial_motion_flags == 0x10u);
    assert(out.vfo_home_and_mt_flags == 0x80u);
    assert(out.call_count == 21u);
    assert(out.call_count < VS_MAX_CALLS);
    assert(out.calls[2] == VS_CALL_VFO_LOAD_OPP);
    assert(out.calls[3] == VS_CALL_VFO_UPDATE_BAND);
    assert(out.calls[4] == VS_CALL_VFO_LOAD_RX);
    assert(out.calls[5] == VS_CALL_FRAM_SAVE_MEM_CH);
    assert(out.calls[6] == VS_CALL_FRAM_SAVE_MT_MF);
    assert(out.calls[7] == VS_CALL_FRAM_SAVE_VFO_MODE);
    assert(out.calls[20] == VS_CALL_VFO_MARK_DIRTY);

    /* Split=1 mirrors the selection: pass 1 (opp = VFO-A) updates band; pass 2 (rx = VFO-B) flushes MT mode/freq */
    memset(&in, 0, sizeof(in));
    in.op = VS_OP_SWAP_A_B;
    in.proc_eq_and_split_flags = 0x80u;
    in.dial_motion_flags = 0xF0u;
    in.vfo_memory_mode_flags = 0x08u;
    vfo_swap_step(&in, &out);
    assert(out.records_swapped == 1u);
    assert(out.vfo_synth_flags == 0x08u);
    assert(out.dial_motion_flags == 0x40u);
    assert(out.vfo_home_and_mt_flags == 0x80u);
    assert(out.call_count == 21u);
    assert(out.calls[3] == VS_CALL_VFO_UPDATE_BAND);
    assert(out.calls[5] == VS_CALL_FRAM_SAVE_MEM_CH);

    /* Guard exit: band_step_ready blocked */
    memset(&in, 0, sizeof(in));
    in.op = VS_OP_SWAP_A_B;
    in.cond_flags = VS_COND_STEP_BLOCKED;
    vfo_swap_step(&in, &out);
    assert(out.records_swapped == 0u);
    assert(out.call_count == 1u);
    assert(out.calls[0] == VS_CALL_BAND_STEP_READY);

    /* Guard exit: scan active stops scan and returns */
    memset(&in, 0, sizeof(in));
    in.op = VS_OP_SWAP_A_B;
    in.scan_status_flags = 0x80u;
    vfo_swap_step(&in, &out);
    assert(out.records_swapped == 0u);
    assert(out.call_count == 2u);
    assert(out.calls[1] == VS_CALL_SCAN_STOP);
}

int main(void)
{
    test_band_fram_address_math();
    test_save_active_and_flush_routing();
    test_vfo_swap_a_b_orchestration();
    puts("VFO A/B swap & FRAM persistence model: host behavioral self-tests passed");
    return 0;
}
