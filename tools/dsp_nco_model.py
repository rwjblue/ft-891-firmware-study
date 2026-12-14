"""DSP 02-05 oscillator steps and their fast sine and cosine, not the RTS pair."""

import math
import struct
from typing import NamedTuple

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_frame_model import WORK


class Nco(NamedTuple):
    step: int
    link: int
    math: int
    reduced: int


SINE = Nco(0x118147E0, 0x118148AA, 0x11815EF4, 0x11815FCC)
COSINE = Nco(0x118148B0, 0x11814976, 0x11815DC0, 0x11815EAC)
RETURN = 0x11800000
TURN = f32(math.tau)
QUARTER = f32(math.pi / 2)
CUTOFF = 2**-12
MAGNITUDES = (0.0, 0.375, 0.75, 1.25, 2.25) + tuple(
    value(bits(center) + delta)
    for center in (CUTOFF, QUARTER - CUTOFF, QUARTER, math.pi, 3 * math.pi / 2, TURN)
    for delta in (-1, 0, 1)
)
# Initial phase, then successive steps. Some initial phases deliberately lie
# outside one turn to separate step validation from normalization of the sum.
SEQUENCES = (
    (0.25, 0.5, -0.5, 0.25),
    (0.5, 0.25),
    (0.25, 0.25),
    (6, 0.5, 0.5),
    (0, QUARTER, QUARTER, QUARTER, QUARTER),
    (0, value(bits(TURN) - 1)),
    (0, TURN, TURN),
    (0.25, TURN),
    (0.25, value(bits(TURN) + 1)),
    (TURN, 2**-23),
    (TURN, 2**-22),
    (TURN, 2**-21),
    (-0.5, value(bits(0.5) - 1)),
    (-0.5, 0.5),
    (-0.5, value(bits(0.5) + 1)),
    (-20, 1),
    (20, 1),
    (-0.0, -0.0),
    (0.5, -(2**-126), -(2**-149), 0.0, 2**-149, 2**-126),
)


def phase_stores(phase, step):
    """Predict the actual writes: none, the sum, or the sum and the last wrap."""
    if not (
        abs(phase) <= 4 * TURN
        and abs(step) <= 2 * TURN
        and f32(phase) == phase
        and f32(step) == step
    ):
        raise ValueError("outside bounded NCO trials")
    if abs(step) < 2**-126:
        step = math.copysign(0.0, step)
    if not 0 <= step <= TURN:
        return ()
    total = wrapped = f32(phase + step)
    while wrapped > TURN:
        wrapped = f32(wrapped - TURN)
    while wrapped < 0:
        wrapped = f32(wrapped + TURN)
    return (total,) if total == wrapped else (total, wrapped)


def fast_trig(angle, *, cosine):
    """Return the argument, nearest pi multiple, signed residue and sample."""
    if angle and not (
        2**-126 <= abs(angle) <= value(bits(TURN) + 1) and f32(angle) == angle
    ):
        raise ValueError("outside finite NCO angles")
    arg = f32(abs(angle) + QUARTER) if cosine else angle
    n = round(f32(abs(arg) * f32(1 / math.pi)))
    # Split pi keeps the small difference after cancellation at each axis.
    high = 3.140625
    low = f32(math.pi - high)
    r = f32(f32(abs(arg) - f32(n * high)) - f32(n * low))
    sample = r
    if abs(r) >= CUTOFF:
        # The two groups in r^4 are rounded separately before the odd term.
        square = f32(r * r)
        fourth = f32(square * square)
        a = f32(value(0xBE2AAAA4) + f32(fourth * value(0xB94FB222)))
        b = f32(value(0x3C08873E) + f32(fourth * value(0x362E9C5B)))
        correction = f32(f32(square * a) + f32(fourth * b))
        sample = f32(r + f32(r * correction))
    if (n & 1) ^ (bits(arg) >> 31):
        sample = -sample
    return arg, n, r, sample


def math_call(events, path, angle, link, sp):
    arg, n, r, sample = fast_trig(angle, cosine=path == COSINE)
    events.extend(boundary(path.math, link, sp, bits(angle)))
    events.extend(
        boundary(path.reduced, link, sp, bits(arg), n, bits(r), abs(r) < CUTOFF)
    )
    events.extend(boundary(link, link, sp, bits(sample)))
    return sample


def nco_step(events, path, addr, phase, step, link, sp):
    events.extend(boundary(path.step, link, sp, addr, bits(step)))
    access(events, STORE | sp, link)
    stores = phase_stores(phase, step)
    sample = 0.0
    if stores:
        access(events, addr, bits(phase))
        for write in stores:
            access(events, STORE | addr, bits(write))
        phase = stores[-1]
        sample = math_call(events, path, phase, path.link, sp - 8)
    access(events, sp, link)
    events.extend(boundary(link, link, sp, bits(sample)))
    return phase, sample


def nco_sequence(seed, path, sequence):
    addr = WORK if not seed else WORK + 0x600
    phase, *steps = sequence
    for step in steps:
        events = bytearray()
        phase, _ = nco_step(events, path, addr, phase, step, RETURN, STACK)
        events.extend(
            struct.pack("<3I", seed ^ (addr - 4), bits(phase), seed ^ (addr + 4))
        )
        events.extend(
            struct.pack(
                "<4I",
                seed ^ (STACK - 8),
                seed ^ (STACK - 4),
                RETURN,
                seed ^ (STACK + 4),
            )
        )
        yield bytes(events)


def nco_trials():
    for path in (SINE, COSINE):
        for seed in (0, 0x5A5A5A5A):
            for magnitude in MAGNITUDES:
                for angle in (magnitude, -magnitude):
                    events = bytearray()
                    math_call(events, path, angle, RETURN, STACK)
                    yield bytes(events)
            for sequence in SEQUENCES:
                yield from nco_sequence(seed, path, sequence)


def check_nco_math(actual):
    offset = 0
    for index, expected in enumerate(nco_trials()):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"NCO math trial {index} mismatch")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected data after final NCO math trial")
