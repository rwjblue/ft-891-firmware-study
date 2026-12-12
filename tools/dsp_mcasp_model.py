"""McASP0 reset and INT8 status checks for the optional DSP 02-05 probe."""

import struct

from tools.dsp_spi_model import read, store

MCASP, COUNT = 0x01D00000, 0x11835DB0
DATA = 1 << 5
OTHER = 0xFFFFFFFF ^ DATA


def reset(seed):
    events = bytearray()
    for psc, module in ((0x01E27000, 7), (0x01C10000, 0), (0x01C10000, 1)):
        events += store(psc + 0xA00 + 4 * module, 3) + store(psc + 0x120, 1)
        events += read(psc + 0x128, 0) + read(psc + 0x800 + 4 * module, 3)
    # Inputs are the output of the earlier GPIO setup, not the initial seed.
    pin0 = (seed & 0xF0F0F00F) | 0x08080880
    pin2 = (seed & 0xFFFF0FFF) | 0x4000
    events += read(0x01C14120, pin0) + store(0x01C14120, (pin0 & 0xFF0F0F0F) | 0x101010)
    events += read(0x01C14128, pin2) + store(0x01C14128, (pin2 & 0xFFFFFF) | 0x11000000)
    events += store(MCASP + 0x60, 0) + store(MCASP + 0xA0, 0)
    return bytes([len(events)]) + events


def status_pairs():
    for rx in (0, DATA):
        for tx in (0, DATA):
            yield rx, tx
            yield rx | OTHER, tx | OTHER
            for i in range(32):
                if i != 5:
                    yield rx | (1 << i), tx
                    yield rx, tx | (1 << i)


def mcasp_trial(seed):
    yield reset(seed)
    count = 0xFFFFFFFF
    for rx, tx in status_pairs():
        events = read(MCASP + 0x80, rx) + store(COUNT + 4, rx)
        events += read(MCASP + 0xC0, tx) + read(COUNT + 4, rx) + store(COUNT + 8, tx)
        if not rx & DATA:
            events += read(COUNT, count)
            if not tx & DATA:
                count = (count + 1) & 0xFFFFFFFF
            events += store(COUNT, count)
        events += store(0x01800044, 1 << 29)
        yield bytes([len(events)]) + events + struct.pack("<III", count, rx, tx)


def check_mcasp(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for step, expected in enumerate(mcasp_trial(seed)):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected McASP0 INT8 result at step {step} (seed {seed})"
                )
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing INT8 data")
