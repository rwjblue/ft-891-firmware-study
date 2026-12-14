"""DSP 02-05 RX Low-Cut: two series of supplied commands and 48-sample blocks."""

import math
import struct

from tools.dsp_af_cut_init_model import LOW, poison
from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_cascade_model import biquad_access, pair
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rts_rounding_model import RETURN
from tools.dsp_rts_tangent_model import DENOMINATOR, DIVF, NUMERATOR, TAN, tangent_terms
from tools.dsp_rx_am_model import RESTORE, SAVE
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_frame_model import WORK
from tools.dsp_soft_division_model import quotient

UPDATE, RUN, LINK = 0x11810B00, 0x11810D38, 0x11810D4C
FREQ, SLOPE = 0x118320DA, 0x118320DC
LOCAL, MATH, TEMP = STACK - 256, STACK - 312, STACK - 248
OTHER = WORK + 256
COMMANDS = (
    (
        (0, 0),
        (1, 0),
        (1, 0),
        (2, 0),
        (2, 1),
        (2, 1),
        (0, 1),
        (0, 1),
        (0, 0),
        (3, 0),
        (3, 1),
    ),
    (
        (19, 0),
        (19, 1),
        (20, 1),
        (21, 1),
        (21, 0),
        (21, 0),
        (0, 0),
        (0, 256),
        (5, 256),
        (5, 1),
        (5, 1),
    ),
)


def frame(events, seed, src, dst, *, update, push):
    sp, link = (LOCAL, LINK) if update else (STACK, RETURN)
    regs = [seed ^ 0x1008 if seed else 0, link]
    for offset in (0x28, 0x1028, 0x30, 0x1030, 0x38):
        regs.extend((seed ^ offset, seed ^ (offset + 4)) if seed else (0, 0))
    regs.append(0x11835D28)
    if update:
        regs[2], regs[4], regs[7] = src, dst, RETURN
    if push:
        events.extend(boundary(SAVE, UPDATE + 4 if update else RUN + 8, sp, link))
    else:
        events.extend(boundary(RESTORE, 0x11810CF8 if update else 0x11810F48, sp - 56))
    for i in range(12, -1, -2) if push else range(0, 13, 2):
        addr = (STORE if push else 0) | (sp - 48 + 4 * i)
        if i == 12:
            access(events, addr, regs[i])
        else:
            access(events, addr, regs[i] | regs[i + 1] << 32, 8)
    if not push:
        events.extend(boundary(link, *regs))


def calculate(events, state, scale, coefficients):
    def divide(link, x, y):
        events.extend(boundary(DIVF, link, MATH, bits(x), bits(y)))
        result = quotient(bits(x), bits(y))
        events.extend(boundary(link, link, MATH, result))
        return value(result)

    def store_pair(offset, a, b):
        data = struct.pack("<2f", a, b)
        state[offset : offset + 8] = data
        pair(events, STORE | (LOW + offset), data)

    for offset in (24, 32, 40):
        store_pair(offset, 0, 0)
    angle = f32(scale * f32(math.pi))
    reciprocal = divide(0x11810BE8, 1, f32(24000 + 2 * angle))
    gain = f32(24000 * reciprocal)
    feedback = f32(f32(24000 - 2 * angle) * reciprocal)
    struct.pack_into("<3f", state, 12, -gain, gain, feedback)
    for offset, x in ((16, gain), (12, -gain), (20, feedback)):
        access(events, STORE | (LOW + offset), bits(x))

    # All tested arguments are in the first octant, with no tangent fold.
    r = divide(0x11810C24, angle, 12000)
    events.extend(boundary(TAN, 0x11810C28, MATH, bits(r)))
    p, q = tangent_terms(r, coefficients)
    t = value(quotient(bits(p), bits(q)))
    events.extend(boundary(0x11810C28, 0x11810C28, MATH, bits(t)))
    first = divide(0x11810C38, 1, f32(1 + t))
    store_pair(48, first, -first)
    store_pair(72, divide(0x11810C58, f32(t - 1), f32(1 + t)), 0)
    square = f32(t * t)
    denom = f32(f32(1 + t) + square)
    second = divide(0x11810C88, 2, 2 * denom)
    store_pair(56, 0, second)
    store_pair(64, -2 * second, second)
    a2 = divide(0x11810CC4, 2 * f32(1 + f32(square - t)), 2 * denom)
    a1 = divide(0x11810CE0, 2 * f32(square - 1), denom)
    store_pair(80, a1, a2)


def update(events, state, freq, slope, coefficients):
    cached, old = struct.unpack_from("<H6xH", state)
    access(events, FREQ, freq, 2)
    access(events, LOW, cached, 2)
    if freq == cached:
        access(events, LOW + 8, old, 2)
        access(events, SLOPE, slope, 2)
        if slope == old:
            return
    access(events, FREQ, freq, 2)
    access(events, SLOPE, slope, 2)
    access(events, STORE | LOW, freq, 2)
    access(events, LOW, freq, 2)
    access(events, STORE | (LOW + 8), slope, 2)
    scale = min(1000, max(100, 50 * freq)) if freq else 0
    access(events, STORE | (LOW + 4), bits(scale))
    struct.pack_into("<H", state, 0, freq)
    struct.pack_into("<fHH", state, 4, scale, slope, int(bool(freq)))
    if freq:
        calculate(events, state, scale, coefficients)
    access(events, STORE | (LOW + 10), int(bool(freq)), 2)


def direct(events, state, src, dst, samples):
    previous, current, feedback, x0, y0 = struct.unpack_from("<5f", state, 12)

    def reads():
        access(events, LOW + 20, bits(feedback))
        access(events, LOW + 12, bits(previous))
        access(events, LOW + 16, bits(current))

    pair(events, LOW + 24, state[24:32])
    reads()
    output = []
    for i, x in enumerate(samples):
        pair(events, LOW + 24, struct.pack("<2f", x0, y0))
        access(events, src + 4 * i, bits(x))
        access(events, src + 4 * i, bits(x))
        feed = f32(f32(previous * x0) + f32(current * x))
        y = f32(feed + f32(feedback * y0))
        output.append(y)
        access(events, STORE | (dst + 4 * i), bits(y))
        access(events, STORE | (LOW + 24), bits(x))
        access(events, dst + 4 * i, bits(y))
        reads()
        access(events, STORE | (LOW + 28), bits(y))
        x0, y0 = x, y
    struct.pack_into("<2f", state, 24, x0, y0)
    return output


def cascade(events, state, src, dst, samples):
    for i, link in enumerate((0x11810EB0, 0x11810ED4)):
        dest = TEMP if not i else dst
        b, a, h = 48 + 12 * i, 72 + 8 * i, 24 + 8 * i
        args = (src, LOW + b, LOW + a, LOW + h, dest)
        events.extend(boundary(0x11811AA8, link, LOCAL, *args, 48))
        samples, history = biquad_access(
            events,
            *args,
            samples,
            struct.unpack_from("<3f", state, b),
            struct.unpack_from("<2f", state, a),
            struct.unpack_from("<2f", state, h),
        )
        events.extend(struct.pack("<IBI", link, 0, LOCAL))
        access(events, STORE | (LOW + h + 4), bits(history[1]))
        struct.pack_into("<2f", state, h, *history)
        src = dest
    return samples


def bypass(events, src, dst, samples):
    # Read the upper pair first, one group ahead of the ascending stores.
    for i in range(0, 52, 4):
        if i < 48:
            for j in (i + 2, i):
                pair(events, src + 4 * j, struct.pack("<2f", *samples[j : j + 2]))
        if i:
            for j in (i - 4, i - 2):
                pair(
                    events,
                    STORE | (dst + 4 * j),
                    struct.pack("<2f", *samples[j : j + 2]),
                )


def low_cut_blocks(table):
    coefficients = struct.unpack("<3f", table)
    for seed, commands in zip((0, 0x5A5A5A5A), COMMANDS, strict=True):
        src, dst = (OTHER, WORK) if seed else (WORK, OTHER)
        if seed:
            state = bytearray(poison(seed, LOW, 96))
            struct.pack_into("<H", state, 0, 19)
            struct.pack_into(
                "<fHH21f", state, 4, -7.5, 0, 0, *((i - 6) / 32 for i in range(21))
            )
        else:
            state = bytearray(struct.pack("<H6xH86x", 999, 999))
        for index, (freq, slope) in enumerate(commands):
            samples = [f32(((37 * i + 3 * index) % 89 - 44) / 47) for i in range(48)]
            if index in (1, 2):
                samples = [float(index == 1)] + [0.0] * 47
            events = bytearray(boundary(RUN, RETURN, STACK, src, dst))
            frame(events, seed, src, dst, update=False, push=True)
            events.extend(boundary(UPDATE, LINK, LOCAL))
            frame(events, seed, src, dst, update=True, push=True)
            update(events, state, freq, slope, coefficients)
            frame(events, seed, src, dst, update=True, push=False)
            path, gate = struct.unpack_from("<HH", state, 8)
            access(events, LOW + 8, path, 2)
            process = cascade if path else direct
            output = process(events, state, src, dst, samples)
            access(events, LOW + 10, gate, 2)
            if not gate:
                bypass(events, src, dst, samples)
                output = samples
            frame(events, seed, src, dst, update=False, push=False)
            events.extend(
                poison(seed, FREQ - 4, 4)
                + struct.pack("<HH", freq, slope)
                + poison(seed, SLOPE + 2, 4)
            )
            events.extend(
                poison(seed, LOW - 8, 8) + state + poison(seed, LOW + 96, 104)
            )
            for at in (WORK, OTHER):
                data = samples if at == src else output
                events.extend(
                    poison(seed, at - 8, 8)
                    + struct.pack("<48f", *data)
                    + poison(seed, at + 192, 8)
                )
            events.extend(poison(seed, STACK - 440, 8) + poison(seed, STACK + 4, 8))
            yield bytes(events)


def check_rx_low_cut(actual, tables):
    if len(tables.get(NUMERATOR, b"")) != 4 or len(tables.get(DENOMINATOR, b"")) != 8:
        raise ValueError("missing or malformed Low-Cut tangent coefficients")
    table = tables[NUMERATOR] + tables[DENOMINATOR]
    if actual[:12] != table:
        raise ValueError("Low-Cut tangent coefficients do not match decoded tables")
    pos = 12
    for i, expected in enumerate(low_cut_blocks(table)):
        end = pos + len(expected)
        if actual[pos:end] != expected:
            raise ValueError(f"RX Low-Cut block {i} mismatch")
        pos = end
    if pos != len(actual):
        raise ValueError("extra RX Low-Cut data")
