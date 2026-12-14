"""DSP 02-05: finite binary32 splits and the two linked rounding wrappers."""

import struct

from tools.dsp_audio_model import STACK, STORE, access
from tools.dsp_gain_math_model import ERRNO, SIGN, value
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import boundary

MODFF, ROUNDF, TRUNCF = 0x11816F80, 0x11816E80, 0x118173C0
RETURN, ROUND_LINK, TRUNC_LINK = 0x11800000, 0x11816E92, 0x118173CC
MAGNITUDES = (
    0,
    1,
    0x007FFFFF,
    0x00800000,
    0x3E800000,
    0x3EFFFFFF,
    0x3F000000,
    0x3F000001,
    0x3F7FFFFF,
    0x3F800000,
    0x3F800001,
    0x3FBFFFFF,
    0x3FC00000,
    0x3FC00001,
    0x40000000,
    0x401FFFFF,
    0x40200000,
    0x40200001,
    0x40300000,
    0x4A7FFFFF,
    0x4A800000,
    0x4A800001,
    0x4AFFFFFE,
    0x4AFFFFFF,
    0x4B000000,
    0x4B000001,
    0x4B7FFFFF,
    0x4B800000,
    0x4F000000,
    0x7F7FFFFF,
)


def rounding_words(word):
    """Return fraction, integral part and nearest integer as binary32 words."""
    if word & 0x7F800000 == 0x7F800000:
        raise ValueError("nonfinite input outside RTS rounding trials")
    # Divide exact integers. In particular, don't round x + 0.5 to binary32
    # before truncating, or take the host library's signs for zero results.
    n, d = value(word).as_integer_ratio()
    sign = -1 if n < 0 else 1
    whole = sign * (abs(n) // d)
    nearest = sign * ((2 * abs(n) + d) // (2 * d))
    fraction = word if not whole else bits((n - whole * d) / d)
    return fraction, bits(whole), bits(nearest)


def rounding_pair(entry, seed, magnitude):
    sp = STACK - (256 if seed else 0)
    ram = {a: seed ^ a for a in range(sp - 40, sp + 8, 4)}
    ram.update({a: seed ^ a for a in range(ERRNO - 4, ERRNO + 8, 4)})
    if entry == MODFF:
        link, frame, slot = RETURN, sp, sp - (36 if seed else 32)
        saves = ()
    elif entry == ROUNDF:
        link, frame, slot = ROUND_LINK, sp - 24, sp - 20
        pair = ((seed ^ 0xA11) << 32) | (seed ^ 0xA10)
        saves = ((sp, seed ^ 0xB10, 4), (sp - 8, pair, 8))
    elif entry == TRUNCF:
        link, frame, slot = TRUNC_LINK, sp - 8, sp - 4
        saves = ((sp, RETURN, 4),)
    else:
        raise ValueError("unknown RTS rounding entry")

    # Keep the first call's RAM, including same-value stores of +0.
    for sign in (SIGN, 0) if seed else (0, SIGN):
        word = magnitude | sign
        fraction, whole, nearest = rounding_words(word)
        events = bytearray()
        if entry != MODFF:
            events.extend(boundary(entry, RETURN, sp, word))
        for address, data, size in saves:
            access(events, STORE | address, data, size)
            ram[address] = data & 0xFFFFFFFF
            if size == 8:
                ram[address + 4] = data >> 32
        events.extend(boundary(MODFF, link, frame, word, slot, ram[slot]))
        access(events, STORE | slot, whole)
        ram[slot] = whole
        events.extend(boundary(link, link, frame, fraction))
        if entry != MODFF:
            access(events, slot, whole)
            for saved in reversed(saves):
                access(events, *saved)
            result = whole if entry == TRUNCF else nearest
            events.extend(boundary(RETURN, RETURN, sp, result))
        events.extend(struct.pack("<15I", *ram.values()))
        yield word, events


def rounding_trials():
    for seed in (0, 0x5A5A5A5A):
        for magnitude in MAGNITUDES:
            for entry in (MODFF, ROUNDF, TRUNCF):
                for word, record in rounding_pair(entry, seed, magnitude):
                    yield entry, word, record


def check_rts_rounding(data):
    offset = 0
    for entry, word, record in rounding_trials():
        end = offset + len(record)
        if data[offset:end] != record:
            raise ValueError(f"unexpected RTS rounding entry {entry:#x}, A4 {word:#x}")
        offset = end
    if offset != len(data):
        raise ValueError("extra RTS rounding data")
