"""DSP 02-05: bounded, signed RTS tangent and its linked software division."""

import math
import struct
from typing import NamedTuple

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import ERRNO, SIGN, value
from tools.dsp_meter_model import bits
from tools.dsp_rts_rounding_model import (
    MODFF,
    RETURN,
    TRUNC_LINK,
    TRUNCF,
    rounding_words,
)
from tools.dsp_rx_demod_model import boundary
from tools.dsp_soft_division_model import TABLE, division_accesses, quotient

TAN, RESUME, REDUCED, CLAMPED = 0x11813FE0, 0x1181404C, 0x118140F0, 0x11814108
DIVF, ODD, EVEN, TAIL = 0x11810660, 0x11814184, 0x118141CC, 0x118141E0
NUMERATOR, DENOMINATOR = 0x11833400, 0x11833408
QUARTER = f32(math.pi / 4)
MAGNITUDES = (
    0.0,
    2**-16,
    0.25,
    0.5,
    1.25,
    1.5,
    2.84375,
    8.8828125,
    4096.5,
    value(bits(QUARTER) - 2),
) + tuple(
    value(bits(k * math.pi / 4) + delta)
    for k in (1, 2, 3, 4, 5, 6, 35, 65, 127, 233)
    for delta in (-1, 0, 1)
)


class Tangent(NamedTuple):
    turns: float
    fold: int
    raw: float
    residue: float
    dividend: int
    divisor: int
    ratio: int
    result: int


def rts_tangent(x, coefficients):
    """Predict binary32 arithmetic only on the finite controls, not host tan()."""
    if abs(x) not in MAGNITUDES:
        raise ValueError("outside finite RTS tangent controls")
    turns = f32(x * f32(2 / math.pi))
    # The addition itself rounds. Immediately below pi/4 that changes the fold.
    n = math.trunc(f32(turns + (-0.5 if turns < 0 else 0.5)))
    fraction, whole, _ = rounding_words(bits(x))
    high = 1.5703125
    low = f32(math.pi / 2 - high)
    head = f32(value(whole) - f32(n * high))
    raw = f32(f32(head + value(fraction)) - f32(n * low))
    r = min(QUARTER, max(-QUARTER, raw))
    a, b, c = coefficients
    z = f32(r * r)
    p = f32(r + f32(r * f32(a * z)))
    correction = f32(z * f32(c + f32(b * z)))
    q = f32(0.5 + f32(0.5 + correction))
    dividend, divisor = (bits(q), bits(p)) if n & 1 else (bits(p), bits(q))
    ratio = quotient(dividend, divisor)
    return Tangent(
        turns, n, raw, r, dividend, divisor, ratio, ratio ^ (SIGN if n & 1 else 0)
    )


def tangent_trials(table):
    if len(table) != 20:
        raise ValueError(
            "expected three RTS tangent coefficients and eight division seeds"
        )
    coefficients = struct.unpack_from("<3f", table)
    for seed in (0, 0x5A5A5A5A):
        sp = STACK - (256 if seed else 0)
        frame, slot = sp - 48, sp - 52
        # Tags 1..10 identify incoming A10..A15 and B10..B13.
        saves = (
            (sp, seed ^ 2, 4),
            (sp - 8, (seed ^ 10) << 32 | (seed ^ 9), 8),
            (sp - 16, (seed ^ 8) << 32 | (seed ^ 7), 8),
            (sp - 24, (seed ^ 4) << 32 | (seed ^ 3), 8),
            (sp - 32, seed ^ 1, 4),
        )
        guards = struct.pack(
            "<5I", *(seed ^ a for a in (sp - 124, sp + 4, ERRNO - 4, ERRNO, ERRNO + 4))
        )
        for magnitude in MAGNITUDES:
            for x in (magnitude, -magnitude):
                t = rts_tangent(x, coefficients)
                word = bits(x)
                fraction, whole, _ = rounding_words(word)
                events = bytearray(boundary(TAN, RETURN, sp, word))
                for address, data, size in saves:
                    access(events, STORE | address, data, size)
                events.extend(boundary(TRUNCF, RESUME, frame, word, bits(t.turns)))
                access(events, STORE | frame, RESUME)
                events.extend(
                    boundary(MODFF, TRUNC_LINK, frame - 8, word, slot, seed ^ slot)
                )
                access(events, STORE | slot, whole)
                events.extend(boundary(TRUNC_LINK, TRUNC_LINK, frame - 8, fraction))
                access(events, slot, whole)
                access(events, frame, RESUME)
                events.extend(boundary(RESUME, RESUME, frame, whole))
                access(events, DENOMINATOR, int.from_bytes(table[4:12], "little"), 8)
                events.extend(
                    boundary(
                        REDUCED, RESUME, frame, whole, t.fold & 0xFFFFFFFF, bits(t.raw)
                    )
                )
                access(events, NUMERATOR, bits(coefficients[0]))
                events.extend(
                    boundary(
                        CLAMPED, RESUME, frame, bits(coefficients[0]), bits(t.residue)
                    )
                )

                # The divider reuses the truncation frame with live tangent registers.
                link = ODD if t.fold & 1 else EVEN
                events.extend(boundary(DIVF, link, frame, t.dividend, t.divisor))
                division_saves = (
                    (frame, word, 4),
                    (frame - 8, SIGN if t.fold & 1 else bits(0.5), 4),
                    (frame - 16, RETURN << 32, 8),
                    (frame - 24, bits(0.5) << 32, 8),
                    (frame - 32, (seed ^ 6) << 32 | (seed ^ 5), 8),
                    (frame - 40, int(x < 0) << 32 | bits(t.fold), 8),
                    (frame - 48, link, 4),
                )
                _, accesses = division_accesses(
                    frame, division_saves, t.dividend, t.divisor, table[12:]
                )
                events.extend(accesses)
                events.extend(boundary(link, link, frame, t.ratio))
                for saved in reversed(saves[2:]):
                    access(events, *saved)
                events.extend(boundary(TAIL, RETURN, sp - 8, t.result, seed ^ 1, word))
                access(events, *saves[1])
                access(events, *saves[0])
                events.extend(boundary(RETURN, RETURN, sp, t.result))
                yield x, events + guards


def check_rts_tangent(actual, tables):
    for address, size in ((NUMERATOR, 4), (DENOMINATOR, 8), (TABLE, 8)):
        if len(tables.get(address, b"")) != size:
            raise ValueError("missing or malformed RTS tangent table")
    table = tables[NUMERATOR] + tables[DENOMINATOR] + tables[TABLE]
    offset = len(table)
    if actual[:offset] != table:
        raise ValueError("RTS tangent inputs do not match decoded tables")
    for trial, (angle, expected) in enumerate(tangent_trials(table)):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"RTS tangent trial {trial} mismatch")
        # Separate identity check on the principal angle, even near the poles.
        result = struct.unpack_from("<f", actual, end - 24)[0]
        if not abs(math.atan(result) - math.atan(math.tan(angle))) < 2**-19:
            raise ValueError(f"RTS tangent trial {trial} outside reference bound")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing RTS tangent data")
