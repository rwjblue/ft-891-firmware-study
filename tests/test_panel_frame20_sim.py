"""Offline unit tests for ft891study.panelframe20sim (no Yaesu firmware required)."""

import tempfile
import unittest
from pathlib import Path

from ft891study import panelframe20sim


class PanelFrame20SimTests(unittest.TestCase):
    def test_vectors_pack_cleanly(self):
        m_vecs = panelframe20sim.build_main_vectors()
        p_vecs = panelframe20sim.build_panel_vectors()
        self.assertEqual(len(m_vecs), 96)
        self.assertEqual(len(p_vecs), 48)
        self.assertTrue(all(len(v) == panelframe20sim.MAIN_INPUT_SIZE for v in m_vecs))
        self.assertTrue(all(len(v) == panelframe20sim.PANEL_INPUT_SIZE for v in p_vecs))

    def test_parse_records_rejects_bad_exit_marker_or_length(self):
        rec = bytes(range(panelframe20sim.MAIN_RECORD_SIZE))
        good = panelframe20sim.parse_records(
            37,
            rec + panelframe20sim.MAIN_MARKER,
            1,
            panelframe20sim.MAIN_MARKER,
            panelframe20sim.MAIN_RECORD_SIZE,
        )
        self.assertEqual(good, [rec])
        with self.assertRaises(ValueError):
            panelframe20sim.parse_records(
                0,
                rec + panelframe20sim.MAIN_MARKER,
                1,
                panelframe20sim.MAIN_MARKER,
                panelframe20sim.MAIN_RECORD_SIZE,
            )
        with self.assertRaises(ValueError):
            panelframe20sim.parse_records(
                37,
                rec,
                1,
                panelframe20sim.MAIN_MARKER,
                panelframe20sim.MAIN_RECORD_SIZE,
            )

    def test_host_oracles_match_all_vectors_offline_without_truncation(self):
        m_vecs = panelframe20sim.build_main_vectors()
        p_vecs = panelframe20sim.build_panel_vectors()
        with tempfile.TemporaryDirectory() as tmp:
            m_recs = panelframe20sim.run_host_oracle("main", m_vecs, Path(tmp))
            p_recs = panelframe20sim.run_host_oracle("panel", p_vecs, Path(tmp))
        self.assertEqual(len(m_recs), len(m_vecs))
        self.assertEqual(len(p_recs), len(p_vecs))
        for rec in m_recs:
            self.assertEqual(rec[12], 1)  # saved_regs_ok
        max_calls = 0
        for rec in p_recs:
            self.assertEqual(rec[9], 1)  # saved_regs_ok
            self.assertLess(rec[10], 16)  # no call-trace truncation
            max_calls = max(max_calls, rec[10])
        self.assertEqual(max_calls, 14)


if __name__ == "__main__":
    unittest.main()
