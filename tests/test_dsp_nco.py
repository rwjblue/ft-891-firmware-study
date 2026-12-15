"""Offline controls for the shared DSP 02-05 NCO step and fast math helpers."""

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
    fast_trig,
    nco_step,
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
            phase = 0.25
            for step, expected_phase in ((0.5, 0.75), (-0.5, 0.75), (0.25, 1.0)):
                with self.subTest(path=path, step=step):
                    old = phase
                    events = bytearray()
                    phase, sample = nco_step(
                        events, path, WORK, old, step, RETURN, STACK
                    )
                    self.assertEqual(phase, expected_phase)
                    if step < 0:
                        self.assertEqual(bits(sample), 0)
                        self.assertEqual(
                            events,
                            boundary(path.step, RETURN, STACK, WORK, bits(step))
                            + struct.pack(
                                "<IBIIBI", STORE | STACK, 4, RETURN, STACK, 4, RETURN
                            )
                            + boundary(RETURN, RETURN, STACK, 0),
                        )
                    else:
                        self.assertIn(
                            struct.pack("<IBfIBf", WORK, 4, old, STORE | WORK, 4, phase)
                            + boundary(path.math, path.link, STACK - 8, bits(phase)),
                            events,
                        )
                        self.assertNotIn(
                            boundary(path.math, path.link, STACK - 8, bits(old)), events
                        )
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
