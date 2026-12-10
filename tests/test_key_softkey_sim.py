"""Offline unit tests for ft891study.keysoftkeysim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import keysoftkeysim


class KeySoftkeySimTests(unittest.TestCase):
    def test_vectors_cover_all_ops_and_pack_cleanly(self):
        vectors = keysoftkeysim.build_vectors()
        self.assertEqual(len(vectors), 244)
        self.assertTrue(all(len(v) == keysoftkeysim.INPUT_SIZE for v in vectors))
        ops = {v[0] for v in vectors}
        self.assertEqual(ops, set(range(8)))
        packed = keysoftkeysim.pack_vectors(vectors)
        self.assertEqual(len(packed), 4 + len(vectors) * keysoftkeysim.INPUT_SIZE)

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(keysoftkeysim.RECORD_SIZE))
        good = keysoftkeysim.parse_records(37, rec + keysoftkeysim.MARKER, 1)
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            keysoftkeysim.parse_records(0, rec + keysoftkeysim.MARKER, 1)
        with self.assertRaises(ValueError):
            keysoftkeysim.parse_records(37, rec, 1)
        with self.assertRaises(ValueError):
            keysoftkeysim.parse_records(37, rec[:-1] + keysoftkeysim.MARKER, 1)

    def test_host_oracle_matches_all_vectors_offline(self):
        vectors = keysoftkeysim.build_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            records = keysoftkeysim.run_host_oracle(vectors, Path(tmp))
        self.assertEqual(len(records), len(vectors))
        for vec, rec in zip(vectors, records, strict=True):
            self.assertEqual(rec[13], 1)  # saved_regs_ok
            self.assertLess(rec[14], 20)  # no call-trace truncation
            # [CLAR] (key 4) on short_release..final_release must emit 0 calls
            if vec[0] >= keysoftkeysim.OP_SHORT_REL and vec[1] == 4:
                self.assertEqual(rec[14], 0)


if __name__ == "__main__":
    unittest.main()
