"""Offline unit tests for ft891study.txmeterssim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import txmeterssim


class TxMetersSimTests(unittest.TestCase):
    def test_vectors_and_synth_scales_pack_cleanly(self):
        m_vecs = txmeterssim.build_main_vectors()
        p_vecs = txmeterssim.build_panel_vectors()
        self.assertEqual(len(m_vecs), 110)
        self.assertEqual(len(p_vecs), 310)
        self.assertTrue(all(len(v) == txmeterssim.MAIN_INPUT_SIZE for v in m_vecs))
        self.assertTrue(all(len(v) == txmeterssim.PANEL_INPUT_SIZE for v in p_vecs))
        self.assertEqual(len(txmeterssim.synth_scales_blob()), 6 * 118 * 2)

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(txmeterssim.MAIN_RECORD_SIZE))
        good = txmeterssim.parse_records(
            37,
            rec + txmeterssim.MAIN_MARKER,
            1,
            txmeterssim.MAIN_MARKER,
            txmeterssim.MAIN_RECORD_SIZE,
        )
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            txmeterssim.parse_records(
                0,
                rec + txmeterssim.MAIN_MARKER,
                1,
                txmeterssim.MAIN_MARKER,
                txmeterssim.MAIN_RECORD_SIZE,
            )
        with self.assertRaises(ValueError):
            txmeterssim.parse_records(
                37, rec, 1, txmeterssim.MAIN_MARKER, txmeterssim.MAIN_RECORD_SIZE
            )

    def test_host_oracles_match_all_vectors_offline_without_truncation(self):
        m_vecs = txmeterssim.build_main_vectors()
        p_vecs = txmeterssim.build_panel_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            m_recs = txmeterssim.run_host_oracle("main", m_vecs, Path(tmp))
            p_recs = txmeterssim.run_host_oracle("panel", p_vecs, Path(tmp))
        self.assertEqual(len(m_recs), len(m_vecs))
        self.assertEqual(len(p_recs), len(p_vecs))
        for rec in m_recs:
            self.assertEqual(rec[4], 1)  # saved_regs_ok
            self.assertLess(rec[5], 10)  # no call-trace truncation
        for rec in p_recs:
            self.assertEqual(rec[12], 1)  # saved_regs_ok
            self.assertLess(rec[13], 6)  # no call-trace truncation


if __name__ == "__main__":
    unittest.main()
