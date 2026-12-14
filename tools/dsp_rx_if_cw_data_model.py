"""DSP 02-05: three supplied RX IF switch arms through the call to apply."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rx_am_model import poison
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_reset_model import FILTER, HZ, READY, SHIFT

CENTER, HIGH, REFERENCE, OFFSET = 0x1182D140, 0x1182D188, 0x1182D1D0, 0x1182D2C8
LONG = (24, 0x1182D320, 0x1182D388, 0x1182D4E0, 0x1182D548)
SHORT = (12, 0x1182D448, 0x1182D480, 0x1182D608, 0x1182D640)
HISTORY, MODE, SHIFT_WORD = 0x1182E370, 0x1183206E, 0x1183208E
CW, RTTY, DATA = 0x11832074, 0x11832076, 0x11832078
COMMAND = {2: CW, 7: CW, 3: RTTY, 8: RTTY, 4: DATA, 9: DATA}
DESCRIPTOR, COEFFICIENTS, SELECTOR = 0x11835DF4, 0x11835DF8, 0x11835E04


def cw_data_image(tables):
    """Resolve only the tables read by the builder, by .cinit destination."""
    ram = bytearray(0x11835E0C - CENTER)
    sizes = {CENTER: 68, HIGH: 68, REFERENCE: 68, OFFSET: 84}
    for count, first, _, second, _ in (LONG, SHORT):
        sizes[first] = sizes[second] = 4 * (count + 2)
    for addr, size in sizes.items():
        if len(tables.get(addr, b"")) != size:
            raise ValueError("missing or malformed RX IF CW table")
        ram[addr - CENTER : addr - CENTER + size] = tables[addr]
    return ram


def step(hz):
    return bits(f32(hz * f32(1 / 96000)) * f32(math.tau))


class CwDataTrial:
    def __init__(self, image, seed):
        self.base = FILTER + (4096 if seed else 0)
        self.ram = image.copy()
        self.events = bytearray()
        self.windows = (
            (self.base - 4, 2024),
            (HISTORY - 4, 392),
            (MODE - 2, 40),
            (DESCRIPTOR - 4, 28),
        )
        for start, size in self.windows:
            self.ram[start - CENTER : start - CENTER + size] = poison(seed, start, size)

    def snapshot(self):
        return b"".join(self.ram[a - CENTER : a - CENTER + n] for a, n in self.windows)

    def put(self, address, word, size=4):
        start = address - CENTER
        self.ram[start : start + size] = word.to_bytes(size, "little")

    def store(self, address, word, size=4):
        access(self.events, STORE | address, word, size)
        self.put(address, word, size)

    def load(self, address, size=4):
        word = struct.unpack_from(
            "<I" if size == 4 else "<H", self.ram, address - CENTER
        )[0]
        access(self.events, address, word, size)
        return word

    def expand(self, bank, source, *, first):
        lead = self.load(source)
        ptr = self.load(bank + 4)
        # The first bank reloads its count before the lead store, the
        # second only after the middle store. Both expand in this routine.
        if first:
            tail = self.load(bank + 4)
            count = self.load(bank, 2)
        self.store(bank + 16, lead)
        middle = self.load(ptr + 4)
        if not first:
            tail = self.load(bank + 4)
        self.store(bank + 20, middle)
        if not first:
            count = self.load(bank, 2)
        self.store(bank + 24, self.load(tail + 8))
        for i in range(1, count):
            dst = bank + 16 + 12 * i
            self.store(dst, bits(1))
            ptr = self.load(bank + 4)
            self.store(dst + 4, self.load(ptr + 4 * (i + 2)))
            self.store(dst + 8, bits(1))
            self.load(bank, 2)
        if first:
            self.load(bank + 4)

    def active_slot(self):
        return self.base + 2 + 2 * self.load(self.base, 2)

    def build(self, width):
        base = self.base
        self.events.extend(boundary(0x118028A0, 0x118038D4, STACK, base, width))
        index = min(width, 16)
        slot = self.active_slot()
        self.store(SELECTOR, index, 2)
        self.store(slot, index, 2)
        count, b0, a0, b1, a1 = LONG if index < 10 else SHORT
        first, second = base + 36, base + 1024
        self.store(first, count, 2)
        self.store(first + 12, a0)
        self.store(second, count, 2)
        self.store(first + 4, b0)
        self.store(second + 4, b1)
        self.store(second + 12, a1)

        slot = self.active_slot()
        high = self.load(HIGH + 4 * index)
        center = self.load(CENTER + 4 * index)
        high_step = step(value(self.load(HIGH + 4 * index)))
        center_step = step(value(self.load(CENTER + 4 * index)))
        self.store(base + 1012, high)
        self.store(base + 24, center)
        offset_slot = self.active_slot()
        self.store(base + 28, center_step)
        self.store(base + 1016, high_step)
        ref_index = self.load(slot, 2)
        raw = self.load(SHIFT_WORD, 2)
        hz = 10 * (self.load(SHIFT_WORD, 2) - (65536 if raw & 0x8000 else 0))
        ref = self.load(REFERENCE + 4 * ref_index)
        self.store(base + 2000, ref)
        self.store(base + 2004, ref)
        offset = self.load(OFFSET + 4 * self.load(offset_slot, 2))
        self.store(DESCRIPTOR, REFERENCE)
        self.store(SHIFT, raw, 2)
        changed = self.load(first + 4) != self.load(first + 8)
        self.store(HZ, bits(hz))
        self.store(COEFFICIENTS, OFFSET)
        if changed:
            self.store(first + 8, b0)
        self.store(base + 2008, step(f32(value(ref) - value(offset) + hz)))
        if changed:
            self.expand(first, b0, first=True)
        if self.load(second + 8) != self.load(second + 4):
            self.store(second + 8, b1)
            self.expand(second, b1, first=False)

        for i in range(0, 384, 8):
            for start in (base + 628, base + 1616):
                for j in range(8):
                    self.store(start + i + j, 0, 1)
            self.store(HISTORY + i, 0, 8)
        self.store(base + 32, 0)
        self.store(READY, 1, 2)
        self.store(base + 2012, 0)
        self.store(base + 1020, 0)

    def select(self, mode, slot, width, old, shift, gate=0, mask=-1):
        self.put(self.base, mode, 2)
        cache = self.base + 2 + 2 * slot
        self.put(cache, old, 2)
        self.put(MODE, mode, 2)
        self.put(SHIFT_WORD, shift & 0xFFFF, 2)
        command = COMMAND[mode]
        for i, address in enumerate((CW, RTTY, DATA)):
            word = width if address == command else width + 1 + i
            self.put(address, word & 0xFFFF, 2)
        if mask >= 0:
            for table, number in (
                (CENTER, 200.5),
                (HIGH, 800.75),
                (REFERENCE, 105.25),
                (OFFSET, -31),
            ):
                self.put(table + 4 * width, bits(number))
            _, b0, _, b1, _ = LONG if width < 10 else SHORT
            if mask & 1:
                self.put(self.base + 44, b0)
            if mask & 2:
                self.put(self.base + 1032, b1)
        if not gate:
            # CW reads its command first. The other two arms start with the cache.
            pair = (command, cache) if command == CW else (cache, command)
            if self.load(pair[0], 2) != self.load(pair[1], 2):
                self.build(self.load(command, 2))
        self.events.extend(boundary(0x118032D8, 0x118039D8, STACK, 0x11830000))
        return self.events + self.snapshot()


def cw_data_trials(tables):
    image = cw_data_image(tables)
    for low, high in ((2, 7), (3, 8), (4, 9)):
        for seed in (0, 0x5A5A5A5A):
            for mode, other in ((low, high), (high, low)):
                for width in range(18):
                    yield CwDataTrial(image, seed).select(
                        mode, mode, width, 999, width - 8
                    )
                yield CwDataTrial(image, seed).select(mode, mode, 256, 0, 0)
                for width in (999, 32767, 32768, 65535):
                    yield CwDataTrial(image, seed).select(mode, mode, width, 16, 0)
                for width in (10, 999, 65535):
                    yield CwDataTrial(image, seed).select(mode, mode, width, width, 12)
                yield CwDataTrial(image, seed).select(mode, mode, 10, 999, 12, gate=1)
                for old in (16, 17):
                    yield CwDataTrial(image, seed).select(mode, other, 17, old, -7)
            if low == 2:
                for width in (9, 10):
                    for mask, shift in enumerate((-32768, -7, 1, 32767)):
                        yield CwDataTrial(image, seed).select(
                            7, 7, width, 999, shift, mask=mask
                        )


def check_rx_if_cw_data(actual, tables):
    pos = 0
    for trial, expected in enumerate(cw_data_trials(tables)):
        if actual[pos : pos + len(expected)] != expected:
            raise ValueError(f"unexpected RX IF CW/RTTY/DATA trial {trial}")
        pos += len(expected)
    if pos != len(actual):
        raise ValueError("extra RX IF CW/RTTY/DATA data")
