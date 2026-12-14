"""DSP 02-05 CW zero-beat: isolated 48-sample calls and supplied ordered spectra."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_cascade_model import biquad_access, pair
from tools.dsp_ctcss_model import power
from tools.dsp_fft_model import BUFFER, SEED, TABLES, bitrev, radix2, stock_roots
from tools.dsp_meter_model import bits
from tools.dsp_rx_am_model import RESTORE, SAVE, poison
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_frame_model import WORK

STATE, BUSY, PTR = 0x11832EB0, 0x11835E0A, 0x11835E90
PITCH, STATUS = 0x11832090, 0x11832050
BP, AP, HISTORY = 0x11832E38, 0x11832E80, STATE + 40
INPUT, POWER = BUFFER + 4096, BUFFER + 6144
SP, RETURN = STACK - 448, 0x11800000
LINKS = (0x1180E604, 0x1180E624, 0x1180E648, 0x1180E668, 0x1180E68C, 0x1180E6B0)


def frame(events, seed, *, push):
    registers = [seed ^ 0x1008 if seed else 0, RETURN]
    for low in (0x28, 0x1028, 0x30, 0x1030, 0x38):
        registers.extend((seed ^ low, seed ^ (low + 4)) if seed else (0, 0))
    registers.append(0x11835D28)
    if push:
        events.extend(boundary(SAVE, 0x1180E564, STACK, RETURN))
    else:
        events.extend(boundary(RESTORE, 0x1180EB10, STACK - 56))
    for i in range(12, -1, -2) if push else range(0, 13, 2):
        at = (STORE if push else 0) | (STACK - 48 + i * 4)
        value = registers[i] if i == 12 else registers[i] | registers[i + 1] << 32
        access(events, at, value, 4 if i == 12 else 8)
    if not push:
        events.extend(boundary(RETURN, *registers))


def coefficients(tables):
    for address, size in ((BP, 72), (AP, 48)):
        if len(tables.get(address, b"")) != size:
            raise ValueError(
                f"missing or malformed CW zero-beat coefficients at {address:#x}"
            )
    return list(
        zip(
            struct.iter_unpack("<3f", tables[BP]),
            struct.iter_unpack("<2f", tables[AP]),
            strict=True,
        )
    )


def cascade(events, sections, samples, history):
    src = WORK
    for i, (link, (b, a)) in enumerate(zip(LINKS, sections, strict=True)):
        bp, ap, hp = BP + 12 * i, AP + 8 * i, HISTORY + 8 * i
        dst = SP + (200 if i % 2 else 8)
        events.extend(boundary(0x11811AA8, link, SP, src, bp, ap, hp, dst, 48))
        samples, updated = biquad_access(
            events, src, bp, ap, hp, dst, samples, b, a, history[2 * i : 2 * i + 2]
        )
        events.extend(struct.pack("<IBI", link, 0, SP))
        access(events, STORE | (hp + 4), bits(updated[1]))
        history[2 * i : 2 * i + 2] = updated
        src = dst
    return samples


def transform(events, collected, roots, input_at):
    samples = [(x, 0) for (x,) in struct.iter_unpack("<f", collected)]
    for i, (x, _) in enumerate(samples):
        access(events, input_at + 4 * i, bits(x))
        access(events, STORE | (BUFFER + 8 * i + 4), 0)
        access(events, STORE | (BUFFER + 8 * i), bits(x))
    table = TABLES[512]
    events.extend(boundary(0x11816200, 0x1180E78E, SP, BUFFER, table, 512))
    access(events, STORE | SP, BUFFER)
    raw = radix2(events, BUFFER, samples, table, roots)
    access(events, SP, BUFFER)
    events.extend(boundary(0x11816AC0, 0x1180E798, SP, BUFFER, 512))
    return bitrev(events, BUFFER, raw)


def search(events, spectrum, target, power_at):
    powers = list(map(power, struct.iter_unpack("<ff", spectrum)))
    access(events, PTR + 4, power_at)
    # With non-overlapping buffers the first eight pairs precede the first store.
    for i in range(512 + 7):
        if i < 512:
            access(
                events, BUFFER + 8 * i, struct.unpack_from("<Q", spectrum, 8 * i)[0], 8
            )
        if i >= 7:
            access(events, STORE | (power_at + 4 * (i - 7)), bits(powers[i - 7]))
    peak = max(range(512), key=powers.__getitem__)
    access(events, STORE | (STATE + 18), peak, 2)
    data = struct.pack("<512f", *powers)
    for group in range(0, 512, 16):
        for offset in (6, 0, 8, 14, 4, 12, 10, 2):
            start = 4 * (group + offset)
            pair(events, power_at + start, data[start : start + 8])
    threshold = f32(f32(0.707) * powers[peak])
    reject = sum(p > threshold for p in powers) > 10
    access(events, STATE + 4, bits(target))
    position = 7.8125 * peak + 0.5
    delta = max(-990, min(990, position - target))
    biased = delta + math.copysign(5, delta) if delta else 0
    result = 0 if reject else int(f32(biased * f32(0.1)))
    access(events, STORE | (STATE + 24), bits(position))
    access(events, STORE | (STATE + 28), bits(biased))
    fields = ((8, result), (32, reject))
    for offset, value in fields if reject else reversed(fields):
        access(events, STORE | (STATE + offset), value, 2)
    access(events, STORE | STATUS, result, 2)
    return data, peak, position, biased, reject, result


def supplied_spectra():
    for k in (76, 77, 78, 511):
        yield f"bin {k}", 600, {k: (0.1, 0.2)}
    yield "equal peaks", 600, {77: (3, -4), 78: (5, 0)}
    yield "changed target", 500, {78: (0.1, 0.2)}
    y = 0.6760177612304688  # binary32(0.25 + binary32(y*y)) == binary32(0.707)
    for n in (9, 10):
        for label, other in (("equal", y), ("above", y + 2**-24)):
            rivals = dict.fromkeys(range(512 - n, 512), (0.5, other))
            yield f"{n} {label}", 600, {64: (0, -1)} | rivals
    scaled = dict.fromkeys(range(502, 512), (0.25, (y + 2**-24) / 2))
    yield "scaled above", 600, {64: (0, -0.5)} | scaled


def trial(seed, sections, roots, *, cursor=None, silent=False, supplied=None):
    events = bytearray()
    state = bytearray(poison(seed, STATE - 8, 104))
    busy = bytearray(poison(seed, BUSY - 8, 18))
    pointers = bytearray(poison(seed, PTR - 8, 24))
    slots = bytearray(poison(seed, STATUS - 8, 80))
    source = bytearray(poison(seed, WORK - 8, 208))
    work = bytearray(poison(seed, BUFFER - 8, 8208))
    if cursor is None and supplied is None:
        access(events, STORE | STACK, RETURN)
        events.extend(boundary(0x11816780, 0x1180E534, STACK - 8, STATE, 0, 36))
        for offset in range(0, 32, 8):
            access(events, STORE | (STATE + offset), 0, 8)
        for offset in range(32, 36):
            access(events, STORE | (STATE + offset), 0, 1)
        for offset in range(0, 48, 8):
            access(events, STORE | (HISTORY + offset), 0, 8)
        access(events, STORE | BUSY, 0, 2)
        access(events, STACK, RETURN)
        events.extend(b"\0\0" + boundary(RETURN, RETURN, STACK))
        state[8:44] = bytes(36)
        state[48:96] = bytes(48)
    else:
        input_at, power_at = (POWER, INPUT) if silent else (INPUT, POWER)
        struct.pack_into("<II", pointers, 8, input_at, power_at)
        spectrum = None
        if supplied is not None:
            target, bins = supplied
            pitch, cursor = 60, 0
            spectrum = bytearray(4096)
            for k, values in bins.items():
                struct.pack_into("<2f", spectrum, 8 * k, *values)
        else:
            frame(events, seed, push=True)
            pitch = 105 if silent else 50
            cache = 50 if seed else 0
            access(events, STATE, cache, 2)
            access(events, PITCH, pitch, 2)
            access(events, STORE | BUSY, 1, 2)
            target = 600  # Deliberately stale on a cache hit.
            if cache != pitch:
                target = 10 * pitch
                access(events, PITCH, pitch, 2)
                access(events, STORE | STATE, pitch, 2)
                access(events, STORE | (STATE + 4), bits(target))
            samples = [0.0 if silent else float(i == 0) for i in range(48)]
            history = [0.0] * 12
            if cursor == 480:
                samples = [(i - 24) / 64 for i in range(48)]
                history = [(i - 5) / 2048 for i in range(12)]
            source[8:-8] = struct.pack("<48f", *samples)
            filtered = cascade(events, sections, samples, history)
            state[:8] = struct.pack("<2f", *sections[-1][1])
            state[48:96] = struct.pack("<12f", *history)
            access(events, STATE + 16, cursor, 2)
            access(events, PTR, input_at)
            start = 8 + input_at - BUFFER
            collected = memoryview(work)[start : start + 2048]
            for i in range(cursor):
                x = 0 if silent else (-1) ** (i // 4) / 128
                struct.pack_into("<f", collected, i * 4, x)
            for i, x in enumerate(filtered[::3]):
                access(events, SP + 200 + 12 * i, bits(x))
                access(events, STORE | (input_at + 4 * (cursor + i)), bits(x))
                struct.pack_into("<f", collected, (cursor + i) * 4, x)
            cursor = (cursor + 16) % 512
            access(events, STORE | (STATE + 16), cursor, 2)
            if not cursor:
                spectrum = transform(events, collected, roots, input_at)
        struct.pack_into("<H", slots, 8 + PITCH - STATUS, pitch)
        struct.pack_into("<H", state, 8, pitch)
        struct.pack_into("<f", state, 12, target)
        struct.pack_into("<H", state, 24, cursor)
        if spectrum is not None:
            data, peak, position, biased, reject, result = search(
                events, spectrum, target, power_at
            )
            work[8:4104] = spectrum
            start = 8 + power_at - BUFFER
            work[start : start + 2048] = data
            struct.pack_into("<h", slots, 8, result)
            struct.pack_into("<h", state, 16, result)
            struct.pack_into("<H", state, 26, peak)
            struct.pack_into("<ffH", state, 32, position, biased, reject)
        access(events, STORE | BUSY, 0, 2)
        frame(events, seed, push=False)
    busy[8:10] = bytes(2)
    return (
        events
        + state
        + busy
        + pointers
        + slots
        + source
        + work
        + poison(seed, SP - 8, 8)
        + poison(seed, STACK + 4, 8)
    )


def cw_zerobeat_trials(decoded, tables):
    sections, roots = coefficients(tables), stock_roots(decoded, 512)
    for seed in (0, SEED):
        yield f"reset {seed:#x}", trial(seed, sections, roots)
        cursor = 480 if seed else 0
        yield f"cursor {cursor}", trial(seed, sections, roots, cursor=cursor)
        yield (
            "square prefix" if seed else "silence",
            trial(seed, sections, roots, cursor=496, silent=not seed),
        )
    for label, target, bins in supplied_spectra():
        yield label, trial(SEED, sections, roots, supplied=(target, bins))


def check_cw_zerobeat(actual, decoded, tables):
    start = 0
    for label, expected in cw_zerobeat_trials(decoded, tables):
        end = start + len(expected)
        if actual[start:end] != expected:
            raise ValueError(
                f"unexpected CW zero-beat {label} accesses, state or guards"
            )
        start = end
    if start != len(actual):
        raise ValueError("extra CW zero-beat probe data")
