"""Offline unit tests for ft891study.framiosim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import framiosim


class FramIoSimTests(unittest.TestCase):
    def test_vectors_cover_all_ops_and_pack_cleanly(self):
        vectors = framiosim.build_vectors()
        self.assertEqual(len(vectors), 768)
        self.assertTrue(all(len(v) == framiosim.INPUT_SIZE for v in vectors))
        ops = {v[0] for v in vectors}
        self.assertEqual(ops, {0, 1, 2, 3, 4, 5})
        packed = framiosim.pack_vectors(vectors)
        self.assertEqual(len(packed), 4 + len(vectors) * framiosim.INPUT_SIZE)

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(framiosim.RECORD_SIZE))
        good = framiosim.parse_records(37, rec + framiosim.MARKER, 1)
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            framiosim.parse_records(0, rec + framiosim.MARKER, 1)
        with self.assertRaises(ValueError):
            framiosim.parse_records(37, rec, 1)
        with self.assertRaises(ValueError):
            framiosim.parse_records(37, rec[:-1] + framiosim.MARKER, 1)

    def test_host_oracle_matches_all_vectors_offline(self):
        vectors = framiosim.build_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            records = framiosim.run_host_oracle(vectors, Path(tmp))
        self.assertEqual(len(records), len(vectors))
        # Spot-check watchdog counts: 1 for block ops (1, 3), 0 for byte/SPI ops
        for vec, rec in zip(vectors, records, strict=True):
            expected_wdog = 1 if vec[0] in (1, 3) else 0
            self.assertEqual(rec[3], expected_wdog)
            self.assertEqual(rec[10], 1)


if __name__ == "__main__":
    unittest.main()
