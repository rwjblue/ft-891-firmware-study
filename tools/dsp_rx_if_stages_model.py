"""DSP 02-05 RX IF stage loads, direct or linked from the SSB builder."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rx_am_model import poison
from tools.dsp_rx_reset_model import FILTER, HZ, SHIFT

HIGH, REFERENCE = 0x1182D090, 0x1182D0E8
OFFSETS = (0x1182D270, 0x1182D218)
SSB_B = (0x1182D448, 0x1182D608)
SSB_A = (0x1182D480, 0x1182D640)
FM_B = (0x1182DA30, 0x1182DA90)
FM_A = (0x1182DA58, 0x1182DAB8)
DESCRIPTOR, COEFFICIENTS = 0x11835DF4, 0x11835DF8
COMMAND, HISTORY = 0x1183208E, 0x1182E370
LOADER, LINK = 0x11802320, 0x11802620
IDLES = b"\0\0"


def stage_image(tables):
    """Resolve the private .cinit payloads by destination, not file order."""
    image = bytearray(0x11835E0C - HIGH)
    for addresses, size in (((HIGH, REFERENCE, *OFFSETS), 84), (SSB_B, 56), (FM_B, 36)):
        for address in addresses:
            if len(tables.get(address, b"")) != size:
                raise ValueError("missing or malformed RX IF stage table")
            image[address - HIGH : address - HIGH + size] = tables[address]
    return image


def step(hz):
    return bits(f32(hz * f32(1 / 96000)) * f32(math.tau))


class StageTrial:
    def __init__(self, image, seed):
        self.base = FILTER + (4096 if seed else 0)
        self.ram = image.copy()
        self.events = bytearray()
        self.windows = (
            (self.base - 4, 2024),
            (HISTORY - 4, 392),
            (COMMAND - 2, 8),
            (DESCRIPTOR - 4, 28),
        )
        for address, size in self.windows:
            self.ram[address - HIGH : address - HIGH + size] = poison(
                seed, address, size
            )

    def snapshot(self):
        return b"".join(self.ram[a - HIGH : a - HIGH + n] for a, n in self.windows)

    def put(self, address, word, size=4):
        i = address - HIGH
        self.ram[i : i + size] = word.to_bytes(size, "little")

    def load(self, address, size=4):
        word = struct.unpack_from(
            "<I" if size == 4 else "<H", self.ram, address - HIGH
        )[0]
        access(self.events, address, word, size)
        return word

    def store(self, address, word, size=4):
        access(self.events, STORE | address, word, size)
        self.put(address, word, size)

    def expand(self, bank, src, first):
        self.store(bank + 8, src)
        lead = self.load(src)
        ptr = self.load(bank + 4)
        self.store(bank + 16, lead)
        # The banks reload their counts on opposite sides of the middle store.
        if first:
            tail = self.load(bank + 4)
            count = self.load(bank, 2)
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
        if first and count > 1:
            self.load(bank + 4)

    def loader(self, link, b4, a6):
        self.events.extend(
            struct.pack("<IB5I", LOADER, 0, link, STACK, self.base, b4, a6)
        )
        first, second = self.base + 36, self.base + 1024
        for bank in (first, second):
            old = self.load(bank + 8)
            src = self.load(bank + 4)
            if src != old:
                self.expand(bank, src, first=bank == first)

    def direct(self, layout, mask):
        fm = layout < 2
        for i, offset in enumerate((36, 1024)):
            bank = self.base + offset
            src = FM_B[layout] if fm else SSB_B[i]
            count = 7 if fm else (1 if i == layout - 2 else 12)
            self.put(bank, count, 2)
            self.put(bank + 4, src)
            if mask & (1 << i):
                self.put(bank + 8, src)
            if fm:
                self.put(bank + 12, FM_A[layout])
        self.loader(
            0x11800000, self.base + 1024 if fm else 0, 0x1182DB70 if fm else 0xFFFFFFFF
        )
        return self.events + IDLES + self.snapshot()

    def active_slot(self):
        return self.base + 2 + 2 * self.load(self.base, 2)

    def build(self, mode, width, cached, offsets, shift, mask):
        base = self.base
        self.put(base, mode, 2)
        self.put(base + 2 + 2 * mode, cached, 2)
        self.put(COEFFICIENTS, OFFSETS[offsets])
        self.put(COMMAND, shift & 0xFFFF, 2)
        for i, offset in enumerate((44, 1032)):
            if mask & (1 << i):
                self.put(base + offset, SSB_B[i])

        # B4 selects the first table. Both later lookups re-read the active slot.
        high = self.load(HIGH + 4 * width)
        self.store(base + 36, 12, 2)
        self.store(base + 48, SSB_A[0])
        slot = self.active_slot()
        first_step = step(value(self.load(HIGH + 4 * width)))
        self.store(base + 1024, 12, 2)
        self.store(base + 40, SSB_B[0])
        self.store(base + 1028, SSB_B[1])
        self.store(base + 1036, SSB_A[1])
        self.store(base + 1012, high)
        self.store(base + 1016, first_step)
        index = self.load(slot, 2)
        raw = self.load(COMMAND, 2)
        hz = 10 * (self.load(COMMAND, 2) - (65536 if raw & 0x8000 else 0))
        ref = self.load(REFERENCE + 4 * index)
        slot = self.active_slot()
        table = self.load(COEFFICIENTS)
        self.store(base + 2000, ref)
        self.store(base + 2004, ref)
        index = self.load(slot, 2)
        self.store(SHIFT, raw, 2)
        self.store(DESCRIPTOR, REFERENCE)
        self.store(HZ, bits(hz))
        offset = self.load(table + 4 * index)
        second = f32(value(ref) - value(offset) + hz)
        self.store(base + 2008, step(second))
        self.loader(LINK, bits(second), COMMAND)
        for i in range(0, 384, 8):
            for start in (base + 628, base + 1616):
                for j in range(8):
                    self.store(start + i + j, 0, 1)
            self.store(HISTORY + i, 0, 8)
        self.store(base + 32, 0)
        self.store(base + 2012, 0)
        # The final word is still pending when the builder returns.
        self.events.extend(IDLES)
        self.store(base + 1020, 0)
        return self.events + self.snapshot()


def stage_trials(tables):
    image = stage_image(tables)
    for seed in (0, 0x5A5A5A5A):
        for layout in range(4):
            for mask in range(4):
                yield StageTrial(image, seed).direct(layout, mask)
        for mode in (0, 1):
            for width in range(21):
                yield StageTrial(image, seed).build(mode, width, width, mode, 0, 0)
            for shift in (1, -1, 32767, -32768):
                yield StageTrial(image, seed).build(mode, 20, 0, 1 - mode, shift, 0)
            for mask in range(4):
                yield StageTrial(image, seed).build(mode, 3, 19, 1 - mode, -7, mask)


def check_rx_if_stages(actual, tables):
    pos = 0
    for i, row in enumerate(stage_trials(tables)):
        if actual[pos : pos + len(row)] != row:
            raise ValueError(f"unexpected RX IF stage trial {i}")
        pos += len(row)
    if pos != len(actual):
        raise ValueError("extra RX IF stage data")
