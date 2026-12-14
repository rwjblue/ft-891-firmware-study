"""DSP 02-05: finite RTS cosine controls and the linked truncation path."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import ERRNO, value
from tools.dsp_meter_model import bits
from tools.dsp_rts_rounding_model import (
    MODFF,
    RETURN,
    TRUNC_LINK,
    TRUNCF,
    rounding_words,
)
from tools.dsp_rx_demod_model import boundary

COSINE, RESUME, REDUCED = 0x11813960, 0x11813A04, 0x11813AE8
TABLE = 0x118333E0
MAGNITUDES = (
    0.0,
    0.25,
    0.28125,
    0.75,
    1.25,
    2.0,
    2.5,
    3.75,
    4.0,
    5.5,
    5.953125,
    32.25,
    127.5,
    4096.5,
) + tuple(
    value(bits(k * math.pi / 2) + delta)
    for k in (1, 2, 3, 4, 5, 8)
    for delta in (-1, 0, 1)
)


def rts_cosine(angle, coefficients):
    """Predict the fold, signed polynomial argument and result for the probe domain."""
    x = abs(angle)
    if x == 0:
        return 0.0, 0, 0.0, 1.0
    if not (0.25 <= x <= 4096.5 and f32(x) == x):
        raise ValueError("outside finite RTS cosine controls")
    quarter = f32(math.pi / 2)
    half_turns = f32(f32(x + quarter) * f32(1 / math.pi))
    if x < f32(math.pi):
        n = 1
        r = f32(quarter - x)
    else:
        # The fold rounds half ties up. The stock call is truncf(x), not roundf(q).
        n = int(value(rounding_words(bits(half_turns))[2]))
        fraction, whole, _ = rounding_words(bits(x))
        multiple = n - 0.5
        high = 3.140625
        low = f32(math.pi - high)
        r = f32(value(whole) - f32(multiple * high))
        r = f32(f32(r + value(fraction)) - f32(multiple * low))
        if n & 1:
            r = -r
    square = f32(r * r)
    p = coefficients[0]
    for c in coefficients[1:]:
        p = f32(f32(p * square) + c)
    return half_turns, n, r, f32(r + f32(r * f32(square * p)))


def cosine_trials(table):
    if len(table) != 16:
        raise ValueError("missing or malformed RTS cosine table")
    coefficients = struct.unpack("<4f", table)
    for seed in (0, 0x5A5A5A5A):
        sp = STACK - (256 if seed else 0)
        # Values 1..10 tag A10..A15 and B10..B13 before the call.
        saves = (
            (sp, seed ^ 2),
            (sp - 8, seed ^ 1),
            (sp - 16, seed ^ 9, seed ^ 10),
            (sp - 24, seed ^ 7, seed ^ 8),
            (sp - 32, seed ^ 5, seed ^ 6),
            (sp - 40, seed ^ 3, seed ^ 4),
            (sp - 48, RETURN),
        )
        for x in MAGNITUDES:
            for angle in (x, -x):
                half_turns, n, r, result = rts_cosine(angle, coefficients)
                ram = {a: seed ^ a for a in range(sp - 72, sp + 8, 4)}
                ram.update({a: seed ^ a for a in range(ERRNO - 4, ERRNO + 8, 4)})
                events = bytearray(boundary(COSINE, RETURN, sp, bits(angle)))
                for address, *words in saves:
                    for i, word in enumerate(words):
                        ram[address + 4 * i] = word
                    _transfer(events, STORE | address, *words)
                link, arg, scale = RETURN, x, half_turns
                if x >= f32(math.pi):
                    slot = sp - 68
                    fraction, whole, _ = rounding_words(bits(x))
                    events.extend(
                        boundary(TRUNCF, RESUME, sp - 64, bits(x), bits(half_turns), n)
                    )
                    access(events, STORE | (sp - 64), RESUME)
                    events.extend(
                        boundary(MODFF, TRUNC_LINK, sp - 72, bits(x), slot, ram[slot])
                    )
                    access(events, STORE | slot, whole)
                    ram[sp - 64], ram[slot] = RESUME, whole
                    events.extend(boundary(TRUNC_LINK, TRUNC_LINK, sp - 72, fraction))
                    access(events, slot, whole)
                    access(events, sp - 64, RESUME)
                    events.extend(boundary(RESUME, RESUME, sp - 64, whole))
                    link, arg, scale = RESUME, abs(r), n
                if x:
                    events.extend(
                        boundary(
                            REDUCED,
                            link,
                            sp - 64,
                            bits(arg),
                            bits(scale),
                            n & 1,
                            bits(r),
                        )
                    )
                    # The executor reports the middle unaligned pair as byte reads.
                    access(events, TABLE, int.from_bytes(table[:4], "little"))
                    for i in range(4, 12):
                        access(events, TABLE + i, table[i], 1)
                    access(events, TABLE + 12, int.from_bytes(table[12:], "little"))
                for saved in reversed(saves):
                    _transfer(events, *saved)
                events.extend(boundary(RETURN, RETURN, sp, bits(result)))
                events.extend(struct.pack("<23I", *ram.values()))
                yield angle, events


def _transfer(events, address, low, high=None):
    if high is None:
        access(events, address, low)
    else:
        access(events, address, (high << 32) | low, 8)


def check_rts_cosine(actual, tables):
    table = tables.get(TABLE, b"")
    if actual[:16] != table:
        raise ValueError("RTS cosine coefficients do not match decoded table")
    offset = 16
    for trial, (angle, expected) in enumerate(cosine_trials(table)):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"RTS cosine trial {trial} mismatch")
        # Independent identity check, not a tolerance on the packet comparison.
        sample = struct.unpack_from("<f", actual, end - 96)[0]
        if not abs(sample - math.cos(angle)) < 2**-23:
            raise ValueError(f"RTS cosine trial {trial} outside reference bound")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing RTS cosine data")
