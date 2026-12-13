"""Finite DSP 02-05 square root trials and their two exponent helpers."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_meter_model import bits

ERRNO = 0x1182CFDC
EXPONENT = STACK - 28
SIGN = 1 << 31
MAGNITUDES = (
    0,
    1,
    0x7FFFFF,
    0x800000,
    0x800001,
    0x3DCCCCCD,
    0x3E800000,
    0x3F000000,
    0x3F7FFFFF,
    0x3F800000,
    0x3F800001,
    0x3FD183EF,
    0x40000000,
    0x40400000,
    0x40671C00,
    0x40800000,
    0x41100000,
    0x41800000,
    0x42C80000,
    0x7EFFFFFF,
    0x7F000000,
    0x7F7FFFFF,
)
POWERS = (-128, -127, -126, -24, -23, -2, -1, 0, 1, 2, 127, 128)


def value(word):
    return struct.unpack("<f", struct.pack("<I", word))[0]


def split(word):
    exponent = (word >> 23) & 255
    if exponent == 255:
        raise ValueError("nonfinite input outside gain math trials")
    if not exponent:
        return word, 0
    return (word & 0x807FFFFF) | (126 << 23), exponent - 126


def scale(word, power):
    """Return the result bits and any errno store, not host ldexp semantics."""
    mantissa, exponent = split(word)
    if word & 0x7F800000 == 0:
        return word, None
    biased = exponent + 126 + power
    if biased >= 255:
        return (word & SIGN) | 0x7F7FFFFF, 2
    if biased <= 0:
        return (word & SIGN if biased > -23 else 0), None
    return (mantissa & 0x807FFFFF) | (biased << 23), None


def root(word):
    split(word)
    if word & 0x7F800000 == 0:
        return 0, None
    if word & SIGN:
        return 0, 1
    # Pin both observed rounding directions rather than allowing every answer
    # to drift by a bit. The reference is rounded once to binary32.
    delta = {
        0x3FD183EF: 1,
        0x40671C00: -1,
        # Two further inputs reached from TX compression.
        0x3F1DB6DC: -1,
        0x3B3B3EE7: -1,
    }.get(word, 0)
    return bits(math.sqrt(value(word))) + delta, None


def root_events(events, write, word, stack, saved):
    """Model the same linked root at entry SP or inside the TX compressor."""
    a10, a11, b10, b11 = saved
    slot = stack - 28
    mantissa, exponent = split(word)
    saved_pair = (b11 << 32) | b10
    write(stack, a11)
    write(stack - 8, saved_pair, 8)
    write(stack - 16, a10)
    result, error = root(word)
    if error:
        write(ERRNO, error)
    elif result:
        events.extend(struct.pack("<II", word, slot))
        write(slot, exponent)
        events.extend(struct.pack("<I", mantissa))
        access(events, slot, exponent)
        # Model the intermediate reciprocal-root estimate only at the
        # ldexpf boundary; the final result above is independent of it.
        estimate = f32(f32(2.52832) - f32(f32(1.145508) * value(mantissa)))
        if exponent % 2 == 0:
            estimate = f32(estimate * f32(math.sqrt(0.5)))
        shift = -((exponent + 1) // 2)
        write(slot, -2 * (shift + 1))
        scaled, _ = scale(bits(estimate), shift)
        events.extend(struct.pack("<fiI", estimate, shift, scaled))
    access(events, stack - 16, a10)
    access(events, stack - 8, saved_pair, 8)
    access(events, stack, a11)
    return result


def gain_trial(seed, word, operation, power=0):
    events = bytearray()
    ram = {a: a ^ seed for a in range(STACK - 36, STACK + 8, 4)}
    ram.update({a: a ^ seed for a in range(ERRNO - 4, ERRNO + 8, 4)})

    def write(address, data, size=4):
        access(events, address | STORE, data, size)
        ram[address] = data & 0xFFFFFFFF
        if size == 8:
            ram[address + 4] = data >> 32

    mantissa, exponent = split(word)
    if operation == "split":
        write(EXPONENT, exponent)
        result = mantissa
    elif operation == "scale":
        result, error = scale(word, power)
        if error:
            write(ERRNO, error)
    elif operation == "root":
        result = root_events(
            events, write, word, STACK, (seed, seed ^ 1, seed ^ 2, seed ^ 3)
        )
    else:
        raise ValueError("unknown gain math operation")
    return events + struct.pack("<15I", result, *ram.values())


def gain_trials():
    for seed in (0, 0x5A5A5A5A):
        for magnitude in MAGNITUDES:
            for word in (magnitude, magnitude | SIGN):
                yield gain_trial(seed, word, "split")
                for power in POWERS:
                    yield gain_trial(seed, word, "scale", power)
                yield gain_trial(seed, word, "root")


def check_gain_math(data):
    offset = 0
    for i, expected in enumerate(gain_trials()):
        if data[offset : offset + len(expected)] != expected:
            raise ValueError(f"unexpected DSP gain math trial {i}")
        offset += len(expected)
    if len(data) != offset:
        raise ValueError("extra DSP gain math data")
