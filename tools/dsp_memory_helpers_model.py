"""DSP 02-05: standalone fills, byte copies and aligned raw-word copies."""

import struct

from tools.dsp_audio_model import STACK, STORE, access

MEMSET, MEMCPY, COPY_FLOAT_BLOCK = 0x11816780, 0x11816C20, 0x11817180
DST, SRC = 0x11820800, 0x11820200
RETURN = 0x11800000
IDLE = 0xFF  # Before each post-return idle advance.


def fill_events(events, dst, value, n):
    def store(width):
        nonlocal dst
        access(events, STORE | dst, value, width)
        dst += width

    gap = -dst % 8
    if gap < n:
        for width in (1, 2, 4):
            if gap & width:
                store(width)
        n -= gap
    pairs, tail = divmod(n, 16)
    for _ in range(pairs * 2):
        store(8)
    # The 8- and 4-byte tail stores appear as individual byte events.
    for _ in range(tail & ~3):
        store(1)
    if tail & 2:
        store(1)
    events.append(IDLE)
    if tail & 2:
        store(1)
    events.append(IDLE)
    if tail & 1:
        store(1)


def copy_events(events, dst, src, data, block):
    n = len(data)
    width = 4 if block else 1

    def transfer(address, start, stop):
        for i in range(start, stop, width):
            events.extend(struct.pack("<IB", address + i, width))
            events.extend(data[i : i + width])

    if not block and n < 24:
        transfer(src, 0, n)
        transfer(STORE | dst, 0, n % 8)
        for offset in (n % 8, n % 8 + 8):
            events.append(IDLE)
            if offset < n:
                transfer(STORE | dst, offset, offset + 8)
        return

    # Finish the byte-copy prefix before the pipelined reads begin.
    prefix, group, lead = (0, 4, 28) if block else (16 + n % 8, 8, 24)
    transfer(src, 0, prefix)
    transfer(STORE | dst, 0, prefix)
    for offset in range(prefix, n, group):
        if offset >= prefix + lead:
            transfer(STORE | dst, offset - lead, offset - lead + group)
        transfer(src, offset, offset + group)
    transfer(STORE | dst, max(prefix, n - lead), n)
    events.extend((IDLE, IDLE))


def memory_trial(entry, seed, dst, b4, n):
    events = bytearray(struct.pack("<4I", entry, dst, b4, n))
    target = bytearray(0x40 | ((i ^ seed) & 63) for i in range(n + 16))
    source = bytearray()
    if entry == MEMSET:
        data = bytes([b4 & 255]) * n
        fill_events(events, dst, (b4 & 255) * 0x0101010101010101, n)
    else:
        source = bytearray(0x80 | ((37 * i + seed) & 127) for i in range(n + 16))
        block = entry == COPY_FLOAT_BLOCK
        if block:
            struct.pack_into("<4I", source, 8, 0x80000000, 0x3F800001, 0x7FC12345, 1)
        size = n - n % 4 if block else n
        data = source[8 : 8 + size]
        copy_events(events, dst, b4, data, block)
    target[8 : 8 + len(data)] = data
    events.extend(struct.pack("<4I", RETURN, RETURN, STACK, dst))
    return events + target + source


def memory_trials():
    for seed in (0, 0x5A5A5A5A):
        for n in range(18):
            yield memory_trial(MEMSET, seed, DST, 0x123456A5, n)
        for gap in range(1, 8):
            for n in (gap - 1, gap, gap + 1, gap + 31):
                yield memory_trial(MEMSET, seed, DST + 8 - gap, 0x123456A5, n)
        yield memory_trial(MEMSET, seed, DST, 0, 32)
        yield memory_trial(MEMSET, seed, DST, 0xFFFFFFFF, 33)
        for n in range(33):
            yield memory_trial(MEMCPY, seed, DST + n % 8, SRC + 3 * n % 8, n)
        for i in range(8):
            yield memory_trial(MEMCPY, seed, DST + i, SRC + 7 - i, 48 + i)
        for n in (40, 128):
            yield memory_trial(MEMCPY, seed, DST, SRC, n)
        for n in (16, 17, 18, 19, 20, 24, 28, 32, 35, 128):
            yield memory_trial(
                COPY_FLOAT_BLOCK, seed, DST + (n & 4), SRC + ((n >> 1) & 4), n
            )


def check_memory_helpers(actual):
    offset = 0
    for i, expected in enumerate(memory_trials()):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"unexpected DSP memory trial {i}")
        offset = end
    if offset != len(actual):
        raise ValueError("extra DSP memory data")
