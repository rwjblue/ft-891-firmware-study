"""DSP 02-05: isolated CTCSS reset, linked FFT and supplied-spectrum controls."""

import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_fft_model import BUFFER, SEED, TABLES, bitrev, radix2, stock_roots
from tools.dsp_meter_model import bits
from tools.dsp_rx_am_model import poison
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_fm_af_model import (
    CACHE,
    CURSOR,
    GATE,
    PHASE,
    RETURN,
    RING,
    TAP_HIST,
    TONE,
)

BINS, STATUS = 0x1181E960, 0x11832052
INDEX, POWER, RIVAL = TAP_HIST + 32, TAP_HIST + 44, TAP_HIST + 48
PEAK, SP = 0x1180FE68, STACK - 16
NO_TONE = 50


def tone_bins(decoded):
    start = BINS - 0x11800000
    raw = decoded[start : start + 100]
    if len(raw) != 100:
        raise ValueError("incomplete CTCSS bin table")
    bins = struct.unpack("<50H", raw)
    if bins[0] != 29 or bins[-1] != 108 or any(a >= b for a, b in zip(bins, bins[1:])):
        raise ValueError("unexpected CTCSS bin range or order")
    return bins


def saved(seed):
    return tuple(seed ^ offset if seed else 0 for offset in (0x28, 0x2C, 0x1028))


def finish(events, seed, state, status, work):
    events.append(0)  # Second isolated post-return idle advance.
    events.extend(boundary(RETURN, RETURN, STACK, *saved(seed)))
    return events + state + status + work


def initialize(seed):
    events = bytearray()
    for base, size in ((RING, 4096), (TAP_HIST, 32)):
        for address in range(base, base + size, 8):
            access(events, STORE | address, 0, 8)
    access(events, STORE | CURSOR, 0, 2)
    access(events, STORE | PHASE, 0, 2)
    events.append(0)  # Cache and gate retire during the first idle advance.
    access(events, STORE | CACHE, 8, 2)
    access(events, STORE | GATE, 0, 2)
    state = bytearray(poison(seed, TAP_HIST - 8, 4168))
    state[8:40] = bytes(32)
    struct.pack_into("<4H", state, 42, 0, 0, 8, 0)
    state[64:-8] = bytes(4096)
    return finish(
        events,
        seed,
        state,
        poison(seed, STATUS - 2, 72),
        poison(seed, BUFFER - 16, 8216),
    )


def linked_fft(events, seed, roots):
    a10, a11, b10 = saved(seed)
    access(events, STORE | STACK, b10)
    access(events, STORE | (STACK - 8), a10 | (a11 << 32), 8)
    table = TABLES[1024]
    events.extend(boundary(0x11816200, 0x1180FCCA, SP, BUFFER, table, 1024))
    access(events, STORE | SP, BUFFER)
    amplitude = 1 / 1024 if seed else 0
    samples = [(amplitude * (-1) ** (i // 16), 0) for i in range(1024)]
    raw = radix2(events, BUFFER, samples, table, roots)
    access(events, SP, BUFFER)
    events.extend(boundary(0x11816AC0, 0x1180FCD4, SP, BUFFER, 1024))
    return bitrev(events, BUFFER, raw)


def power(pair):
    x, y = pair
    return f32(f32(x * x) + f32(y * y))


def search(events, bins, spectrum):
    # The first group of five has a longer lookup lead than the other nine.
    lookup = sample = 0
    for group in range(10):
        for fetch, read in ((3, 1), (1, 2), (1, 2)) if group else ((4, 3), (1, 2)):
            for _ in range(fetch):
                access(events, BINS + lookup * 2, bins[lookup], 2)
                lookup += 1
            for _ in range(read):
                offset = bins[sample] * 8
                access(
                    events,
                    BUFFER + offset,
                    struct.unpack_from("<Q", spectrum, offset)[0],
                    8,
                )
                sample += 1

    pairs = list(struct.iter_unpack("<ff", spectrum))
    index = max(range(len(bins)), key=lambda i: power(pairs[bins[i]]))
    center = bins[index]
    best = power(pairs[center])
    if best == 0:
        index, center = NO_TONE, 0
    events.extend(boundary(PEAK, NO_TONE, SP, center, index, bits(best), index))
    for offset in (-8, -4, 0, 8, 4, 12):
        access(events, STORE | (BUFFER + 8 * center + offset), 0)
        if offset == -8:
            access(events, STORE | POWER, bits(best))
    for i in range(2, 120):
        if abs(i - center) <= 1:
            pairs[i] = (0, 0)
        x, y = pairs[i]
        access(events, BUFFER + 8 * i, bits(x) | (bits(y) << 32), 8)
    rival = max(map(power, pairs[2:120]))
    access(events, STORE | RIVAL, bits(rival))
    if best < f32(0.0001) or best < f32(5 * rival):
        index = NO_TONE
    access(events, STORE | INDEX, index, 2)
    return center, best, rival, index


def detector(events, seed, bins, spectrum, cache, gate, tone):
    center, best, rival, index = search(events, bins, spectrum)
    if index != NO_TONE:
        access(events, CACHE, cache, 2)
        access(events, GATE, gate, 2)
    match = index != NO_TONE and cache == index and gate != 0
    access(events, STORE | STATUS, 0, 2)
    if match:
        access(events, STORE | STATUS, 1, 2)
    a10, a11, b10 = saved(seed)
    access(events, STACK - 8, a10 | (a11 << 32), 8)
    access(events, STACK, b10)
    events.append(0)

    state = bytearray(poison(seed, TAP_HIST - 8, 4168))
    struct.pack_into("<H", state, 40, index)
    struct.pack_into("<2H", state, 46, cache, gate)
    struct.pack_into("<2f", state, 52, best, rival)
    status = bytearray(poison(seed, STATUS - 2, 72))
    struct.pack_into("<H", status, 2, match)
    struct.pack_into("<H", status, TONE - (STATUS - 2), tone)
    work = bytearray(poison(seed, BUFFER - 16, 8216))
    work[16:-8] = spectrum
    # With no positive candidate, the first pair is *before* the FFT buffer.
    start = 16 + 8 * (center - 1)
    work[start : start + 24] = bytes(24)
    return finish(events, seed, state, status, work)


def supplied_windows():
    ratio = {1: (9, 0), 31: (0, 2), 32: (1, -2), 33: (2, 0), 119: (1, 0), 120: (0, 9)}
    # Slot 0x44 changes from 0 to 4 without a read. Only cache and gate matter.
    yield "tone zero", 3, 1, 0, ratio
    yield "tone four", 3, 1, 4, ratio
    yield "cache mismatch", 0x103, 1, 4, ratio
    yield "gate clear", 3, 0, 4, ratio
    yield "gate high byte", 3, 0x100, 4, ratio
    yield "ratio below", 3, 1, 4, ratio | {119: (1 + 2**-23, 0)}
    yield "first rival", 3, 1, 4, ratio | {2: (0, -2)}
    yield "at floor", 49, 1, 50, {108: (0.01, 0)}
    yield "below floor", 49, 1, 50, {108: (f32(0.01) - 2**-30, 2**-18)}
    yield "tie", 0, 1, 1, {29: (-3, 4), 30: (5, 0)}
    yield "rounded products", 3, 1, 4, {32: (0.1, 0.2), 2: (0.1, 0)}


def ctcss_trials(decoded):
    bins = tone_bins(decoded)
    roots = stock_roots(decoded, 1024)
    for seed, label in ((0, "silence"), (SEED, "square wave")):
        yield f"reset {seed:#x}", initialize(seed)
        events = bytearray()
        spectrum = linked_fft(events, seed, roots)
        yield label, detector(events, seed, bins, spectrum, 3, 1, 0)
    for label, cache, gate, tone, values in supplied_windows():
        spectrum = bytearray(8192)
        for i, pair in values.items():
            struct.pack_into("<ff", spectrum, 8 * i, *pair)
        yield label, detector(bytearray(), SEED, bins, spectrum, cache, gate, tone)


def check_ctcss(actual, decoded):
    start = 0
    for label, expected in ctcss_trials(decoded):
        end = start + len(expected)
        if actual[start:end] != expected:
            raise ValueError(f"unexpected CTCSS {label} accesses, state or guards")
        start = end
    if start != len(actual):
        raise ValueError("extra CTCSS probe data")
