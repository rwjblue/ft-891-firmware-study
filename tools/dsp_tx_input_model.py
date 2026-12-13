"""INT5 second-slot unpack, pre-modulation fade and TX dispatch on DSP 02-05."""

import struct

from tools.dsp_audio_model import LIMIT, SCALE, STORE, SYNC, access, f32, input_block
from tools.dsp_dma_model import RX

INPUT, FIRST, SECOND, OUTPUT = 0x11825EA0, 0x11825F20, 0x11825FA0, 0x11826020
CURVE = 0x11831AA0


def bits(x):
    return struct.unpack("<I", struct.pack("<f", x))[0]


def tx_sample(i, bank):
    if i == 0:
        return (1 << 23) - 1
    if i == 31:
        return -(1 << 23)
    return (i - 16) * 530001 + 123 + bank


def unpack(events, bank):
    access(events, STORE | 0x01E26094, 1 << 27)
    samples = []
    # Read the later frame first in each pair. Stores trail reads by six pairs.
    for pair in range(22):
        if pair < 16:
            for i in (2 * pair + 1, 2 * pair):
                access(events, RX[bank] + 8 * i + 4, tx_sample(i, bank))
        if pair >= 6:
            for i in (2 * (pair - 6), 2 * (pair - 6) + 1):
                value = min(LIMIT, max(-LIMIT, f32(tx_sample(i, bank) * SCALE)))
                samples.append(value)
                access(events, STORE | (INPUT + 4 * i), bits(value))
    return samples


def fade(events, samples, table, held, gain, index):
    access(events, SYNC + 8, held, 2)
    if held:
        for offset in range(0, 128, 8):
            access(events, STORE | (INPUT + offset), 0, 8)
        return gain, index
    access(events, SYNC + 4, bits(gain))
    if gain < 1:
        access(events, 0x11835EC4, CURVE)
        for i, sample in enumerate(samples):
            if gain >= 1:
                break
            address = INPUT + 4 * i
            access(events, address, bits(sample))
            access(events, SYNC + 10, index, 2)
            access(events, STORE | address, bits(f32(sample * gain)))
            gain = table[index]
            access(events, CURVE + 4 * index, bits(gain))
            index += 1
            access(events, STORE | (SYNC + 10), index, 2)
    access(events, STORE | (SYNC + 4), bits(gain))
    return gain, index


def route(events, mode):
    access(events, 0x118320AE, mode, 2)
    if mode in (2, 3, 7, 8):
        for offset in range(0, 128, 8):
            for buffer in (FIRST, SECOND):
                access(events, STORE | (buffer + offset), 0, 8)
    else:
        events.extend(
            struct.pack("<IB4I", 0x1180B8B0, 0, INPUT, FIRST, SECOND, 0x118042A6)
        )
    events.extend(
        struct.pack("<IB4I", 0x11815B94, 0, FIRST, SECOND, OUTPUT, 0x118042DA)
    )


def tx_inputs(table):
    for bank in (0, 1):
        for held in (0, 1):
            for mode in range(10):
                first = input_block(512, 1, bank * 480, 99, 4, mode, bank, tx=1)[0]
                events = bytearray(first)
                samples = unpack(events, bank)
                fade(events, samples, table, held, 1.0, 0)
                route(events, mode)
                yield events
        yield input_block(512, 1, 0, 99, 4, 11, bank, tx=0)[0]
    yield from fade_blocks(table)


def fade_blocks(table):
    for mode in (0, 7):
        previous, mute, count, held, gain, index = 1, 480, 99, 1, 0.0, 0
        for block in range(6):
            bank = block & 1
            gpio = 0 if block == 1 else 512
            if previous and not gpio:
                held = 0
            first, previous, mute, count = input_block(
                gpio, previous, mute, count, 4, block, bank, tx=1
            )
            events = bytearray(first)
            samples = unpack(events, bank)
            gain, index = fade(events, samples, table, held, gain, index)
            route(events, mode)
            yield events


def check_tx_inputs(actual, table):
    pos = 0
    for seed in (0, 0x5A5A5A5A):
        for block, expected in enumerate(tx_inputs(table)):
            if actual[pos : pos + len(expected)] != expected:
                raise ValueError(f"unexpected INT5 TX block {block} for seed {seed:#x}")
            pos += len(expected)
    if pos != len(actual):
        raise ValueError("extra INT5 TX input data")
