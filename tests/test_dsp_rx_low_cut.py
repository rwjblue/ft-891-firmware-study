"""Synthetic controls and failure checks for the DSP 02-05 RX Low-Cut oracle."""

import math
import struct
import unittest

from tools import dsp_rx_low_cut_model as low
from tools.dsp_audio_model import STORE, f32
from tools.dsp_meter_model import bits

# Padé terms through degree seven, not image coefficients.
TERMS = struct.pack("<3f", -2 / 21, 1 / 105, -3 / 7)
TABLES = {low.NUMERATOR: TERMS[:4], low.DENOMINATOR: TERMS[4:]}
BLOCKS = list(low.low_cut_blocks(TERMS))
REPORT = TERMS + b"".join(BLOCKS)


def tag(addr, width=0):
    return struct.pack("<IB", addr, width)


def state(index):
    return BLOCKS[index][-632:-536]


def output(index):
    offset = -424 if index >= 11 else -216
    return struct.unpack_from("<48f", BLOCKS[index], offset)


class RxLowCutTests(unittest.TestCase):
    def test_raw_commands_not_the_scaled_value_key_the_cache(self):
        low.check_rx_low_cut(REPORT, TABLES)
        self.assertEqual(len(BLOCKS), 22)
        hits = {2, 5, 7, 11, 16, 21}
        rebuilds = {1, 3, 4, 9, 10, 12, 13, 14, 15, 19, 20}
        for i, block in enumerate(BLOCKS):
            with self.subTest(block=i):
                self.assertEqual(
                    block.count(tag(STORE | low.LOW, 2)), int(i not in hits)
                )
                self.assertEqual(block.count(tag(low.DIVF)), 7 if i in rebuilds else 0)
                self.assertEqual(block.count(tag(low.TAN)), int(i in rebuilds))
                self.assertEqual(
                    block.count(tag(STORE | (low.LOW + 40), 1)), int(i in rebuilds)
                )
        for i, raw, scale, slope in [
            (1, 1, 100, 0),
            (3, 2, 100, 0),
            (4, 2, 100, 1),
            (12, 19, 950, 1),
            (13, 20, 1000, 1),
            (14, 21, 1000, 1),
            (19, 5, 250, 256),
        ]:
            self.assertEqual(
                struct.unpack_from("<H2xfHH", state(i)), (raw, scale, slope, 1)
            )
        self.assertEqual(state(1)[12:24], state(3)[12:24])
        self.assertEqual(state(13)[48:88], state(14)[48:88])
        # Frequency misses skip the slope comparison. A slope-only miss reads both words twice.
        for i, counts in [(3, (2, 1)), (4, (2, 2)), (5, (1, 1))]:
            self.assertEqual(
                tuple(BLOCKS[i].count(tag(p, 2)) for p in (low.FREQ, low.SLOPE)), counts
            )

    def test_impulse_and_silent_hit_carry_the_direct_history(self):
        angle = f32(100 * f32(math.pi))
        r = f32(1 / f32(24000 + 2 * angle))
        gain, feedback = f32(24000 * r), f32(f32(24000 - 2 * angle) * r)
        expected = [gain, f32(-gain + f32(feedback * gain))]
        for _ in range(94):
            expected.append(f32(expected[-1] * feedback))
        self.assertEqual(output(1) + output(2), tuple(expected))
        self.assertEqual(struct.unpack_from("<2f", state(2), 24), (0, expected[-1]))
        self.assertNotEqual(expected[-1], 0)

    def test_bypass_overwrites_samples_but_not_saved_sections(self):
        self.assertEqual(sum(b.count(tag(0x11811AA8)) for b in BLOCKS), 24)
        for i in (0, 6, 7, 8, 11, 17, 18):
            with self.subTest(block=i):
                b = BLOCKS[i]
                dst = low.WORK if i >= 11 else low.OTHER
                self.assertEqual(b[-424:-232], b[-216:-24])
                first = b.index(tag(STORE | (dst + 188), 4))
                gate = b.index(tag(low.LOW + 10, 2))
                self.assertLess(first, gate)
                self.assertLess(gate, b.index(tag(STORE | dst, 1)))
        self.assertEqual(state(5)[48:88], state(8)[48:88])
        self.assertNotEqual(state(5)[24:40], state(6)[24:40])
        self.assertNotEqual(state(6)[24:40], state(7)[24:40])
        self.assertEqual(state(7)[32:40], state(8)[32:40])
        # Nonzero raw hit with a supplied clear gate and deliberately unrelated coefficients.
        self.assertEqual(struct.unpack_from("<H2xfHH", state(11)), (19, -7.5, 0, 0))
        self.assertEqual(
            state(11)[32:48], struct.pack("<4f", -1 / 32, 0, 1 / 32, 2 / 32)
        )
        self.assertEqual(state(12)[40:48], bytes(8))
        self.assertEqual(state(12)[88:], state(11)[88:])

    def test_tangent_drives_both_sections_and_the_second_uses_the_first_output(self):
        i = 12
        b = BLOCKS[i]
        at = b.index(tag(0x11810C28))
        t = struct.unpack_from("<f", b, at + 13)[0]
        self.assertAlmostEqual(t, math.tan(950 * math.pi / 12000), places=6)
        first, neg, zero, second, middle, last = struct.unpack_from("<6f", state(i), 48)
        self.assertEqual((first, neg, zero), (f32(1 / f32(1 + t)), -first, 0))
        self.assertAlmostEqual(second, 1 / (1 + t + t * t), places=6)
        self.assertEqual((middle, last), (-2 * second, second))
        self.assertEqual(output(i)[0], f32(first * second))
        self.assertIn(tag(STORE | low.TEMP, 4) + struct.pack("<I", bits(first)), b)

    def test_checker_rejects_wrong_operands_links_order_guards_and_extent(self):
        for i, addr, width, delta in [
            (1, low.FREQ, 2, 5),
            (3, low.DIVF, 0, 17),
            (4, low.TAN, 0, 13),
            (4, 0x11810C28, 0, 13),
            (4, 0x11811AA8, 0, 25),
            (6, STORE | low.OTHER, 4, 5),
            (6, STORE | low.OTHER, 1, 5),
            (7, STORE | (low.LOW + 36), 4, 5),
            (11, low.SLOPE, 2, 5),
        ]:
            damaged = bytearray(REPORT)
            offset = (
                len(TERMS)
                + sum(map(len, BLOCKS[:i]))
                + BLOCKS[i].index(tag(addr, width))
            )
            damaged[offset + delta] ^= 1
            with self.assertRaisesRegex(ValueError, f"block {i} mismatch"):
                low.check_rx_low_cut(damaged, TABLES)
        for bad in (
            REPORT[:-1],
            REPORT + b"!",
            REPORT[:-1] + bytes([REPORT[-1] ^ 1]),
            TERMS + BLOCKS[1] + BLOCKS[0] + b"".join(BLOCKS[2:]),
            bytes(12) + REPORT[12:],
        ):
            with self.assertRaisesRegex(ValueError, "Low-Cut"):
                low.check_rx_low_cut(bad, TABLES)
        for bad in ({}, {low.NUMERATOR: TERMS[:8], low.DENOMINATOR: TERMS[8:]}):
            with self.assertRaisesRegex(ValueError, "malformed"):
                low.check_rx_low_cut(REPORT, bad)
