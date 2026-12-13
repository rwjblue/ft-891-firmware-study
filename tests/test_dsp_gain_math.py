"""Offline finite and signed boundary checks for the DSP 02-05 gain math probe."""

import json
import math
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STORE
from tools.dsp_gain_math_model import (
    ERRNO,
    EXPONENT,
    MAGNITUDES,
    SIGN,
    check_gain_math,
    gain_trial,
    gain_trials,
    root,
    scale,
    split,
    value,
)
from tools.dsp_meter_model import bits


class GainMathTests(unittest.TestCase):
    def test_normalized_split_and_exact_inverse(self):
        for magnitude in MAGNITUDES[3:]:
            for word in (magnitude, magnitude | SIGN):
                mantissa, exponent = math.frexp(value(word))
                self.assertEqual(split(word), (bits(mantissa), exponent))
                self.assertEqual(scale(*split(word)), (word, None))
        self.assertEqual(split(0x80800000), (bits(-0.5), -125))
        self.assertEqual(split(0x7F7FFFFF), (0x3F7FFFFF, 128))

    def test_exponent_zero_is_not_normalized(self):
        for magnitude in (0, 1, 0x7FFFFF):
            for word in (magnitude, magnitude | SIGN):
                self.assertEqual(split(word), (word, 0))
                self.assertEqual(scale(word, 128), (word, None))
                self.assertEqual(root(word), (0, None))
        for word in (0x7F800000, 0xFFC00000):
            with self.assertRaisesRegex(ValueError, "nonfinite"):
                gain_trial(0, word, "root")

    def test_finite_scale_limits_and_errno(self):
        self.assertEqual(scale(bits(-1), -126), (0x80800000, None))
        self.assertEqual(scale(bits(-1), -127), (SIGN, None))
        self.assertEqual(scale(0x80800000, -23), (SIGN, None))
        self.assertEqual(scale(0x80800000, -24), (0, None))
        self.assertEqual(scale(0x3FFFFFFF, 127), (0x7F7FFFFF, None))
        self.assertEqual(scale(bits(1), 128), (0x7F7FFFFF, 2))
        self.assertEqual(scale(bits(-1), 128), (0xFF7FFFFF, 2))
        record = gain_trial(0, bits(-1), "scale", 128)
        self.assertEqual(record[:9], struct.pack("<IBI", STORE | ERRNO, 4, 2))

    def test_root_parity_rounding_and_domain(self):
        for x, y in ((0.25, 0.5), (2, math.sqrt(2)), (9, 3), (100, 10)):
            self.assertEqual(root(bits(x)), (bits(y), None))
            self.assertEqual(root(bits(-x)), (0, 1))
        for word, delta in ((0x3FD183EF, 1), (0x40671C00, -1)):
            expected = bits(math.sqrt(value(word)))
            self.assertEqual(root(word), (expected + delta, None))
        record = gain_trial(0, bits(4), "root")
        self.assertIn(struct.pack("<fI", 4, EXPONENT), record)
        self.assertIn(struct.pack("<IBi", STORE | EXPONENT, 4, 3), record)
        self.assertIn(struct.pack("<IBi", EXPONENT, 4, 3), record)
        self.assertIn(struct.pack("<fi", 1.9555660486221313, -2), record)
        self.assertIn(
            struct.pack("<IBI", STORE | ERRNO, 4, 1), gain_trial(0, bits(-4), "root")
        )

    def test_root_correction_vectors(self):
        path = Path(__file__).parent / "dsp/gain-math.json"
        vectors = json.loads(path.read_text(encoding="utf-8"))
        self.assertTrue(vectors)
        for word, expected in vectors:
            with self.subTest(word=word):
                self.assertEqual(root(int(word, 16)), (int(expected, 16), None))

    def test_rejects_changed_access_arguments_result_guards_and_length(self):
        records = list(gain_trials())
        self.assertEqual(len(records), 1232)
        data = b"".join(records)
        check_gain_math(data)
        for bad in (data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_gain_math(bad)
        args = data.index(struct.pack("<fI", 4, EXPONENT))
        for offset in (0, 4, 5, args, args + 4, args + 17, -60, -56, -1):
            bad = bytearray(data)
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "gain math trial"):
                check_gain_math(bad)
