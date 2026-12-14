"""DSP 02-05: supplied 48-word FM AF blocks through return or detector entry."""

import struct
from typing import NamedTuple

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_cascade_model import biquad_access
from tools.dsp_meter_model import bits
from tools.dsp_rx_am_model import RESTORE, SAVE, poison
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_frame_model import WORK

TAP, TAP_LINK, DETECT, RETURN = 0x1180FFA0, 0x11810524, 0x1180FCA4, 0x11800000
AF_SP, TAP_SP = STACK - 448, STACK - 896
TONE, PHASE, CURSOR, CACHE, GATE = (
    0x11832094,
    0x1182E562,
    0x1182E564,
    0x1182E566,
    0x1182E568,
)
RING, COPY = 0x1182E578, 0x118288A0
TAP_HIST, AF_HIST = 0x1182E540, 0x11832690
TAP_B, TAP_A, SHARED = 0x1182E4F0, 0x1182E520, 0x11832780


class Input(NamedTuple):
    tone: int
    cache: int
    gate: int
    phase: int
    cursor: int


# Mode and slot 0x52 do not appear in either schedule's data accesses.
WRAP = Input(3, 2, 0, 4, 1014)
CASES = (
    Input(0, 50, 1, 0, 41),
    Input(3, 50, 1, 0, 41),
    Input(0, 2, 1, 4, 1014),
    WRAP,
    WRAP._replace(gate=1),
    WRAP,  # mode 5, not 6
    WRAP,  # slot 0xab57, not 0x32
    Input(3, 2, 1, 1, 1014),
    Input(3, 1, 0, 0, 1015),
    Input(3, 2, 1, 2, 503),
    Input(3, 2, 1, 3, 0),
)


def coefficients(tables):
    words = {}
    for address, n in (
        (TAP_B, 12),
        (TAP_A, 8),
        (0x11832720, 3),
        (0x11832730, 2),
        (0x11832740, 3),
        (0x11832750, 2),
        (0x11832760, 3),
        (0x11832770, 2),
        (SHARED, 9),
        (0x118327A8, 6),
    ):
        if len(tables.get(address, b"")) != n * 4:
            raise ValueError(f"missing or malformed FM AF coefficients at {address:#x}")
        for i, value in enumerate(struct.unpack(f"<{n}f", tables[address])):
            words[address + 4 * i] = value
    return words


def frame(events, seed, *, tap, push):
    sp = AF_SP if tap else STACK
    link = TAP_LINK if tap else RETURN
    regs = [
        seed ^ r if seed else 0
        for r in (
            0x1008,
            0x100C,
            0x28,
            0x2C,
            0x1028,
            0x102C,
            0x30,
            0x34,
            0x1030,
            0x1034,
            0x38,
            0x3C,
            0x1038,
        )
    ]
    regs[1], regs[-1] = link, 0x11835D28
    if tap:
        regs[6], regs[9] = WORK, RETURN
    if push:
        events.extend(boundary(SAVE, 0x1180FFA4 if tap else 0x11810514, sp, link))
    else:
        events.extend(boundary(RESTORE, 0x118101A0 if tap else 0x11810658, sp - 56))
    for i in range(12, -1, -2) if push else range(0, 13, 2):
        address = sp - 48 + 4 * i
        if i == 12:
            access(events, address | (STORE if push else 0), regs[i])
        else:
            access(
                events, address | (STORE if push else 0), regs[i] | regs[i + 1] << 32, 8
            )
    if not push:
        events.extend(boundary(link, *regs))


def cascade(events, samples, history, words, tone=None):
    if len(samples) != 48:
        raise ValueError("expected 48 FM AF samples")
    tap = tone is None
    sp, base = (TAP_SP, TAP_HIST) if tap else (AF_SP, AF_HIST)
    low, high = sp + 8, sp + 200
    if tap:
        links = (0x11810024, 0x11810040, 0x11810064, 0x1181008C)
        stages = [
            (link, TAP_B + 12 * i, TAP_A + 8 * i, i) for i, link in enumerate(links)
        ]
    else:
        stages = [
            (0x11810550, 0x11832720, 0x11832730, 0),
            (0x1181057C, 0x11832740, 0x11832750, 1),
        ]
        if tone:
            # Both pointers start in the same nine-word record, not at +0x28.
            for i, link in enumerate((0x11810610, 0x11810630, 0x11810650)):
                stages.append((link, SHARED + 12 * i, SHARED + 8 * i, 5 + i))
        else:
            stages.extend(
                [
                    (0x118105C4, 0x11832760, 0x11832770, 2),
                    (0x11810650, 0x11832760, 0x11832770, 3),
                ]
            )
    src = WORK
    for i, (link, bp, ap, index) in enumerate(stages):
        if not tap and i == 2:
            access(events, TONE, tone, 2)
        dst = low if i % 2 == 0 else high
        if not tap and i == len(stages) - 1:
            dst = WORK
        hp = base + 8 * index
        b = tuple(words[bp + j] for j in (0, 4, 8))
        a = words[ap], words[ap + 4]
        events.extend(boundary(0x11811AA8, link, sp, src, bp, ap, hp, dst, 48))
        samples, updated = biquad_access(
            events,
            src,
            bp,
            ap,
            hp,
            dst,
            samples,
            b,
            a,
            history[2 * index : 2 * index + 2],
        )
        events.extend(struct.pack("<IBI", link, 0, sp))
        access(events, STORE | (hp + 4), bits(updated[1]))
        history[2 * index : 2 * index + 2] = updated
        src = dst
    return samples


def collect(events, samples, ring, phase, cursor, gate):
    access(events, CURSOR, cursor, 2)
    access(events, PHASE, phase, 2)
    wrapped = False
    for i in range((-phase) % 5, 48, 5):
        sample = samples[i]
        access(events, TAP_SP + 200 + 4 * i, bits(sample))
        ring[cursor] = sample
        dest = RING + 4 * cursor
        cursor = (cursor + 1) % 1024
        wrapped |= cursor == 0
        access(events, STORE | CURSOR, cursor, 2)
        access(events, STORE | dest, bits(sample))
    phase = (phase + 48) % 5
    access(events, STORE | PHASE, phase, 2)
    if wrapped:
        # Oldest first, after all 48 inputs. Two reads precede the first store.
        for i in range(1025):
            if i < 1024:
                j = (cursor + i) % 1024
                access(events, RING + 4 * j, bits(ring[j]))
            if i:
                access(
                    events,
                    STORE | (COPY + 8 * (i - 1)),
                    bits(ring[(cursor + i - 1) % 1024]),
                    8,
                )
        access(events, GATE, gate, 2)
        if gate:
            events.extend(
                boundary(
                    DETECT,
                    0x11810194,
                    TAP_SP,
                    COPY + 8192,
                    bits(ring[cursor - 1]),
                    0,
                    RING,
                    CURSOR,
                    0,
                )
            )
    return phase, cursor, wrapped


def fm_af_window(block, tables):
    tone, cache, gate, phase, cursor = CASES[block]
    impulse = block < 2
    seed = 0 if impulse else 0x5A5A5A5A
    samples = (
        (1.0,) + (0.0,) * 47
        if impulse
        else tuple(f32(((i * 37 + 3) % 89 - 44) / 47) for i in range(48))
    )
    state = [0.0 if impulse else (-1) ** i * (i + 1) / 2048 for i in range(24)]
    tap_history, af_history = state[:8], state[8:]
    ring = [(i - 511) / 512 for i in range(1024)]
    words = coefficients(tables)
    events = bytearray()
    frame(events, seed, tap=False, push=True)
    events.extend(boundary(TAP, TAP_LINK, AF_SP, WORK))
    frame(events, seed, tap=True, push=True)
    access(events, TONE, tone, 2)
    access(events, CACHE, cache, 2)
    if tone - 1 != cache:
        cache, gate = (tone - 1, 1) if tone else (50, 0)
        access(events, STORE | CACHE, cache, 2)
        access(events, STORE | GATE, gate, 2)
    filtered = cascade(events, samples, tap_history, words)
    phase, cursor, wrapped = collect(events, filtered, ring, phase, cursor, gate)
    if not (wrapped and gate):
        frame(events, seed, tap=True, push=False)
        samples = cascade(events, samples, af_history, words, tone)
        frame(events, seed, tap=False, push=False)

    def guard(address, data):
        return (
            poison(seed, address - 8, 8) + data + poison(seed, address + len(data), 8)
        )

    events.extend(guard(WORK, struct.pack("<48f", *samples)))
    events.extend(guard(AF_HIST, struct.pack("<16f", *af_history)))
    events.extend(struct.pack("<8f", *tap_history))
    events.extend(poison(seed, PHASE - 2, 2))
    events.extend(struct.pack("<4H", phase, cursor, cache, gate))
    events.extend(poison(seed, GATE + 2, RING - GATE - 2))
    events.extend(struct.pack("<1024f", *ring))
    events.extend(poison(seed, RING + 4096, 8))
    copy = poison(seed, COPY, 8192)
    if wrapped:
        copy = b"".join(struct.pack("<fI", x, 0) for x in ring[cursor:] + ring[:cursor])
    events.extend(guard(COPY, copy))
    for start in (0x11832050, TAP_SP, STACK + 4):
        events.extend(poison(seed, start, 8))
    return bytes(events)


def check_rx_fm_af(actual, tables):
    offset = 0
    for block in range(len(CASES)):
        expected = fm_af_window(block, tables)
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"FM AF block {block} mismatch")
        offset = end
    if offset != len(actual):
        raise ValueError("extra FM AF data")
