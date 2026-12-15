"""Offline checks for the shared DSP 02-05 binary32 rounding helper."""

import json
import unittest
from pathlib import Path

from tools.dsp_rts_rounding_model import rounding_words


class RtsRoundingTests(unittest.TestCase):
    def test_rounding_words_matches_shared_vectors_and_rejects_nonfinite_inputs(self):
        path = Path(__file__).parent / "dsp/rts-rounding.json"
        rows = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(len(rows), 60)
        for row in rows:
            word, fraction, whole, nearest = (int(x, 16) for x in row)
            self.assertEqual(rounding_words(word), (fraction, whole, nearest), row)
        for word in (0x7F800000, 0xFF800000, 0x7FC00001):
            with self.assertRaisesRegex(ValueError, "nonfinite"):
                rounding_words(word)
