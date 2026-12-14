"""DSP 02-05 RX IF width selectors, stopping at the two shared helper entries."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rx_reset_model import FILTER, READY

COMMANDS, SELECTOR, OFFSET = 0x1183200C, 0x11835E04, 0x11835DF8
STAGES = 0x1182E370
SSB_BUILD, STAGE_LOAD = 0x118024D0, 0x11802320
USB, LSB, FM, AM = 0x33, 0x32, 0x38, 0x37
# Center table, offset pointer and builder return link.
SSB = {
    USB: (0x1182D038, 0x1182D270, 0x11802710),
    LSB: (0x1182CFE0, 0x1182D218, 0x11802790),
}
AM_COUNTS, AM_B, AM_A = 0x1182DA08, 0x1182DA10, 0x1182DA20
FM_COUNTS, FM_B, FM_A = 0x1182DB68, 0x1182DB70, 0x1182DB80
START, END = 0x1182CFE0, 0x11835E0C
IDLES = b"\0\0"  # Both advances precede the last store.


def width_tables(tables):
    """Resolve the required .cinit records by destination, independent of file order."""
    image = bytearray(END - START)
    sizes = {
        **{center: 84 for center, _, _ in SSB.values()},
        AM_COUNTS: 8,
        AM_B: 16,
        AM_A: 16,
        FM_COUNTS: 6,
        FM_B: 12,
        FM_A: 12,
    }
    for address, size in sizes.items():
        if len(tables.get(address, b"")) != size:
            raise ValueError("missing or malformed RX IF width table")
        image[address - START : address - START + size] = tables[address]
    if struct.unpack_from("<2H", tables[FM_COUNTS]) != (7, 7):
        raise ValueError("unexpected FM width bank layout")
    counts = struct.unpack("<4H", tables[AM_COUNTS])
    pointers = struct.unpack("<4I", tables[AM_B])
    if counts != (24, 15, 15, 15) or pointers != (
        0x1182D6A0,
        0x1182D7C8,
        0x1182D888,
        0x1182D948,
    ):
        raise ValueError("unexpected AM width bank layout")
    for address, count in zip(pointers, counts, strict=True):
        size = 4 * (count + 2)
        if len(tables.get(address, b"")) != size:
            raise ValueError("missing or malformed AM numerator table")
        image[address - START : address - START + size] = tables[address]
    return image


class WidthTrial:
    def __init__(self, image, seed, base=FILTER):
        self.base = base
        self.ram = image.copy()
        self.events = bytearray()
        self.windows = (
            (base - 4, base + (2016 if base == FILTER else 2020)),
            (STAGES - 4, STAGES + 388),
            (COMMANDS + 96, COMMANDS + 116),
            (OFFSET - 8, END),
        )
        for start, end in self.windows:
            # The ordinary left guard is the last FM denominator pointer.
            start = max(start, FILTER)
            self.ram[start - START : end - START] = bytes(
                0x80 | ((address ^ seed) & 127) for address in range(start, end)
            )

    def snapshot(self):
        return b"".join(self.ram[a - START : b - START] for a, b in self.windows)

    def put(self, address, value, size=2):
        i = address - START
        self.ram[i : i + size] = value.to_bytes(size, "little")

    def store(self, address, value, size=4):
        access(self.events, STORE | address, value, size)
        self.put(address, value, size)

    def load(self, address, size=4):
        value = struct.unpack_from(
            "<I" if size == 4 else "<H", self.ram, address - START
        )[0]
        access(self.events, address, value, size)
        return value

    def cache(self, mode, index):
        self.store(self.base + 2 + 2 * mode, index, 2)

    def sideband(self, command, index):
        table, offsets, link = SSB[command]
        center = self.load(table + 4 * index)
        hz = value(self.load(table + 4 * index))
        self.cache(self.load(self.base, 2), index)
        self.store(SELECTOR, index, 2)
        step = f32(hz * f32(1 / 96000)) * f32(2 * math.pi)
        self.store(self.base + 28, bits(step))
        self.store(self.base + 24, center)
        self.store(OFFSET, offsets)
        self.events.extend(struct.pack("<5I", SSB_BUILD, link, STACK, self.base, index))
        self.events.extend(IDLES)
        self.store(READY, 1, 2)

    def fm(self, index, first, second):
        mode = self.load(self.base, 2)
        count = self.load(FM_COUNTS + 2 * index, 2)
        b = self.load(FM_B + 4 * index)
        a = self.load(FM_A + 4 * index)
        self.cache(mode, index)
        self.store(first, count, 2)
        self.store(first + 4, b)
        self.store(SELECTOR, index, 2)
        self.store(first + 12, a)
        self.store(second + 4, b)
        self.store(second, count, 2)
        self.store(second + 12, a)
        self.events.extend(
            struct.pack("<6I", STAGE_LOAD, 0x1180281A, STACK, self.base, second, FM_B)
        )

    def am(self, index, first, second):
        mode = self.load(self.base, 2)
        b = self.load(AM_B + 4 * index)
        count = self.load(AM_COUNTS + 2 * index, 2)
        a = self.load(AM_A + 4 * index)
        self.cache(mode, index)
        self.store(first + 4, b)
        changed = self.load(first + 4) != self.load(first + 8)
        self.store(second, count, 2)
        self.store(second + 4, b)
        self.store(first + 12, a)
        self.store(second + 12, a)
        self.store(first, count, 2)
        if changed:
            self.store(first + 8, b)
            lead = self.load(b)
            self.store(SELECTOR, index, 2)
            self.expand(first, lead, count, first_bank=True)
            self.load(first + 4)
        else:
            self.store(SELECTOR, index, 2)
        if self.load(second + 8) != self.load(second + 4):
            self.store(second + 8, b)
            self.expand(second, self.load(b), count, first_bank=False)

    def expand(self, bank, lead, count, *, first_bank):
        # The first triple copies three words. The two banks schedule the
        # count reload on opposite sides of the middle word's store.
        src = self.load(bank + 4)
        self.store(bank + 16, lead)
        if first_bank:
            tail = self.load(bank + 4)
            self.load(bank, 2)
        middle = self.load(src + 4)
        if not first_bank:
            tail = self.load(bank + 4)
        self.store(bank + 20, middle)
        if not first_bank:
            self.load(bank, 2)
        self.store(bank + 24, self.load(tail + 8))
        for stage in range(1, count):
            dst = bank + 16 + 12 * stage
            self.store(dst, bits(1.0))
            src = self.load(bank + 4)
            self.store(dst + 4, self.load(src + 4 * (stage + 2)))
            self.store(dst + 8, bits(1.0))
            self.load(bank, 2)

    def clear_histories(self):
        for offset in range(0, 384, 8):
            for start in (self.base + 628, self.base + 1616):
                for i in range(8):
                    self.store(start + offset + i, 0, 1)
            self.store(STAGES + offset, 0, 8)
        self.store(self.base + 32, 0)
        self.store(READY, 1, 2)
        self.store(self.base + 2012, 0)
        self.events.extend(IDLES)
        self.store(self.base + 1020, 0)

    def select(self, command, mode, width, old=999, matches=None):
        address = COMMANDS + 2 * command
        self.put(address, width)
        self.put(self.base, mode)
        self.put(self.base + 2 + 2 * mode, old)
        self.events.extend(struct.pack("<H", old))
        if matches is not None:
            for bank in (0, 1):
                previous = width if matches & (1 << bank) else 1
                ptr = struct.unpack_from("<I", self.ram, AM_B - START + 4 * previous)[0]
                descriptor = self.base + 36 + 988 * bank
                self.put(descriptor, 15)
                self.put(descriptor + 8, ptr, 4)
        raw = self.load(address, 2)
        if command in SSB:
            self.sideband(command, min(raw, 20))
        else:
            first, second = self.base + 36, self.base + 1024
            if command == FM:
                self.fm(min(raw, 1), first, second)
            else:
                self.am(min(raw, 3), first, second)
            self.clear_histories()
        return self.events + self.snapshot()


def width_trials(tables):
    image = width_tables(tables)
    for command, mode, limit in ((USB, 0, 20), (LSB, 1, 20), (FM, 6, 1), (AM, 5, 3)):
        for seed in (0, 0x5A5A5A5A):
            for width in (*range(limit + 2), 256, 999, 32767, 32768, 65535):
                yield WidthTrial(image, seed).select(command, mode, width)
            base = FILTER + (4096 if seed else 0)
            for slot in range(10):
                for old in (1, 999):
                    yield WidthTrial(image, seed, base).select(command, slot, 1, old)
            if command == AM:
                for width in (0, 2):
                    for mask in range(4):
                        yield WidthTrial(image, seed, base).select(
                            AM, mode, width, matches=mask
                        )


def check_rx_if_width(actual, tables):
    pos = 0
    for i, expected in enumerate(width_trials(tables)):
        if actual[pos : pos + len(expected)] != expected:
            raise ValueError(f"unexpected RX IF width trial {i}")
        pos += len(expected)
    if pos != len(actual):
        raise ValueError("extra RX IF width data")
