"""DSP 02-05 IF noise blanker resets and command caches."""

import struct

from tools.dsp_audio_model import STORE, access
from tools.dsp_meter_model import bits

STATE, BIQUAD = 0x118303D8, 0x11830F20
HISTORY, NEAR = 0x11831DE8, 0x11835E0C
CONFIG, LEVEL = 0x118320EE, 0x118320F0
LEVEL_TABLE, WIDTH_TABLE, DEPTH_TABLE = 0x1181EAD8, 0x1181EB28, 0x1181EB38
START = STATE - 8
WINDOWS = (
    (START, BIQUAD + 72 + 8),
    (HISTORY - 8, HISTORY + 544 + 8),
    (CONFIG - 6, LEVEL + 8),
    (NEAR - 8, NEAR + 20 + 8),
)
IDLE = b"\0"  # Before each of the two isolated post-return advances.


class NbState:
    def __init__(self, seed, decoded):
        self.decoded = decoded
        self.ram = bytearray(WINDOWS[-1][1] - START)
        for start, end in WINDOWS:
            self.ram[start - START : end - START] = bytes(
                0x80 | ((seed ^ address) & 0x7F) for address in range(start, end)
            )

    def image(self):
        return b"".join(self.ram[a - START : b - START] for a, b in WINDOWS)

    def load(self, address, size=2):
        if address < START:
            data, offset = self.decoded, address - 0x11800000
        else:
            data, offset = self.ram, address - START
        value = struct.unpack_from("<H" if size == 2 else "<I", data, offset)[0]
        access(self.events, address, value, size)
        return value

    def store(self, address, value=0, size=2):
        access(self.events, STORE | address, value, size)
        pos = address - START
        self.ram[pos : pos + size] = value.to_bytes(size, "little")

    def clear(self, start, end, size=1):
        for p in range(start, end, size):
            self.store(p, 0, size)

    def history(self):
        self.events = bytearray()
        for offset in (4, 12, 16):
            self.store(NEAR + offset, 0, 4)
        # Two interleaved 256-byte spans. After the first group the third
        # doubleword in the next group retires ahead of the current first.
        for base in range(0, 256, 32):
            if base == 0:
                self.store(HISTORY + 16, 0, 8)
            for offset in (264, 272, 256, 280, 8, 24):
                self.store(HISTORY + base + offset, 0, 8)
            if 0 < base < 224:
                self.store(HISTORY + base + 48, 0, 8)
            self.store(HISTORY + base, 0, 8)
            if base == 0:
                self.store(HISTORY + 48, 0, 8)
        self.store(NEAR, 0, 4)
        self.store(HISTORY + 528, 0, 8)
        self.store(HISTORY + 520, 0, 8)
        self.events.extend(IDLE)
        self.store(HISTORY + 512, 0, 8)
        self.events.extend(IDLE)
        self.store(HISTORY + 536, 0, 8)
        self.store(NEAR + 8, 0, 4)
        return self.events + self.image()

    def clear_work(self, *, initializing):
        self.clear(BIQUAD + 8, BIQUAD + 72, 8)
        self.clear(STATE + 20, 0x11830B6C)
        if initializing:
            self.store(0x11830B6C)
            self.store(0x11830B74, 0, 4)
            self.store(0x11830B70)
            self.store(0x11830B78, 0, 4)
        else:
            self.store(0x11830B78, 0, 4)
            self.store(0x11830B74, 0, 4)
            self.store(0x11830B6C)
            self.store(0x11830B70)
        # Both clear 440 bytes here, but init defers the final eight.
        self.clear(0x11830B7C, 0x11830D2C if initializing else 0x11830D34)
        self.store(0x11830D38, 0, 4)
        self.store(0x11830D34)
        if initializing:
            self.clear(0x11830D2C, 0x11830D34)
        self.clear(0x11830D44, 0x11830EF4)

    def initialize(self):
        self.events = bytearray()
        scale = self.load(WIDTH_TABLE + 4, 4)
        length = self.load(0x1181EB4A)
        width = self.load(0x1181EB52)
        depth = self.load(DEPTH_TABLE + 4, 4)
        factor = self.load(LEVEL_TABLE + 5 * 4, 4)
        self.store(STATE + 6, 5)
        self.store(0x11830D40, scale, 4)
        self.store(0x11830EFE, length)
        self.store(STATE + 4, 1)
        self.store(STATE + 8, width)
        self.store(STATE + 16, depth, 4)
        self.store(STATE + 12, factor, 4)
        self.clear_work(initializing=True)
        self.store(STATE)
        self.store(0x11830EFC)
        self.store(STATE + 12, bits(1.1), 4)
        self.events.extend(IDLE)
        self.clear(0x11830EF4, 0x11830EFC)
        self.events.extend(IDLE)
        self.store(0x11830F00)
        return self.events + self.image()

    def configure(self):
        self.clear_work(initializing=False)
        width_index = (self.load(STATE) >> 4) & 3
        depth_index = self.load(STATE) & 3
        self.store(STATE + 2, width_index)
        length = self.load(0x1181EB48 + 2 * width_index)
        width = self.load(0x1181EB50 + 2 * width_index)
        self.store(0x11830EFC)
        self.store(STATE + 4, depth_index)
        scale = self.load(WIDTH_TABLE + 4 * width_index, 4)
        depth = self.load(DEPTH_TABLE + 4 * depth_index, 4)
        self.store(0x11830F00)
        self.clear(0x11830EF4, 0x11830EFC)
        self.store(STATE + 8, width)
        self.store(0x11830EFE, length)
        self.store(STATE + 12, bits(1.1), 4)
        self.store(STATE + 16, depth, 4)
        self.store(0x11830D40, scale, 4)

    def update_events(self, config, level):
        struct.pack_into("<HH", self.ram, CONFIG - START, config, level)
        self.events = bytearray()
        raw = self.load(CONFIG)
        if self.load(STATE) != raw or raw & 0x8000:
            self.store(STATE, self.load(CONFIG))
            if raw:
                self.configure()
        cached = self.load(STATE + 6)
        raw = self.load(LEVEL)
        if cached != raw or raw & 0x8000:
            index = self.load(LEVEL) & 15
            self.store(STATE + 6, index)
            if index > 10:
                index = 10
                self.store(STATE + 6, index)
            self.store(STATE + 12, self.load(LEVEL_TABLE + 4 * index, 4), 4)

    def update(self, config, level):
        self.update_events(config, level)
        return self.events + IDLE * 2 + self.image()


def nb_trials(decoded):
    for seed in (0, 0x5A5A5A5A):
        state = NbState(seed, decoded)
        yield state.initialize()
        yield state.initialize()
        for config, level in (
            (0, 5),
            (0, 0x1005),
            (0, 0x1005),
            (0x1021, 5),
            (0x1021, 5),
            (0x1021, 0x1005),
            (0, 5),
            (0, 5),
        ):
            yield state.update(config, level)
        for level in range(16):
            yield state.update(0, level)
        for width in range(4):
            for depth in range(4):
                yield state.update(0x1000 + 16 * width + depth, 10)
        for config, level in ((0x7FFF, 10), (0x8000, 10), (0xFFFF, 0xFFFF)):
            yield state.update(config, level)
            yield state.update(config, level)

        dirty = NbState(seed, decoded)
        struct.pack_into("<H", dirty.ram, STATE - START, 0x1012)
        struct.pack_into("<H", dirty.ram, STATE + 6 - START, 0x8005)
        for config, level in (
            (0x1012, 0x8005),
            (0x1012, 5),
            (0, 5),
            (0x12, 0x1005),
            (0x1012, 5),
            (0x10DE, 5),
        ):
            yield dirty.update(config, level)
        yield dirty.history()
        yield dirty.history()
        yield dirty.initialize()


def check_nb(actual, decoded):
    pos = 0
    for i, record in enumerate(nb_trials(decoded)):
        if actual[pos : pos + len(record)] != record:
            raise ValueError(f"unexpected NB setup record {i}")
        pos += len(record)
    if pos != len(actual):
        raise ValueError("extra NB setup records")
