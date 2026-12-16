"""Shared INT5 input staging and ordered DSP access encoding."""

import struct

from tools.dsp_dma_model import RX

SYNC, MUTE = 0x11825C88, 0x11825C9E
ENV, COUNT = 0x11831A80, 0x11835D78
STORE = 1 << 31
STACK = 0x11835D20


def f32(value):
    return struct.unpack("<f", struct.pack("<f", value))[0]


SCALE = f32(1.19203719e-7)
LIMIT = f32(0.99)


def sample(i, block, bank):
    if i == 0:
        return -(1 << 23)
    if i == 31:
        return (1 << 23) - 1
    return (i - 16) * 530001 + 37 * block + bank


def access(events, addr, value, size=4):
    events.extend(struct.pack("<IB", addr, size))
    events.extend((value & ((1 << (8 * size)) - 1)).to_bytes(size, "little"))


def input_block(gpio, previous, mute, count, release, block, bank, *, tx):
    events = bytearray()

    def read(addr, value, size=4):
        access(events, addr, value, size)

    def store(addr, value, size=4):
        read(addr | STORE, value, size)

    high = (gpio >> 9) & 1
    read(0x01E26020, gpio)
    read(SYNC + 2, previous, 2)
    store(SYNC, high, 2)
    store(SYNC + 2, high, 2)
    if previous != high:
        if high:
            read(ENV + 16, release, 2)
            store(ENV + 28, 0, 2)
            store(ENV, 94, 2)
            store(ENV + 26, 1, 2)
        else:
            store(SYNC + 8, 0, 2)
            store(ENV + 26, 1, 2)
            store(ENV, 0, 2)
            store(ENV + 28, 1, 2)
        store(ENV + 18, release if high else 0, 2)
        store(ENV + 20, 0x3F800000 if high else 0)
        read(SYNC, high, 2)
    if high:
        read(MUTE, mute, 2)
    else:
        mute = 480
        store(MUTE, mute, 2)

    rx_base, tx_base = 0x118264A0 + bank * 1536, 0x11827CA0 + bank * 1536
    read(0x11835D58, RX[bank])
    read(SYNC + 16, block, 2)
    read(0x11835D5C, rx_base)
    read(0x11835D68, tx_base)
    out = rx_base + block * 128
    store(0x11835D6C, tx_base + block * 128)
    store(0x11835D60, out)
    for i in range(32):
        if mute:
            store(out + 4 * i, 0)
            mute -= 1
            store(MUTE, mute, 2)
        else:
            value = sample(i, block, bank)
            read(RX[bank] + 8 * i, value)
            scaled = min(LIMIT, max(-LIMIT, f32(value * SCALE)))
            store(out + 4 * i, struct.unpack("<I", struct.pack("<f", scaled))[0])
    read(COUNT, count)
    count = (count + 1) % 101
    store(COUNT, count)
    read(SYNC - 2, tx, 2)
    return bytes(events), high, mute, count
