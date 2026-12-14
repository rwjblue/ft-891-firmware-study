"""DSP 02-05 mode-6 sample entry with supplied audio and linked cosine steps."""

import math
import struct

from tools.dsp_audio_model import STORE, access, f32
from tools.dsp_meter_model import bits
from tools.dsp_nco_model import COSINE, QUARTER, nco_step
from tools.dsp_rx_am_model import RESTORE, SAVE, poison
from tools.dsp_rx_demod_model import boundary
from tools.dsp_tx_am_model import SP, frame
from tools.dsp_tx_input_model import FIRST, OUTPUT, SECOND

ENTRY, LINK, STEP_LINK = 0x118120CC, 0x11815C48, 0x1181224C
DEV, CACHE = 0x118320BC, 0x11835DCC
GAIN, INCREMENT, PHASE = CACHE + 4, CACHE + 8, CACHE + 12
LOCAL = SP - 56


def tx_fm_blocks(seed):
    # Same save frame as AM, but no local filter workspace below it.
    regs = [seed ^ 0x1008 if seed else 0, LINK]
    for low in (0x28, 0x1028, 0x30, 0x1030, 0x38):
        regs.extend((seed ^ low, seed ^ (low + 4)) if seed else (0, 0))
    regs.append(0x11835D28)
    saved = struct.pack("<13I", *regs)
    if seed:
        src, dst, a6 = OUTPUT, FIRST, SECOND
        cached, gain, increment, phase = 220, -7.5, 0.25, 0.625
        commands = (220, 476, 476, -1024)
    else:
        src, dst, a6 = FIRST, OUTPUT, OUTPUT
        cached, gain, increment, phase = 0, 0.0, 0.0, 0.0
        commands = (0, 220, 220, 0)

    for block, dev in enumerate(commands):
        events = bytearray(boundary(ENTRY, LINK, SP, src, dst, a6))
        events.extend(boundary(SAVE, ENTRY + 4, SP, LINK))
        frame(events, saved, push=True)
        access(events, CACHE, cached, 2)
        access(events, DEV, dev, 2)
        if dev != cached:
            access(events, DEV, dev, 2)
            cached = dev
            gain = f32(dev * f32(500 / 17))
            turns = f32(gain * f32(1 / 96000))
            increment = f32((turns + turns) * f32(math.pi))
            access(events, STORE | CACHE, cached, 2)
            access(events, STORE | GAIN, bits(gain))
            access(events, STORE | INCREMENT, bits(increment))

        # One read before the loop, then another after each input load.
        access(events, INCREMENT, bits(increment))
        inputs, outputs = bytearray(), bytearray()
        for i in range(32):
            x = 0.0 if block == 2 else f32(((17 * i + 3) % 67 - 33) / 37)
            access(events, src + 4 * i, bits(x))
            access(events, INCREMENT, bits(increment))
            step = f32(QUARTER + f32(f32(x * f32(1.4)) * increment))
            phase, sample = nco_step(
                events, COSINE, PHASE, phase, step, STEP_LINK, LOCAL
            )
            y = bits(sample * f32(0.07315))
            access(events, STORE | (dst + 4 * i), y)
            inputs.extend(struct.pack("<f", x))
            outputs.extend(struct.pack("<I", y))

        events.extend(boundary(RESTORE, 0x1181226C, LOCAL, STEP_LINK))
        frame(events, saved, push=False)
        events.extend(boundary(LINK, *regs))
        x_bank, z_bank = (outputs, inputs) if seed else (inputs, outputs)
        events.extend(poison(seed, FIRST - 8, 8) + x_bank + poison(seed, SECOND, 128))
        events.extend(z_bank + poison(seed, OUTPUT + 128, 8))
        events.extend(
            poison(seed, DEV - 4, 4) + struct.pack("<h", dev) + poison(seed, DEV + 2, 6)
        )
        events.extend(poison(seed, CACHE - 12, 12) + struct.pack("<h", cached))
        events.extend(
            poison(seed, CACHE + 2, 2) + struct.pack("<3f", gain, increment, phase)
        )
        events.extend(poison(seed, PHASE + 4, 4))
        events.extend(poison(seed, LOCAL - 8, 8) + poison(seed, SP + 4, 8))
        yield bytes(events)


def check_tx_fm(actual):
    offset = 0
    for seed in (0, 0x5A5A5A5A):
        for block, expected in enumerate(tx_fm_blocks(seed)):
            end = offset + len(expected)
            if actual[offset:end] != expected:
                raise ValueError(f"TX FM block {block} mismatch ({seed=:#x})")
            offset = end
    if offset != len(actual):
        raise ValueError("unexpected data after final TX FM block")
