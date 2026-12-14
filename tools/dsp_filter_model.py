"""DSP 02-05 TX passband selection and shared AF reset access checks."""

import struct

from tools.dsp_audio_model import STACK, STORE, access

MODE, WIDTH = 0x118320AE, 0x118320B6
CACHE, STAGES, HISTORY = 0x11831560, 0x11831576, 0x11831580
SELECTORS = (*range(9), 255, 256, 32767, 32768, 65535)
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


def clear_history(events):
    # The update clears each 16-byte group upper half first. The AF
    # resampler below clears the same bytes in ascending address order.
    for i in range(128):
        access(events, STORE | (HISTORY + (i ^ 8)), 0, 1)


def passband(mode, selector):
    events = bytearray()
    clear_history(events)
    for i, byte in enumerate((999).to_bytes(2, "little") * 10):
        access(events, STORE | (CACHE + 2 + i), byte, 1)
    access(events, MODE, mode, 2)
    access(events, WIDTH, selector, 2)
    access(events, STORE | CACHE, mode, 2)
    index = selector if selector < len(FILTERS) else 3
    b, a, sections = FILTERS[index]
    access(events, 0x11831A30 + 4 * index, b)
    access(events, 0x11831A70 + 2 * index, sections, 2)
    access(events, 0x11831A50 + 4 * index, a)
    access(events, STORE | (STAGES + 2), b)
    access(events, STORE | (CACHE + 2 + 2 * mode), index, 2)
    access(events, STORE | STAGES, sections, 2)
    access(events, STORE | (STAGES + 6), a)
    return bytes(events)


def saved_registers(seed):
    def reg(offset):
        return seed ^ offset if seed else 0

    yield STACK, 0x11835D28, 4  # B14 (data page)
    # A15:A14, B13:B12, A13:A12, B11:B10 and A11:A10.
    for i, low in enumerate((0x38, 0x1030, 0x30, 0x1028, 0x28), 1):
        yield STACK - 8 * i, reg(low + 4) << 32 | reg(low), 8
    # B3 is the return sentinel. Scratch B2 is 2 after the preceding calls.
    yield STACK - 48, 0x11800000 << 32 | 2, 8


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


def af_resets(seed):
    events = bytearray()
    # Switch order, not the boot-time AF initializer.
    for i in range(0, 2048, 8):
        access(events, STORE | (0x1182A8A0 + i), 0, 8)
    for addr in (0x11835E9E, 0x11835E9C, 0x11835E98, 0x11835E9A):
        access(events, STORE | addr, 0, 2)
    clear_output_biquads(events)
    reset_resampler(events, list(saved_registers(seed)))
    return bytes(events)


def filter_trial(seed):
    for mode in range(10):
        for selector in SELECTORS:
            yield (mode, selector), passband(mode, selector)
            if (mode, selector) == (9, 6):
                yield "AF resets", af_resets(seed)


def check_filters(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for case, expected in filter_trial(seed):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(f"unexpected filter accesses at {case} (seed {seed})")
            offset = end
    if len(actual) != offset:
        raise ValueError("unexpected trailing filter data")


class Passband:
    """State after stock setup; the apply boundary does not alter history."""

    def __init__(self, mode, buffer):
        self.mode = mode
        self.widths = [999] * 10
        self.widths[mode] = self.active = 4
        self.buffer = buffer

    def call(self, mode, selector):
        events = bytearray()
        access(events, STACK | STORE, 0x11800000)
        access(events, CACHE, self.mode, 2)
        access(events, MODE, mode, 2)
        previous = self.widths[self.mode]
        access(events, CACHE + 2 + self.mode * 2, previous, 2)
        if mode != self.mode:
            self.mode = mode
            access(events, MODE, mode, 2)
            access(events, CACHE | STORE, mode, 2)
            clear_history(events)
            previous = 999  # Compared locally, not written to the incoming slot.

        if mode in (0, 1, 5):
            access(events, WIDTH, selector, 2)
            # The slot is zero-extended but the command is sign-extended.
            signed = selector if selector < 0x8000 else selector - 0x10000
            if previous != signed:
                access(events, MODE, mode, 2)
                access(events, WIDTH, selector, 2)
                access(events, CACHE | STORE, mode, 2)
                self.widths[mode] = selector
                access(events, STORE | (CACHE + 2 + 2 * mode), selector, 2)
                self.active = selector if selector < len(FILTERS) else 3
                b, a, count = FILTERS[self.active]
                access(events, 0x11831A70 + 2 * self.active, count, 2)
                access(events, 0x11831A50 + 4 * self.active, a)
                access(events, 0x11831A30 + 4 * self.active, b)
                access(events, STAGES | STORE, count, 2)
                access(events, (STAGES + 6) | STORE, a)
                access(events, (STAGES + 2) | STORE, b)
            access(events, STAGES + 6, FILTERS[self.active][1])
        elif mode != 6:
            self.active = 6
            b, a, count = FILTERS[6]
            access(events, 0x11831A68, a)
            access(events, 0x11831A7C, count, 2)
            access(events, 0x11831A48, b)
            access(events, (STAGES + 6) | STORE, a)
            access(events, STAGES | STORE, count, 2)
            access(events, (STAGES + 2) | STORE, b)
        if mode != 6:
            b, a, count = FILTERS[self.active]
            access(events, STAGES + 2, b)
            access(events, STAGES, count, 2)
            events.extend(
                struct.pack(
                    "<IB6I",
                    0x11813200,
                    0,
                    count,
                    b,
                    a,
                    HISTORY,
                    self.buffer,
                    self.buffer,
                )
            )
        access(events, STACK, 0x11800000)
        return bytes(events)


def run_trial(seed):
    buffer = 0x118282A0 if seed else 0x11827CA0
    for start in range(10):
        state = Passband(start, buffer)
        yield passband(start, 4)
        for other in range(10):
            yield state.call(other, 4)
            yield state.call(start, 4)
        for selector in (
            *range(7),
            7,
            7,
            32767,
            32767,
            32768,
            32768,
            65535,
            65535,
            999,
            999,
            4,
        ):
            yield state.call(start, selector)
        yield state.call((start + 1) % 10, 999)
        yield state.call(start, 999)
        yield state.call(start, 999)


def check_runs(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for call, expected in enumerate(run_trial(seed)):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(f"unexpected passband run at {call} (seed {seed})")
            offset = end
    if len(actual) != offset:
        raise ValueError("unexpected trailing passband run data")
