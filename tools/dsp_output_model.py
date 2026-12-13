"""INT5 after the envelope call: two DMA slots, frame handoff and DVS counters."""

import struct

from tools.dsp_audio_model import STACK, STORE, SYNC, access, f32
from tools.dsp_dma_model import TX
from tools.dsp_tx_input_model import OUTPUT, bits

INDEX, BANK, READY = SYNC + 16, SYNC + 18, SYNC + 20
RX_BASE = (0x118264A0, 0x11826AA0)
TX_BASE = (0x11827CA0, 0x118282A0)
SCALE = (1 << 23) - 1
GAIN = struct.unpack("<f", struct.pack("<I", 0x404A62C2))[0]


def second_slot(events, base, samples, gain):
    access(events, 0x11835D54, base)
    access(events, 0x11835D74, bits(gain))
    # Paired loads lead the two stores by nine iterations, odd output first.
    for pair in range(25):
        if pair < 16:
            lo, hi = samples[2 * pair : 2 * pair + 2]
            access(events, OUTPUT + 8 * pair, bits(lo) | (bits(hi) << 32), 8)
        if pair >= 9:
            for i in (2 * (pair - 9) + 1, 2 * (pair - 9)):
                word = int(f32(f32(gain * samples[i]) * SCALE))
                access(events, STORE | (base + 8 * i + 4), word)


def first_slot(events, base, stage, samples, scope, key, value):
    temp = STACK - 128 + 4
    access(events, STORE | temp, 0, 2)
    access(events, 0x118329D2, scope, 2)
    if scope:
        access(events, 0x11832A26, value, 2)
        access(events, STORE | temp, value, 2)
        access(events, SYNC, key, 2)
    access(events, 0x11835D54, base)
    if scope and key:
        access(events, temp, value, 2)
        for group in range(8):
            for i in (0, 2, 1, 3):
                access(events, STORE | (base + 32 * group + 8 * i), value << 8)
        return
    access(events, 0x11835D6C, stage)

    # Non-overlapping staging and DMA buffers. LDNDW issues eight byte reads.
    def store(i):
        word = int(f32(samples[i] * SCALE))
        access(events, STORE | (base + 8 * i), word)

    for pair in range(23):
        if pair < 16:
            data = struct.pack("<2f", *samples[2 * pair : 2 * pair + 2])
            for j, byte in enumerate(data):
                access(events, stage + pair * 8 + j, byte, 1)
        if pair == 7:
            store(0)  # The first even result precedes the next odd store.
        if 6 <= pair < 22:
            store(2 * (pair - 6) + 1)
        if pair >= 8:
            store(2 * (pair - 7))


def handoff(events, index, bank):
    access(events, INDEX, index, 2)
    if index < 11:
        access(events, STORE | INDEX, index + 1, 2)
        return index + 1, bank
    access(events, BANK, bank, 2)
    bank ^= 1
    access(events, STORE | INDEX, 0, 2)
    access(events, STORE | BANK, bank, 2)
    for address, value in (
        (0x11835D64, RX_BASE[bank]),
        (0x11835D70, TX_BASE[bank]),
        (0x11835D60, RX_BASE[1 - bank]),
        (0x11835D5C, RX_BASE[1 - bank]),
        (0x11835D68, TX_BASE[1 - bank]),
        (0x11835D6C, TX_BASE[1 - bank]),
    ):
        access(events, STORE | address, value)
    access(events, STORE | READY, 1, 2)
    return 0, bank


def notify(events, source, count_addr, pending, value, count):
    access(events, source, value, 2)
    if not value:
        return count
    access(events, count_addr, count, 2)
    count = (count + 1) & 0xFFFF
    access(events, STORE | count_addr, count, 2)
    access(events, count_addr, count, 2)
    if count > 100:
        count = 0
        access(events, STORE | count_addr, count, 2)
        access(events, source, value, 2)
        access(events, STORE | pending, value, 2)
    return count


def notification(count, reply, *, sources):
    ports = b"".join(bytes((4, 3, 0, byte, 4, 1)) for byte in reply)
    return (
        struct.pack(
            "<10HB",
            0,
            sources[0],
            count,
            0,
            count,
            0,
            sources[1],
            0,
            0,
            0,
            len(ports),
        )
        + ports
    )


def outputs(drop_tx):
    """102 shared-state blocks, two wrap controls and four task snapshots."""
    # Empty task call after supplying the two initial DVS requests.
    repeat = (0xC7, 0x21, 0xC7, 0x42)
    sources = (0x12, 0x13)
    yield notification(0, repeat, sources=sources)
    for block, (events, count, active) in enumerate(
        output_blocks(104, sources, drop_tx)
    ):
        yield events
        if 99 <= block <= 101:
            reply = repeat if block == 100 and not drop_tx else ()
            yield notification(
                count, reply, sources=(0, 0) if drop_tx and block >= 100 else active
            )


def output_blocks(blocks, sources, drop_tx=False):
    index, bank = 0, 1
    left = right = 0
    for block in range(blocks):
        events = bytearray()
        base = TX[block & 1]
        stage = TX_BASE[1 - bank] + 128 * index
        audio = [f32((i - 15 + block % 3) / 19) for i in range(32)]
        staged = [f32((16 - i - block % 5) / 21) for i in range(32)]
        gain = (GAIN, 1.0, 0.0)[block % 3]
        scope = 0x8000 if block & 4 else 0
        key = (block >> 1) & 1
        value = -0x7EDD if block & 1 else 0x1234
        second_slot(events, base, audio, gain)
        first_slot(events, base, stage, staged, scope, key, value)
        index, bank = handoff(events, index, bank)
        a, b = sources
        # The empty task call while TX was low cleared the sources, too.
        if block == 101 and drop_tx:
            a = b = 0
        if block >= 102:
            left = right = 0xFFFF
            a, b = (1, 0) if block == 102 else (0, 1)
        left = notify(events, 0x11832210, 0x11832212, 0x11832214, a, left)
        right = notify(events, 0x1183221A, 0x11832216, 0x11832218, b, right)
        yield events, left, (a, b)


def check_audio_out(actual):
    pos = 0
    for seed in (0, 0x5A5A5A5A):
        for drop_tx in (False, True):
            for i, record in enumerate(outputs(drop_tx)):
                if actual[pos : pos + len(record)] != record:
                    raise ValueError(
                        f"unexpected INT5 output record {i} (seed={seed:#x}, drop_tx={drop_tx})"
                    )
                pos += len(record)
    if pos != len(actual):
        raise ValueError("extra INT5 output records")
