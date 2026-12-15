"""DSP 02-05 oscillator steps and their fast sine and cosine, not the RTS pair."""

import math
from typing import NamedTuple

from tools.dsp_audio_model import STORE, access, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import boundary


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
