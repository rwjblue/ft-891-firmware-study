"""DSP 02-05 TX baseband reset, RX dirty flag and TX IF oscillator setup."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32

SHIFT = 0x118320BE
SHIFTS = (
    -32768,
    -2401,
    -2400,
    -2399,
    -150,
    -70,
    -1,
    0,
    1,
    70,
    150,
    2399,
    2400,
    2401,
    32767,
)


def baseband_reset():
    events = bytearray()
    # Two 64-float arrays, interleaved by the software-pipelined loop.
    # In the middle six groups, the next group's third pair retires
    # before this group's first. The prologue and epilogue differ.
    first, ring = 0x11832230, 0x11832330
    for offset in range(0, 256, 32):
        if offset < 64:
            access(events, STORE | (first + offset + 16), 0, 8)
        for pair in (1, 2, 0, 3):
            access(events, STORE | (ring + offset + 8 * pair), 0, 8)
        for pair in (1, 3):
            access(events, STORE | (first + offset + 8 * pair), 0, 8)
        if 32 <= offset < 224:
            access(events, STORE | (first + offset + 32 + 16), 0, 8)
        access(events, STORE | (first + offset), 0, 8)
    for addr in (0x11835D48, 0x11835D40, 0x11835D30, 0x11835D50, 0x11835D2C):
        access(events, STORE | addr, 0)
    for addr in (0x11835D2A, 0x11835D28):
        access(events, STORE | addr, 0, 2)
    return bytes(events)


def phase_increment(offset):
    # Keep both the rounded reciprocal and the intermediate product.
    turns = f32((24000 + offset) * f32(1 / 96000))
    return f32((turns + turns) * f32(math.pi))


def store_float(events, addr, value):
    access(events, STORE | addr, struct.unpack("<I", struct.pack("<f", value))[0])


def cw_init(shift):
    events = bytearray()
    access(events, SHIFT, shift, 2)
    access(events, STORE | 0x11835E8C, 0)
    access(events, STORE | 0x11835E80, shift, 2)
    store_float(events, 0x11835E84, 10 * shift)
    store_float(events, 0x11835E88, phase_increment(-10 * shift))
    return bytes(events)


def ssb_init(shift, side):
    events = bytearray()
    access(events, SHIFT, shift, 2)
    if shift:
        access(events, SHIFT, shift, 2)
    cached = shift or -150
    store_float(events, 0x11835DF0, 1 if side else -1)
    access(events, STORE | 0x11835DDC, cached, 2)
    # Zero takes the fallback path. Its carrier store precedes the first
    # state clear, unlike an explicit -150 with the same final state.
    if not shift:
        store_float(events, 0x11835DE0, 10 * cached)
    access(events, STORE | 0x118333D0, 0, 8)
    if shift:
        store_float(events, 0x11835DE0, 10 * cached)
    access(events, STORE | 0x11835DEC, 0)
    access(events, STORE | 0x118333D8, 0, 8)
    access(events, STORE | 0x11835DE8, 0)
    store_float(events, 0x11835DE4, phase_increment(10 * cached))
    return bytes(events)


def mod_reset(shift):
    events = bytearray()
    access(events, STORE | STACK, 0x11800000)
    access(events, STORE | 0x11835ECC, 1, 2)
    events.extend(ssb_init(shift, 0))
    access(events, STACK, 0x11800000)
    return bytes(events)


def mod_trials():
    yield "baseband", baseband_reset()
    yield "RX dirty", struct.pack("<IBH", STORE | 0x11835ECA, 2, 1)
    for shift in SHIFTS:
        yield f"CW {shift}", cw_init(shift)
        yield f"TX reset {shift}", mod_reset(shift)
        for side in (0, 1, -1, 0x10000):
            yield f"SSB {shift}, A4={side}", ssb_init(shift, side)


def check_mod_resets(data):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for name, expected in mod_trials():
            end = offset + len(expected)
            if data[offset:end] != expected:
                raise ValueError(f"unexpected accesses at {name} (seed {seed:#x})")
            offset = end
    if offset != len(data):
        raise ValueError("extra TX reset accesses")


MODES = (*range(11), 0x105, 0x8000, 0xFFFF)
DIRTY, LAST = 0x11835ECC, 0x11835ECE


def mod_dispatch(seed, previous, mode, dirty):
    events = bytearray()

    def reg(offset):
        return seed ^ offset if seed else 0

    def call(target, link, a4=0x1000, b4=0x2000):
        # Register snapshots at entry, not a claim that every register is used.
        events.extend(struct.pack("<IB5I", target, 0, a4, b4, 0x3000, link, STACK - 24))

    saved = (
        (STACK, reg(0x2C), 4),
        (STACK - 8, reg(0x102C) << 32 | reg(0x1028), 8),
        (STACK - 16, reg(0x28), 4),
    )
    for addr, value, width in saved:
        access(events, STORE | addr, value, width)
    access(events, LAST, previous, 2)
    access(events, 0x118320AE, mode, 2)
    access(events, DIRTY, dirty, 2)
    access(events, STORE | LAST, mode, 2)
    refresh = dirty | int(previous != mode)
    access(events, STORE | DIRTY, refresh, 2)
    shift = 70 if seed else 0
    if mode in (2, 3, 7, 8):
        b4 = 0x2000
        if refresh:
            call(0x11816400, 0x11815C2C)
            events.extend(cw_init(shift))
            # Scratch value left by CW setup. The output pointer goes in A4.
            b4 = struct.unpack("<I", struct.pack("<f", 24000 - 10 * shift))[0]
        call(0x11816470, 0x11815C32, 0x3000, b4)
    elif mode == 5:
        if refresh:
            call(0x11814AE8, 0x11815C54)
            for addr in (0x11835ED0, 0x11833428, 0x1183342C):
                access(events, STORE | addr, 0)
        call(0x11814980, 0x11815C60, b4=0x3000)
    elif mode == 6:
        if refresh:
            call(0x1181226C, 0x11815C40)
            access(events, STORE | 0x11835DC4, 0)
            access(events, STORE | 0x11835DCC, 0, 2)
            access(events, STORE | 0x11835DD0, 0)
            access(events, STORE | 0x11835DD4, 0)
            access(events, STORE | 0x11833208, 0, 8)
            access(events, STORE | 0x11833210, 0, 8)
            access(events, STORE | 0x11835DD8, 0)
        call(0x118120CC, 0x11815C48, b4=0x3000)
    else:
        if refresh:
            side = int(mode in (0, 4))
            call(0x118126C8, 0x11815C70, side)
            events.extend(ssb_init(shift, side))
        call(0x118123E0, 0x11815C7A)
    access(events, STORE | DIRTY, 0, 2)
    for slot in reversed(saved):
        access(events, *slot)
    return bytes(events)


def dispatch_trials():
    for seed in (0, 0x5A5A5A5A):
        for previous in MODES:
            for mode in MODES:
                for dirty in (0, 1, 2, 0x8000):
                    yield seed, previous, mode, dirty


def check_dispatch(data):
    offset = 0
    for case in dispatch_trials():
        expected = mod_dispatch(*case)
        end = offset + len(expected)
        if data[offset:end] != expected:
            raise ValueError(
                f"unexpected TX dispatch at seed, previous, mode, dirty = {case}"
            )
        offset = end
    if offset != len(data):
        raise ValueError("extra TX dispatch accesses")
