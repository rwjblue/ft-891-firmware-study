"""DSP 02-05 RX SSB path, from a ready frame through the sample return."""

import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_cascade_model import biquad
from tools.dsp_meter_model import bits
from tools.dsp_rx_am_model import poison
from tools.dsp_rx_demod_model import PHASE, SSB, boundary, setup_events
from tools.dsp_rx_frame_model import DEMOD_LINK, WORK, demod_exit, frame_task

SOURCE, LINK, SP = 0x11826AA0, 0x118136B0, STACK - 72
SAVE_LINK, POP_LINK = 0x11815788, 0x118158C0
SECTION_LINKS = (0x11815850, 0x1181586C, 0x1181588C, 0x118158B4)
FIRST, SECOND = 0x118331A8, 0x118331B8
NUM, DEN = 0x11833268, 0x11833298
# Three 384-word arrays below the register save area.
LOCAL = SP - 56 - 3 * 1536 - 8
LOW, HIGH, PRODUCT = LOCAL + 8, LOCAL + 1544, LOCAL + 3080


def coefficients(tables, address, size):
    if len(tables.get(address, b"")) != size * 4:
        raise ValueError(f"missing or malformed RX SSB table at {address:#x}")
    return struct.unpack(f"<{size}f", tables[address])


def cycle(events, pc, sp):
    # At a delay boundary or a biquad continuation only the stack is sampled.
    events.extend(struct.pack("<IBI", pc, 0, sp))


def pair(events, address, data):
    # The executor exposes these unaligned-capable transfers as individual bytes.
    for offset, byte in enumerate(data):
        access(events, address + offset, byte, 1)


def scale(events, samples, mode):
    gain = f32(2.05 if mode in (2, 7) else 1.93)
    scaled = tuple(f32(x * gain) for x in samples)
    # The caller reads six pairs before its first in-place write. The final
    # pair commits during the five-cycle call delay, not before the branch.
    for i in range(192 + 5):
        if i < 192:
            pair(
                events, SOURCE + 8 * i, struct.pack("<2f", *samples[2 * i : 2 * i + 2])
            )
        if i >= 5:
            j = i - 5
            if j == 191:
                events.extend(boundary(LINK, LINK, SP))
            pair(
                events,
                STORE | (SOURCE + 8 * j),
                struct.pack("<2f", *scaled[2 * j : 2 * j + 2]),
            )
    events.extend(boundary(0x11815784, LINK, SP, SOURCE, WORK, bits(gain)))
    return scaled


def quadrature(events, samples, phase, tables):
    """The first product stays at B4. The second, not the first, feeds section 0."""
    if phase not in range(4) or len(samples) != 384:
        raise ValueError("expected phase 0..3 and one 384-word SSB input")
    first = coefficients(tables, FIRST, 4)
    second = coefficients(tables, SECOND, 4)
    indices = tuple((phase + i + 1) % 4 for i in range(384))
    direct = tuple(f32(x * first[p]) for x, p in zip(samples, indices))
    product = tuple(f32(x * second[p]) for x, p in zip(samples, indices))

    def read(i):
        access(events, SOURCE + 4 * i, bits(samples[i]))

    def start(i):
        read(i)
        p = indices[i]
        access(events, FIRST + 4 * p, bits(first[p]))

    def finish(i):
        access(events, STORE | (PRODUCT + 4 * i), bits(product[i]))

    access(events, PHASE, phase, 2)
    start(0)
    for i, p in enumerate(indices):
        if i:
            read(i - 1)
        access(events, STORE | (WORK + 4 * i), bits(direct[i]))
        if i < 383:
            start(i + 1)
        access(events, SECOND + 4 * p, bits(second[p]))
        if i:
            finish(i - 1)
    read(383)
    finish(383)
    cycle(events, SECTION_LINKS[0], LOCAL)
    access(events, STORE | PHASE, indices[-1], 2)
    return direct, product


def section(events, index, samples, state, tables):
    src, dst = ((PRODUCT, LOW), (LOW, HIGH), (HIGH, LOW), (LOW, WORK + 1536))[index]
    bp, ap, history = NUM + 12 * index, DEN + 8 * index, SSB + 8 * index
    b = coefficients(tables, NUM, 12)[3 * index : 3 * index + 3]
    a = coefficients(tables, DEN, 8)[2 * index : 2 * index + 2]
    out, updated = biquad(samples, b, a, state)
    link = SECTION_LINKS[index]
    if index:
        cycle(events, link, LOCAL)
    events.extend(boundary(0x11811AA8, link, LOCAL, src, bp, ap, history, dst, 384))
    # The first two results are reloaded. Thereafter the input reads lead
    # the stores by two samples until the last two outputs drain.
    pair(events, src, struct.pack("<2f", *samples[:2]))
    pair(events, bp, struct.pack("<2f", *b[:2]))
    access(events, bp, bits(b[0]))
    access(events, src, bits(samples[0]))
    pair(events, history, struct.pack("<2f", *state))
    access(events, ap, bits(a[0]))
    pair(events, src, struct.pack("<2f", *samples[:2]))
    pair(events, ap, struct.pack("<2f", *a))
    for i in range(2):
        access(events, STORE | (dst + 4 * i), bits(out[i]))
    pair(events, dst, struct.pack("<2f", *out[:2]))
    pair(events, bp + 4, struct.pack("<2f", *b[1:]))
    for i in range(2, 386):
        if i < 384:
            access(events, src + 4 * i, bits(samples[i]))
        if i >= 4:
            access(events, STORE | (dst + 4 * (i - 2)), bits(out[i - 2]))
    access(events, STORE | history, bits(updated[0]))
    access(events, bp + 8, bits(b[2]))
    access(events, ap + 4, bits(a[1]))
    cycle(events, link, LOCAL)
    if index == 3:
        cycle(events, POP_LINK, SP - 56)
    access(events, STORE | (history + 4), bits(updated[1]))
    return out, updated


def ssb_window(seed, block, tables):
    # Check all four record extents before using even the initial snapshot.
    for address, count in ((FIRST, 4), (SECOND, 4), (NUM, 12), (DEN, 8)):
        coefficients(tables, address, count)
    mode = {8: 1, 9: 2, 10: 7}.get(block, 0)
    phase = block % 4 if block < 8 else 0
    refresh = block not in range(4, 8)
    words = [(-1) ** i * (i + 1) / 1024 for i in range(16)]
    if block == 11:
        words[-1] = 0.375
    if block == 12:
        samples = (0.0,) * 352 + (1.0, -1.0) + (0.0,) * 30
    else:
        samples = tuple(f32(((71 * i + 11) % 509 - 254) / 263) for i in range(384))

    def snapshot():
        def guarded(base, data):
            return poison(seed, base - 8, 8) + data + poison(seed, base + len(data), 8)

        return (
            guarded(SOURCE, struct.pack("<384f", *samples) + work)
            + guarded(SSB, struct.pack("<16f", *words) + tables[FIRST] + tables[SECOND])
            + guarded(NUM, tables[NUM] + tables[DEN])
            + poison(seed, PHASE - 4, 4)
            + struct.pack("<H", phase)
            + poison(seed, PHASE + 2, 6)
            + stack
        )

    work = poison(seed, WORK, 3072)
    stack = poison(seed, LOCAL, SP + 8 - LOCAL)
    events = bytearray(snapshot())
    events.extend(
        frame_task(
            seed,
            bank=1,
            mode=mode,
            last=mode ^ int(refresh),
            dirty=0x8000 if refresh else 0,
        )
    )
    if refresh:
        _, link, _ = demod_exit(mode, True, SOURCE)
        events.extend(setup_events(mode, 0, link, SP))
        words[:15] = [0.0] * 15
    samples = scale(events, samples, mode)

    def reg(offset):
        return seed ^ offset if seed else 0

    registers = (
        reg(0x1008),
        LINK,
        SOURCE,
        DEMOD_LINK,
        WORK,
        reg(0x102C),
        0x11825C86,
        0x11800000,
        reg(0x1030),
        reg(0x1034),
        reg(0x38),
        reg(0x3C),
        0x11835D28,
    )
    saved = struct.pack("<13I", *registers)
    cycle(events, SAVE_LINK, SP)
    events.extend(boundary(0x11817380, SAVE_LINK, SP, LINK))
    for i in range(48, -1, -8):
        if i == 8:
            events.extend(boundary(SAVE_LINK, SAVE_LINK, SP - 56))
        data = saved[i : i + 8]
        access(events, STORE | (SP - 48 + i), int.from_bytes(data, "little"), len(data))
    direct, product = quadrature(events, samples, phase, tables)
    stages = [product]
    for i in range(4):
        result, updated = section(
            events, i, stages[-1], words[2 * i : 2 * i + 2], tables
        )
        words[2 * i : 2 * i + 2] = updated
        stages.append(result)
    events.extend(boundary(0x11817360, POP_LINK, SP - 56))
    for i in range(0, 52, 8):
        data = saved[i : i + 8]
        access(events, SP - 48 + i, int.from_bytes(data, "little"), len(data))
    events.extend(boundary(LINK, *registers))
    work = struct.pack("<768f", *direct, *stages[4])
    stack = (
        poison(seed, LOCAL, 8)
        + struct.pack("<1152f", *stages[3], *stages[2], *product)
        + poison(seed, SP - 56, 8)
        + saved
        + poison(seed, SP + 4, 4)
    )
    return bytes(events) + snapshot()


def check_rx_ssb(actual, tables):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        windows = [ssb_window(seed, block, tables) for block in range(13)]
        for slot in (0x32, 0xAB57):
            for block, expected in enumerate(windows):
                end = offset + len(expected)
                if actual[offset:end] != expected:
                    raise ValueError(f"RX SSB mismatch: {seed=:#x} {slot=:#x} {block=}")
                offset = end
    if offset != len(actual):
        raise ValueError("extra RX SSB data")
