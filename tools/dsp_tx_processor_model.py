"""DSP 02-05 TX speech processor setup and four-sample paths before compression."""

import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_meter_model import bits

STATE, GAIN, LEVEL = 0x11832B58, 0x11832BA8, 0x118320B8
INIT, UPDATE, MAIN, COPY = 0x1180A044, 0x11809E00, 0x1180A544, 0x1180A3AC
COMPRESS, RESTORE = 0x1180A0C4, 0x11817360
MAIN_BLOCK = STACK - 384 + 264
LINKS = {
    UPDATE: (0x11809EF4, 0x11809F0C, 0x11809F50),
    MAIN: (0x1180A638, 0x1180A654, 0x1180A696),
    COPY: (0x1180A4AC, 0x1180A4C8, 0x1180A50A),
}
WORDS = (0, 1, 37, 99, 100, 101, 256, 999, 0x7FFF, 0x8000, 0x8001, 0x8065, 0xFFFF, 0)


class Processor:
    def __init__(self, seed, tables):
        if len(tables.get(GAIN, b"")) != 202:
            raise ValueError("missing or malformed TX processor gain table")
        self.gain = struct.unpack("<101H", tables[GAIN])
        self.seed = seed
        fill = seed or 0xA5A5A5A5
        self.ram = bytearray()
        for address in range(STATE - 4, GAIN, 4):
            self.ram.extend(struct.pack("<I", fill ^ address))

    def reg(self, offset):
        return self.seed ^ offset if self.seed else 0

    def load(self, events, offset):
        value = struct.unpack_from("<H", self.ram, offset + 4)[0]
        access(events, STATE + offset, value, 2)
        return value

    def store(self, events, offset, value, size=4):
        access(events, STORE | (STATE + offset), value, size)
        self.ram[4 + offset : 4 + offset + size] = value.to_bytes(size, "little")

    def initialize(self, events):
        access(events, STORE | STACK, 0x11800000)
        self.store(events, 0, 999, 2)
        for offset in (24, 28, 20, 32):
            self.store(events, offset, bits(1) if offset in (24, 28) else 0)
        self.store(events, 2, 0, 2)
        self.store(events, 44, 0, 2)
        self.store(events, 36, bits(0.106))
        self.store(events, 40, 0)
        for offset in (48, 56, 64):
            self.store(events, offset, 0, 8)
        self.store(events, 72, 0)
        self.store(events, 46, 0, 2)

    def parameters(self, events, entry, word):
        copy = entry == COPY
        if copy:
            access(events, LEVEL, word, 2)
        cached = self.load(events, 0)
        if copy:
            self.store(events, 24, 0)
        else:
            access(events, LEVEL, word, 2)
        # Unsigned cache vs signed command. A high-bit word misses again.
        signed = word - 65536 if word & 0x8000 else word
        if cached == signed:
            return False, entry != UPDATE and self.load(events, 44) != 0

        access(events, LEVEL, word, 2)
        level = min(word & 0x7FFF, 100)
        if copy:
            self.store(events, 2, level, 2)
            self.store(events, 0, word, 2)
        else:
            self.store(events, 0, word, 2)
            self.store(events, 2, level, 2)
        if level:
            power_link, reciprocal, scale = LINKS[entry]
            exponent = f32(level * f32(0.12)) * f32(0.05)
            # Supplied helper outputs vary independently of their verified inputs.
            power = 8.0 if self.seed else 2.0
            events.extend(struct.pack("<If", power_link, exponent))
            self.store(events, 4, bits(power))
            events.extend(struct.pack("<Iff", reciprocal, 1, power))
            index = self.load(events, 2)
            gain = self.gain[index]
            access(events, GAIN + 2 * index, gain, 2)
            self.store(events, 8, bits(power + 1))
            events.extend(struct.pack("<Iff", scale, 1, 2 * gain))
            self.store(events, 12, bits(power + 2))
            self.store(events, 16, bits(power + 2))
            self.store(events, 36, bits(0.106))
        self.store(events, 44, int(level != 0), 2)
        return True, level != 0

    def run(self, entry, word, gate=None):
        events = bytearray()
        if gate is not None:
            struct.pack_into("<H", self.ram, 4 + 44, gate)
        if entry in (INIT, UPDATE):
            if entry == INIT:
                self.initialize(events)
            sp = STACK - 8 if entry == INIT else STACK
            saved = (
                (sp, self.reg(0x2C), 4),
                (sp - 8, self.reg(0x102C) << 32 | self.reg(0x1028), 8),
                (sp - 16, self.reg(0x28), 4),
            )
            for addr, value, size in saved:
                access(events, STORE | addr, value, size)
            self.parameters(events, UPDATE, word)
            for addr, value, size in reversed(saved):
                access(events, addr, value, size)
            if entry == INIT:
                access(events, STACK, 0x11800000)
            return events + self.ram

        copy = entry == COPY
        sp = STACK - 384
        link = 0x1180BA2C if copy else 0x1180BA38
        access(events, STORE | sp, 0x11835D28)
        for i, low in enumerate((0x38, 0x1030, 0x30, 0x1028, 0x28), 1):
            pair = self.reg(low + 4) << 32 | self.reg(low)
            access(events, STORE | (sp - 8 * i), pair, 8)
        access(events, STORE | (sp - 48), link << 32 | self.reg(0x1008), 8)
        changed, active = self.parameters(events, entry, word)
        if active:
            # B4 and B6 are register observations, not assumed formal arguments.
            a4 = MAIN_BLOCK + (16 if copy else 0)
            b4 = STATE + 36 if changed else STATE + (0 if copy else 44)
            b6 = STATE + 16 if changed else self.reg(0x1018)
            resume = 0x1180A540 if copy else 0x1180A6D4
            events.extend(struct.pack("<5I", COMPRESS, resume, a4, b4, b6))
        else:
            events.extend(
                struct.pack("<II", RESTORE, 0x1180A544 if copy else 0x1180A6D8)
            )
        step = -0.125 if self.seed else 0.25
        blocks = struct.pack("<8f", *(i * step for i in range(-3, 5)))
        return events + self.ram + blocks


def processor_trials(tables):
    states = [Processor(seed, tables) for seed in (0, 0x5A5A5A5A)]
    for state in states:
        for word in (999, 37, 0):
            yield state.run(INIT, word)
    for entry in (UPDATE, MAIN, COPY):
        for state in states:
            for word in WORDS:
                yield state.run(entry, word)
                gate = 0 if entry != UPDATE and word == 37 else None
                yield state.run(entry, word, gate)
            if entry != UPDATE:
                for gate in (2, 0x8000, 0):
                    yield state.run(entry, 0, gate)


def check_tx_processor(data, tables):
    offset = 0
    for i, record in enumerate(processor_trials(tables)):
        if data[offset : offset + len(record)] != record:
            raise ValueError(f"unexpected TX processor record {i}")
        offset += len(record)
    if offset != len(data):
        raise ValueError("extra TX processor records")
