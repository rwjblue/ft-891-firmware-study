"""DSP 02-05 ISTP: first transfer from each slot, without entering its target."""

import struct

from tools.dsp_audio_model import STACK, STORE, access
from tools.dsp_uart_startup_model import ISTP

# Address expectations are independent of both the decoder and the observed B0.
TARGETS = {
    0: 0x11800020,
    4: 0x11812AE0,
    5: 0x11803B98,
    6: 0x1180F454,
    7: 0x11812E20,
    8: 0x1180F6C0,
    15: 0x11816F00,
}
NMI = ISTP + 32


def istp_trials():
    for slot in range(16):
        entry = ISTP + 32 * slot
        target = TARGETS.get(slot, NMI)
        for seed, sp in ((0x13579BDF, STACK), (0xECA86420, STACK - 0x100)):
            b0 = seed ^ slot
            events = bytearray(struct.pack("<3I", entry, b0, sp))
            access(events, STORE | (sp - 4), b0)
            events += struct.pack("<3I", entry + 12, target, sp - 4)
            access(events, sp - 4, b0)
            # At the start of the last delay cycle only SP has been restored.
            events += struct.pack("<3I", entry + 24, target, sp)
            events += struct.pack("<3I", target, b0, sp)
            events += struct.pack("<3I", b0 ^ 0xAAAAAAAA, b0, b0 ^ 0x55555555)
            yield slot, sp, events


def check_istp_vectors(actual):
    offset = 0
    for slot, sp, expected in istp_trials():
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"unexpected ISTP transfer (slot {slot}, SP {sp:#x})")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing ISTP data")
