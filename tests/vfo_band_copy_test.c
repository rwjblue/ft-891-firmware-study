/* Host unit tests for c/vfo_band_copy.c (no firmware required). */
#include "vfo_band_copy.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

static void test_vfo_copy_differences(void)
{
    struct vbc_input in;
    struct vbc_result out;

    /* Guard exit on A->B sets key_event_flags bit 0; B->A does not */
    memset(&in, 0, sizeof(in));
    in.op = VBC_OP_COPY_A_TO_B;
    in.atas_active_and_tx_flags = 0x20u;
    vfo_band_copy_step(&in, &out);
    assert(out.key_event_flags == 0x01u);

    in.op = VBC_OP_COPY_B_TO_A;
    vfo_band_copy_step(&in, &out);
    assert(out.key_event_flags == 0x00u);

    /* Full A->B commit loads A, flushes, updates B, refreshes, beeps */
    memset(&in, 0, sizeof(in));
    in.op = VBC_OP_COPY_A_TO_B;
    in.cond_flags = VBC_COND_IS_PLAIN_C;
    in.proc_eq_and_split_flags = 0x80u;
    vfo_band_copy_step(&in, &out);
    assert(out.work_matches == 1u);
    assert(out.vfo_synth_flags == 0x08u);
    assert(out.call_count == 11u);
    assert(out.calls[out.call_count - 1] == VBC_CALL_BEEP_CLICK);
}

static void test_select_band_and_stack_cycling(void)
{
    struct vbc_input in;
    struct vbc_result out;

    /* Different band updates nibble and saves FRAM 0x15a */
    memset(&in, 0, sizeof(in));
    in.op = VBC_OP_SELECT_BAND;
    in.vfo_band_indices = 0x53u; /* A=3, B=5 */
    in.target_band = 7u;
    vfo_band_copy_step(&in, &out);
    assert(out.vfo_band_indices == 0x57u);
    assert(out.call_count == 3u);
    assert(out.calls[0] == VBC_CALL_FRAM_SAVE_15A);

    /* Same band cycles 2-bit stack slot 0->1->2->0 */
    in.target_band = 3u;
    in.band_stack[0] = 0x80u; /* band 3 (bits 7..6) = 2 -> wraps to 0 */
    vfo_band_copy_step(&in, &out);
    assert(out.band_stack[0] == 0x00u);
    assert(out.calls[0] == VBC_CALL_FRAM_SAVE_15C);
}

int main(void)
{
    test_vfo_copy_differences();
    test_select_band_and_stack_cycling();
    puts("VFO copy & band select model: host behavioral self-tests passed");
    return 0;
}
