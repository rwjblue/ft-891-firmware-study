"""DSP 02-05 RX AGC state and ordered command-cache accesses, before gain processing."""

import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_meter_model import bits

AGC, ATTEN, ADC = 0x11832FA8, 0x11835D8C, 0x11835E68
COMMAND = 0x11832084
WINDOWS = ((AGC - 4, 0x90), (ATTEN - 4, 16), (ADC - 4, 12))
CONTROLS = (
    (999, 999, 999),
    (0, 0, 0),
    (1, 0, 0),
    (1, 254, 0),
    (1, 254, 256),
    (1, 255, 255),
    (0x7FFF, 256, 254),
    (0x8000, 0x8001, 0xFFFF),
    (0xFFFF, 0xFFFF, 0x8000),
)


class AgcState:
    def __init__(self, seed):
        self.seed = seed
        self.ram = bytearray(ADC + 8 - (AGC - 4))
        fill = 0x5A5A5A5A if seed else 0xA5A5A5A5
        for start, length in WINDOWS:
            for address in range(start, start + length, 4):
                struct.pack_into("<I", self.ram, address - AGC + 4, fill ^ address)

    def image(self):
        return b"".join(
            self.ram[start - AGC + 4 : start - AGC + 4 + length]
            for start, length in WINDOWS
        )

    def store(self, events, address, value, size=4):
        access(events, STORE | address, value, size)
        offset = address - AGC + 4
        self.ram[offset : offset + size] = value.to_bytes(size, "little")

    def reg(self, offset):
        return self.seed ^ offset if self.seed else 0

    def initialize(self):
        events = bytearray()
        access(events, STORE | STACK, self.reg(44))
        access(events, STORE | (STACK - 4), self.reg(40))
        # Aligned memset clears eight pairs of doublewords, then eight bytes.
        for offset in range(0, 128, 8):
            self.store(events, AGC + offset, 0, 8)
        for offset in range(128, 136):
            self.store(events, AGC + offset, 0, 1)
        self.store(events, AGC + 4, 999, 2)
        self.store(events, AGC, 999, 2)
        access(events, STACK - 4, self.reg(40))
        self.store(events, AGC + 0x50, 999, 2)
        self.store(events, AGC + 0x54, bits(1 / 60))
        self.store(events, AGC + 0x48, bits(127))
        self.store(events, AGC + 0x5E, 999, 2)
        self.store(events, AGC + 0x38, bits(1))
        self.store(events, AGC + 0x64, bits(1))
        self.store(events, AGC + 12, 999, 2)
        access(events, STACK, self.reg(44))
        return events + self.image()

    def reset(self):
        events = bytearray()
        for address in (ADC, AGC + 0x1C, AGC + 0x28):
            self.store(events, address, 0)
        self.store(events, AGC + 2, 20, 2)
        return events + self.image()

    def update(self, words):
        events = bytearray()
        comparisons = bytearray()
        access(events, STORE | STACK, 0x11835D28)
        for i, low in enumerate((0x38, 0x1030, 0x30, 0x1028, 0x28), 1):
            pair = self.reg(low + 4) << 32 | self.reg(low)
            access(events, STORE | (STACK - 8 * i), pair, 8)
        access(events, STORE | (STACK - 48), 0x11800000 << 32 | self.reg(0x1008), 8)

        for i, offset in enumerate((0, 4, 12)):
            cache = AGC + offset
            command = COMMAND + 2 * i
            old = struct.unpack_from("<H", self.ram, offset + 4)[0]
            word = words[i]
            signed = word - 0x10000 if word & 0x8000 else word
            comparisons.extend(struct.pack("<Ii", old, signed))
            access(events, cache, old, 2)
            access(events, command, word, 2)
            if old != signed:
                access(events, command, word, 2)
            if i == 0:
                access(events, STORE | (STACK - 68), self.reg(16))
            if old == signed:
                continue
            if i == 1:
                self.store(events, ATTEN, word, 2)
            self.store(events, cache, word, 2)
            if i:
                # Unsigned reread, opposite slopes. Check the actual link and
                # binary32 input before accounting for each supplied result.
                delta = word - 255 if i == 1 else 255 - word
                link = 0x11807AD4 if i == 1 else 0x11807B2C
                events.extend(struct.pack("<If", link, delta * f32(0.025)))
                result = 2.0 if i == 1 else 4.0 * f32(0.01)
                self.store(events, cache + 4, bits(result))
        return events + comparisons + self.image()


def agc_trials():
    for seed in (0, 0x5A5A5A5A):
        dirty = AgcState(seed)
        yield dirty.reset()
        yield dirty.reset()
        state = AgcState(seed)
        yield state.initialize()
        yield state.initialize()
        for words in CONTROLS:
            yield state.update(words)
            yield state.update(words)
        yield state.reset()
        yield state.reset()


def check_agc(actual):
    pos = 0
    for i, record in enumerate(agc_trials()):
        if actual[pos : pos + len(record)] != record:
            raise ValueError(f"unexpected AGC state record {i}")
        pos += len(record)
    if pos != len(actual):
        raise ValueError("extra AGC state records")
