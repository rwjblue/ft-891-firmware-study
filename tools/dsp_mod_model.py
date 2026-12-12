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
