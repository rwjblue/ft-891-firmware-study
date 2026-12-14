"""DSP 02-05 TX EQ: ordered data accesses, supplied math and real in-place sections."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_cascade_model import biquad
from tools.dsp_meter_model import bits

STATE, COMMAND, GAIN = 0x11832D60, 0x118320C4, 0x118327D0
BLOCK = STACK - 384 + 264
INIT_LINKS = (0x11811284, 0x1181128A, 0x11811290)
RUN_LINKS = (0x118112E0, 0x118112F0, 0x11811302)
SECTION_LINKS = (0x11811338, 0x11811368, 0x11811394)


def signed(word):
    return word - 65536 if word & 0x8000 else word


class TxEq:
    def __init__(self, seed, tables):
        if len(tables.get(GAIN, b"")) != 324:
            raise ValueError("missing or malformed TX EQ gain table")
        self.gains = struct.unpack("<81f", tables[GAIN])
        self.seed = seed
        fill = seed or 0xA5A5A5A5
        self.ram = bytearray()
        for addr in range(STATE - 4, STATE + 220, 4):
            self.ram.extend(struct.pack("<I", fill ^ addr))
        self.blocks = bytearray(struct.pack("<I", fill ^ (BLOCK - 4)) + bytes(32))
        self.blocks.extend(struct.pack("<I", fill ^ (BLOCK + 32)))

    def load(self, offset, size=2):
        value = int.from_bytes(self.ram[4 + offset : 4 + offset + size], "little")
        access(self.events, STATE + offset, value, size)
        return value

    def store(self, offset, value, size=2):
        access(self.events, STORE | (STATE + offset), value, size)
        self.ram[4 + offset : 4 + offset + size] = value.to_bytes(size, "little")

    def initialize(self):
        # Three interleaved records, not a clear of the 216-byte buffer.
        for offset in (
            2,
            148,
            4,
            80,
            146,
            152,
            12,
            16,
            8,
            0,
            156,
            92,
            144,
            74,
            84,
            88,
            72,
            76,
            160,
            164,
            20,
        ):
            field = offset % 72
            if 8 <= field <= 16:
                self.store(offset, bits(9999), 4)
            else:
                self.store(offset, 0 if field == 20 else 9999)

    def load_float(self, offset):
        return struct.unpack("<f", self.load(offset, 4).to_bytes(4, "little"))[0]

    def coefficients(self, base):
        level = signed(self.load(base + 2))
        if not -40 <= level <= 40:
            raise ValueError("TX EQ gain outside the tested table")
        freq = self.load_float(base + 8)
        gain = self.gains[40 + level]
        access(self.events, GAIN + 4 * (40 + level), bits(gain))
        self.store(base + 12, bits(gain), 4)
        width = self.load_float(base + 16)
        angle = f32(f32(freq * f32(math.tau)) * f32(1 / 12000))
        divisor = f32(2 * width * min(1, gain))
        # Controlled results, not division or cosine implementations.
        ratio, pole, cosine = (0.125, 0.375, -0.25) if self.seed else (0.375, 0.25, 0.5)
        self.events.extend(struct.pack("<Iff", 0x11810FF0, angle, divisor))
        self.events.extend(struct.pack("<Iff", 0x11811004, 1 - ratio, 1 + ratio))
        self.events.extend(struct.pack("<If", 0x1181100C, angle))
        middle = f32(-cosine * (1 + pole))
        change = f32(f32(gain - 1) * (1 - pole) / 2)
        for offset, pair in (
            (56, (1, middle)),
            (64, (pole, 0)),
            (48, (pole - change, 0)),
            (40, (1 + change, middle)),
        ):
            for i, byte in enumerate(struct.pack("<2f", *pair)):
                self.store(base + offset + i, byte, 1)

    def update(self, band, words, link):
        base = 72 * band
        self.events.extend(struct.pack("<III", link, STATE + base, 0x5C + 3 * band))

        def command(field):
            i = 3 * band + field
            value = words[i] & 0xFFFF
            access(self.events, COMMAND + 2 * i, value, 2)
            return signed(value)

        refresh = False
        if self.load(base) != command(0):
            self.store(base, command(0) & 0xFFFF)
            value = self.load(base)
            self.store(base + 20, int(value != 0))
            if value:
                self.store(base + 8, bits(100 * value), 4)
                refresh = True
        level = signed(self.load(base + 2)) != command(1)
        if level:
            db = command(1)
        width = command(2) != self.load(base + 4)
        if width:
            bw = command(2)
        if level:
            self.store(base + 2, db & 0xFFFF)
            db = signed(self.load(base + 2))
        if width:
            self.store(base + 4, bw & 0xFFFF)
            bw = self.load(base + 4)
        if level:
            self.store(base + 12, bits(db), 4)
        if width:
            self.store(base + 16, bits(bw or 0.5), 4)
        if refresh or level or width:
            self.coefficients(base)

    def section(self, band):
        base = 72 * band
        self.events.extend(struct.pack("<I", SECTION_LINKS[band]))
        samples = struct.unpack_from("<4f", self.blocks, 4)
        b = struct.unpack_from("<3f", self.ram, 4 + base + 40)
        a = struct.unpack_from("<2f", self.ram, 4 + base + 60)
        history = struct.unpack_from("<2f", self.ram, 4 + base + 24)
        output, saved = biquad(samples, b, a, history)

        def read_pair(offset):
            for i in range(8):
                if offset is None:
                    access(self.events, BLOCK + i, self.blocks[4 + i], 1)
                else:
                    self.load(base + offset + i, 1)

        def write_pair(first):
            for i in (first, first + 1):
                access(self.events, STORE | (BLOCK + 4 * i), bits(output[i]))
                struct.pack_into("<f", self.blocks, 4 + 4 * i, output[i])

        # The packet model splits unaligned doubleword accesses into bytes.
        read_pair(None)
        read_pair(40)
        self.load(base + 40, 4)
        access(self.events, BLOCK, bits(samples[0]))
        read_pair(24)
        self.load(base + 60, 4)
        read_pair(None)
        read_pair(60)
        write_pair(0)
        read_pair(None)
        read_pair(44)
        for i in (2, 3):
            access(self.events, BLOCK + 4 * i, bits(samples[i]))
        write_pair(2)
        self.store(base + 24, bits(saved[0]), 4)
        self.load(base + 48, 4)
        self.load(base + 64, 4)
        self.store(base + 28, bits(saved[1]), 4)

    def block(self, words, *, init=False, gates=()):
        self.events = bytearray()
        for i, gate in enumerate(gates):
            struct.pack_into("<H", self.ram, 4 + 72 * i + 20, gate)
        step = -0.125 if self.seed else 0.25
        struct.pack_into("<8f", self.blocks, 4, *(i * step for i in range(-3, 5)))
        if init:
            self.initialize()
        for band, link in enumerate(INIT_LINKS if init else RUN_LINKS):
            self.update(band, words, link)
        if init:
            for first in (24, 32):
                for band in (2, 0, 1):
                    for i in range(8):
                        self.store(72 * band + first + i, 0, 1)
        else:
            for band in range(3):
                if self.load(72 * band + 20):
                    self.section(band)
        return self.events + self.ram + self.blocks


def eq_trials(tables):
    sentinel, off = (9999,) * 9, (0,) * 9
    active = (1, -6, 0, 5, 0, 2, 17, 4, 3)
    changes = (2, -6, 0, 5, 2, 2, 17, 4, 4)
    skip = (2, -6, 0, 0, 2, 2, 17, 4, 4)
    limits = (0x8000, -40, 1, 2, -1, 0x8000, 0xFFFF, 40, 0xFFFF)
    for seed in (0, 0x5A5A5A5A):
        eq = TxEq(seed, tables)
        yield eq.block(sentinel, init=True)
        yield eq.block(sentinel)
        yield eq.block(active, init=True)
        for words in (active, active, changes, changes, skip, skip):
            yield eq.block(words)
        yield eq.block(skip, gates=(0, 2, 0x8000))
        for words in (off, off, limits, limits):
            yield eq.block(words)
        yield eq.block(sentinel, init=True)
        yield eq.block(off, init=True)


def check_tx_eq(data, tables):
    offset = 0
    for i, expected in enumerate(eq_trials(tables)):
        if data[offset : offset + len(expected)] != expected:
            raise ValueError(f"unexpected TX EQ record {i}")
        offset += len(expected)
    if offset != len(data):
        raise ValueError("extra TX EQ records")
