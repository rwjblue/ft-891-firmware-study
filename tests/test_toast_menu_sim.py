"""Offline unit tests for ft891study.toastmenusim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import toastmenusim


class ToastMenuSimTests(unittest.TestCase):
    def test_vectors_cover_all_ops_and_pack_cleanly(self):
        vectors = toastmenusim.build_vectors()
        self.assertEqual(len(vectors), 529)
        self.assertTrue(all(len(v) == toastmenusim.INPUT_SIZE for v in vectors))
        ops = {v[0] for v in vectors}
        self.assertEqual(ops, {0, 1, 2, 3})
        packed = toastmenusim.pack_vectors(vectors)
        self.assertEqual(len(packed), 4 + len(vectors) * toastmenusim.INPUT_SIZE)

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(toastmenusim.RECORD_SIZE))
        good = toastmenusim.parse_records(37, rec + toastmenusim.MARKER, 1)
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            toastmenusim.parse_records(0, rec + toastmenusim.MARKER, 1)
        with self.assertRaises(ValueError):
            toastmenusim.parse_records(37, rec, 1)
        with self.assertRaises(ValueError):
            toastmenusim.parse_records(37, rec[:-1] + toastmenusim.MARKER, 1)

    def test_host_oracle_matches_all_vectors_offline(self):
        vectors = toastmenusim.build_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            records = toastmenusim.run_host_oracle(vectors, Path(tmp))
        self.assertEqual(len(records), len(vectors))
        for vec, rec in zip(vectors, records, strict=True):
            self.assertEqual(rec[4], 1)  # saved_regs_ok
            expected_delta = 58 if vec[0] == toastmenusim.OP_TOAST_TAIL else 0
            actual_delta = (rec[2] << 8) | rec[3]
            self.assertEqual(actual_delta, expected_delta)


if __name__ == "__main__":
    unittest.main()
