"""Expected meter boundaries for the private DSP 02-05 command task probe."""

import math
import struct

# Meter ID, log10 and conversion inputs, S-meter slot/level/cache, COMP
# slot/count/gain/held value, touched fields, number of UART bytes, stores.
RECORD = struct.Struct("<BII5HffBB12s")


def bits(value):
    if value is None:
        return 0xFFFFFFFF  # No call; all supplied inputs are finite.
    return int.from_bytes(struct.pack("<f", value), "little")


def single(value):
    return struct.unpack("<f", struct.pack("<f", value))[0]


def meter_trial(high):
    """Compare both replies and the state behind them, including no-store exits."""
    smeter = comp = 0x7755
    level, cache = 0xFF, 0x66AA
    count, gain, held = 0, 0.25, 3.75

    def record(slot, touched, log=None, fix=None):
        word = smeter if slot == 0x21 else comp
        ports = b"".join(bytes((4, 3, 0, b, 4, 1)) for b in word.to_bytes(2, "little"))
        return RECORD.pack(
            slot,
            bits(log),
            bits(fix),
            smeter,
            level,
            cache,
            comp,
            count,
            gain,
            held,
            touched,
            len(ports),
            ports,
        )

    yield record(0x21, 0x20)  # Active scope: only the local level changes.
    yield record(0x21, 0)  # Zero input: even that store is absent.

    def receive(product, offset, ready=True):
        nonlocal level, smeter, cache
        # The arguments below are powers of ten; round the supplied logarithm
        # to float before applying the meter routine's scale and offset.
        fix = 2 * (offset - 20 * single(math.log10(single(product))))
        code = int(fix) & 0xFFFF
        level = max(0, 255 - code) if ready else 255
        smeter = cache = high << 8 | level
        return record(0x21, 0x70, product, fix)

    yield receive(1, 50.75, False)
    for product in (1, 10, 100, 1000, 0.01):
        yield receive(product, 50.75)
    for integer in range(-1, 257):
        yield receive(1, integer / 2 + 0.125)

    for gain in (0.25, 1, 0, 0.005, 0.01, 0.1, 10):
        for count in range(1, 5):
            comp = int(held)
            yield record(0x25, 0x0C)
        argument = max(0.01, gain)
        count, gain = 0, 1
        held = single(abs(20 * single(math.log10(single(argument)))))
        comp = int(held)
        yield record(0x25, 0x0F, argument)


def check_meters(actual):
    offset = 0
    for high in (0x34, 0xAB):
        for poll, expected in enumerate(meter_trial(high), 1):
            end = offset + RECORD.size
            if actual[offset:end] != expected:
                raise ValueError(f"unexpected DSP meter poll {poll} (high byte {high})")
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing DSP meter data")
