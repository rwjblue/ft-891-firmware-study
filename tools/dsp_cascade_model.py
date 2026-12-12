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


def coefficients(tables, index):
    bp, ap, n = FILTERS[index]
    if len(tables.get(bp, b"")) != 12 * n or len(tables.get(ap, b"")) != 8 * n:
        raise ValueError(f"missing or malformed TX passband filter {index}")
    b = struct.unpack(f"<{3 * n}f", tables[bp])
    a = struct.unpack(f"<{2 * n}f", tables[ap])
    return b, a, n


def apply(samples, history, b, a, count):
    for j in range(count):
        samples, history[j] = biquad4(
            samples, b[3 * j : 3 * j + 3], a[2 * j : 2 * j + 2], history[j]
        )
    return samples


def pack_history(history):
    return b"".join(struct.pack("<2f", *pair) for pair in history)


def cascade_blocks(tables):
    for index in range(-1, len(FILTERS)):
        if index == -1:
            b = (0.5, 0.25, 0.125)
            a = (0.125, -0.0625)
            history = [(0.25, -0.5)]
        else:
            b, a, n = coefficients(tables, index)
            history = [(0.0, 0.0)] * n
        for block in range(4):
            samples = (1.0, 0.0, 0.0, 0.0)
            if block:
                samples = tuple(((4 * block + i) * 7 % 17 - 8) / 16 for i in range(4))
            samples = apply(samples, history, b, a, len(history))
            yield (
                index,
                block,
                struct.pack("<4f", *samples) + pack_history(history),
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


# Each probe block starts with a fresh impulse. The 0x55 change to filter 0
# arrives one byte per block; all later writes complete between blocks.
# (mode, selector after the parser, active filter or bypass)
BAND_CHANGES = (
    (0, 4, 4),
    (0, 4, 4),
    (0, 4, 4),
    (0, 0, 0),
    (0, 0, 0),
    (0, 4, 4),
    (1, 4, 4),
    (7, 3, 6),
    (6, 3, None),
    (6, 2, None),
    (5, 2, 2),
)


def switched_blocks(tables):
    history = [(0.0, 0.0)] * 16
    previous = 0
    for mode, _, index in BAND_CHANGES:
        if mode != previous:
            history = [(0.0, 0.0)] * 16
        data = (1.0, 0.0, 0.0, 0.0)
        if index is not None:
            # A shorter filter leaves the unused suffix in place, not zeroed.
            b, a, count = coefficients(tables, index)
            data = apply(data, history, b, a, count)
        yield struct.pack("<4f", *data) + pack_history(history)
        previous = mode


def check_live_band(actual, tables):
    offset = 0
    for word in (0x0032, 0xAB57):
        for block, ((mode, selector, index), audio) in enumerate(
            zip(BAND_CHANGES, switched_blocks(tables), strict=True)
        ):
            slot52 = 0x0032 if block < 4 else word
            expected = (
                struct.pack("<4H", mode, slot52, selector, int(index is not None))
                + audio
            )
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected live passband block {block} (0x52={word:#06x})"
                )
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing live passband data")
