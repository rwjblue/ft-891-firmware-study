"""Offline unit tests for ft891study.menuitemssim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import menuitemssim


class MenuItemsSimTests(unittest.TestCase):
    def test_vectors_pack_cleanly(self):
        vecs = menuitemssim.build_vectors()
        self.assertEqual(len(vecs), 1224)
        self.assertTrue(all(len(v) == menuitemssim.INPUT_SIZE for v in vecs))
        blob = menuitemssim.pack_vectors(vecs)
        self.assertEqual(len(blob), 4 + len(vecs) * menuitemssim.INPUT_SIZE)

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(menuitemssim.RECORD_SIZE))
        good = menuitemssim.parse_records(37, rec + menuitemssim.MARKER, 1)
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            menuitemssim.parse_records(0, rec + menuitemssim.MARKER, 1)
        with self.assertRaises(ValueError):
            menuitemssim.parse_records(37, rec, 1)
        with self.assertRaises(ValueError):
            menuitemssim.parse_records(37, rec[:10] + menuitemssim.MARKER, 1)

    def test_host_oracle_matches_all_vectors_offline_without_truncation(self):
        vecs = menuitemssim.build_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            recs = menuitemssim.run_host_oracle(vecs, Path(tmp))
        self.assertEqual(len(recs), len(vecs))
        max_calls = 0
        for rec in recs:
            self.assertEqual(rec[17], 1)  # saved_regs_ok
            self.assertLess(rec[18], 6)  # no call-trace truncation
            max_calls = max(max_calls, rec[18])
        self.assertEqual(max_calls, 2)


if __name__ == "__main__":
    unittest.main()
