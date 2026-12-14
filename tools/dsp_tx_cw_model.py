"""DSP 02-05 CW carrier blocks at the supplied sample entry, not TX dispatch."""

import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_mod_model import SHIFT, cw_init, phase_increment
from tools.dsp_nco_model import COSINE, RETURN, TURN, math_call, phase_stores
from tools.dsp_rx_am_model import RESTORE, SAVE
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_frame_model import WORK

RUN, SETUP, SETUP_LINK, STEP_LINK = 0x11816470, 0x11816400, 0x11816492, 0x118164B4
CACHE, INCREMENT, PHASE = 0x11835E80, 0x11835E88, 0x11835E8C
SP = STACK - 56
BUFFERS = (WORK, WORK + 0x600, WORK + 0xC00)
SHIFTS = (186, -70, -70, 70, 0, 2399, 2400, 2401, -7199, -7200, -7201)


def cw_samples(events, phase, step, output):
    samples = bytearray()
    for i in range(32):
        access(events, INCREMENT, bits(step))
        events.extend(boundary(COSINE.step, STEP_LINK, SP, PHASE, bits(step)))
        access(events, STORE | SP, STEP_LINK)
        sample = 0.0
        stores = phase_stores(phase, step)
        if stores:
            access(events, PHASE, bits(phase))
            for phase in stores:
                access(events, STORE | PHASE, bits(phase))
            sample = math_call(events, COSINE, phase, COSINE.link, SP - 8)
        access(events, SP, STEP_LINK)
        events.extend(boundary(STEP_LINK, STEP_LINK, SP, bits(sample)))
        scaled = bits(sample * f32(0.03))
        access(events, STORE | (output + 4 * i), scaled)
        samples.extend(struct.pack("<I", scaled))
    return phase, bytes(samples)


def cw_blocks(seed, *, rejected=False):
    """Rotate three guarded arguments, carrying all RAM between supplied calls."""

    def fill(address, size=4):
        return b"".join(
            struct.pack("<I", seed ^ a) for a in range(address, address + size, 4)
        )

    def guard(address, data):
        return fill(address - 4) + data + fill(address + len(data))

    def snapshot():
        command = fill(SHIFT - 2)[:2] + struct.pack("<h", shift) + fill(SHIFT + 2)
        state = (
            struct.pack("<h", cached)
            + fill(CACHE)[2:]
            + struct.pack("<3f", carrier, step, phase)
        )
        return (
            command
            + guard(CACHE, state)
            + guard(SP - 4, frame)
            + b"".join(guard(addr, banks[addr]) for addr in BUFFERS)
        )

    # B2, B3, alternating A and B pairs, then B14 in ascending stack order.
    regs = [seed ^ 0x1008 if seed else 0, RETURN]
    for low in (0x28, 0x1028, 0x30, 0x1030, 0x38):
        regs.extend((seed ^ low, seed ^ (low + 4)) if seed else (0, 0))
    regs.append(0x11835D28)
    saved = struct.pack("<13I", *regs)
    slots = [
        (STACK - 48 + i, int.from_bytes(saved[i : i + 8], "little"), min(8, 52 - i))
        for i in range(0, 52, 8)
    ]
    frame = fill(SP - 4, 64)
    banks = {addr: fill(addr, 128) for addr in BUFFERS}
    phase, carrier, step = (6, 7.75, 0.5) if seed else (1, -3.25, 0.25)
    cached = 186
    if rejected:
        cached = -70
        step = value(bits(TURN) + 1) if seed else -0.5
    start = int(bool(seed)) + (len(SHIFTS) if rejected else 0)
    for block, shift in enumerate((-70,) if rejected else SHIFTS, start):
        args = [BUFFERS[(block + i) % 3] for i in range(3)]
        events = bytearray(snapshot())
        events.extend(boundary(RUN, RETURN, STACK, *args))
        events.extend(boundary(SAVE, RUN + 4, STACK, RETURN))
        for addr, word, width in reversed(slots):
            access(events, STORE | addr, word, width)
        access(events, SHIFT, shift, 2)
        access(events, CACHE, cached, 2)
        if shift != cached:
            events.extend(boundary(SETUP, SETUP_LINK, SP))
            setup = cw_init(shift)
            # The final word store retires after control returns to the caller.
            last = len(setup) - struct.calcsize("<IBf")
            events.extend(
                setup[:last] + boundary(SETUP_LINK, SETUP_LINK, SP) + setup[last:]
            )
            cached, carrier, phase = shift, 10 * shift, 0.0
            step = phase_increment(-carrier)
        phase, banks[args[0]] = cw_samples(events, phase, step, args[0])
        events.extend(boundary(RESTORE, 0x118164CC, SP, STEP_LINK))
        for slot in slots:
            access(events, *slot)
        events.extend(boundary(RETURN, *regs))
        frame = fill(SP - 4) + struct.pack("<I", STEP_LINK) + fill(SP + 4) + saved
        yield bytes(events) + snapshot()


def check_tx_cw(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for rejected in (False, True):
            for block, expected in enumerate(cw_blocks(seed, rejected=rejected)):
                end = offset + len(expected)
                if actual[offset:end] != expected:
                    raise ValueError(
                        f"CW carrier mismatch: {seed=:#x} {rejected=} {block=}"
                    )
                offset = end
    if offset != len(actual):
        raise ValueError("unexpected data after final CW carrier block")
