"""Offline unit tests for ft891study.keydispatchsim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import keydispatchsim


class KeyDispatchSimTests(unittest.TestCase):
    def test_vectors_cover_all_states_and_pack_cleanly(self):
        vectors = keydispatchsim.build_vectors()
        self.assertEqual(len(vectors), 1091)
        self.assertTrue(all(len(v) == keydispatchsim.INPUT_SIZE for v in vectors))
        states = {v[7] for v in vectors}
        self.assertEqual(states, {0, 1, 2, 3, 4, 255})
        packed = keydispatchsim.pack_vectors(vectors)
        self.assertEqual(len(packed), 4 + len(vectors) * keydispatchsim.INPUT_SIZE)

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(keydispatchsim.RECORD_SIZE))
        good = keydispatchsim.parse_records(37, rec + keydispatchsim.MARKER, 1)
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            keydispatchsim.parse_records(0, rec + keydispatchsim.MARKER, 1)
        with self.assertRaises(ValueError):
            keydispatchsim.parse_records(37, rec, 1)
        with self.assertRaises(ValueError):
            keydispatchsim.parse_records(37, rec[:-1] + keydispatchsim.MARKER, 1)

    def test_host_oracle_matches_all_vectors_offline(self):
        vectors = keydispatchsim.build_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            records = keydispatchsim.run_host_oracle(vectors, Path(tmp))
        self.assertEqual(len(records), len(vectors))
        # Spot-check out-of-range states emit only [debounce(1), edge_scan(2)]
        for vec, rec in zip(vectors, records, strict=True):
            if vec[7] >= 3:
                self.assertEqual(rec[11], 2)
                self.assertEqual(list(rec[12:14]), [1, 2])
                self.assertEqual(rec[:11], vec[:11])


if __name__ == "__main__":
    unittest.main()
