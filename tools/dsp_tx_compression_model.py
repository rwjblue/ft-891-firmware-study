"""DSP 02-05 four-sample speech compression and finite divf trials."""

import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_gain_math_model import root_events, value
from tools.dsp_meter_model import bits
from tools.dsp_tx_processor_model import MAIN_BLOCK, STATE

SP = STACK - 384 - 56
ROOT_LINK, DIV_LINK = 0x1180A234, 0x1180A284
QUIET = (0, 0, 0, 0)
BLOCKS = (
    QUIET,
    (1, 0, 0, 0),
    (0.125, -0.25, 0.375, -0.5),
    (0.13, -0.2, 0.07, 0.01),
    QUIET,
    QUIET,
    QUIET,
)


def divide(numerator, divisor):
    """Bounded normal trials, not a general IEEE division implementation."""
    numerator, divisor = f32(numerator), f32(divisor)
    if not (0.1 <= abs(numerator) <= 7 and 0.125 <= abs(divisor) <= 7):
        raise ValueError("outside TX division trials")
    return refined_division(numerator, divisor)


def refined_division(numerator, divisor):
    """0x11816fe0 on the finite binary32 pairs reached by TX and APF."""
    # Keep eight fraction bits in the initial reciprocal. Each refinement
    # rounds both products and the subtraction independently.
    reciprocal = value(bits(1 / divisor) & ~0x7FFF)
    for _ in range(2):
        reciprocal = f32(reciprocal * f32(2 - f32(divisor * reciprocal)))
    return f32(numerator * reciprocal)


class Compression:
    def __init__(self, seed, copy, edge=None):
        self.seed = seed
        self.copy = copy
        self.block = MAIN_BLOCK + (16 if copy else 0)
        limit = f32(0.106) if edge is None else value(bits(0.6) + edge)
        self.ram = bytearray(
            struct.pack(
                "<IHH10fHH7fII",
                seed ^ (STATE - 4),
                37,
                37,
                2,
                0.5,
                0.125,
                0.125,
                0,
                1,
                1,
                0,
                limit,
                0,
                1,
                0 if edge is None else 6,
                *([0 if edge is None else 0.25] * 7),
                seed ^ (STATE + 76),
                seed ^ (STATE + 80),
            )
        )

    def load(self, offset, size=4):
        data = int.from_bytes(self.ram[4 + offset : 4 + offset + size], "little")
        access(self.events, STATE + offset, data, size)
        return value(data) if size == 4 else data

    def write(self, address, data, size=4):
        access(self.events, STORE | address, data, size)

    def store(self, offset, number, size=4):
        data = bits(number) if size == 4 else number
        self.write(STATE + offset, data, size)
        self.ram[4 + offset : 4 + offset + size] = data.to_bytes(size, "little")

    def envelope(self, sample, saved):
        slot = self.load(46, 2)
        amplified = f32(sample * self.load(4))
        next_slot = (self.load(46, 2) + 1) % 7
        self.store(48 + 4 * slot, amplified)
        energy = 0.0
        for i in range(7):
            x = self.load(48 + 4 * ((next_slot + i) % 7))
            energy = f32(energy + f32(x * x))
        # The wrap path reads slot zero before committing the new index.
        if next_slot:
            self.store(46, next_slot, 2)
        delayed = self.load(48 + 4 * next_slot)
        access(self.events, SP - 60, bits(1 / 7))
        if not next_slot:
            self.store(46, next_slot, 2)
        mean = bits(energy * f32(1 / 7))
        self.events.extend(struct.pack("<II", ROOT_LINK, mean))
        root = root_events(self.events, self.write, mean, SP - 64, saved)
        self.events.extend(struct.pack("<I", root))
        access(self.events, SP - 56, bits(2.4))
        level = f32(value(root) * f32(2.4))
        limit = self.load(36)
        self.store(20, level)
        target = 1.0
        if level > limit:
            target = divide(limit, level)
            self.events.extend(struct.pack("<Ifff", DIV_LINK, limit, level, target))
        return delayed, target

    def window(self, samples):
        if len(samples) != 4:
            raise ValueError("expected four TX samples")
        self.events = bytearray()
        if self.copy:
            struct.pack_into("<f", self.ram, 4 + 24, 0)
        blocks = bytearray().join(
            struct.pack("<I", self.seed ^ a)
            for a in range(MAIN_BLOCK - 4, MAIN_BLOCK + 36, 4)
        )
        start = self.block - MAIN_BLOCK + 4
        struct.pack_into("<4f", blocks, start, *samples)

        def reg(offset):
            return self.seed ^ offset if self.seed else 0

        link = 0x1180A540 if self.copy else 0x1180A6D4
        saves = [(SP, 0x11835D28, 4)]
        for i, low in enumerate((0x38, 0x1030, 0x30, 0x1028, 0x28), 1):
            saves.append((SP - 8 * i, reg(low + 4) << 32 | reg(low), 8))
        saves.append((SP - 48, link << 32 | reg(0x1008), 8))
        for save in saves:
            self.write(*save)
        self.write(SP - 56, bits(2.4))
        self.write(SP - 60, bits(1 / 7))
        # Each root saves the previous target and unclamped gain candidate
        # in B10:B11 after the first iteration.
        b10, b11 = reg(0x1028), bits(1)
        access(self.events, self.block, bits(samples[0]))
        for i, sample in enumerate(samples):
            delayed, target = self.envelope(
                f32(sample), (STATE + 48, bits(1), b10, b11)
            )
            previous = self.load(24)
            if target < previous:
                self.store(32, target)
                self.store(16, f32(1 - target) * self.load(12))
                candidate = target
            else:
                candidate = f32(previous + self.load(16))
                self.store(32, target)
            gain = min(1, candidate)
            held = self.load(28)
            self.store(24, gain)
            b10, b11 = bits(target), bits(candidate)
            output = bits(delayed * gain)
            self.write(self.block + 4 * i, output)
            struct.pack_into("<I", blocks, start + 4 * i, output)
            # The following input is read before any held-minimum store.
            if i < 3:
                access(self.events, self.block + 4 * (i + 1), bits(samples[i + 1]))
            if gain < held:
                self.store(28, gain)
        for save in reversed(saves):
            access(self.events, *save)
        return self.events + self.ram + blocks


def compression_trials():
    for seed in (0, 0x5A5A5A5A):
        for numerator in (1, -1, 0.106, 0.5, 3, -7):
            for divisor in (0.125, -0.5, 0.75, 1, 1.1, 2.4, 3, 7):
                yield struct.pack("<f", divide(numerator, divisor))
        for copy in (False, True):
            state = Compression(seed, copy)
            for samples in BLOCKS:
                yield state.window(samples)
            for edge in (-1, 0, 1):
                yield Compression(seed, copy, edge).window((0.125,) * 4)


def check_tx_compression(data):
    offset = 0
    for i, record in enumerate(compression_trials()):
        if data[offset : offset + len(record)] != record:
            raise ValueError(f"unexpected TX compression record {i}")
        offset += len(record)
    if offset != len(data):
        raise ValueError("extra TX compression records")
