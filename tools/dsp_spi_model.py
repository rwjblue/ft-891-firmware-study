"""Independent INT7 state, peripheral traffic and S-meter responses for DSP 02-05."""

import struct

from tools.dsp_meter_model import RECORD, bits

SPI = 0x01F0E000
RING = 0x11833348
LAST = 0x11835E5C
STATE = struct.Struct("<I4HfH16I")


def read(address, value):
    return struct.pack("<II", address, value)


def store(address, value):
    return read(address | 0x80000000, value)


def half(address, value):
    return struct.pack("<IH", address | 0x80000000, value)


def setup(seed):
    """Idle PSC, module enabled, INT7 initially disabled."""
    mux = 0x01C14134
    return b"".join(
        (
            store(0x01E27A28, 3),
            store(0x01E27120, 1),
            read(0x01E27128, 0),
            read(0x01E27828, 3),
            read(mux, seed),
            store(mux, (seed & 0xFFF0F00F) | 0x10110),
            store(SPI, 1),
            store(SPI, 0),
            store(SPI + 4, 3),
            store(SPI + 0x14, 0xA01),
            store(SPI + 0x50, 0x2FF0F),
            store(SPI + 0x4C, 1),
            store(SPI + 0x0C, 0x100),
            store(SPI + 4, 0x1000003),
            read(0x01800104, 0xC2345619),
            store(0x01800104, 0xAB345619),
            store(SPI + 8, 0x100),
            half(LAST + 16, 0),
            store(LAST + 12, 0),
            store(SPI + 0x38, 0),
            half(LAST + 8, 0),
        )
    )


def meter(seed, ready):
    # Hold the AGC product at 1 and offset at 50.75. The ready flag alone
    # distinguishes the computed low byte from the missing-sample override.
    level = 154 if ready else 255
    high = 0xAB if seed else 0x34
    word = high << 8 | level
    ports = bytes((4, 3, 0, level, 4, 1, 4, 3, 0, high, 4, 1))
    return RECORD.pack(
        0x21,
        bits(1),
        bits(101.5),
        word,
        level,
        word,
        0x7755,
        0,
        0.25,
        3.75,
        0x70,
        12,
        ports,
    )


def spi_trial(seed, *, full=False):
    """Keep one live ring and phase counter across every interrupt and poll."""
    ring = list(range(100, 116))
    index, phase, count = 14, int(bool(seed)), 0
    last, mean, ready = 0xABCDEF, 0, 0

    def record(events, poll=False):
        state = STATE.pack(last, index, phase, count, 0x3344, mean, ready, *ring)
        return (
            bytes([len(events)])
            + events
            + state
            + (meter(seed, ready) if poll else b"")
        )

    def interrupt(vector, word, scope=False, poll=False):
        nonlocal index, phase, count, last, mean, ready
        last = vector >> 1
        events = (
            store(0x01800044, 1 << 11) + read(SPI + 0x64, vector) + store(LAST, last)
        )
        if last != 0x12:
            return record(events)
        events += store(SPI + 0x38, 0) + read(SPI + 0x40, word)
        if scope:
            last, ready = word, 0
            events += store(LAST, word) + half(LAST + 16, 0)
        else:
            slot = index
            ring[slot] = word >> 2
            index = (index + 1) % 16
            events += half(LAST + 4, index) + store(RING + 4 * slot, ring[slot])
            count += 1
            if count == 10001:
                count = 0
                phase ^= 2
                events += half(LAST + 6, phase) + half(LAST + 8, 0)
                events += store(0x01E26090 if phase & 2 else 0x01E26094, 1 << 25)
            else:
                events += half(LAST + 8, count)
            if phase & 2:
                # Eight doubleword reads include the sample just written.
                for i in range(0, 16, 2):
                    events += struct.pack("<III", RING + 4 * i, ring[i], ring[i + 1])
                mean, ready = sum(ring) / 16, 1
                events += store(LAST + 12, bits(mean)) + half(LAST + 16, ready)
        return record(events, poll)

    yield record(setup(seed), True)
    for vector in range(256):
        yield interrupt(vector, 0x1000 + vector, scope=True)
    yield interrupt(0x10024, 1)
    for first, last_sample in ((1, 10001), (10002, 20003)):
        if not full:
            count = 9984  # Skip 624 whole turns, then replace all 16 samples.
        for n in range(first + count, last_sample + 1):
            yield interrupt(
                0x24 | (n & 1), (73 * n + 3) & 0x7FFF, poll=n in (10000, 10001, 20002)
            )
    yield interrupt(0x24, 0x89ABCDEF, scope=True, poll=True)
    yield interrupt(0x25, 0x80001249, poll=True)


def check_spi(actual, *, full=False):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for step, expected in enumerate(spi_trial(seed, full=full)):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected SPI1 INT7 result at step {step} (seed {seed})"
                )
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing INT7 data")
