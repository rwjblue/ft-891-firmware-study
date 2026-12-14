"""DSP 02-05 IF noise blanker: one linked 32-sample runner call at a time."""

import hashlib
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_cascade_model import biquad_access
from tools.dsp_meter_model import bits
from tools.dsp_nb_model import BIQUAD, IDLE, START, STATE, NbState
from tools.dsp_rx_am_model import poison
from tools.dsp_rx_demod_model import boundary

BLOCK, MODE, RETURN = 0x118264A0, 0x1183206E, 0x11800000
SP, FILTERED = STACK - 152, STACK - 144
BP, AP, SAVED = 0x11830F08, 0x11830F18, BIQUAD + 8
WIDTH, FACTOR, DEPTH = STATE + 8, STATE + 12, STATE + 16
RING, WRITE, REPLAY = STATE + 20, 0x11830B6C, 0x11830B6E
COUNT, SUM, REFERENCE = 0x11830B70, 0x11830B74, 0x11830B78
SQUARES, SLOT, TOTAL, POWER, SCALE = (
    0x11830B7C,
    0x11830D34,
    0x11830D38,
    0x11830D3C,
    0x11830D40,
)
DELAY, HEAD, LENGTH, HOLD = 0x11830D44, 0x11830EFC, 0x11830EFE, 0x11830F00


def coefficients(tables):
    for address, size in ((BP, 12), (AP, 8)):
        if len(tables.get(address, b"")) != size:
            raise ValueError(f"missing or malformed NB coefficients at {address:#x}")
        yield address, tables[address]


class NbSamples(NbState):
    def __init__(self, seed, decoded, tables):
        super().__init__(seed, decoded)
        self.seed = seed
        for address, data in coefficients(tables):
            self.ram[address - START : address - START + len(data)] = data
        struct.pack_into("<f", self.ram, POWER - START, 0)

    def prepare(self, config, level):
        # Commit to the whole isolated update, including both idles and all guards.
        return hashlib.sha256(self.update(config, level)).digest()

    def read_float(self, address):
        return struct.unpack("<f", self.load(address, 4).to_bytes(4, "little"))[0]

    def remember(self, sample, square):
        self.store(RING + 4 * self.load(WRITE), bits(sample), 4)
        self.store(WRITE, self.load(WRITE) + 1)
        if self.load(WRITE) == 480:
            self.store(WRITE)
        # Compare in double precision against the *previous* short power.
        if square < 2.5 * self.read_float(POWER):
            if self.load(COUNT) < 480:
                count = self.load(COUNT)
                self.store(SUM, bits(self.read_float(SUM) + square), 4)
                self.store(COUNT, count + 1)
            else:
                # A qualifying sample after 480 publishes the old sum, not its own square.
                self.store(REFERENCE, bits(self.read_float(SUM) / 480), 4)
                self.store(SUM, 0, 4)
                self.store(COUNT)

    def delayed(self, sample, square):
        self.store(SQUARES + 4 * self.load(SLOT), bits(square), 4)
        self.store(SLOT, self.load(SLOT) + 1)
        slot = self.load(SLOT)
        width = self.load(WIDTH)
        if slot >= width:
            self.store(SLOT)
        # A fresh sum in physical slot order, not a running add/subtract.
        total = 0.0
        self.store(TOTAL, 0, 4)
        for i in range(width):
            total = f32(total + self.read_float(SQUARES + 4 * i))
            self.store(TOTAL, bits(total), 4)
        power = self.read_float(SCALE) * self.read_float(TOTAL)
        address = DELAY + 4 * self.load(HEAD)
        self.store(POWER, bits(power), 4)
        delayed = self.read_float(address)
        self.store(address, bits(sample), 4)
        head = self.load(HEAD)
        length = self.load(LENGTH)
        self.store(HEAD, head + 1)
        if self.load(HEAD) >= length:
            self.store(HEAD)
        return delayed

    def output(self, delayed, mode):
        factor = self.read_float(FACTOR)
        threshold = f32(f32(factor * self.read_float(REFERENCE)) * factor)
        if self.read_float(POWER) > threshold:
            width = self.load(WIDTH)
            index = self.load(WRITE) - 1 - 4 * width
            self.store(REPLAY, index & 0xFFFF)
            negative = self.load(REPLAY) & 0x8000
            self.store(HOLD, self.load(WIDTH))
            if negative:
                self.store(REPLAY, index + 480)
        hold = self.load(HOLD)
        if not hold:
            return delayed
        depth = self.load(STATE + 4)
        if depth:
            access(self.events, MODE, mode, 2)
        self.store(HOLD, hold - 1)
        if depth and mode != 5:
            return f32(delayed * self.read_float(DEPTH))
        index = self.load(REPLAY)
        replacement = self.read_float(RING + 4 * index)
        self.store(REPLAY, index + 1)
        if self.load(REPLAY) == 480:
            self.store(REPLAY)
        return replacement

    def process(self, samples, mode):
        out = []
        for i, sample in enumerate(samples):
            access(self.events, FILTERED + 4 * i, bits(sample))
            square = f32(sample * sample)
            self.remember(sample, square)
            value = self.output(self.delayed(sample, square), mode)
            access(self.events, STORE | (BLOCK + 4 * i), bits(value))
            out.append(value)
        return out

    def filter(self, samples):
        self.events.extend(
            boundary(0x11811AA8, 0x118088AA, SP, BLOCK, BP, AP, SAVED, FILTERED, 32)
        )
        filtered, saved = biquad_access(
            self.events,
            BLOCK,
            BP,
            AP,
            SAVED,
            FILTERED,
            samples,
            struct.unpack_from("<3f", self.ram, BP - START),
            struct.unpack_from("<2f", self.ram, AP - START),
            struct.unpack_from("<2f", self.ram, SAVED - START),
        )
        self.events.extend(struct.pack("<IBI", 0x118088AA, 0, SP))
        access(self.events, STORE | (SAVED + 4), bits(saved[1]))
        struct.pack_into("<2f", self.ram, SAVED - START, *saved)
        return filtered

    def block(self, config, level, mode, impulse):
        samples = [float(i == impulse) for i in range(32)]
        stack = bytearray(poison(self.seed, STACK - 160, 168))
        a10, a11, b13 = (
            self.seed ^ r if self.seed else 0 for r in (0x28, 0x2C, 0x1034)
        )
        struct.pack_into("<3I", stack, 152, a10, a11, b13)
        prefix = bytearray()
        access(prefix, STORE | STACK, b13)
        access(prefix, STORE | (STACK - 8), a10 | a11 << 32, 8)
        prefix.extend(boundary(0x11808308, 0x11808870, SP))
        self.update_events(config, level)
        self.events = prefix + self.events
        self.events.extend(struct.pack("<IBI", 0x11808870, 0, SP))
        if self.load(STATE):
            filtered = self.filter(samples)
            struct.pack_into("<32f", stack, 16, *filtered)
            self.events.extend(
                boundary(0x11808500, 0x118088B4, SP, FILTERED, BLOCK, STATE)
            )
            samples = self.process(filtered, mode)
        self.events.extend(struct.pack("<IBI", 0x118088B4, 0, SP))
        access(self.events, STACK - 8, a10 | a11 << 32, 8)
        access(self.events, STACK, b13)
        self.events.extend(IDLE * 2 + boundary(RETURN, RETURN, STACK, a10, a11, b13))
        block = bytearray(poison(self.seed, BLOCK - 8, 144))
        struct.pack_into("<32f", block, 8, *samples)
        command = bytearray(poison(self.seed, MODE - 6, 16))
        struct.pack_into("<H", command, 6, mode)
        return self.events + self.image() + block + stack + command

    def prime_rings(self, head=0):
        struct.pack_into("<H", self.ram, WRITE - START, 479)
        struct.pack_into("<H", self.ram, COUNT - START, 479)
        struct.pack_into("<2f", self.ram, SUM - START, 15, 0.125)
        struct.pack_into("<f", self.ram, POWER - START, 0.25)
        struct.pack_into("<f", self.ram, SQUARES + 20 - START, 0.0625)
        struct.pack_into(
            "<480f", self.ram, RING - START, *(i / 512 for i in range(1, 481))
        )
        struct.pack_into(
            "<110f", self.ram, DELAY - START, *(-i / 128 for i in range(1, 111))
        )
        struct.pack_into("<H", self.ram, HEAD - START, head)


def nb_sample_trials(decoded, tables):
    cold = NbSamples(0, decoded, tables)
    for config, level, pulse in (
        (0, 0x1005, 26),
        (1, 5, -1),
        (1, 0x1005, 26),
        (1, 5, -1),
        (0, 5, 26),
        (0x1001, 5, -1),
    ):
        yield cold.block(config, level, 0, pulse)

    for config, level, mode in (
        (0x1001, 0x1005, 0),
        (0x1001, 0x100A, 0),
        (0x1000, 0x100A, 0),
        (0x1001, 0x100A, 5),
        (0x1001, 0x100A, 0x105),
        (0x1002, 0x100A, 0),
        (0x1011, 0x100A, 0),
        (0x1021, 0x100A, 0),
    ):
        trial = NbSamples(0x5A5A5A5A, decoded, tables)
        yield trial.prepare(config, level)
        trial.prime_rings(109 if config == 0x1021 else 0)
        yield trial.block(config, level, mode, 6)

    carry = NbSamples(0x5A5A5A5A, decoded, tables)
    yield carry.prepare(0x1001, 0x100A)
    carry.prime_rings()
    yield carry.block(0x1001, 0x100A, 5, 24)
    yield carry.block(0x1001, 0x100A, 0, -1)

    # First vary only the long reference, then only the previous short power.
    for reference in (True, False):
        for delta in (-1, 0, 1):
            edge = NbSamples(0x5A5A5A5A, decoded, tables)
            yield edge.prepare(0x1001, 0x1007)
            struct.pack_into("<f", edge.ram, SAVED - START, 1 if reference else 1.25)
            if reference:
                struct.pack_into("<I", edge.ram, REFERENCE - START, 0x3D2B7A66 + delta)
                struct.pack_into("<f", edge.ram, POWER - START, 0.4)
            else:
                struct.pack_into("<H", edge.ram, COUNT - START, 480)
                struct.pack_into("<2f", edge.ram, SUM - START, 15, 0.125)
                struct.pack_into("<I", edge.ram, POWER - START, bits(0.625) + delta)
            struct.pack_into("<f", edge.ram, DELAY - START, -0.5)
            yield edge.block(0x1001, 0x1007, 0, -1)


def nb_sample_tables(decoded, tables):
    # Only the selected entries, independently read from the verified image.
    return (
        b"".join(data for _, data in coefficients(tables))
        + b"".join(decoded[0x1EAD8 + 4 * i : 0x1EADC + 4 * i] for i in (5, 7, 10))
        + decoded[0x1EB28:0x1EB34]
        + decoded[0x1EB38:0x1EB44]
        + decoded[0x1EB48:0x1EB4E]
        + decoded[0x1EB50:0x1EB56]
    )


def check_nb_samples(actual, decoded, tables):
    if actual[:68] != nb_sample_tables(decoded, tables):
        raise ValueError("NB sample tables do not match decoded image")
    pos = 68
    for i, record in enumerate(nb_sample_trials(decoded, tables)):
        if actual[pos : pos + len(record)] != record:
            raise ValueError(f"unexpected NB sample record {i}")
        pos += len(record)
    if pos != len(actual):
        raise ValueError("extra NB sample records")
