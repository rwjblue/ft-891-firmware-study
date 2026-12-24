"""DSP 02-05 linked CW APF updates (remaining legacy Python model until Batch 2)."""

import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_meter_model import bits
from tools.dsp_rts_tangent_model import APF_ANGLES, tangent_events, tangent_table
from tools.dsp_tx_compression_model import refined_division

CONTROL, COMMAND = 0x1182B0A0, 0x118320DE
RETURN = 0x11800000

LINKED_WORDS = (
    0,
    1,
    1,
    2,
    11,
    12,
    299,
    300,
    301,
    899,
    900,
    901,
    1199,
    1200,
    1201,
    0xFFF,
    0xFFF,
    0,
    1,
    0x1000,
    0x1000,
    0x8001,
    0xFFFF,
    0,
)


class LinkedApf:
    def __init__(self, seed, table):
        self.seed = seed
        self.table = table
        self.control = bytearray([0x5A if seed else 0xA5]) * 120

    def reg(self, offset):
        return self.seed ^ offset if self.seed else 0

    def call(self, *args):
        self.events.extend(struct.pack(f"<{len(args)}I", *args))

    def load(self, address):
        if address == COMMAND:
            value = self.word
        else:
            value = struct.unpack_from("<H", self.control, address - CONTROL + 4)[0]
        access(self.events, address, value, 2)
        return value

    def store(self, address, value=0, size=2):
        access(self.events, STORE | address, value, size)
        offset = address - CONTROL + 4
        self.control[offset : offset + size] = value.to_bytes(size, "little")

    def store_pair(self, offset, first, second):
        for i, byte in enumerate(struct.pack("<ff", first, second)):
            self.store(CONTROL + offset + i, byte, 1)

    def save(self, sp, link):
        saved = [(sp, 0x11835D28, 4)]
        for i, low in enumerate((0x38, 0x1030, 0x30, 0x1028, 0x28), 1):
            lo, hi = self.reg(low), self.reg(low + 4)
            saved.append((sp - 8 * i, hi << 32 | lo, 8))
        saved.append((sp - 48, link << 32 | self.reg(0x1008), 8))
        for address, value, size in saved:
            access(self.events, STORE | address, value, size)
        return saved

    def restore(self, saved):
        for slot in reversed(saved):
            access(self.events, *slot)

    def update(self, word):
        self.word = word
        self.events = bytearray()
        saved = self.save(STACK, RETURN)
        loaded, cached = self.load(COMMAND), self.load(CONTROL)
        if loaded != cached:
            self.store(CONTROL, self.load(COMMAND))
            if 0 < loaded < 4096:
                width = 10 * self.word
                self.store(CONTROL + 4, bits(width), 4)
                self.store(CONTROL + 110)
                registers = (
                    CONTROL,
                    self.reg(44),
                    self.reg(48),
                    CONTROL + 110,
                    self.reg(56),
                    self.reg(60),
                    self.reg(0x1028),
                    self.reg(0x102C),
                    self.reg(0x1030),
                    RETURN,
                )
                t = tangent_events(
                    self.events,
                    APF_ANGLES[self.word],
                    self.table,
                    self.seed,
                    STACK - 56,
                    0x11805CE8,
                    registers,
                )
                self.store(CONTROL + 8, bits(t), 4)
                square = f32(t * t)
                gain = f32(t * f32(1000 / 30))
                loss = f32(t * f32(1 / 30))
                denominator = f32(f32(1 + loss) + square)
                numerators = (
                    f32(f32(1 + gain) + square),
                    f32(2 * (square - 1)),
                    f32(1 - f32(square + gain)),
                    f32(f32(1 - loss) + square),
                )
                links = (0x11805D30, 0x11805D4C, 0x11805D68, 0x11805D84)
                results = []
                for link, num in zip(links, numerators, strict=True):
                    result = refined_division(num, denominator)
                    self.call(link, bits(num), bits(denominator), bits(result))
                    results.append(result)
                a, b, c, d = results
                self.store(CONTROL + 36, bits(d), 4)
                self.store_pair(28, 1, b)
                scale = f32(0.001)
                self.store(CONTROL + 20, bits(c * scale), 4)
                self.store_pair(12, a * scale, b * scale)
                for offset in range(44, 108):
                    self.store(CONTROL + offset, 0, 1)
                self.store(CONTROL + 108, 1)
            else:
                self.store(CONTROL)
        self.restore(saved)
        guards = struct.pack("<2I", self.seed ^ (STACK - 180), self.seed ^ (STACK + 4))
        return self.events + self.control + guards


def apf_linked_trials(table):
    if len(table) != 20:
        raise ValueError("expected linked APF tangent inputs")
    for seed in (0, 0x5A5A5A5A):
        state = LinkedApf(seed, table)
        for word in LINKED_WORDS:
            yield state.update(word)


def check_apf_linked(data, tables):
    table = tangent_table(tables)
    offset = len(table)
    if data[:offset] != table:
        raise ValueError("linked APF inputs do not match decoded tables")
    for i, record in enumerate(apf_linked_trials(table)):
        end = offset + len(record)
        if data[offset:end] != record:
            raise ValueError(f"unexpected linked APF update {i}")
        offset = end
    if offset != len(data):
        raise ValueError("extra linked APF records")
