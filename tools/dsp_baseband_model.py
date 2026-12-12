"""DSP 02-05 TX baseband through decimation and the next call boundaries."""

import struct

from tools.dsp_audio_model import f32
from tools.dsp_cascade_model import biquad, pack_history


def dc_block(samples, previous):
    """The DC blocker retains the last input and the rounded output."""
    x1, y1 = previous
    pole = f32(0.999)
    result = []
    for x in samples:
        y1 = f32(f32(x + f32(pole * y1)) - x1)
        x1 = x
        result.append(y1)
    return tuple(result), (x1, y1)


def baseband_audio(tables, varied):
    if len(tables.get(0x11833268, b"")) != 48 or len(tables.get(0x11833298, b"")) != 32:
        raise ValueError("missing or malformed TX baseband coefficients")
    b = struct.unpack("<12f", tables[0x11833268])
    a = struct.unpack("<8f", tables[0x11833298])
    if varied:
        samples = tuple(((i * 7 + 4) % 29 - 11) / 16 for i in range(32))
        dc = (0.125, -0.375)
        saved = tuple((i - 3) / 256 for i in range(8))
    else:
        samples = (1.0,) + (0.0,) * 31
        dc = (0.0, 0.0)
        saved = (0.0,) * 8
    samples, dc = dc_block(samples, dc)
    stages = [samples]
    history = []
    for i in range(4):
        samples, pair = biquad(
            samples,
            b[3 * i : 3 * i + 3],
            a[2 * i : 2 * i + 2],
            saved[2 * i : 2 * i + 2],
        )
        stages.append(samples)
        history.append(pair)
    blocks = b"".join(struct.pack("<32f", *stage) for stage in stages)
    return (
        blocks
        + struct.pack("<2f", *dc)
        + pack_history(history)
        + struct.pack("<4f", *samples[::8]) * 2
    )


def baseband_calls(mode):
    """Target, A4 and B3 at each immediate-return helper entry."""
    main, copy = 0x11835CA8, 0x11835CB8
    if mode in (0, 1, 5):
        yield 0x1180A544, main, 0x1180BA38
    else:
        yield 0x1180A3AC, copy, 0x1180BA2C
    yield 0x118112C4, main, 0x1180BA40
    yield 0x118132CC, main, 0x1180BA48
    yield 0x1180AD50, main, 0x1180BA50
    if mode == 6:
        yield 0x11812058, main, 0x1180BA60


def check_baseband(data, tables):
    offset = 0
    for varied in (False, True):
        audio = baseband_audio(tables, varied)
        for mode in range(10):
            calls = b"".join(struct.pack("<3I", *call) for call in baseband_calls(mode))
            expected = audio + calls
            if data[offset : offset + len(expected)] != expected:
                raise ValueError(
                    f"unexpected TX baseband prefix for {mode=}, {varied=}"
                )
            offset += len(expected)
    if offset != len(data):
        raise ValueError("extra TX baseband data")
