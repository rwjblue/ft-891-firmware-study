"""DSP 02-05 TX SSB sample entry: two supplied channels, one post-mix cascade."""

import struct

from tools.dsp_audio_model import STORE, access, f32
from tools.dsp_baseband_model import dc_block
from tools.dsp_cascade_model import biquad_access, pack_history, pair
from tools.dsp_meter_model import bits
from tools.dsp_mod_model import SHIFT, phase_increment
from tools.dsp_nco_model import COSINE, SINE, nco_step
from tools.dsp_rx_am_model import RESTORE, SAVE, poison
from tools.dsp_rx_demod_model import boundary
from tools.dsp_tx_am_model import SP, frame
from tools.dsp_tx_input_model import FIRST, OUTPUT, SECOND

ENTRY, LINK = 0x118123E0, 0x11815C7A
LOCAL = SP - 56 - 272
LOW, HIGH = LOCAL + 8, LOCAL + 136
DEST, SIN_PTR, COUNT = LOCAL + 264, LOCAL + 268, LOCAL + 272
CACHE, OFFSET, STEP = 0x11835DDC, 0x11835DE0, 0x11835DE4
COS_PHASE, SIN_PHASE, SIGN = 0x11835DE8, 0x11835DEC, 0x11835DF0
DC_X, DC_Y = 0x118333D0, 0x118333D8
NUM, DEN, HISTORY = 0x11832A38, 0x11832AA8, 0x11831068
SECTION_LINKS = (
    0x11812558,
    0x11812574,
    0x11812594,
    0x118125B8,
    0x118125E0,
    0x11812604,
    0x11812628,
    0x11812648,
    0x11812670,
)


def dc_step(events, addr, x, state, link):
    events.extend(boundary(0x11811A70, link, LOCAL, bits(x), addr))
    pair(events, addr, struct.pack("<2f", *state))
    _, state = dc_block((x,), state)
    pair(events, STORE | addr, struct.pack("<2f", *state))
    access(events, addr + 4, bits(state[1]))
    events.extend(boundary(link, link, LOCAL, bits(state[1])))
    return state


def mix(events, src_x, src_y, xs, ys, dc_x, dc_y, cos_phase, sin_phase, step, sign):
    mixed = []
    access(events, STORE | SIN_PTR, SIN_PHASE)
    access(events, STORE | COUNT, 32)
    for i, (x, y) in enumerate(zip(xs, ys, strict=True)):
        access(events, src_x + 4 * i, bits(x))
        dc_x = dc_step(events, DC_X, x, dc_x, 0x118124AC)
        access(events, src_y + 4 * i, bits(y))
        dc_y = dc_step(events, DC_Y, y, dc_y, 0x118124C0)
        access(events, STEP, bits(step))
        cos_phase, cosine = nco_step(
            events, COSINE, COS_PHASE, cos_phase, step, 0x118124CC, LOCAL
        )
        access(events, STEP, bits(step))
        access(events, SIN_PTR, SIN_PHASE)
        sin_phase, sine = nco_step(
            events, SINE, SIN_PHASE, sin_phase, step, 0x118124E0, LOCAL
        )
        access(events, SIGN, bits(sign))
        access(events, COUNT, 32 - i)
        total = f32(f32(dc_x[1] * cosine) + sign * f32(dc_y[1] * sine))
        sample = f32(total * f32(0.281))
        mixed.append(sample)
        access(events, STORE | (LOW + 4 * i), bits(sample))
        access(events, STORE | COUNT, 31 - i)
    return mixed, dc_x, dc_y, cos_phase, sin_phase


def cascade(events, samples, history, b, a, output):
    src = LOW
    for i, link in enumerate(SECTION_LINKS):
        dst = LOW if i % 2 else HIGH
        if i == 8:
            access(events, DEST, output)
            dst = output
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
    # A separate in-place pass starts with six reads. It does not feed the
    # clamped values back into the history saved by the last section.
    limit = f32(0.99)
    clipped = [max(-limit, min(limit, x)) for x in samples]
    for i in range(37):
        if i < 32:
            access(events, output + 4 * i, bits(samples[i]))
        if i >= 5:
            access(events, STORE | (output + 4 * (i - 5)), bits(clipped[i - 5]))
    return clipped


def tx_ssb_blocks(tables):
    if len(tables.get(NUM, b"")) != 108 or len(tables.get(DEN, b"")) != 72:
        raise ValueError("missing or malformed TX SSB coefficients")
    b, a = struct.unpack("<27f", tables[NUM]), struct.unpack("<18f", tables[DEN])
    for seed, sign in ((0, 1), (0, -1), (0x5A5A5A5A, -1)):
        regs = [seed ^ 0x1008 if seed else 0, LINK]
        for low in (0x28, 0x1028, 0x30, 0x1030, 0x38):
            regs.extend((seed ^ low, seed ^ (low + 4)) if seed else (0, 0))
        regs.append(0x11835D28)
        saved = struct.pack("<13I", *regs)
        if seed:
            src_x, src_y, dst = OUTPUT, FIRST, SECOND
            shifts = (186, -70, -70, 0)
            cached, offset, step = 186, -7.5, 0.25
            cos_phase, sin_phase = 0.625, 1.125
            dc_x, dc_y = (-5 / 16, -3 / 16), (-1 / 16, 1 / 16)
            history = [((2 * i + 1) / 1024, -(2 * i + 2) / 1024) for i in range(8)]
            history.append((127 / 128, -1.25))
        else:
            src_x, src_y, dst = FIRST, SECOND, OUTPUT
            shifts = (0, 0, -150)
            cached, offset, step = -150, -1500, phase_increment(-1500)
            cos_phase = sin_phase = 0.0
            dc_x = dc_y = (0.0, 0.0)
            history = [(0.0, 0.0)] * 9

        for block, shift in enumerate(shifts):
            events = bytearray(boundary(ENTRY, LINK, SP, src_x, src_y, dst))
            events.extend(boundary(SAVE, ENTRY + 4, SP, LINK))
            frame(events, saved, push=True)
            access(events, CACHE, cached, 2)
            access(events, SHIFT, shift, 2)
            access(events, STORE | DEST, dst)
            if shift != cached:
                # Unlike initialization, a changed zero stays zero.
                access(events, SHIFT, shift, 2)
                cached, offset = shift, 10 * shift
                step = phase_increment(offset)
                access(events, STORE | CACHE, cached, 2)
                access(events, STORE | OFFSET, bits(offset))
                access(events, STORE | STEP, bits(step))
            if block == 2:
                xs = ys = (0.0,) * 32
            else:
                xs = tuple(f32(((17 * i + 3) % 67 - 33) / 83) for i in range(32))
                ys = tuple(f32(((23 * i + 5) % 71 - 35) / 97) for i in range(32))
            mixed, dc_x, dc_y, cos_phase, sin_phase = mix(
                events,
                src_x,
                src_y,
                xs,
                ys,
                dc_x,
                dc_y,
                cos_phase,
                sin_phase,
                step,
                sign,
            )
            output = cascade(events, mixed, history, b, a, dst)
            events.extend(boundary(RESTORE, 0x118126C8, SP - 56, bits(output[-1])))
            frame(events, saved, push=False)
            events.extend(boundary(LINK, *regs))

            def guard(addr, data, n=8):
                events.extend(
                    poison(seed, addr - n, n) + data + poison(seed, addr + len(data), n)
                )

            banks = {src_x: xs, src_y: ys, dst: output}
            guard(
                FIRST, b"".join(struct.pack("<32f", *banks[at]) for at in sorted(banks))
            )
            events.extend(
                poison(seed, SHIFT - 4, 4)
                + struct.pack("<h", shift)
                + poison(seed, SHIFT + 2, 6)
            )
            cache = struct.pack("<h", cached) + poison(seed, CACHE + 2, 2)
            guard(
                CACHE,
                cache + struct.pack("<5f", offset, step, cos_phase, sin_phase, sign),
                4,
            )
            guard(DC_X, struct.pack("<4f", *dc_x, *dc_y))
            guard(HISTORY, pack_history(history))
            events.extend(poison(seed, LOCAL - 8, 8) + poison(seed, SP + 4, 8))
            yield bytes(events)


def check_tx_ssb(actual, tables):
    if actual[:108] != tables.get(NUM) or actual[108:180] != tables.get(DEN):
        raise ValueError("TX SSB coefficients do not match decoded tables")
    offset = 180
    for block, expected in enumerate(tx_ssb_blocks(tables)):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"TX SSB block {block} mismatch")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing TX SSB data")
