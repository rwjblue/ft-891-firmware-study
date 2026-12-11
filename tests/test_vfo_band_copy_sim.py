"""Offline unit tests for ft891study.vfobandcopysim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import vfobandcopysim


class VfoBandCopySimTests(unittest.TestCase):
    def test_vectors_pack_cleanly(self):
        vecs = vfobandcopysim.build_vectors()
        self.assertEqual(len(vecs), 176)
        self.assertTrue(all(len(v) == vfobandcopysim.INPUT_SIZE for v in vecs))
        blob = vfobandcopysim.pack_vectors(vecs)
        self.assertEqual(len(blob), 4 + len(vecs) * vfobandcopysim.INPUT_SIZE)

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(vfobandcopysim.RECORD_SIZE))
        good = vfobandcopysim.parse_records(37, rec + vfobandcopysim.MARKER, 1)
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            vfobandcopysim.parse_records(0, rec + vfobandcopysim.MARKER, 1)
        with self.assertRaises(ValueError):
            vfobandcopysim.parse_records(37, rec, 1)
        with self.assertRaises(ValueError):
            vfobandcopysim.parse_records(37, rec[:10] + vfobandcopysim.MARKER, 1)

    def test_host_oracle_matches_all_vectors_offline_without_truncation(self):
        vecs = vfobandcopysim.build_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            recs = vfobandcopysim.run_host_oracle(vecs, Path(tmp))
        self.assertEqual(len(recs), len(vecs))
        max_calls = 0
        for rec in recs:
            self.assertEqual(rec[14], 1)  # saved_regs_ok
            self.assertLess(rec[15], 16)  # no call-trace truncation
            max_calls = max(max_calls, rec[15])
        self.assertEqual(max_calls, 11)


if __name__ == "__main__":
    unittest.main()
