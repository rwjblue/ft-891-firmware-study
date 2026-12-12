"""Sample-domain prediction for DSP 02-05 CW keying (dsp_cw_tx_wave_shape_update).

Derived from stock packets and checked against isolated CPU execution. Assumes a
fresh key transition, stable opcode 0x5a and nearest-even binary32 rounding.
The separate pre-modulation INT5 fade is not part of these gains.
"""

import math
import struct

_BLOCK = 32
_INTERVALS = 96


def _f32(value: float) -> float:
    return struct.unpack("<f", struct.pack("<f", value))[0]


def raised_cosine_table() -> tuple[float, ...]:
    """Rising half-cosine over 96 intervals, including both ends and two guards."""
    return tuple(
        _f32((1 - math.cos(math.pi * i / _INTERVALS)) / 2)
        for i in range(_INTERVALS + 1)
    ) + (1.0, 1.0)


def linear_table() -> tuple[float, ...]:
    """Adjacent linear curve with the same guards, not the shape 1 algorithm."""
    return tuple(_f32(i / _INTERVALS) for i in range(_INTERVALS + 1)) + (1.0, 1.0)


def _linear_samples(key_down: bool):
    gain = 0.0 if key_down else 1.0
    step = 1 / 432
    # Fourteen complete calls cover 432 nominal steps and the endpoint test.
    for _ in range(14 * _BLOCK):
        # Compare before stepping: the predicted attack can overshoot for one sample.
        if key_down:
            gain = _f32(gain + step) if gain < 1.0 else 1.0
        else:
            gain = _f32(gain - step) if gain > step else 0.0
        yield gain


def _cosine_samples(n: int, key_down: bool, table: tuple[float, ...]):
    reciprocal = _f32(1 / n)
    direction = 1 if key_down else -1
    index, limit = (0, 95) if key_down else (94, 0)
    first, last = (0, n - 1) if key_down else (n, 1)
    substep = first
    for sample in range(1, _INTERVALS * n + 1):
        if index == limit:
            yield float(key_down)
            continue
        slope = _f32(reciprocal * _f32(table[index + 1] - table[index]))
        yield _f32(table[index] + _f32(substep * slope))
        if substep == last:
            index += direction
            # Rollover saves only the index. At a call boundary the next call
            # reloads the last stored substep (0x11831a92), not the local reset.
            if sample % _BLOCK:
                substep = first
        else:
            substep += direction


def gain_samples(
    shape: int, *, key_down: bool, table: tuple[float, ...] | None = None
) -> tuple[float, ...]:
    """Predict one attack (True) or release (False) through its last 32-sample block.

    Shape is the wire value 1..4, not a zero-based menu index. The returned
    gains include the endpoint hold in the last block, at most 576 samples.
    Supply a 99-entry curve for exact interpolation; the default is the
    analytical half-cosine. Shape 1 never uses a table.
    """
    if type(shape) is not int or not 1 <= shape <= 4:
        raise ValueError("CW shape must be an integer from 1 to 4")
    if not isinstance(key_down, bool):
        raise ValueError("key_down must be a boolean")
    if shape == 1:
        return tuple(_linear_samples(key_down))
    if table is None:
        table = raised_cosine_table()
    if len(table) != 99:
        raise ValueError("Expected 99 CW curve entries")
    return tuple(_cosine_samples(2 * (shape - 1), key_down, table))
