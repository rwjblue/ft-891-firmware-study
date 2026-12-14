"""DSP 02-05 mode-5 TX sample call, from supplied buffers to the dispatcher link."""

import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_baseband_model import dc_block
from tools.dsp_cascade_model import biquad_access, pack_history, pair
from tools.dsp_meter_model import bits
from tools.dsp_nco_model import COSINE, QUARTER, math_call, phase_stores
from tools.dsp_rx_am_model import RESTORE, SAVE, poison
from tools.dsp_rx_demod_model import boundary
from tools.dsp_tx_input_model import FIRST, OUTPUT, SECOND

ENTRY, LINK, SP = 0x11814980, 0x11815C60, STACK - 24
LOCAL = SP - 56 - 264
LOW, HIGH = LOCAL + 8, LOCAL + 136
DC, PHASE, HISTORY = 0x11833428, 0x11835ED0, 0x11831068
DC_LINK, NCO_LINK = 0x118149D6, 0x118149E4
NUM, DEN = 0x11832AF0, 0x11832B30
SECTION_LINKS = (0x11814A58, 0x11814A74, 0x11814A94, 0x11814AB8, 0x11814AE0)


def mix(events, samples, dc, phase):
    mixed = []
    for i, x in enumerate(samples):
        access(events, FIRST + 4 * i, bits(x))
        events.extend(boundary(0x11811A70, DC_LINK, LOCAL, bits(x), DC))
        pair(events, DC, struct.pack("<2f", *dc))
        _, dc = dc_block((x,), dc)
        pair(events, STORE | DC, struct.pack("<2f", *dc))
        access(events, DC + 4, bits(dc[1]))
        events.extend(boundary(DC_LINK, DC_LINK, LOCAL, bits(dc[1])))

        events.extend(boundary(COSINE.step, NCO_LINK, LOCAL, PHASE, bits(QUARTER)))
        access(events, STORE | LOCAL, NCO_LINK)
        access(events, PHASE, bits(phase))
        writes = phase_stores(phase, QUARTER)
        for value in writes:
            access(events, STORE | PHASE, bits(value))
        phase = writes[-1]
        carrier = math_call(events, COSINE, phase, COSINE.link, LOCAL - 8)
        access(events, LOCAL, NCO_LINK)
        events.extend(boundary(NCO_LINK, NCO_LINK, LOCAL, bits(carrier)))

        envelope = f32(1 + f32(f32(6.23) * dc[1]))
        sample = f32(f32(carrier * envelope) * f32(0.02))
        access(events, STORE | (LOW + 4 * i), bits(sample))
        mixed.append(sample)
    return mixed, dc, phase


def cascade(events, samples, history, b, a):
    src = LOW
    for i, link in enumerate(SECTION_LINKS):
        dst = HIGH if i % 2 == 0 else LOW
        if i == 4:
            access(events, LOCAL + 264, OUTPUT)
            dst = OUTPUT
        bp, ap, hp = NUM + 12 * i, DEN + 8 * i, HISTORY + 8 * i
        events.extend(boundary(0x11811AA8, link, LOCAL, src, bp, ap, hp, dst, 32))
        samples, history[i] = biquad_access(
            events,
            src,
            bp,
            ap,
            hp,
            dst,
            samples,
            b[3 * i : 3 * i + 3],
            a[2 * i : 2 * i + 2],
            history[i],
        )
        events.extend(struct.pack("<IBI", link, 0, LOCAL))
        access(events, STORE | (hp + 4), bits(history[i][1]))
        src = dst
    return samples


def frame(events, saved, *, push):
    for i in range(48, -1, -8) if push else range(0, 52, 8):
        word = saved[i : i + 8]
        address = SP - 48 + i
        access(
            events,
            address | (STORE if push else 0),
            int.from_bytes(word, "little"),
            len(word),
        )


def tx_am_blocks(tables):
    if len(tables.get(NUM, b"")) != 60 or len(tables.get(DEN, b"")) != 40:
        raise ValueError("missing or malformed TX AM coefficients")
    b, a = struct.unpack("<15f", tables[NUM]), struct.unpack("<10f", tables[DEN])
    for block in range(4):
        seed = 0 if block < 2 else 0x5A5A5A5A
        if block < 2:
            dc, phase, history = (0.0, 0.0), 0.0, [(0.0, 0.0)] * 5
        elif block == 2:
            dc, phase = (0.125, -0.375), 0.625
            history = [((2 * i + 1) / 1024, -(2 * i + 2) / 1024) for i in range(5)]
        # The final silent block continues the seeded block's three kinds of state.
        samples = (
            (0.0,) * 32
            if block in (0, 3)
            else tuple(f32(((17 * i + 3) % 67 - 33) / 83) for i in range(32))
        )
        # ABI frame order: B2:B3, alternating A/B pairs from A10, then B14.
        regs = [seed ^ 0x1008 if seed else 0, LINK]
        for low in (0x28, 0x1028, 0x30, 0x1030, 0x38):
            regs.extend((seed ^ low, seed ^ (low + 4)) if seed else (0, 0))
        regs.append(0x11835D28)
        saved = struct.pack("<13I", *regs)
        events = bytearray(boundary(ENTRY, LINK, SP, FIRST, OUTPUT))
        events.extend(boundary(SAVE, ENTRY + 4, SP, LINK))
        frame(events, saved, push=True)
        access(events, STORE | (LOCAL + 264), OUTPUT)
        mixed, dc, phase = mix(events, samples, dc, phase)
        output = cascade(events, mixed, history, b, a)
        events.extend(boundary(RESTORE, 0x11814AE8, SP - 56))
        frame(events, saved, push=False)
        events.extend(boundary(LINK, *regs))

        def guard(at, data, size=8):
            events.extend(poison(seed, at - size, size))
            events.extend(data)
            events.extend(poison(seed, at + len(data), size))

        guard(
            FIRST,
            struct.pack("<32f", *samples)
            + poison(seed, SECOND, 128)
            + struct.pack("<32f", *output),
        )
        guard(DC, struct.pack("<2f", *dc))
        guard(PHASE, struct.pack("<f", phase), 4)
        guard(HISTORY, pack_history(history))
        events.extend(poison(seed, LOCAL - 8, 8) + poison(seed, SP + 4, 8))
        yield bytes(events)


def check_tx_am(actual, tables):
    # Predict from the independently decoded .cinit records, never the report.
    if actual[:60] != tables.get(NUM) or actual[60:100] != tables.get(DEN):
        raise ValueError("TX AM coefficients do not match decoded tables")
    offset = 100
    for block, expected in enumerate(tx_am_blocks(tables)):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"TX AM block {block} mismatch")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing TX AM data")
