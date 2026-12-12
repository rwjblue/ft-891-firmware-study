"""Four-sample DSP 02-05 TX passband cascades, with binary32 intermediates."""

import struct

from ft891study import dsp_cinit
from tools.dsp_audio_model import f32
from tools.dsp_filter_model import FILTERS


def biquad4(x, b, a, state):
    """One section for four ordinary, finite binary32 inputs, not a general FPU."""
    x0, x1, x2, x3 = x
    b0, b1, b2 = b
    a1, a2 = a
    s0, s1 = state
    y0 = f32(s0 + f32(b0 * x0))
    y1 = f32(f32(s1 + f32(b0 * x1)) + f32(b1 * x0))
    y1 = f32(y1 - f32(a1 * y0))

    def interior(current, prev, older, last_y, older_y):
        total = f32(f32(b2 * older) + f32(b1 * prev))
        total = f32(total + f32(b0 * current))
        return f32(f32(total - f32(a2 * older_y)) - f32(a1 * last_y))

    y2 = interior(x2, x1, x0, y1, y0)
    y3 = interior(x3, x2, x1, y2, y1)
    # In contrast to y2 and y3, subtract the newer feedback term first.
    tail = f32(f32(b2 * x2) + f32(b1 * x3))
    next0 = f32(f32(tail - f32(a1 * y3)) - f32(a2 * y2))
    next1 = f32(f32(b2 * x3) - f32(a2 * y3))
    return (y0, y1, y2, y3), (next0, next1)


def coefficient_tables(decoded):
    """Select the private .cinit payloads by destination, not file offset."""
    records = dsp_cinit.parse_cinit(decoded[0x17400:0x1AA0C])
    return {record.address: record.data for record in records}


def cascade_blocks(tables):
    for index in range(-1, len(FILTERS)):
        if index == -1:
            b = (0.5, 0.25, 0.125)
            a = (0.125, -0.0625)
            history = [(0.25, -0.5)]
        else:
            bp, ap, n = FILTERS[index]
            if len(tables.get(bp, b"")) != 12 * n or len(tables.get(ap, b"")) != 8 * n:
                raise ValueError(f"missing or malformed TX passband filter {index}")
            b = struct.unpack(f"<{3 * n}f", tables[bp])
            a = struct.unpack(f"<{2 * n}f", tables[ap])
            history = [(0.0, 0.0)] * n
        for block in range(4):
            samples = (1.0, 0.0, 0.0, 0.0)
            if block:
                samples = tuple(((4 * block + i) * 7 % 17 - 8) / 16 for i in range(4))
            for j, state in enumerate(history):
                samples, history[j] = biquad4(
                    samples, b[3 * j : 3 * j + 3], a[2 * j : 2 * j + 2], state
                )
            yield (
                index,
                block,
                struct.pack("<4f", *samples)
                + b"".join(struct.pack("<2f", *pair) for pair in history),
            )


def check_cascades(actual, tables):
    offset = 0
    for layout in ("in-place", "separate"):
        for index, block, expected in cascade_blocks(tables):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected TX cascade {index}, block {block} ({layout})"
                )
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing TX cascade data")
