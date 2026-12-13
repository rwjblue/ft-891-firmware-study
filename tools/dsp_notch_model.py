"""Ordered DSP 02-05 notch resets and the IF update before coefficient math."""

import struct

from tools.dsp_audio_model import STACK, STORE, access
from tools.dsp_tx_input_model import bits

DNF, AF, IF = 0x11822000, 0x11832C78, 0x11832430
INDEX = 0x11835E34
MODE, NOTCH, SHIFT = 0x1183206E, 0x11832082, 0x1183208E


def clear(events, start, size):
    """Model only the aligned and four-byte-offset notch bank clears."""
    # The stock helper aligns to eight and clears pairs of doublewords.
    if start % 8:
        access(events, STORE | start, 0)
        start += 4
        size -= 4
    paired = size // 16 * 16
    for offset in range(0, paired, 8):
        access(events, STORE | (start + offset), 0, 8)
    for offset in range(paired, size):
        access(events, STORE | (start + offset), 0, 1)


def if_init(events, image, mode, notch, shift):
    """Keep bank 0 selected: simulated update entries immediately return."""
    active = notch & 0xFFF
    access(events, NOTCH, notch, 2)
    access(events, STORE | (INDEX + 4), 0)
    access(events, STORE | (INDEX + 8), 0)
    if active:
        access(events, MODE, mode, 2)
        access(events, IF + 8, 0, 2)
    access(events, STORE | INDEX, 0, 2)
    if active:
        access(events, IF + 2, 0, 2)
        access(events, IF, 0, 2)
        if mode:
            access(events, MODE, mode, 2)
        access(events, SHIFT, shift, 2)
        access(events, STORE | (IF + 2), notch, 2)
        if shift:
            access(events, SHIFT, shift, 2)
            access(events, STORE | IF, shift, 2)
        if mode:
            access(events, STORE | (IF + 8), mode, 2)
        struct.pack_into("<hH", image, 0, shift, notch)
        struct.pack_into("<H", image, 8, mode)
        access(events, 0x1180B762, 0, 0)
    else:
        access(events, STORE | (IF + 2), 0, 2)
    access(events, INDEX, 0, 2)
    access(events, NOTCH, notch, 2)
    if active:
        access(events, MODE, mode, 2)
        access(events, IF + 8, mode, 2)
        access(events, IF + 2, notch, 2)
        access(events, IF, shift, 2)
        access(events, SHIFT, shift, 2)
        # The cached word is sign extended; the command word is unsigned.
        if notch & 0x8000:
            access(events, STORE | (IF + 2), notch, 2)
            access(events, 0x1180B808, 0, 0)
    else:
        access(events, STORE | (IF + 2), 0, 2)
    access(events, STORE | INDEX, 0, 2)


def reset(seed, base, mode=9, notch=0xFFFF, shift=-17):
    events = bytearray()
    size = {DNF: 0xE1C, IF: 0xE8, AF: 0x74}[base]
    guard = bytes([0x5A if seed else 0xA5]) * 4
    image = bytearray(size * 2)
    near = bytearray(guard * 5)
    a10, a11, b10, b11 = (seed ^ n if seed else 0 for n in (40, 44, 0x1028, 0x102C))
    saved = {
        DNF: [(STACK, 0x11800000, 4)],
        AF: [(STACK, b10, 4), (STACK - 8, a11 << 32 | a10, 8)],
        IF: [(STACK, a11, 4), (STACK - 8, b11 << 32 | b10, 8), (STACK - 16, a10, 4)],
    }[base]
    for address, value, width in saved:
        access(events, STORE | address, value, width)
    clear(events, base, size)
    clear(events, base + size, size)
    if base == DNF:
        near[4:12] = bytes(8)
        access(events, STORE | 0x11835E76, 0, 2)
        access(events, STORE | 0x11835E78, 0)
        access(events, STORE | 0x11835E74, 0, 2)
        access(events, STORE | (base + size - 8), 0)
        access(events, STORE | (base + 2 * size - 8), 0x3F800000)
        struct.pack_into("<f", image, 2 * size - 8, 1.0)
        image.extend(bytes(64))
        for offset in range(0, 64, 8):
            access(events, STORE | (base + 2 * size + offset), 0, 8)
    else:
        near[4:6] = bytes(2)
        near[8:16] = bytes(8)
        if base == AF:
            access(events, STORE | 0x11835EA0, 0, 2)
            access(events, STORE | 0x11835EA4, 0)
            access(events, STORE | 0x11835EA8, 0)
            for offset in (0, size):
                access(events, STORE | (base + offset), 999, 2)
                struct.pack_into("<H", image, offset, 999)
        else:
            if_init(events, image, mode, notch, shift)
    for address, value, width in reversed(saved):
        access(events, address, value, width)
    return events + guard + image + guard + near


def update(bank, mode, notch, shift):
    """Independent update window: loads/stores then A0, A5, A11 and A10."""
    events = bytearray()
    dest = IF + (1 - bank) * 0xE8
    wide = int(bool(notch >> 12))
    access(events, INDEX, bank, 2)
    access(events, MODE, mode, 2)
    access(events, SHIFT, shift, 2)
    access(events, NOTCH, notch, 2)
    access(events, STORE | dest, shift, 2)
    access(events, dest, shift, 2)
    access(events, STORE | (dest + 2), notch, 2)
    access(events, INDEX + 12, 0x3F800000)
    access(events, dest + 2, notch, 2)
    access(events, STORE | (INDEX + 4), 0)
    access(events, STORE | INDEX, 1 - bank, 2)
    access(events, STORE | (INDEX + 8), 0)
    if not wide:
        access(events, INDEX + 16, 0x40000000)
    access(events, STORE | (dest + 8), mode, 2)
    access(events, dest + 2, notch, 2)
    access(events, STORE | (dest + 32), wide, 2)
    hz = 10.0 * (notch & 0xFFF)
    access(events, STORE | (dest + 4), bits(hz))
    access(events, dest + 8, mode, 2)
    limited = min(hz, 3200.0)
    if mode in (0, 3, 4, 7):
        limited = -limited
    return events + struct.pack(
        "<fffI", limited, shift * 10.0, 1.0 if wide else 2.0, dest
    )


def notch_trials():
    for seed in (0, 0x5A5A5A5A):
        for base in (DNF, AF):
            yield from (reset(seed, base),) * 2
        for mode in (0, 9):
            for shift in (0, -17):
                for notch in (0, 0x8000, 2, 0x1002, 0x7FFF, 0x8001, 0xFFFF):
                    yield from (reset(seed, IF, mode, notch, shift),) * 2
        for bank in (0, 1):
            for mode in range(10):
                for shift in (-17, 0, 23):
                    for notch in (
                        0,
                        1,
                        319,
                        320,
                        321,
                        0xFFF,
                        0x1000,
                        0x1141,
                        0x8001,
                        0xFFFF,
                    ):
                        yield update(bank, mode, notch, shift)


def check_notches(actual):
    pos = 0
    for i, record in enumerate(notch_trials()):
        if actual[pos : pos + len(record)] != record:
            raise ValueError(f"unexpected notch record {i}")
        pos += len(record)
    if pos != len(actual):
        raise ValueError("extra notch records")
