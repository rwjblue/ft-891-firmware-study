"""DSP 02-05: four supplied words through TX pre-emphasis and the CTCSS mixer."""

import math
import struct

from tools.dsp_audio_model import STORE, access, f32
from tools.dsp_cascade_model import biquad_access, pack_history
from tools.dsp_meter_model import bits
from tools.dsp_nco_model import COSINE, QUARTER, math_call, phase_stores
from tools.dsp_rx_am_model import RESTORE, SAVE, poison
from tools.dsp_rx_demod_model import boundary
from tools.dsp_voice_model import TX_FLOATS, TX_SP

ENTRY, LINK = 0x11812058, 0x1180BA60
SUBTONE, SUBTONE_LINK, STEP_LINK = 0x11816014, 0x11812094, 0x118160CC
LOCAL, INNER = TX_SP - 8, TX_SP - 64
COMMAND, STATE, VALUES = 0x118320BA, 0x11833410, 0x1181E894
PHASE, STEP = STATE + 4, STATE + 8
NUM, HISTORY = 0x118331C8, 0x11833208
SECTION_LINKS = (0x1181208E, 0x118120C0)
SCALE = f32(f32(math.tau) / 12000)


def tx_fm_tables(decoded, tables):
    """Use the verified L2 image and decoded .cinit records, never the report."""
    data = bytearray()
    for address, size in ((NUM, 12), (NUM + 16, 8), (NUM + 32, 12), (NUM + 48, 8)):
        if len(tables.get(address, b"")) != size:
            raise ValueError("missing or malformed TX FM pre-emphasis coefficients")
        data.extend(tables[address])
    start = VALUES - 0x11800000
    data.extend(decoded[start : start + 200])
    if len(data) != 240:
        raise ValueError("short TX FM subtone table")
    return bytes(data)


def frame(events, saved, *, push):
    events.extend(
        boundary(SAVE, SUBTONE + 4, LOCAL, SUBTONE_LINK)
        if push
        else boundary(RESTORE, 0x11816100, INNER)
    )
    for i in range(12, -1, -2) if push else range(0, 13, 2):
        slot = struct.pack("<I" if i == 12 else "<2I", *saved[i : i + 2])
        at = LOCAL - 48 + 4 * i
        access(
            events,
            at | (STORE if push else 0),
            int.from_bytes(slot, "little"),
            len(slot),
        )
    if not push:
        events.extend(boundary(SUBTONE_LINK, *saved))


def section(events, address, index, samples, coeff, state):
    bp, hp = NUM + 32 * index, HISTORY + 8 * index
    link = SECTION_LINKS[index]
    events.extend(
        boundary(0x11811AA8, link, LOCAL, address, bp, bp + 16, hp, address, 4)
    )
    out, updated = biquad_access(
        events, address, bp, bp + 16, hp, address, samples, coeff[:3], coeff[3:], state
    )
    events.extend(struct.pack("<IBI", link, 0, LOCAL))
    access(events, STORE | (hp + 4), bits(updated[1]))
    return out, updated


def mix(events, samples, address, phase, step):
    mixed = []
    for i, sample in enumerate(samples):
        access(events, STEP, bits(step))
        events.extend(boundary(COSINE.step, STEP_LINK, INNER, PHASE, bits(step)))
        access(events, STORE | INNER, STEP_LINK)
        access(events, PHASE, bits(phase))
        for phase in phase_stores(phase, step):
            access(events, STORE | PHASE, bits(phase))
        cosine = math_call(events, COSINE, phase, COSINE.link, INNER - 8)
        access(events, INNER, STEP_LINK)
        events.extend(boundary(STEP_LINK, STEP_LINK, INNER, bits(cosine)))
        at = address + 4 * i
        access(events, at, bits(sample))
        total = f32(sample + f32(f32(0.005) * cosine))
        access(events, STORE | at, bits(total))
        mixed.append(f32(f32(0.9) * total))
        access(events, STORE | at, bits(mixed[-1]))
    return mixed, phase


def tx_fm_sequence(prefix, seed, gate, cached, blocks, address=TX_FLOATS):
    first, second = (struct.unpack_from("<5f", prefix, i) for i in (0, 20))
    values = struct.unpack_from("<50f", prefix, 40)
    history = [(1 / 64, -2 / 64), (3 / 64, -4 / 64)] if seed else [(0.0, 0.0)] * 2
    phase = step = QUARTER if seed else 0.0
    # A10:A11 save the caller's block and link. Each section leaves b1 in B2.
    saved = [bits(second[1]), LINK]
    for low in (0x28, 0x1028, 0x30, 0x1030, 0x38):
        saved.extend((seed ^ low, seed ^ (low + 4)) if seed else (0, 0))
    saved.append(0x11835D28)
    inner = [bits(first[1]), SUBTONE_LINK, address, LINK, *saved[4:]]

    for command, silent in blocks:
        events = bytearray(boundary(ENTRY, LINK, TX_SP, address))
        access(events, STORE | TX_SP, saved[3])
        access(events, STORE | (TX_SP - 4), saved[2])
        samples = (0.0,) * 4 if silent else (0.5, -0.25, 0.125, -0.0625)
        samples, history[0] = section(events, address, 0, samples, first, history[0])

        events.extend(boundary(SUBTONE, SUBTONE_LINK, LOCAL, address))
        frame(events, inner, push=True)
        access(events, COMMAND, command, 2)
        access(events, STATE + 2, cached, 2)
        if command == cached:
            access(events, STATE, gate, 2)
        else:
            access(events, COMMAND, command, 2)
            cached = command
            access(events, STORE | (STATE + 2), cached, 2)
            gate = int(command != 0)
            if gate:
                value = values[command - 1]
                access(events, VALUES + 4 * (command - 1), bits(value))
                phase, step = 0.0, f32(value * SCALE)
                access(events, STORE | PHASE, 0)
                access(events, STORE | STEP, bits(step))
            access(events, STORE | STATE, gate, 2)
        if gate:
            samples, phase = mix(events, samples, address, phase, step)
        frame(events, inner, push=False)

        samples, history[1] = section(events, address, 1, samples, second, history[1])
        access(events, TX_SP - 4, saved[2])
        access(events, TX_SP, saved[3])
        events.extend(boundary(LINK, *saved))

        def guard(at, data, before=8, after=8):
            events.extend(poison(seed, at - before, before))
            events.extend(data)
            events.extend(poison(seed, at + len(data), after))

        offset = address - TX_FLOATS
        guard(address, struct.pack("<4f", *samples), 8 + offset, 24 - offset)
        guard(COMMAND, struct.pack("<H", command), 2, 4)
        guard(STATE, struct.pack("<HHff", gate, cached, phase, step))
        guard(HISTORY, pack_history(history))
        events.extend(poison(seed, INNER - 8, 8) + poison(seed, TX_SP + 4, 8))
        yield bytes(events)


def tx_fm_blocks(prefix):
    cold = [(command, True) for command in (0, 3, 3, 0, 0)]
    yield from tx_fm_sequence(prefix, 0, 0, 0, cold)
    seed = 0x5A5A5A5A
    held = [(3, False), (3, False), (0, True), (0, False)]
    held.extend((command, False) for command in range(1, 51))
    yield from tx_fm_sequence(prefix, seed, 1, 3, held)
    yield from tx_fm_sequence(prefix, seed, 0, 3, [(3, False)])
    yield from tx_fm_sequence(prefix, seed, 1, 0, [(0, False)])
    yield from tx_fm_sequence(prefix, seed, 1, 3, [(3, False)], TX_FLOATS + 16)


def check_tx_fm_subtone(actual, decoded, tables):
    prefix = tx_fm_tables(decoded, tables)
    if actual[: len(prefix)] != prefix:
        raise ValueError("TX FM subtone tables do not match the decoded image")
    offset = len(prefix)
    for index, expected in enumerate(tx_fm_blocks(prefix)):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"TX FM subtone block {index} mismatch")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing TX FM subtone data")
