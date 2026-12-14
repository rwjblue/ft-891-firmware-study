"""Offline controls for the DSP 02-05 NCO schedules and fast math oracle."""

import json
import math
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STACK, STORE, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_nco_model import (
    COSINE,
    MAGNITUDES,
    RETURN,
    SINE,
    TURN,
    check_nco_math,
    fast_trig,
    nco_sequence,
    nco_trials,
    phase_stores,
)
from tools.dsp_rx_demod_model import boundary
from tools.dsp_rx_frame_model import WORK


class NcoTests(unittest.TestCase):
    def test_quarter_turn_vectors_and_signed_controls(self):
        path = Path(__file__).parent / "dsp/nco-math.json"
        vectors = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(len(vectors), 12)
        for word, sn, sine, cn, cosine in vectors:
            x = value(int(word, 16))
            self.assertIn(x, MAGNITUDES)
            for arg in (x, -x):
                _, n, _, sample = fast_trig(arg, cosine=False)
                self.assertEqual(
                    (n, bits(sample)), (sn, int(sine, 16) ^ (bits(arg) & 0x80000000))
                )
                _, n, _, sample = fast_trig(arg, cosine=True)
                self.assertEqual((n, bits(sample)), (cn, int(cosine, 16)))
        for x in MAGNITUDES:
            for arg in (x, -x):
                for cosine, reference in ((False, math.sin), (True, math.cos)):
                    sample = fast_trig(arg, cosine=cosine)[3]
                    self.assertLess(abs(sample - reference(arg)), 2**-22)
        self.assertEqual(bits(fast_trig(-0.0, cosine=False)[3]), 0x80000000)
        self.assertEqual(
            bits(fast_trig(1.25, cosine=True)[3]), bits(math.cos(1.25)) - 5
        )

    def test_validates_step_before_phase_access_and_keeps_state_across_calls(self):
        for path in (SINE, COSINE):
            first, rejected, last = nco_sequence(0, path, (0.25, 0.5, -0.5, 0.25))
            for record, old, new in ((first, 0.25, 0.75), (last, 0.75, 1)):
                self.assertIn(
                    struct.pack("<IBfIBf", WORK, 4, old, STORE | WORK, 4, new)
                    + boundary(path.math, path.link, STACK - 8, bits(new)),
                    record,
                )
                self.assertNotIn(
                    boundary(path.math, path.link, STACK - 8, bits(old)), record
                )
            self.assertEqual(
                rejected[:-28],
                boundary(path.step, RETURN, STACK, WORK, bits(-0.5))
                + struct.pack("<IBIIBI", STORE | STACK, 4, RETURN, STACK, 4, RETURN)
                + boundary(RETURN, RETURN, STACK, 0),
            )
            self.assertEqual(rejected[-28:], first[-28:])
        self.assertEqual(phase_stores(0.25, value(bits(TURN) + 1)), ())
        self.assertEqual(phase_stores(0.5, -(2**-126)), ())
        self.assertEqual(phase_stores(0.5, -(2**-149)), (0.5,))

    def test_wraps_after_rounding_and_stores_no_intermediate_turns(self):
        self.assertEqual(phase_stores(TURN, TURN), (2 * TURN, TURN))
        self.assertEqual(phase_stores(TURN, 2**-23), (TURN,))
        self.assertEqual(phase_stores(TURN, 2**-22), (TURN + 2**-21, 2**-21))
        self.assertEqual(phase_stores(-0.5, 0.5), (0.0,))
        self.assertEqual(phase_stores(-0.5, value(bits(0.5) - 1)), (-(2**-25), TURN))
        for old, turns in ((20, 3), (-20, -4)):
            total = expected = old + 1
            for _ in range(abs(turns)):
                expected = f32(expected - math.copysign(TURN, turns))
            self.assertNotEqual(expected, f32(total % TURN))
            self.assertEqual(phase_stores(old, 1), (total, expected))
        with self.assertRaises(ValueError):
            phase_stores(2**30, 1)

    def test_rejects_changed_call_fold_link_access_guard_and_length(self):
        trials = list(nco_trials())
        self.assertEqual(len(trials), 304)
        data = b"".join(trials)
        check_nco_math(data)
        call = data.index(boundary(SINE.math, SINE.link, STACK - 8, bits(0.75)))
        reduced = data.index(boundary(SINE.reduced, SINE.link, STACK - 8), call)
        link = data.index(boundary(SINE.link, SINE.link, STACK - 8), reduced)
        for offset in (
            call - 9,
            call - 5,
            call - 1,
            call,
            call + 5,
            call + 13,
            reduced + 17,
            reduced + 21,
            reduced + 25,
            link,
            link + 13,
            -28,
            -1,
        ):
            bad = bytearray(data)
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "NCO math trial"):
                check_nco_math(bad)
        for bad in (data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_nco_math(bad)
