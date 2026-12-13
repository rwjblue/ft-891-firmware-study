"""Offline TX baseband checks with synthetic filter tables."""

import struct
import unittest

from tools.dsp_baseband_model import (
    baseband_audio,
    baseband_calls,
    check_baseband,
    dc_block,
)
from tools.dsp_cascade_model import biquad, f32


def identity_tables():
    return {0x11833268: struct.pack("<3f", 1, 0, 0) * 4, 0x11833298: bytes(32)}


class BasebandTests(unittest.TestCase):
    def test_dc_order_and_history(self):
        y, saved = dc_block((1, 0), (0, 0))
        self.assertEqual(y, (1, f32(0.999) - 1))
        self.assertEqual(saved, (0, y[1]))
        # Subtracting the old input before adding feedback would retain this term.
        y, saved = dc_block((1,), (1, 2**-25))
        self.assertEqual((y, saved), ((0,), (1, 0)))

    def test_no_four_sample_boundaries_inside_a_section(self):
        # 1 + eps rounds to 1, but 1 - eps is exactly representable.
        eps = 2**-24
        x = (0, 0, 0, 1, 1) + (0,) * 27
        b, a = (1, eps, 0), (1, 0)
        whole, _ = biquad(x, b, a, (0, 0))
        _, saved = biquad(x[:4], b, a, (0, 0))
        split, _ = biquad(x[4:8], b, a, saved)
        self.assertEqual((whole[4], split[0]), (0, eps))
        with self.assertRaises(ValueError):
            biquad(x[:8], b, a, (0, 0))

    def test_four_stages_then_two_copies_of_every_eighth_output(self):
        tables = identity_tables()
        tables[0x11833268] = struct.pack("<3f", 0.5, 0, 0) * 4
        words = struct.unpack("<178f", baseband_audio(tables, False))
        self.assertEqual(words[:160:32], (1, 0.5, 0.25, 0.125, 0.0625))
        self.assertEqual(words[160:162], (0, words[31]))
        self.assertEqual(words[162:170], (0,) * 8)
        self.assertEqual(words[170:], words[128:160:8] * 2)
        for addr in tables:
            with self.assertRaisesRegex(ValueError, "baseband coefficients"):
                baseband_audio({**tables, addr: tables[addr][:-1]}, False)

    def test_processor_copy_and_optional_preemphasis(self):
        for mode in range(10):
            calls = list(baseband_calls(mode))
            self.assertEqual(len(calls), 5 if mode == 6 else 4)
            self.assertEqual(
                [c[0] for c in calls[1:4]], [0x118112C4, 0x118132CC, 0x1180AD50]
            )
            self.assertEqual(len({c[1] for c in calls[1:]}), 1)
            target, arg, _ = calls[0]
            if mode in (0, 1, 5):
                self.assertEqual((target, arg), (0x1180A544, calls[1][1]))
            else:
                self.assertEqual((target, arg), (0x1180A3AC, calls[1][1] + 16))
            if mode == 6:
                self.assertEqual(calls[-1][0], 0x11812058)

    def test_reject_changed_stages_state_copies_and_calls(self):
        tables = identity_tables()
        data = bytearray()
        for varied in (False, True):
            for mode in range(10):
                data += baseband_audio(tables, varied)
                for call in baseband_calls(mode):
                    data += struct.pack("<3I", *call)
        self.assertEqual(len(data), 15224)
        check_baseband(data, tables)
        for offset in (0, 128, 512, 640, 648, 680, 696, 712, 716, 720, 7612, -1):
            damaged = data.copy()
            damaged[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "unexpected TX baseband"):
                check_baseband(damaged, tables)
        for damaged in (data[:-1], data + b"x"):
            with self.assertRaises(ValueError):
                check_baseband(damaged, tables)
