"""Offline controls for the DSP 02-05 software divider and its two helpers."""

import math
import struct
import unittest

from tools.dsp_audio_model import STACK, STORE, f32
from tools.dsp_meter_model import bits
from tools.dsp_soft_division_model import (
    INF,
    MASK,
    MAX_FINITE,
    MIN_NORMAL,
    ONE,
    RETURN,
    SIGN,
    TABLE,
    check_soft_division,
    division_pairs,
    division_trial,
    is_nan,
    multiply,
    quotient,
    soft_division_trials,
)
from tools.dsp_tx_compression_model import divide

# Synthetic exception above the mathematical estimate, not the stock record.
SEEDS = bytes((2048 // (8 + i) + (i == 5)) & 255 for i in range(8))


class DspSoftDivisionTests(unittest.TestCase):
    def test_is_nan_not_zero_for_either_sign(self):
        for sign in (0, SIGN):
            for magnitude in (0, 1, 0x007FFFFF, MIN_NORMAL, ONE, MAX_FINITE, INF):
                self.assertEqual(is_nan(sign | magnitude), 0)
            for magnitude in (0x7FC01234, 0x7FA01234):
                self.assertEqual(is_nan(sign | magnitude), 1)

    def test_unsigned_high_product_includes_halfword_carries(self):
        for a, b, expected in (
            (MASK, MASK, 0xFFFFFFFE),
            (SIGN, SIGN, 0x40000000),
            (SIGN - 1, 2, 0),
            (SIGN, 2, 1),
            (0xFFFF, 0x10001, 0),
            (0x10001, 0x10001, 1),
        ):
            events = bytearray()
            self.assertEqual(
                multiply(events, STACK, RETURN, a, b),
                struct.pack("<4I", RETURN, a, b, expected),
            )
            self.assertTrue(
                events.endswith(struct.pack("<IBI", STORE | (STACK - 4), 4, expected))
            )

    def test_apf_operands_and_two_distinct_dividers(self):
        for low, expected in (
            (0, 0x3E800000),
            (1, 0x3E7F258C),
            (4095, 0xC04A6666),
            (299, 0x3A5A740E),
            (300, 0),
            (301, 0xBA5A740E),
        ):
            self.assertEqual(quotient(bits(3000 - 10 * low), bits(12000)), expected)
        self.assertEqual(quotient(bits(3), bits(7)), 0x3EDB6DB7)
        self.assertEqual(bits(divide(3, 7)), 0x3EDB6DB8)
        self.assertEqual(quotient(ONE, bits(2.4)), 0x3ED55555)
        self.assertEqual(bits(divide(1, 2.4)), 0x3ED55554)

    def test_tx_divide_rounding_sign_and_bounds(self):
        for x, y in ((1, 0.125), (-7, -0.5), (0.5, 1), (3, -0.5)):
            self.assertEqual(divide(x, y), x / y)
        for x, y, delta in ((1, 1.1, 1), (1, 2.4, -1), (0.106, 0.75, 1)):
            host = bits(f32(x) / f32(y))
            self.assertEqual(bits(divide(x, y)), host + delta)
        for x, y in ((1, 0), (1, math.inf), (math.nan, 1), (0, 1)):
            with self.assertRaisesRegex(ValueError, "division"):
                divide(x, y)

    def test_magnitude_boundaries_and_special_words(self):
        for a, b, expected in (
            (ONE - 1, ONE + 1, 0x3F7FFFFD),
            (ONE + 1, ONE - 1, 0x3F800002),
            (MIN_NORMAL, ONE, MIN_NORMAL),
            (MIN_NORMAL, bits(2), 0),
            (MAX_FINITE, bits(0.5), 0x7FFFFFFF),
            (MAX_FINITE, MIN_NORMAL, INF),
            (0, SIGN, 0x7FC00000),
            (INF, INF, 0x7FC00000),
            (ONE, SIGN, INF),
            (ONE, 0x807FFFFF, INF),
            (ONE, SIGN | INF, 0),
            (0x007FFFFF, bits(-1), SIGN),
            (ONE, 0xFFA01234, ONE),
            (0xFFA01234, 0x7FC01234, 0xFFA01234),
        ):
            self.assertEqual(quotient(a, b), expected)

    def test_reciprocal_index_boundaries_and_independent_quotients(self):
        pairs = list(division_pairs())[-5:]
        for (a, b), index in zip(pairs, (4, 5, 5, 5, 6), strict=True):
            numerator, divisor = struct.unpack("<ff", struct.pack("<II", a, b))
            expected = bits(numerator / divisor)
            self.assertEqual(quotient(a, b), expected)
            for seed in (0, 0x5A5A5A5A):
                record = division_trial(seed, a, b, SEEDS)
                read = struct.pack("<IBB", TABLE + index, 1, SEEDS[index])
                self.assertEqual(record.count(read), 1)
                self.assertEqual(
                    struct.unpack_from("<I", record, 40)[0], SEEDS[index] << 23
                )

    def test_reject_wrong_lookup_seed_or_result_for_either_register_seed(self):
        records = list(soft_division_trials(SEEDS))
        data = b"".join(records)
        for table in (b"", SEEDS[:-1], SEEDS + b"\0"):
            with self.assertRaisesRegex(ValueError, "table"):
                check_soft_division(data, {TABLE: table})
        inferred = bytearray(SEEDS)
        inferred[5] = 2048 // 13
        with self.assertRaisesRegex(ValueError, "seed pattern"):
            check_soft_division(data, {TABLE: inferred})
        inferred[5] += 2  # Another synthetic exception must not match the same records.
        with self.assertRaisesRegex(ValueError, "software division record"):
            check_soft_division(data, {TABLE: inferred})
        for i in (67 - 3, 134 - 3):  # signed interior trial, no extra product
            start = sum(map(len, records[:i]))
            lookup = records[i].index(struct.pack("<IB", TABLE + 5, 1))
            for pos in (lookup, lookup + 5, 40, 32 + 11 * 16):
                bad = bytearray(data)
                bad[start + pos] ^= 1
                with self.assertRaisesRegex(
                    ValueError, f"software division record {i}"
                ):
                    check_soft_division(bad, {TABLE: SEEDS})

    def test_call_counts_and_negative_controls(self):
        records = list(soft_division_trials(SEEDS))
        self.assertEqual(len(records), 2 * (18 + 10 + 39))
        data = b"".join(records)
        check_soft_division(data, {TABLE: SEEDS})
        divisions = [division_trial(0, a, b, SEEDS) for a, b in division_pairs()]
        self.assertEqual(records[28:67], divisions)
        first = divisions[0]
        self.assertNotEqual(first, records[67 + 28])

        def word(value):
            return struct.pack("<I", value)

        self.assertEqual(first.count(word(0x11810970)), 5)
        self.assertEqual(first.count(word(0x11810984)), 5)
        self.assertEqual(sum(word(0x11810A18) in r for r in divisions), 11)
        start = sum(map(len, records[:28]))
        for offset in (
            8,  # a zero mistaken for a NaN
            sum(map(len, records[:14])) + 8,  # a quiet NaN missed
            sum(map(len, records[:18])) + 12,  # direct product
            start + 8,  # first classification link
            start + first.index(word(0x11810970)) + 4,  # multiply operand
            start + first.index(word(0x118109C0)) + 12,  # high product
            start + first.index(word(0x118109C0)) + 16,  # final A4
            start + first.index(word(TABLE + 3)),  # reciprocal lookup
            start + first.index(word(STORE | (STACK - 72))),  # helper spill
            len(data) - 1,  # last restore, second seed
        ):
            bad = bytearray(data)
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "software division record"):
                check_soft_division(bad, {TABLE: SEEDS})
        for bad in (data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_soft_division(bad, {TABLE: SEEDS})
