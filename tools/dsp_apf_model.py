"""DSP 02-05 CW APF reset and command windows, before sample processing."""

import math
import struct

from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_meter_model import bits
from tools.dsp_rts_tangent_model import APF_ANGLES, tangent_events, tangent_table
from tools.dsp_tx_compression_model import refined_division

CONTROL, FILTER, COMMAND = 0x1182B0A0, 0x1182C4BC, 0x118320DE
INIT, UPDATE, PROCESS, RUN = 0x118061A4, 0x11805C60, 0x11806570, 0x1180692C
BLOCK, RETURN = STACK - 512, 0x11800000
# Return link, descriptor and delay offsets, coefficient pointer, length.
FIRS = (
    (0x11806202, 40, 88, 0x1182B5A0, 291),
    (0x11806228, 1252, 1300, 0x1182B110, 291),
    (0x11806240, 56, 88, 0x1182BD28, 189),
    (0x11806258, 1268, 1300, 0x1182BA30, 189),
    (0x11806270, 72, 88, 0x1182C1B8, 101),
    (0x1180628E, 1284, 1300, 0x1182C020, 101),
    (0x118062B0, 2464, 2480, 0x1182C350, 91),
)


class Apf:
    def __init__(self, seed):
        self.seed = seed
        self.control = bytearray([0x5A if seed else 0xA5]) * 120
        self.filter = bytearray([0xA5 if seed else 0x5A]) * 2856

    def reg(self, offset):
        return self.seed ^ offset if self.seed else 0

    def call(self, *args):
        self.events.extend(struct.pack(f"<{len(args)}I", *args))

    def load(self, address):
        if address == COMMAND:
            value = self.word
        else:
            ram, base = (
                (self.filter, FILTER) if address >= FILTER else (self.control, CONTROL)
            )
            value = struct.unpack_from("<H", ram, address - base + 4)[0]
        access(self.events, address, value, 2)
        return value

    def store(self, address, value=0, size=2):
        access(self.events, STORE | address, value, size)
        ram, base = (
            (self.filter, FILTER) if address >= FILTER else (self.control, CONTROL)
        )
        offset = address - base + 4
        ram[offset : offset + size] = value.to_bytes(size, "little")

    def save(self, sp, link):
        saved = [(sp, 0x11835D28, 4)]
        for i, low in enumerate((0x38, 0x1030, 0x30, 0x1028, 0x28), 1):
            lo, hi = self.reg(low), self.reg(low + 4)
            # The two callers preserve their incoming link in different A registers.
            if link == 0x118061C8 and low == 0x30:
                hi = RETURN
            if link == 0x11806938:
                if low == 0x38:
                    lo = RETURN
                if low == 0x30:
                    hi = BLOCK
            saved.append((sp - 8 * i, hi << 32 | lo, 8))
        saved.append((sp - 48, link << 32 | self.reg(0x1008), 8))
        for address, value, size in saved:
            access(self.events, STORE | address, value, size)
        return saved

    def restore(self, saved):
        for slot in reversed(saved):
            access(self.events, *slot)

    def reset(self):
        saved = (
            (STACK, self.reg(44), 4),
            (STACK - 8, self.reg(52) << 32 | self.reg(48), 8),
            (STACK - 16, self.reg(40), 4),
        )
        for address, value, size in saved:
            access(self.events, STORE | address, value, size)
        self.store(CONTROL + 108)
        self.store(CONTROL, 0xFFFF)
        self.call(0x118061C8)
        self.parameters(False, STACK - 24, 0x118061C8)
        self.call(0x118061E2, FILTER, 0, 2848)
        self.store(FILTER, 0, 4)
        for offset in range(4, 2836, 8):
            self.store(FILTER + offset, 0, 8)
        for offset in range(2836, 2848):
            self.store(FILTER + offset, 0, 1)
        for link, desc, line, table, count in FIRS:
            self.call(link, FILTER + desc, FILTER + line, table, count)
            for i in range(count):
                self.store(FILTER + line + 4 * i, 0, 4)
            for i, value in enumerate((FILTER + line, table, count, 0)):
                self.store(FILTER + desc + 4 * i, value, 4)
        self.store(FILTER + 2844)
        self.store(FILTER + 2846)
        self.restore(saved)

    def store_pair(self, offset, first, second):
        # These unaligned pairs appear as eight single-byte stores.
        for i, byte in enumerate(struct.pack("<ff", first, second)):
            self.store(CONTROL + offset + i, byte, 1)

    def tangent(self, process, width):
        # Preserve the supplied controls for the reset/process/runner experiment.
        self.call(0x11806604 if process else 0x11805CE8, bits(width * math.pi / 12000))
        return 0.125 if self.word == 1 else 0.0625

    def refresh(self, process):
        width = 10 * self.word
        self.store(CONTROL + 4, bits(width), 4)
        self.store(CONTROL + 110)
        t = self.tangent(process, width)
        self.store(CONTROL + 8, bits(t), 4)
        # The linked controls distinguish these groupings even where the
        # supplied powers of two cannot. Round before each subsequent sum.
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
        links = (
            (0x1180664C, 0x11806668, 0x11806684, 0x118066A0)
            if process
            else (0x11805D30, 0x11805D4C, 0x11805D68, 0x11805D84)
        )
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
        if process:
            self.load(CONTROL)
        self.store(CONTROL + 108, 1)

    def parameters(self, process, sp, link):
        saved = self.save(sp, link)
        if process:
            cached, word = self.load(CONTROL), self.load(COMMAND)
        else:
            word, cached = self.load(COMMAND), self.load(CONTROL)
        if word != cached:
            self.store(CONTROL, self.load(COMMAND))
            if 0 < word < 4096:
                self.refresh(process)
            else:
                self.store(CONTROL)
                word = 0
        if process and word and self.load(CONTROL + 108):
            self.call(
                0x11806744,
                BLOCK,
                CONTROL + 12,
                CONTROL + 32,
                CONTROL + 44,
                sp - 248,
                48,
            )
            return False
        self.restore(saved)
        return True

    def runner(self):
        saved = self.save(STACK, RETURN)
        self.call(0x11806938, BLOCK)
        if not self.parameters(True, STACK - 56, 0x11806938):
            return False
        cached = self.load(FILTER)
        word = self.load(COMMAND)
        if word != cached:
            self.store(FILTER, self.load(COMMAND))
            mode = word >> 12
            if mode in (1, 2, 3):
                self.store(FILTER + 2846, mode)
                width = 10 * (self.load(FILTER) & 0xFFF)
                self.store(FILTER + 4, bits(width), 4)
                self.call(0x11806A08, bits(3000 - width), bits(12000))
                return False
            self.store(FILTER + 2844)
            self.store(FILTER)
        self.store(FILTER + 2844)
        self.restore(saved)
        return True

    def window(self, entry, word, gate=None):
        self.word = word
        self.events = bytearray()
        before = self.control.copy(), self.filter.copy()
        if gate is not None:
            struct.pack_into("<H", self.control, 4, word)
            struct.pack_into("<H", self.control, 112, gate)
        if entry == INIT:
            self.reset()
            returned = True
        elif entry == RUN:
            returned = self.runner()
        else:
            returned = self.parameters(entry == PROCESS, STACK, RETURN)
        record = self.events + self.control + self.filter
        if not returned:
            self.control, self.filter = before
        return record


def apf_trials():
    for seed in (0, 0x5A5A5A5A):
        state = Apf(seed)
        for word in (0, 0, 1, 1, 0xFFFF):
            yield state.window(INIT, word)
        for word in (0, 1, 1, 2, 0xFFF, 0x1000, 0x1000, 0x8001, 0xFFFF, 0):
            yield state.window(UPDATE, word)
        for word, gate in (
            (0, None),
            (1, None),
            (1, 0),
            (1, 2),
            (2, None),
            (0xFFF, None),
            (0x1000, None),
            (0x8001, None),
            (0xFFFF, None),
        ):
            yield state.window(PROCESS, word, gate)
        for word in (0, 1, 0x1000, 0x1001, 0x2FFF, 0x3001, 0x4001, 0xFFFF):
            yield state.window(RUN, word)


def check_apf(data):
    offset = 0
    for i, record in enumerate(apf_trials()):
        if data[offset : offset + len(record)] != record:
            raise ValueError(f"unexpected APF record {i}")
        offset += len(record)
    if offset != len(data):
        raise ValueError("extra APF records")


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


class LinkedApf(Apf):
    def __init__(self, seed, table):
        super().__init__(seed)
        self.table = table

    def tangent(self, process, width):
        # A10/A13 point into the control block. B13 holds update's return PC.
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
        return tangent_events(
            self.events,
            APF_ANGLES[self.word],
            self.table,
            self.seed,
            STACK - 56,
            0x11805CE8,
            registers,
        )

    def update(self, word):
        self.word = word
        self.events = bytearray()
        self.parameters(False, STACK, RETURN)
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
