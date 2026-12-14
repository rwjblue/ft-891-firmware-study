"""DSP 02-05: finite phase controls and the four-pair inner RX FM loop."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import ERRNO, value
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import FM_INDEX, boundary
from tools.dsp_rx_frame_model import WORK

ATAN2, REDUCED, RETURN = 0x11814620, 0x11814708, 0x11800000
LINK, STOP = 0x11810490, 0x11810500
SP, OUTPUT = STACK - 160, WORK + 16
PREV_I, PREV_Q, SCALE, HELD = (FM_INDEX + i for i in (4, 8, 12, 16))
CUT = 1 / 256
MAGNITUDES = (
    (0.0, 0.0),
    (0.0, 1),
    (1, 0.0),
    (CUT, 1),
    (1, CUT),
    (0.5, 1),
    (1, 0.5),
    (0.75, 1),
    (1, 1),
    (1 - 2**-24, 1),
    (1, 1 - 2**-24),
    (f32(0.731), f32(0.821)),
    (f32(0.821), f32(0.731)),
    (0.5, 0.75),
    (CUT, 9 / 16),
)
# Supplied previous I/Q and held phase, then four new pairs. No filter model.
WINDOWS = (
    ((1, 0, 0.5), ((CUT, -1), (1, 0), (0, 0), (1, 0))),
    ((1, 0, 0.5), ((-CUT, 1), (1, 0), (0, 0), (1, 0))),
    ((1, 0, 0.5), ((1, 0), (0, 1), (0, -1), (-1, 0))),
    ((1, 0, 0.5), ((0, 0), (0, 0), (1, 0), (1, 0))),
    ((1, 0, 0.5), ((-0.5, -1), (0, 1), (-1, 0), (0.5, 1))),
    ((0.5, -0.5, -0.25), ((0.5, 0.5), (1, 0.5), (0.5, 0), (-0.5, 1))),
)


def polynomial(r):
    # Binary32 coefficients materialized in the helper, grouped by its rounded
    # partial sums. A Horner expansion of the same polynomial need not match.
    z2 = f32(r * r)
    z4 = f32(z2 * z2)
    z6, z8 = f32(z4 * z2), f32(z4 * z4)
    z10, z12 = f32(z6 * z4), f32(z8 * z4)
    low = f32(f32(value(0xBEAAAA23) * z2) + f32(value(0x3E4CB0C1) * z4))
    mid = f32(f32(value(0xBE11271D) * z6) + f32(value(0x3DD77AF5) * z8))
    tail = f32(f32(value(0xBC647BB5) * z2) + f32(value(0x3B16D624) * z4))
    high = f32(f32(value(0xBD942FBF) * z10) + f32(f32(value(0x3D21435C) + tail) * z12))
    return f32(r + f32(r * f32(f32(low + mid) + high)))


def phase(y, x):
    """Return radians, optional errno store and optional signed reduced ratio."""
    for operand in (y, x):
        if operand and not (CUT <= abs(operand) <= 1 and f32(operand) == operand):
            raise ValueError("outside finite FM phase controls")
    half_pi = value(0x3FC90FDB)
    if not y:
        return 0.0, 1 if not x else None, None
    if not x:
        return math.copysign(half_pi, y), 0, None
    steep = abs(x) < abs(y)
    num, den = (x, y) if steep else (y, x)
    # Eight fraction bits in the reciprocal seed; multiply by the numerator
    # before applying the second correction, rather than rounding num / den.
    seed = value(bits(1 / den) & ~0x7FFF)
    inv = f32(seed * f32(2 - f32(den * seed)))
    ratio = f32(f32(num * inv) * f32(2 - f32(den * inv)))
    angle = polynomial(ratio)
    if steep:
        angle = f32(math.copysign(half_pi, y) - angle)
    elif x < 0:
        angle = f32(math.copysign(value(0x40490FDB), y) + angle)
    return angle, None, ratio


def phase_call(events, y, x, link, sp):
    events.extend(boundary(ATAN2, link, sp, bits(y), bits(x)))
    angle, error, ratio = phase(y, x)
    if ratio is not None:
        events.extend(boundary(REDUCED, link, sp, bits(ratio), abs(x) < abs(y)))
    if error is not None:
        access(events, STORE | ERRNO, error)
    events.extend(boundary(link, link, sp, bits(angle)))
    return angle, error


def guarded_errno(seed, error):
    return struct.pack(
        "<3I",
        seed ^ (ERRNO - 4),
        seed ^ ERRNO if error is None else error,
        seed ^ (ERRNO + 4),
    )


def fm_window(seed, scale, window):
    (prev_i, prev_q, held), pairs = WINDOWS[window]
    scale = f32(scale)
    events = bytearray()
    output = []
    error = None
    counter = SP + 116
    access(events, HELD, bits(held))
    access(events, PREV_Q, bits(prev_q))
    access(events, PREV_I, bits(prev_i))
    access(events, STORE | counter, 4)
    for index, (i, q) in enumerate(pairs):
        i, q = float(i), float(q)
        left = 4 - index
        access(events, SP + 8 + 4 * index, bits(i))
        access(events, SP + 24 + 4 * index, bits(q))
        y = f32(f32(prev_i * i) + f32(prev_q * q))
        x = f32(f32(prev_q * i) - f32(prev_i * q))
        prev_i, prev_q = i, q
        access(events, STORE | PREV_Q, bits(q))
        access(events, STORE | PREV_I, bits(i))
        access(events, SCALE, bits(scale))
        if y or x:
            access(events, counter, left)
            angle, store = phase_call(events, y, x, LINK, SP)
            if store is not None:
                error = store
            # This is a binary64 subtraction, not a binary32 pi/2 offset.
            held = f32(angle - 1.57079632675)
            access(events, counter, left)
            access(events, SCALE, bits(scale))
            access(events, STORE | HELD, bits(held))
        else:
            access(events, STORE | HELD, bits(held))
            access(events, counter, left)
        if left > 1:
            access(events, PREV_Q, bits(q))
            access(events, PREV_I, bits(i))
        output.append(f32(held * scale))
        access(events, STORE | (OUTPUT + 4 * index), bits(output[-1]))
        access(events, STORE | counter, left - 1)
    access(events, SP + 80, 8)
    events.extend(
        boundary(STOP, SP, 0x11835D28, SP + 40, SP + 24, 8, OUTPUT + 16, 7, 7)
    )

    def poison(start, size):
        return bytearray().join(
            struct.pack("<I", seed ^ addr) for addr in range(start, start + size, 4)
        )

    stack = poison(SP, 128)
    struct.pack_into("<8f", stack, 8, *[v for channel in zip(*pairs) for v in channel])
    struct.pack_into("<I", stack, 80, 8)
    struct.pack_into("<I", stack, 116, 0)
    events.extend(stack)
    events.extend(
        poison(PREV_I - 4, 4)
        + struct.pack("<4f", prev_i, prev_q, scale, held)
        + poison(HELD + 4, 4)
    )
    events.extend(
        poison(OUTPUT - 4, 4) + struct.pack("<4f", *output) + poison(OUTPUT + 16, 4)
    )
    return bytes(events) + guarded_errno(seed, error)


def fm_trials():
    for seed in (0, 0x5A5A5A5A):
        for y, x in MAGNITUDES:
            for a in (y, -y):
                for b in (x, -x):
                    events = bytearray()
                    _, error = phase_call(events, a, b, RETURN, STACK)
                    yield bytes(events) + guarded_errno(seed, error)
        for scale in (2.4, 4.8):
            for window in range(len(WINDOWS)):
                yield fm_window(seed, scale, window)


def check_rx_fm(actual):
    offset = 0
    for trial, expected in enumerate(fm_trials()):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"RX FM phase trial {trial} mismatch")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected data after final RX FM phase trial")
