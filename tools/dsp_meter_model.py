"""Shared meter record layout and float encoding for DSP probes."""

import struct

# Meter ID, log10 and conversion inputs, S-meter slot/level/cache, COMP
# slot/count/gain/held value, touched fields, number of UART bytes, stores.
RECORD = struct.Struct("<BII5HffBB12s")


def bits(value):
    if value is None:
        return 0xFFFFFFFF  # No call; all supplied inputs are finite.
    return int.from_bytes(struct.pack("<f", value), "little")
