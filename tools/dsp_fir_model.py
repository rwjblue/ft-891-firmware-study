"""DSP 02-05: finite single-sample FIR steps and their signed remainder call."""

import json
import struct
from pathlib import Path

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import boundary

STEP, MOD, REMI = 0x11814B50, 0x11814C10, 0x11816A00
LINK, RETURN = 0x11814C32, 0x11800000
# Supplied descriptor, delay line and short asymmetric coefficients.
DESC, LINE, SYNTHETIC = 0x11830000, 0x11830200, 0x11830400
AF_TABLE, MOD_TABLE = 0x11831150, 0x1182C350


def vectors():
    path = Path(__file__).resolve().parents[1] / "tests/dsp/fir-steps.json"
    return json.loads(path.read_text(encoding="utf-8"))


def signed_remainder(a, b):
    if (
        not all(-(2**31) <= x < 2**31 for x in (a, b))
        or not b
        or (a, b) == (-(2**31), -1)
    ):
        raise ValueError("expected defined signed 32-bit division")
    remainder = abs(a) % abs(b)
    return -remainder if a < 0 else remainder


def remainder_call(events, seed, link, a, b):
    result = signed_remainder(a, b)
    events.extend(boundary(REMI, link, STACK, a & 0xFFFFFFFF, b & 0xFFFFFFFF))
    access(events, STORE | STACK, seed ^ 2)
    access(events, STORE | (STACK - 4), seed ^ 1)
    access(events, STACK - 4, seed ^ 1)
    access(events, STACK, seed ^ 2)
    events.extend(boundary(link, link, STACK, result & 0xFFFFFFFF))
    return result


def guarded(seed, address, data):
    return (
        struct.pack("<I", seed ^ (address - 4))
        + data
        + struct.pack("<I", seed ^ (address + len(data)))
    )


def stack_image(seed, called):
    words = (seed ^ 1, seed ^ 2) if called else (seed ^ (STACK - 4), seed ^ STACK)
    return guarded(seed, STACK - 4, struct.pack("<2I", *words))


def fir_steps(seed, mod, index, delay, coefficients, samples, table=SYNTHETIC):
    """Each returned record includes a snapshot before the next sample enters."""
    line = list(delay)
    n = len(line)
    stride = 1 if mod else 2
    if not 0 <= index < n or not n % 2 or len(coefficients) != len(range(0, n, stride)):
        raise ValueError("expected matched odd-length FIR controls")
    taps = struct.pack(f"<{len(coefficients)}f", *coefficients)
    for sample in samples:
        events = bytearray(
            boundary(MOD if mod else STEP, RETURN, STACK, DESC, bits(sample))
        )
        access(events, DESC + 12, index)
        access(events, DESC, LINE)
        raw = index + 1
        access(events, STORE | (DESC + 12), raw)
        access(events, STORE | (LINE + 4 * index), bits(sample))
        line[index] = sample
        access(events, DESC + 8, n)
        access(events, DESC + 12, raw)
        if mod:
            index = remainder_call(events, seed, LINK, raw, n)
        else:
            index = raw if raw < n else 0
        if mod or not index:
            access(events, STORE | (DESC + 12), index)

        access(events, DESC, LINE)
        access(events, DESC + 4, table)
        total = 0.0
        for k, coefficient in enumerate(coefficients):
            offset = index + k * stride
            slot = offset % n
            if offset >= n and slot < stride:
                # The second loop reloads both pointers, but continues the sum.
                access(events, DESC + 4, table)
                access(events, DESC, LINE)
            tap = (table + 4 * k, bits(coefficient))
            value = (LINE + 4 * slot, bits(line[slot]))
            for read in (value, tap) if mod else (tap, value):
                access(events, *read)
            total = f32(total + f32(coefficient * line[slot]))

        events.extend(boundary(RETURN, LINK if mod else RETURN, STACK, bits(total)))
        events.extend(stack_image(seed, mod))
        events.extend(guarded(seed, DESC, struct.pack("<4I", LINE, table, n, index)))
        events.extend(guarded(seed, LINE, struct.pack(f"<{n}f", *line)))
        events.extend(guarded(seed, table, taps))
        yield bytes(events)


def fir_trials(tables):
    controls = vectors()
    for seed in (0, 0x5A5A5A5A):
        for a, b, _ in controls["remainders"]:
            events = bytearray()
            remainder_call(events, seed, RETURN, a, b)
            yield bytes(events) + stack_image(seed, True)
        for routine, n, table, count in (
            ("step", 71, AF_TABLE, 36),
            ("mod", 91, MOD_TABLE, 91),
        ):
            mod = routine == "mod"
            for case in controls["steps"]:
                yield from fir_steps(
                    seed,
                    mod,
                    case["index"],
                    case["delay"],
                    case[routine]["coefficients"],
                    case["samples"],
                )
            if len(tables.get(table, b"")) != 4 * count:
                raise ValueError("missing or malformed FIR coefficients")
            taps = struct.unpack(f"<{count}f", tables[table])
            delay = [(i - 33) / 64 for i in range(n)]
            yield from fir_steps(
                seed, mod, n - 2, delay, taps, (-0.75, 0.125, 1, -1.5), table
            )


def check_fir_steps(actual, tables):
    offset = 0
    for i, expected in enumerate(fir_trials(tables)):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"DSP FIR trial {i} mismatch")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected data after final DSP FIR trial")
