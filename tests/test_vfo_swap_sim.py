"""Offline unit tests for ft891study.vfoswapsim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import vfoswapsim


class VfoSwapSimTests(unittest.TestCase):
    def test_vectors_pack_cleanly(self):
        vecs = vfoswapsim.build_vectors()
        self.assertEqual(len(vecs), 363)
        self.assertTrue(all(len(v) == vfoswapsim.INPUT_SIZE for v in vecs))
        blob = vfoswapsim.pack_vectors(vecs)
        self.assertEqual(len(blob), 4 + len(vecs) * vfoswapsim.INPUT_SIZE)

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(vfoswapsim.RECORD_SIZE))
        good = vfoswapsim.parse_records(37, rec + vfoswapsim.MARKER, 1)
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            vfoswapsim.parse_records(0, rec + vfoswapsim.MARKER, 1)
        with self.assertRaises(ValueError):
            vfoswapsim.parse_records(37, rec, 1)
        with self.assertRaises(ValueError):
            vfoswapsim.parse_records(37, rec[:10] + vfoswapsim.MARKER, 1)

    def test_host_oracle_matches_all_vectors_offline_without_truncation(self):
        vecs = vfoswapsim.build_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            recs = vfoswapsim.run_host_oracle(vecs, Path(tmp))
        self.assertEqual(len(recs), len(vecs))
        max_calls = 0
        for rec in recs:
            self.assertEqual(rec[9], 1)  # saved_regs_ok
            self.assertLess(rec[10], 24)  # no call-trace truncation
            max_calls = max(max_calls, rec[10])
        self.assertEqual(max_calls, 21)


if __name__ == "__main__":
    unittest.main()
