"""DSP 02-05 RX Contour controls with an inert coefficient return, no samples."""

import struct

from tools.dsp_audio_model import STACK, STORE, access
from tools.dsp_meter_model import bits
from tools.dsp_rx_am_model import poison
from tools.dsp_rx_demod_model import boundary

INIT, UPDATE, RUN = 0x11811E6C, 0x11811D60, 0x11811E8C
COEFF, SECTION = 0x11811C00, 0x11811AA8
STATE, COMMAND = 0x118332B8, 0x118320A0
RETURN, INIT_LINK = 0x11800000, 0x11811E70


class Contour:
    def __init__(self, seed, cached, gate):
        self.seed = seed
        self.block = STACK - (768 if seed else 512)
        self.state = bytearray(poison(seed, STATE, 72))
        struct.pack_into("<HhH", self.state, 0, cached, -2, 3)
        struct.pack_into("<H", self.state, 22, gate)

    def store(self, offset, value, size=2):
        access(self.events, STORE | (STATE + offset), value, size)
        self.state[offset : offset + size] = (value & ((1 << (8 * size)) - 1)).to_bytes(
            size, "little"
        )

    def control(self, runner, freq, level, width):
        old, db, bw = struct.unpack_from("<HhH", self.state)
        gate = struct.unpack_from("<H", self.state, 22)[0]
        # The two comparisons have different read orders. Changed words are reread.
        if runner:
            access(self.events, STATE + 2, db, 2)
            access(self.events, COMMAND + 2, level, 2)
            access(self.events, STATE + 4, bw, 2)
            access(self.events, COMMAND + 4, width, 2)
        else:
            access(self.events, COMMAND + 2, level, 2)
            access(self.events, STATE + 2, db, 2)
        if level != db:
            access(self.events, COMMAND + 2, level, 2)
        if not runner:
            access(self.events, COMMAND + 4, width, 2)
            access(self.events, STATE + 4, bw, 2)
        if level != db:
            self.store(12, bits(level), 4)
        # The high-bit controls miss even on an identical cached halfword.
        width_changed = width != bw or width >= 0x8000
        if width_changed:
            access(self.events, COMMAND + 4, width, 2)
        if level != db:
            self.store(2, level)
        if width_changed:
            self.store(4, width)
            self.store(16, bits(width or 0.5), 4)

        access(self.events, COMMAND, freq, 2)
        access(self.events, STATE, old, 2)
        code = freq & 0xFFF
        if code == old:
            return level != db or width_changed
        access(self.events, COMMAND, freq, 2)
        self.store(0, code)
        if not code:
            self.store(22, 0)
            return False
        access(self.events, STATE + 22, gate, 2)
        if runner:
            self.store(22, 1)
            self.store(8, bits(10 * code), 4)
            if not gate:
                self.store(24, 0, 8)
                self.store(32, 0, 8)
        else:
            self.store(8, bits(10 * code), 4)
            if not gate:
                self.store(32, 0, 8)
            self.store(22, 1)
            if not gate:
                self.store(24, 0, 8)
        return True

    def window(self, entry, freq, level, width):
        def reg(offset):
            return self.seed ^ offset if self.seed else 0

        def guard(address, size):
            return poison(self.seed, address, size)

        runner = entry == RUN
        self.events = bytearray(boundary(entry, RETURN, STACK, self.block))
        top = reg(0x1034) if runner else RETURN
        access(self.events, STORE | STACK, top)
        pair = reg(0x28) | reg(0x2C) << 32
        if runner:
            access(self.events, STORE | (STACK - 8), pair, 8)
            local = pair.to_bytes(8, "little")
        elif entry == INIT:
            self.events.extend(boundary(UPDATE, INIT_LINK, STACK - 8))
            access(self.events, STORE | (STACK - 8), INIT_LINK)
            local = struct.pack("<I", INIT_LINK) + guard(STACK - 4, 4)
        else:
            local = guard(STACK - 8, 8)

        if self.control(runner, freq, level, width):
            link = 0x11811FA4 if runner else 0x11811E66
            sp = STACK - (8 if entry == UPDATE else 16)
            self.events.extend(boundary(COEFF, link, sp))
        if entry == INIT:
            access(self.events, STACK - 8, INIT_LINK)
            self.events.extend(boundary(INIT_LINK, INIT_LINK, STACK - 8))
            self.store(32, 0, 8)
            self.store(24, 0, 8)
        gate = struct.unpack_from("<H", self.state, 22)[0]
        if runner:
            access(self.events, STATE + 22, gate, 2)
        if runner and gate:
            self.events.extend(
                boundary(
                    SECTION,
                    0x11811FDC,
                    STACK - 16,
                    self.block,
                    STATE + 40,
                    STATE + 60,
                    STATE + 24,
                    self.block,
                    48,
                )
            )
        else:
            if runner:
                access(self.events, STACK - 8, pair, 8)
            access(self.events, STACK, top)
            self.events.extend(boundary(RETURN, RETURN, STACK))

        self.events.extend(guard(STATE - 8, 8) + self.state + guard(STATE + 72, 8))
        self.events.extend(
            guard(COMMAND - 4, 4)
            + struct.pack("<HhH", freq, level, width)
            + guard(COMMAND + 6, 4)
        )
        self.events.extend(
            guard(STACK - 24, 16) + local + struct.pack("<I", top) + guard(STACK + 4, 8)
        )
        self.events.extend(guard(self.block - 8, 208))
        return bytes(self.events)


def rx_contour_trials():
    # Initial code and gate, then the three commands. Seed level -2 and width 3.
    controls = (
        (7, 1, 0x8007, -2, 3),
        (7, 1, 0, 4, 0),
        (0, 0, 1, -2, 3),
        (0, 0, 0, -2, 3),
        (0, 0, 0x1000, -2, 0),
        (0, 0, 0, -4, 3),
        (7, 1, 0x1000, -2, 3),
        (7, 1, 7, -3, 3),
        (7, 1, 7, -2, 0),
        (7, 1, 0xFFFF, -32768, 0x7FFF),
        (7, 0, 7, -2, 3),
        (0, 0x8000, 0, -2, 3),
        (7, 1, 8, -2, 3),
        (7, 1, 7, 2, 0x8000),
        (7, 1, 7, -2, 0xFFFF),
        (7, 0, 0x1008, -3, 0),
    )
    for seed in (0, 0x5A5A5A5A):
        for entry in (INIT, UPDATE, RUN):
            for cached, gate, *commands in controls[:3] if entry == INIT else controls:
                trial = Contour(seed, cached, gate)
                yield trial.window(entry, *commands)
                if entry != RUN:
                    yield trial.window(entry, *commands)


def check_rx_contour(data):
    offset = 0
    for i, record in enumerate(rx_contour_trials()):
        if data[offset : offset + len(record)] != record:
            raise ValueError(f"unexpected RX Contour record {i}")
        offset += len(record)
    if offset != len(data):
        raise ValueError("extra RX Contour data")
