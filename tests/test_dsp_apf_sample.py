"""Offline DSP 02-05 APF step checks with a synthetic polynomial."""

import math
import struct
import unittest

from tools.dsp_apf_sample_model import (
    FILTER,
    FIR,
    LINK,
    POLY,
    REMI,
    RETURN,
    SINE,
    SP,
    STACK,
    TABLE,
    TURN,
    apf_sample_trials,
    check_apf_sample,
    sine,
)
from tools.dsp_audio_model import STORE, f32
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import boundary

# The tests need no private .cinit input. Supply the Taylor coefficients.
WEIGHTS = struct.pack(
    "<4f", *(s / math.factorial(i) for i, s in ((9, 1), (7, -1), (5, 1), (3, -1)))
)
TABLES = {TABLE: WEIGHTS}


class ApfSampleTests(unittest.TestCase):
    def test_signed_sine_across_quadrants(self):
        weights = struct.unpack("<4f", WEIGHTS)
        for x in (
            0,
            0.5,
            1.5,
            f32(math.pi / 2),
            2.25,
            f32(math.pi),
            f32(1.5 * math.pi),
            TURN,
        ):
            for angle in (x, -x):
                residue, sample = sine(angle, weights)
                self.assertLessEqual(abs(residue), f32(math.pi / 2))
                self.assertAlmostEqual(sample, math.sin(angle), delta=4e-6)
        for x in (math.nan, math.inf, 2**-149, -7, 0.1):
            with self.assertRaisesRegex(ValueError, "APF angle"):
                sine(x, weights)

    def test_first_sample_reads_three_new_phases_and_wraps_the_first_line(self):
        rows = list(apf_sample_trials(TABLES))
        self.assertEqual(len(rows), 66)
        sample = rows[16]
        calls = [
            boundary(SINE, link, SP, bits(angle))
            for link, angle in zip(
                (0x11806354, 0x118063C8, 0x11806430), (0.5, 2.25, -0.75), strict=True
            )
        ]
        calls += [
            boundary(
                FIR, 0x118064A0, SP, FILTER + 1252, bits(f32(math.sin(0.5)) * 0.75)
            ),
            boundary(REMI, LINK, SP, 3, 3),
            boundary(LINK, LINK, SP, 0),
            struct.pack("<IBI", STORE | (FILTER + 1264), 4, 0),
        ]
        positions = [sample.index(call) for call in calls]
        self.assertEqual(positions, sorted(positions))
        for i in (25, 26, 27):
            self.assertEqual(rows[i].count(boundary(FIR, 0x11806520, SP)), 1)
            self.assertEqual(rows[i].count(boundary(REMI, LINK, SP)), 1)
        self.assertEqual(rows[16].count(boundary(REMI, LINK, SP)), 3)

    def test_frame_rejects_changed_control_helper_return_memory_and_length(self):
        rows = list(apf_sample_trials(TABLES))
        data = b"".join(rows)
        check_apf_sample(data, TABLES)
        for at in (
            0,
            13,
            data.index(boundary(POLY, RETURN, STACK - 48)) + 13,
            data.index(boundary(REMI, LINK, SP)) + 17,
            data.index(boundary(LINK, LINK, SP)) + 13,
            data.index(boundary(0x11806520, LINK, SP)) + 13,
            len(data) - 3100,
            len(data) - 1,
        ):
            bad = bytearray(data)
            bad[at] ^= 1
            with self.assertRaisesRegex(ValueError, "APF sample trial"):
                check_apf_sample(bad, TABLES)
        for bad in (rows[1] + rows[0] + b"".join(rows[2:]), data[:-1], data + b"\x00"):
            with self.assertRaisesRegex(ValueError, "APF sample"):
                check_apf_sample(bad, TABLES)
        for bad in ({}, {TABLE: WEIGHTS[:-1]}, {TABLE: WEIGHTS + b"\0"}):
            with self.assertRaisesRegex(ValueError, "polynomial"):
                check_apf_sample(data, bad)
