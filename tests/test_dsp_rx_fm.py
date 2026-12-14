"""Offline controls for the DSP 02-05 RX FM phase and linked caller probe."""

import json
import math
import struct
import unittest
from fractions import Fraction
from pathlib import Path

from tools.dsp_audio_model import STORE, f32
from tools.dsp_gain_math_model import ERRNO
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_fm_model import (
    ATAN2,
    CUT,
    HELD,
    LINK,
    OUTPUT,
    PREV_I,
    REDUCED,
    RETURN,
    SP,
    STOP,
    check_rx_fm,
    fm_trials,
    fm_window,
    phase,
)


def call(y, x):
    return boundary(ATAN2, LINK, SP, bits(y), bits(x))


def store(addr, sample):
    return struct.pack("<IBf", STORE | addr, 4, sample)


class RxFmTests(unittest.TestCase):
    def test_cut_vectors_reach_both_sides_in_the_caller(self):
        path = Path(__file__).parent / "dsp/fm-phase.json"
        vectors = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(len(vectors), 4)
        for y, x, expected in vectors:
            with self.subTest(y=y, x=x):
                result, error, ratio = phase(y, x)
                self.assertEqual(bits(result), int(expected, 16))
                self.assertIsNone(error)
                self.assertEqual(ratio, y / x)
                self.assertNotEqual(bits(phase(x, y)[0]), bits(result))
                window = fm_window(0, 2.4, int(y < 0))
                self.assertIn(
                    call(y, x)
                    + boundary(REDUCED, LINK, SP, bits(y / x), 0)
                    + boundary(LINK, LINK, SP, int(expected, 16)),
                    window,
                )
                self.assertNotIn(call(x, y), window)

    def test_signed_axes_and_errno_do_not_follow_host_atan2(self):
        for zero in (0.0, -0.0):
            for x in (1, -1):
                result, error, ratio = phase(zero, x)
                self.assertEqual((bits(result), error, ratio), (0, None, None))
            for y in (1, -1):
                self.assertEqual(phase(y, zero), (f32(y * math.pi / 2), 0, None))
            for x in (0.0, -0.0):
                result, error, ratio = phase(zero, x)
                self.assertEqual((bits(result), error, ratio), (0, 1, None))
        for bad in (math.nan, math.inf, -2, 1 / 512, 1 / 3):
            with self.assertRaisesRegex(ValueError, "finite FM"):
                phase(bad, 1)
            with self.assertRaisesRegex(ValueError, "finite FM"):
                phase(1, bad)

    def test_rounded_ratio_diagonal_and_polynomial_difference(self):
        # The direct quotient rounds up; the staged reciprocal product does not.
        self.assertEqual(bits(1 / 144), 0x3BE38E39)
        self.assertEqual(bits(phase(CUT, 9 / 16)[2]), 0x3BE38E38)
        self.assertEqual(phase(1, 1), (f32(math.pi / 4), None, 1))
        # Bound atan(1/2) by consecutive exact alternating sums. Both round
        # one binary32 word below the helper, without relying on host atan.
        for terms in (14, 15):
            bound = sum(
                Fraction((-1) ** i, (2 * i + 1) * 2 ** (2 * i + 1))
                for i in range(terms)
            )
            self.assertEqual(bits(float(bound)), 0x3EED6338)
        self.assertEqual(bits(phase(0.5, 1)[0]), 0x3EED6339)
        self.assertEqual(bits(phase(1, 0.5)[0]), 0x3F8DB70D)

    def test_nontrivial_history_and_zero_pair_hold(self):
        # Both products matter. First dot cancels, then the cross changes sign.
        mixed = fm_window(0, 2.4, 5)
        pos = 0
        for y, x in ((0, -0.5), (0.75, 0.25), (0.5, 0.25), (-0.25, -0.5)):
            pos = mixed.index(call(y, x), pos) + len(call(y, x))
        for scale in (2.4, 4.8):
            window = fm_window(0, scale, 3)
            self.assertEqual(window.count(boundary(ATAN2, LINK, SP)), 1)
            self.assertIn(call(1, 0), window)
            self.assertEqual(window.count(store(HELD, 0.5)), 3)
            for i in range(3):
                self.assertIn(store(OUTPUT + 4 * i, 0.5 * scale), window)
            # The binary64 offset leaves a small nonzero residual after +pi/2.
            residual = f32(f32(math.pi / 2) - 1.57079632675)
            self.assertGreater(residual, 0)
            self.assertIn(store(OUTPUT + 12, residual * f32(scale)), window)
            self.assertIn(struct.pack("<4f", 1, 0, scale, residual), window[-60:])

    def test_rejects_changed_operand_link_ratio_result_guard_access_or_length(self):
        data = bytearray().join(fm_trials())
        check_rx_fm(data)
        entry = data.index(call(CUT, -1))
        reduced = data.index(boundary(REDUCED, LINK, SP), entry)
        result = data.index(boundary(LINK, LINK, SP), reduced)
        end = data.index(boundary(STOP, SP, 0x11835D28))
        self.assertEqual(data.count(struct.pack("<IBI", ATAN2, 0, RETURN)), 120)
        self.assertEqual(data.count(boundary(ATAN2, LINK, SP)), 68)
        self.assertEqual(data.count(boundary(STOP, SP, 0x11835D28)), 24)
        for offset in (
            5,
            data.index(struct.pack("<IBI", STORE | ERRNO, 4, 1)) + 5,
            entry + 5,
            entry + 13,
            entry + 20,
            reduced + 13,
            reduced + 17,
            result + 5,
            result + 13,
            data.index(store(PREV_I, CUT)) + 4,
            data.index(struct.pack("<IB", STORE | OUTPUT, 4)) + 5,
            end + 13,
            end + 37,
            -32,
            -1,
        ):
            data[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "FM phase trial"):
                check_rx_fm(data)
            data[offset] ^= 1
        for wrong in (call(-1, CUT), call(-CUT, -1), call(CUT, 1)):
            with self.assertRaisesRegex(ValueError, "FM phase trial"):
                check_rx_fm(data.replace(call(CUT, -1), wrong, 1))
        for malformed in (data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_rx_fm(malformed)
