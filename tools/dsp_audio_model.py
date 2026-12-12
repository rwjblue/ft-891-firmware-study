"""INT5 key transitions, mute timing and first-slot IF staging for DSP 02-05."""

import struct

from tools.dsp_dma_model import RX

SYNC, MUTE = 0x11825C88, 0x11825C9E
ENV, COUNT = 0x11831A80, 0x11835D78
STORE = 1 << 31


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


def input_trial():
    previous, mute, count = 1, 0, 99
    for i, gpio in enumerate([0, 0xFFFFFDFF] + [512] * 16):
        log, previous, mute, count = input_block(
            gpio, previous, mute, count, 4, i % 12, i % 2, tx=i % 2
        )
        yield log
    for bank, gpio in enumerate((512, 0xFFFFFFFF)):
        for block in range(12):
            for mute in (0, 1, 31, 32, 33, 65535):
                yield input_block(
                    gpio,
                    block % 2,
                    mute,
                    block,
                    2 + block % 3 * 2,
                    block,
                    bank,
                    tx=bank,
                )[0]


def check_input(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for block, expected in enumerate(input_trial()):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(
                    f"unexpected INT5 input at block {block} (seed {seed})"
                )
            offset = end
    if len(actual) != offset:
        raise ValueError("unexpected trailing INT5 input data")


SWITCH = 0x11825C78
STACK = 0x11835D20
AF_RESETS = (0x11811958, 0x1181190C, 0x1181180C)
RX_RESETS = (*AF_RESETS, 0x118061A4, 0x11813450, 0x1180B840)
TX_RESETS = (
    0x11813164,
    *AF_RESETS,
    0x118111C4,
    0x1180A044,
    0x1180C100,
    0x11815B80,
    0x1180B840,
)


def switch_block(seed, gpio, previous, saved, recheck):
    """Predict the switch routine with no side effects from dispatched helpers."""
    events = bytearray()
    tx = int(not (gpio & (1 << 28)))
    access(events, STACK | STORE, ~seed)
    access(events, 0x01E26020, gpio)
    access(events, SWITCH + 6, recheck, 2)
    access(events, SWITCH + 8, previous, 2)
    access(events, (STACK - 4) | STORE, seed)
    for offset, value in ((2, 0), (6, 0), (14, tx), (4, tx), (8, tx)):
        access(events, (SWITCH + offset) | STORE, value, 2)
    if previous != tx or recheck:
        access(events, SWITCH, saved, 2)
        if bool(saved) != bool(tx):
            access(events, SWITCH | STORE, tx, 2)
            if tx:
                access(events, (SYNC + 4) | STORE, 0)
                access(events, (SYNC + 10) | STORE, 0, 2)
                access(events, (SYNC + 8) | STORE, 1, 2)
            else:
                access(events, (SYNC + 12) | STORE, 0)
            for target in TX_RESETS if tx else RX_RESETS:
                access(events, target, 0, 0)
            access(events, SYNC - 2, tx, 2)
            saved = tx
    access(events, STACK - 4, seed)
    if tx:
        access(events, MUTE | STORE, 480, 2)
    access(events, STACK, ~seed)
    return bytes(events), tx, saved


def switch_trial(seed):
    for gpio in (0, 1 << 28, 0xEFFFFFFF, 0xFFFFFFFF):
        for previous in (0, 1, 2):
            for saved in (0, 1, 2):
                for recheck in (0, 1, 65535):
                    yield switch_block(seed, gpio, previous, saved, recheck)[0]
    previous, saved, mute, count = 0, 0, 0, 99
    for i in range(18):
        gpio = 512 if i < 2 else (1 << 28) | 512
        log, previous, saved = switch_block(seed, gpio, previous, saved, 0)
        if previous:
            mute = 480
        stage, _, mute, count = input_block(
            gpio, 1, mute, count, 4, i % 12, i % 2, tx=previous
        )
        yield log + stage


def check_switch(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for call, expected in enumerate(switch_trial(seed)):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(f"unexpected INT5 switch at call {call} (seed {seed})")
            offset = end
    if len(actual) != offset:
        raise ValueError("unexpected trailing INT5 switch data")
