"""Offline unit tests for ft891study.multiknobsim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import multiknobsim


class MultiKnobSimTests(unittest.TestCase):
    def test_vectors_pack_cleanly_and_cover_all_45_func_ids(self):
        vectors = multiknobsim.build_vectors()
        self.assertEqual(len(vectors), 1063)
        self.assertTrue(all(len(v) == multiknobsim.INPUT_SIZE for v in vectors))
        packed = multiknobsim.pack_vectors(vectors)
        self.assertEqual(len(packed), 4 + len(vectors) * multiknobsim.INPUT_SIZE)
        # Ensure all 45 switch IDs appear in soft_key_a vectors
        seen_a = {v[23] for v in vectors}
        self.assertTrue(set(range(45)).issubset(seen_a))

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(multiknobsim.RECORD_SIZE))
        good = multiknobsim.parse_records(37, rec + multiknobsim.MARKER, 1)
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            multiknobsim.parse_records(0, rec + multiknobsim.MARKER, 1)
        with self.assertRaises(ValueError):
            multiknobsim.parse_records(37, rec, 1)
        with self.assertRaises(ValueError):
            multiknobsim.parse_records(37, rec[:-1] + multiknobsim.MARKER, 1)

    def test_host_oracle_matches_all_vectors_offline(self):
        vectors = multiknobsim.build_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            records = multiknobsim.run_host_oracle(vectors, Path(tmp))
        self.assertEqual(len(records), len(vectors))
        # Every vector must leave cat_multi_knob_steps (offset 11) zeroed on exit
        self.assertTrue(all(rec[11] == 0 for rec in records))


if __name__ == "__main__":
    unittest.main()
