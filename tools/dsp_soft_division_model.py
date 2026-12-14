"""Bounded DSP 02-05 software division trials, with a separate integer quotient oracle."""

import struct

from tools.dsp_audio_model import STACK, STORE, access
from tools.dsp_meter_model import bits

RETURN = 0x11800000
TABLE = 0x11833440
SIGN, INF, MASK = 1 << 31, 0x7F800000, 0xFFFFFFFF
ONE, NAN = bits(1), 0x7FC00000
MIN_NORMAL, MAX_FINITE = 1 << 23, INF - 1


def is_nan(word):
    return int((word & ~SIGN) > INF)


def significand(word):
    return MIN_NORMAL | (word & (MIN_NORMAL - 1))


def quotient(a, b):
    """Expected A4 bits for the trial pairs, not an IEEE division implementation."""
    if is_nan(a) or is_nan(b):
        return a
    ea, eb = (a >> 23) & 255, (b >> 23) & 255
    if ea == eb and ea in (0, 255):
        return NAN
    if ea == 255 or eb == 0:
        return (a & SIGN) | INF
    if eb == 255:
        return a & SIGN
    sign = (a ^ b) & SIGN
    if ea == 0:
        return sign

    # Round the exact ratio directly, independently of the reciprocal loop.
    ma, mb = significand(a), significand(b)
    exponent = 127 + ea - eb - (ma < mb)
    if exponent <= 0:
        return sign
    if exponent > 255:
        return sign | INF
    mantissa, remainder = divmod(ma << (23 + (ma < mb)), mb)
    if 2 * remainder > mb or (2 * remainder == mb and mantissa & 1):
        mantissa += 1
    # At exponent 255 the maximum finite input divided by 1/2 retains its fraction.
    return sign | (((exponent - 1) << 23) + mantissa)


def classify(events, sp, link, a):
    access(events, STORE | (sp - 4), a)
    access(events, sp - 4, a)
    access(events, sp - 4, a)
    return struct.pack("<3I", link, a, is_nan(a))


def multiply(events, sp, link, a, b):
    # Stack temporaries come from partial products; check the return using
    # the high word of one unsigned product instead.
    lo, hi = a & 0xFFFF, a >> 16
    carry = (lo * b) >> 16
    middle = carry + hi * (b & 0xFFFF)
    product = (a * b) >> 32
    access(events, STORE | (sp - 4), middle)
    access(events, sp - 4, middle)
    access(events, STORE | (sp - 8), carry)
    access(events, STORE | (sp - 4), product)
    return struct.pack("<4I", link, a, b, product)


def refinements(events, calls, sp, a, b, table):
    ma, mb = significand(a) << 8, significand(b) << 8
    bucket = (b >> 20) & 7
    # The starting estimate is an input from .cinit, not an inferred reciprocal.
    access(events, TABLE + bucket, table[bucket], 1)
    estimate = (table[bucket] or 256) << 23

    def high(link, x, y):
        calls.extend(multiply(events, sp - 64, link, x, y))
        return (x * y) >> 32

    for _ in range(5):
        correction = (-2 * high(0x11810970, mb, estimate)) & MASK
        estimate = 2 * high(0x11810984, estimate, correction)
    access(events, sp - 56, ma)
    candidate = high(0x118109C0, ma, estimate) << (1 + (ma < mb))
    if 64 <= (candidate & 255) < 192:
        high(0x11810A18, mb, (candidate & ~255) | 128)
        access(events, sp - 56, ma)
    access(events, sp - 60, b >> 31)


def division_accesses(sp, saved, a, b, table):
    """Use the caller's live save slots and stack for a linked or direct division."""
    events = bytearray()
    calls = bytearray(struct.pack("<2I", a, b))
    for address, value, size in saved:
        access(events, STORE | address, value, size)
    calls.extend(classify(events, sp - 64, 0x11810678, a))
    if not is_nan(a):
        calls.extend(classify(events, sp - 64, 0x11810690, b))
    if (a & ~SIGN) < INF and MIN_NORMAL <= (b & ~SIGN) <= INF:
        access(events, STORE | (sp - 56), significand(a) << 8)
        access(events, STORE | (sp - 60), b >> 31)
        if (a & ~SIGN) >= MIN_NORMAL and (b & ~SIGN) < INF:
            refinements(events, calls, sp, a, b, table)
    for slot in reversed(saved):
        access(events, *slot)
    return calls, events


def division_trial(seed, a, b, table):
    def reg(offset):
        return (seed ^ offset) if seed else 0

    saved = [(STACK, reg(44), 4), (STACK - 8, reg(40), 4)]
    for i, low in enumerate((0x1030, 0x1028, 0x38, 0x30), 2):
        saved.append((STACK - 8 * i, reg(low + 4) << 32 | reg(low), 8))
    saved.append((STACK - 48, RETURN, 4))
    calls, events = division_accesses(STACK, saved, a, b, table)
    return calls + struct.pack("<I", quotient(a, b)) + events


def division_pairs():
    # The three distinct APF inputs and the neighbors of the zero crossing.
    for low in (0, 1, 4095, 299, 300, 301):
        yield bits(3000 - 10 * low), bits(12000)
    for a, b in (
        (1, 1),
        (1, 3),
        (-1, -7),
        (-7, 2),
        (3, -5),
        (7, 10),
        (3, 7),
        (1, 2.4),
        (0.125, 3),
    ):
        yield bits(a), bits(b)
    yield from (
        (MIN_NORMAL, ONE),
        (MIN_NORMAL, bits(2)),
        (MAX_FINITE, bits(0.5)),
        (MAX_FINITE, MIN_NORMAL),
        (MAX_FINITE, MAX_FINITE),
        (ONE - 1, ONE + 1),
        (ONE + 1, ONE - 1),
        (0, SIGN),
        (SIGN, ONE),
        (1, ONE),
        (MIN_NORMAL - 1, SIGN | ONE),
        (ONE, SIGN),
        (ONE, SIGN | (MIN_NORMAL - 1)),
        (ONE, SIGN | INF),
        (INF, SIGN | ONE),
        (INF, INF),
        (0x7FC01234, ONE),
        (ONE, 0xFFA01234),
        (0xFFA01234, 0x7FC01234),
        (ONE, bits(1.625) - 1),
        (ONE, bits(1.625)),
        (bits(-3), bits(1.6875)),
        (ONE, bits(1.75) - 1),
        (ONE, bits(1.75)),
    )


def soft_division_trials(table):
    for seed in (0, 0x5A5A5A5A):
        for magnitude in (
            0,
            1,
            MIN_NORMAL - 1,
            MIN_NORMAL,
            ONE,
            MAX_FINITE,
            INF,
            0x7FC01234,
            0x7FA01234,
        ):
            for sign in (0, SIGN):
                events = bytearray()
                yield classify(events, STACK, RETURN, magnitude | sign) + events
        for a, b in (
            (0, MASK),
            (1, MASK),
            (0xFFFF, 0x10001),
            (0x10001, 0x10001),
            (SIGN - 1, 2),
            (SIGN, 2),
            (SIGN, SIGN),
            (0xAAAAAAAA, 0x55555555),
            (0xFFFF0001, 0x1FFFF),
            (MASK, MASK),
        ):
            events = bytearray()
            yield multiply(events, STACK, RETURN, a, b) + events
        for a, b in division_pairs():
            yield division_trial(seed, a, b, table)


def check_soft_division(data, tables):
    # Select by destination independently of the Java probe's checked file offset.
    table = tables.get(TABLE, b"")
    if len(table) != 8:
        raise ValueError("missing or malformed software division table")
    # Keep the original lower-edge prediction as a separate check. It fails
    # only at index 5; never substitute that prediction for a loaded byte.
    exceptions = [
        i for i, value in enumerate(table) if (value or 256) != 2048 // (8 + i)
    ]
    if exceptions != [5]:
        raise ValueError("unexpected software division seed pattern")
    offset = 0
    for i, record in enumerate(soft_division_trials(table)):
        if data[offset : offset + len(record)] != record:
            raise ValueError(f"unexpected software division record {i}")
        offset += len(record)
    if offset != len(data):
        raise ValueError("extra software division records")
