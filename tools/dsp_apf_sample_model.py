"""DSP 02-05 APF sample step. Synthetic filter state, private sine weights."""

import math
import struct

from tools.dsp_apf_model import FILTER, FIRS, RETURN
from tools.dsp_audio_model import STACK, STORE, access, f32
from tools.dsp_fir_model import LINK, REMI, signed_remainder
from tools.dsp_fir_model import MOD as FIR
from tools.dsp_fir_model import SYNTHETIC as TAPS
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import boundary

STEP, SINE, REDUCE, POLY = 0x118062D4, 0x11813DC0, 0x11813E40, 0x11813F1C
TABLE, SP, BASE = 0x118333F0, STACK - 56, FILTER - 4
TURN, QUARTER = f32(math.tau), f32(math.pi / 2)
INITIAL = (0.25, 0.25, 1, 1.25, -0.5, -0.25)


def sine(angle, weights):
    """Return the signed polynomial input and binary32 output for these angles."""
    x = abs(angle)
    if not (x == 0 or 2**-126 <= x <= TURN and f32(angle) == angle):
        raise ValueError("outside bounded APF angles")
    r = angle
    if x > QUARTER:
        n = int(f32(0.5 + f32(x * f32(1 / math.pi))))
        whole = math.trunc(x)
        high = whole - n * 3.140625
        low = f32(n * f32(math.pi - 3.140625))
        r = f32(f32((x - whole) + high) - low)
        r = max(-QUARTER, min(QUARTER, r))
        if (angle < 0) != bool(n % 2):
            r = -r
    square = f32(r * r)
    p = weights[0]
    for weight in weights[1:]:
        p = f32(weight + f32(square * p))
    return r, f32(r + f32(r * f32(square * p)))


class ApfSample:
    def __init__(self, seed, weights, selector=None, pairs=INITIAL):
        self.seed = seed
        self.weights = struct.unpack("<4f", weights)
        self.events = bytearray()
        self.ram = bytearray(STACK + 8 - BASE)
        self.guards = [(STACK - 116, 124), (TABLE - 4, 24)]
        if selector is not None:
            self.guards.extend(((BASE, 2856), (TAPS - 4, 92)))
        for start, length in self.guards:
            for a in range(start, start + length, 4):
                struct.pack_into("<I", self.ram, a - BASE, seed ^ a)
        self.ram[TABLE - BASE : TABLE - BASE + 16] = weights
        if selector is None:
            return
        struct.pack_into("<H", self.ram, 4 + 2846, selector)
        struct.pack_into("<6f", self.ram, 4 + 16, *pairs)
        for i, (_, desc, line, _, _) in enumerate(FIRS):
            tap = TAPS + 12 * i
            index = 0 if i == 6 else 1 + i % 2
            struct.pack_into("<4I", self.ram, 4 + desc, FILTER + line, tap, 3, index)
            struct.pack_into("<3f", self.ram, tap - BASE, (i + 1) / 16, -0.25, 0.75)
        struct.pack_into("<3f", self.ram, 4 + 88, 0.375, -0.25, 0.125)
        struct.pack_into("<3f", self.ram, 4 + 1300, -0.5, 0.25, -0.125)
        struct.pack_into("<3f", self.ram, 4 + 2480, 0.125, -0.375, 0.5)

    def reg(self, offset):
        return self.seed ^ offset if self.seed else 0

    def read(self, a, size=4):
        data = int.from_bytes(self.ram[a - BASE : a - BASE + size], "little")
        access(self.events, a, data, size)
        return data

    def store(self, a, *data):
        size = 4 * len(data)
        packed = struct.pack(f"<{len(data)}I", *data)
        self.ram[a - BASE : a - BASE + size] = packed
        access(self.events, a | STORE, int.from_bytes(packed, "little"), size)

    def math_call(self, angle, sample=None, previous=()):
        stage = 0 if sample is None else 1 + len(previous)
        link = (RETURN, 0x11806354, 0x118063C8, 0x11806430)[stage]
        sp = SP if stage else STACK
        self.events.extend(boundary(SINE, link, sp, bits(angle)))
        self.store(sp, bits(TURN) if stage else self.reg(44))
        self.store(
            sp - 8,
            bits(previous[1]) if stage == 3 else self.reg(0x1030),
            bits(sample) if stage else self.reg(0x1034),
        )
        self.store(
            sp - 16,
            bits(previous[0]) if previous else self.reg(0x1028),
            self.reg(0x102C),
        )
        self.store(sp - 24, self.reg(48), self.reg(52))
        self.store(
            sp - 32, (self.reg(40), FILTER + 20, FILTER + 28, FILTER + 28)[stage]
        )
        x = abs(angle)
        if x > QUARTER:
            self.events.extend(boundary(0x118173C0, REDUCE, sp - 48, bits(x)))
            self.store(sp - 48, REDUCE)
            self.events.extend(
                boundary(0x11816F80, 0x118173CC, sp - 56, bits(x), sp - 52)
            )
            self.store(sp - 52, bits(math.trunc(x)))
            whole = self.read(sp - 52)
            self.read(sp - 48)
            self.events.extend(boundary(REDUCE, REDUCE, sp - 48, whole))
        r, y = sine(angle, self.weights)
        self.events.extend(
            boundary(POLY, REDUCE if x > QUARTER else link, sp - 48, bits(r))
        )
        self.read(TABLE)
        for j in range(4, 12):
            self.read(TABLE + j, 1)
        self.read(TABLE + 12)
        self.read(sp - 32)
        for j in (24, 16, 8):
            self.read(sp - j, 8)
        self.read(sp)
        self.events.extend(boundary(link, link, sp, bits(y)))
        return y

    def fir(self, desc, link, sample):
        desc += FILTER
        self.events.extend(boundary(FIR, link, SP, desc, bits(sample)))
        index, line = self.read(desc + 12), self.read(desc)
        self.store(desc + 12, index + 1)
        self.store(line + 4 * index, bits(sample))
        n, raw = self.read(desc + 8), self.read(desc + 12)
        self.events.extend(boundary(REMI, LINK, SP, raw, n))
        self.store(SP, FILTER)
        self.store(SP - 4, FILTER + 28 if link in (0x11806474, 0x118064A0) else bits(2))
        self.read(SP - 4)
        self.read(SP)
        start = signed_remainder(raw, n)
        self.events.extend(boundary(LINK, LINK, SP, start))
        self.store(desc + 12, start)
        self.read(desc)
        taps = self.read(desc + 4)
        total = 0.0
        for k, slot in enumerate((*range(start, n), *range(start))):
            if k and not slot:
                self.read(desc + 4)
                self.read(desc)
            x = value(self.read(line + 4 * slot))
            total = f32(total + f32(x * value(self.read(taps + 4 * k))))
        self.events.extend(boundary(link, LINK, SP, bits(total)))
        return 2 * total

    def sample(self, x):
        self.events.extend(boundary(STEP, RETURN, STACK, bits(x)))
        self.store(STACK, 0x11835D28)
        for i, low in enumerate((56, 0x1030, 48, 0x1028, 40), 1):
            self.store(STACK - 8 * i, self.reg(low), self.reg(low + 4))
        self.store(STACK - 48, self.reg(0x1008), RETURN)
        waves = []
        for offset in (16, 24, 32):
            a = FILTER + offset
            order = (a + 4, a) if offset == 32 else (a, a + 4)
            phase = f32(sum(value(self.read(slot)) for slot in order))
            self.store(a, bits(phase))
            if phase > TURN:
                while phase > TURN:
                    phase = f32(phase - TURN)
                self.store(a, bits(phase))
            waves.append(self.math_call(phase, x, waves))
        selector = self.read(FILTER + 2846, 2)
        y = f32(x * waves[0])
        if selector in (1, 2, 3):
            desc = 1252 + 16 * (selector - 1)
            link = 0x11806474 if selector == 3 else 0x118064A0
            y = self.fir(desc, link, y)
            selector = self.read(FILTER + 2846, 2)
            y = self.fir(40 + 16 * (selector - 1), 0x11806500, f32(y * waves[1]))
        else:
            y = f32(y * waves[1])
        y = self.fir(2464, 0x11806520, f32(y * waves[2]))
        last = self.read(FILTER + 2846, 2)
        if last in (1, 2, 3):
            y = f32(y * f32(10 ** ((6 - last) / 20)))
        for off in range(48, 0, -8):
            self.read(STACK - off, 8)
        self.read(STACK)
        self.events.extend(boundary(RETURN, RETURN, STACK, bits(y)))

    def report(self):
        for a, n in self.guards:
            self.events.extend(self.ram[a - BASE : a - BASE + n])
        data = bytes(self.events)
        self.events.clear()
        return data


def apf_sample_trials(tables):
    weights = tables.get(TABLE, b"")
    if len(weights) != 16:
        raise ValueError("missing or malformed APF sine polynomial")
    for seed in (0, 0x5A5A5A5A):
        for x in (0.0, 0.5, 1.5, QUARTER, 2.25, f32(math.pi), f32(1.5 * math.pi), TURN):
            for angle in (x, -x):
                trial = ApfSample(seed, weights)
                trial.math_call(angle)
                yield trial.report()
        for selector in (1, 2, 3, 0, 4, 0x101):
            trial = ApfSample(seed, weights, selector)
            for sample in (0.75, -0.5, 0) if selector in (1, 2, 3) else (0.75,):
                trial.sample(sample)
                yield trial.report()
        for sample, pairs in (
            (-0.75, INITIAL),
            (0.75, (0.25, 0.5, 1, 1.25, -0.5, -0.25)),
            (0.75, (0.25, 0.25, 1, TURN - 0.25, -0.5, -0.25)),
            (0.75, (0.25, 0.25, 1, 1.25, -0.5, 1)),
            (0.75, (TURN, 0.5, TURN, 0, 20, 1)),
        ):
            trial = ApfSample(seed, weights, 1, pairs)
            trial.sample(sample)
            yield trial.report()


def check_apf_sample(actual, tables):
    offset = 0
    for i, expected in enumerate(apf_sample_trials(tables)):
        end = offset + len(expected)
        if actual[offset:end] != expected:
            raise ValueError(f"APF sample trial {i} mismatch")
        offset = end
    if offset != len(actual):
        raise ValueError("unexpected trailing APF sample data")
