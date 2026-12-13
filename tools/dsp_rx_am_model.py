"""DSP 02-05 mode-5 sample boundary: isolated AM blocks with linked math."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_baseband_model import dc_block
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import AM, AM_INDEX, boundary
from tools.dsp_rx_frame_model import WORK

SOURCE = 0x11826AA0
SP, LINK = STACK - 72, 0x118135F8
SAVE, RESTORE = 0x11817380, 0x11817360
ROOT_LINK, DC_LINK = 0x118156CC, 0x118156D4


def fast_root(x):
    """Only zero and the positive normal range exercised by the AM controls."""
    if x == 0:
        return 0.0
    if not 1 / 64 <= x <= 2:
        raise ValueError("outside AM root controls")
    # Retain eight fraction bits of the binary32 reciprocal-root estimate.
    word = bits(1 / math.sqrt(x)) & ~0x7FFF
    estimate = struct.unpack("<f", struct.pack("<I", word))[0]
    for _ in range(2):
        product = f32(x * estimate)
        correction = f32(1.5 - f32(product * (0.5 * estimate)))
        estimate = f32(estimate * correction)
    return f32(x * estimate)


def power(ring):
    quadrature = f32((ring[1] - ring[3]) * 0.5)
    return f32(f32(ring[2] ** 2) + f32(quadrature**2))


def samples(block):
    if block == 0:
        return (0.0,) * 384
    if block == 1:
        return (0.0, 0.0, 1.0) + (0.0,) * 381
    if block == 4:
        return tuple(f32(((17 * i + 31) % 257 - 128) / 133) for i in range(384))
    return tuple(f32(((71 * i + 11) % 509 - 254) / 263) for i in range(384))


def poison(seed, address, size):
    return bytes(0x80 | ((seed ^ (address + i)) & 0x7F) for i in range(size))


def frame_access(events, saved, *, push):
    # Ascending frame: B2:B3, alternating A and B pairs, then B14 alone.
    for i in range(12, -1, -2) if push else range(0, 13, 2):
        if push and i == 2:
            # The last two doublewords are still pending at the A3 continuation.
            events.extend(boundary(0x11815630, 0x11815630, SP - 56))
        address = SP - 48 + 4 * i
        pair = saved[4 * i : 4 * i + 8]
        access(
            events,
            address | (STORE if push else 0),
            int.from_bytes(pair, "little"),
            len(pair),
        )


def isolated_restore(seed):
    registers = [seed ^ (0x32320000 + i) for i in range(13)]
    registers[1] = LINK
    saved = struct.pack("<13I", *registers)
    events = bytearray(boundary(RESTORE, *(seed ^ (0x71710000 + i) for i in range(13))))
    frame_access(events, saved, push=False)
    events.extend(boundary(LINK, *registers))
    return bytes(events) + poison(seed, SP - 56, 8) + saved + poison(seed, SP + 4, 8)


def envelope_step(events, ring, dc):
    # These paired transfers appear as eight byte accesses in the executor.
    for offset, byte in enumerate(struct.pack("<ff", *ring[1:3])):
        access(events, AM + 4 + offset, byte, 1)
    access(events, AM + 12, bits(ring[3]))
    x = power(ring)
    root = fast_root(x)
    sp = SP - 56
    events.extend(boundary(0x11816D60, ROOT_LINK, sp, bits(x)))
    events.extend(boundary(ROOT_LINK, ROOT_LINK, sp, bits(root)))
    events.extend(boundary(0x11811A70, DC_LINK, sp, bits(root), AM + 16))
    _, updated = dc_block((root,), dc)
    for tag, pair in ((0, dc), (STORE, updated)):
        for i, byte in enumerate(struct.pack("<ff", *pair)):
            access(events, tag | (AM + 16 + i), byte, 1)
    access(events, AM + 20, bits(updated[1]))
    events.extend(boundary(DC_LINK, DC_LINK, sp, bits(updated[1])))
    return updated


def am_windows(seed):
    registers = [seed ^ (0x61610000 + i) for i in range(13)]
    registers[1], registers[-1] = LINK, 0x11835D28
    saved = struct.pack("<13I", *registers)

    def guard(address, data):
        return (
            poison(seed, address - 8, 8) + data + poison(seed, address + len(data), 8)
        )

    def snapshot():
        return (
            guard(AM, struct.pack("<6f", *ring, *dc))
            + poison(seed, AM_INDEX - 2, 2)
            + struct.pack("<H", index)
            + poison(seed, AM_INDEX + 2, 4)
            + guard(SOURCE, struct.pack("<384f", *source) + output)
            + guard(SP - 48, stack)
        )

    for block in range(5):
        if block != 4:
            ring, dc, index = [0.0] * 4, (0.0, 0.0), 0
            if block == 3:
                ring, dc, index = [-0.125, 0.5, -0.75, 0.25], (0.375, -0.0625), 3
            output, stack = poison(seed, WORK, 1536), poison(seed, SP - 48, 52)
        source = samples(block)
        events = bytearray(snapshot())
        events.extend(boundary(0x1181562C, LINK, SP, SOURCE, WORK))
        events.extend(boundary(SAVE, 0x11815630, SP, LINK))
        frame_access(events, saved, push=True)
        stack = saved
        output = bytearray()
        for i, sample in enumerate(source):
            access(events, AM_INDEX, index, 2)
            access(events, SOURCE + 4 * i, bits(sample))
            ring[index] = sample
            access(events, STORE | (AM + 4 * index), bits(sample))
            index = (index + 1) % 4
            access(events, STORE | AM_INDEX, index, 2)
            if not index:
                dc = envelope_step(events, ring, dc)
                for value in (f32(dc[1] * f32(148.4)), 0, 0, 0):
                    access(events, STORE | (WORK + len(output)), bits(value))
                    output.extend(struct.pack("<f", value))
        access(events, AM_INDEX, index, 2)
        events.extend(boundary(RESTORE, 0x1181574C, SP - 56, DC_LINK))
        frame_access(events, saved, push=False)
        events.extend(boundary(LINK, *registers))
        yield bytes(events) + snapshot()


def check_rx_am(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        expected = isolated_restore(seed)
        if actual[offset : offset + len(expected)] != expected:
            raise ValueError(f"isolated AM restore mismatch: seed={seed:#x}")
        offset += len(expected)
        windows = tuple(am_windows(seed))
        for slot in (0x32, 0xAB57):
            for block, expected in enumerate(windows):
                end = offset + len(expected)
                if actual[offset:end] != expected:
                    raise ValueError(
                        f"AM mismatch: seed={seed:#x} slot={slot:#x} block={block}"
                    )
                offset = end
    if len(actual) != offset:
        raise ValueError("unexpected AM data after final block")
