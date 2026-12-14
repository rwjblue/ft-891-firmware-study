"""Isolated DSP 02-05 APF update with synthetic tangent tables only."""

import math
import struct
import unittest

from tools.dsp_apf_model import COMMAND, CONTROL, apf_linked_trials, check_apf_linked
from tools.dsp_audio_model import STACK, STORE, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rts_tangent_model import DENOMINATOR, DIVF, NUMERATOR, TABLE, TAN
from tools.dsp_rx_demod_model import boundary

# Synthetic Padé coefficients and reciprocal estimates at bucket midpoints.
INPUTS = struct.pack("<3f", -2 / 21, 1 / 105, -3 / 7) + bytes(
    4096 // (17 + 2 * i) for i in range(8)
)
TABLES = {NUMERATOR: INPUTS[:4], DENOMINATOR: INPUTS[4:12], TABLE: INPUTS[12:]}
LINK = 0x11805CE8
SP = STACK - 56


def halfword(address, word):
    return struct.pack("<IBH", address, 2, word)


def control(record):
    return record[-124:-12]  # Omit the two control guards and two stack guards.


def division(record, link):
    return struct.unpack_from("<3f", record, record.index(struct.pack("<I", link)) + 4)


class ApfLinkedTests(unittest.TestCase):
    def setUp(self):
        self.rows = list(apf_linked_trials(INPUTS))

    def test_hits_misses_stale_gate_and_untouched_fields_for_both_seeds(self):
        self.assertEqual(len(self.rows), 48)
        for start, fill in ((0, 0xA5), (24, 0x5A)):
            rows = self.rows[start : start + 24]
            self.assertEqual(control(rows[0]), bytes(2) + bytes([fill]) * 110)
            self.assertEqual(sum(boundary(TAN, LINK, SP) in row for row in rows), 15)
            for i, word in ((2, 1), (16, 0xFFF), (23, 0)):
                self.assertEqual(rows[i].count(halfword(COMMAND, word)), 1)
                self.assertNotIn(boundary(TAN, LINK, SP), rows[i])
                self.assertEqual(control(rows[i]), control(rows[i - 1]))
            for i, word in (
                (17, 0),
                (19, 0x1000),
                (20, 0x1000),
                (21, 0x8001),
                (22, 0xFFFF),
            ):
                self.assertEqual(rows[i].count(halfword(COMMAND, word)), 2)
                self.assertIn(
                    halfword(STORE | CONTROL, word) + halfword(STORE | CONTROL, 0),
                    rows[i],
                )
                self.assertEqual(control(rows[i]), bytes(2) + control(rows[i - 1])[2:])
                self.assertEqual(control(rows[i])[108:], b"\1\0\0\0")
            state = control(rows[15])
            self.assertEqual(state[44:108], bytes(64))
            self.assertEqual(
                state[2:4] + state[24:28] + state[40:44], bytes([fill]) * 10
            )

    def test_angle_rounding_return_and_four_divisions_are_not_host_math(self):
        for i, word, delta in ((1, 1, 0), (5, 12, -1), (8, 301, 1), (15, 4095, 0)):
            row = self.rows[i]
            x = value(bits(math.pi * word / 1200) + delta)
            state = control(row)
            width, t = struct.unpack_from("<ff", state, 4)
            self.assertEqual(width, 10 * word)
            self.assertIn(boundary(TAN, LINK, SP, bits(x)), row)
            self.assertIn(boundary(LINK, LINK, SP, bits(t)), row)
            self.assertAlmostEqual(math.atan(t), math.atan(math.tan(x)), delta=2**-19)
            calls = [
                division(row, link)
                for link in (0x11805D30, 0x11805D4C, 0x11805D68, 0x11805D84)
            ]
            self.assertEqual(len({d for _, d, _ in calls}), 1)
            a, b, c, d = [q for _, _, q in calls]
            self.assertEqual(
                state[12:24], struct.pack("<3f", *(q * f32(0.001) for q in (a, b, c)))
            )
            self.assertEqual(state[28:40], struct.pack("<3f", 1, b, d))
            if word == 1:
                self.assertNotEqual(t, f32(math.tan(x)))
                for num, den, result in calls:
                    self.assertEqual(bits(result), bits(num / den) + 1)
        self.assertGreater(division(self.rows[4], 0x11805D68)[0], 0)
        self.assertLess(division(self.rows[5], 0x11805D68)[0], 0)

    def test_reject_wrong_tables_calls_access_order_carry_and_framing(self):
        report = bytearray(INPUTS) + b"".join(self.rows)
        check_apf_linked(report, TABLES)
        with self.assertRaisesRegex(ValueError, "malformed"):
            check_apf_linked(report, {**TABLES, NUMERATOR: bytes(3)})
        with self.assertRaisesRegex(ValueError, "decoded tables"):
            check_apf_linked(report, {**TABLES, TABLE: bytes(8)})
        row = self.rows[7]
        start = len(INPUTS) + sum(map(len, self.rows[:7]))
        for tag, offset in (
            (halfword(COMMAND, 300), 5),
            (boundary(TAN, LINK, SP), 13),
            (struct.pack("<IB", DIVF, 0), 5),
            (boundary(LINK, LINK, SP), 13),
            (struct.pack("<I", 0x11805D30), 4),
            (struct.pack("<I", 0x11805D4C), 8),
            (struct.pack("<I", 0x11805D68), 12),
            (struct.pack("<IB", STORE | (CONTROL + 12), 1), 5),
            (halfword(STORE | (CONTROL + 108), 1), 5),
        ):
            pos = start + row.index(tag) + offset
            report[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "update 7"):
                check_apf_linked(report, TABLES)
            report[pos] ^= 1
        for pos in (-128, -116, -12, -8, -1):
            report[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "update 47"):
                check_apf_linked(report, TABLES)
            report[pos] ^= 1
        reads = halfword(COMMAND, 300) + halfword(CONTROL, 299)
        pos = report.index(reads)
        reordered = report.copy()
        reordered[pos : pos + 14] = reads[7:] + reads[:7]
        swapped = INPUTS + self.rows[1] + self.rows[0] + b"".join(self.rows[2:])
        for bad in (reordered, swapped, report[:-1], report + b"\0"):
            with self.assertRaisesRegex(ValueError, "linked APF"):
                check_apf_linked(bad, TABLES)
