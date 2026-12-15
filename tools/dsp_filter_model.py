"""Shared DSP 02-05 TX filter table and AF reset helpers."""

from tools.dsp_audio_model import STORE, access

HISTORY = 0x11831580
# Addresses and section counts from the sized filter rows in ram-cinit.tsv.
FILTERS = (
    (0x11831600, 0x11831660, 8),
    (0x118316A0, 0x11831700, 8),
    (0x11831740, 0x118317B0, 9),
    (0x118317F8, 0x11831868, 9),
    (0x118318B0, 0x11831938, 11),
    (0x11831990, 0x118319C0, 4),
    (0x118319E0, 0x11831A10, 4),
)


def clear_output_biquads(events):
    for i in range(0, 32, 8):
        for section in (2, 0, 3, 1, 4):
            access(events, STORE | (0x118310B0 + 32 * section + i), 0, 8)


def clear_biquad_prefix(events):
    for i in range(0, 72, 8):
        access(events, STORE | (0x11831020 + i), 0, 8)
        access(events, STORE | (0x11831068 + i), 0, 8)


def reset_resampler(events, stack):
    def store(addr, value=0, size=8):
        access(events, STORE | addr, value, size)

    for slot in stack:
        store(*slot)
    clear_biquad_prefix(events)
    tx, rx = 0x118311E0, 0x11831300
    for line, desc, handle in (
        (tx, 0x1183141C, 0x11835EAC),
        (rx, 0x1183142C, 0x11835EB0),
    ):
        for i in range(71):
            store(line + 4 * i, 0, 4)
        for i, value in enumerate((line, 0x11831150, 71, 0)):
            store(desc + 4 * i, value, 4)
        store(handle, desc, 4)
    # The caller clears both 71-word delay lines a second time.
    for i in range(0, 280, 8):
        store(tx + i)
        store(rx + i)
    store(rx + 280, 0, 4)
    store(tx + 280, 0, 4)
    for i in range(0, 144, 8):
        store(0x11831440 + i)
        store(0x118314D0 + i)
    store(0x11835EB4, 0, 2)
    store(0x11832228)
    store(0x11835EB6, 0, 2)
    for i in range(128):
        store(HISTORY + i, 0, 1)
    for slot in reversed(stack):
        access(events, *slot)
