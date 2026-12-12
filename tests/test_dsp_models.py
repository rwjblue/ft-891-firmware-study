"""Synthetic counterexamples for the private cross-board checks."""

import math
import struct
import unittest
from unittest.mock import Mock

from ft891study import cw, cw_envelope, dsp_cinit, dsp_models


def floats(values):
    return struct.pack(f"<{len(values)}f", *values)


class DspModelsTests(unittest.TestCase):
    def setUp(self):
        self.main = bytearray(cw.DISPLAY_WORDS + 128)
        self.main[cw.DISPLAY_BIAS] = 25
        self.main[cw.NORMAL_DEFAULT] = 1
        widths = [100 * (i + 1) for i in range(cw.WIDTHS)]
        for addr in (cw.CW_WORDS, cw.DISPLAY_WORDS + 50):
            struct.pack_into(">17H", self.main, addr, *widths)
        for addr in (dsp_models.SSB_WORDS, cw.DISPLAY_WORDS):
            struct.pack_into(">21H", self.main, addr, *range(100, 121))
        half = [16000 + w / 2 for w in widths]
        self.tables = {
            "dsp_rx_if_cw_center_hz_table": floats(half),
            "dsp_rx_if_cw_lo_edge_hz_table": floats(half),
            "dsp_rx_if_cw_hi_edge_hz_table": floats([2 * h for h in half]),
            "dsp_rx_if_ssb_hi_edge_hz_table": floats([32100] * 21),
            "dsp_rx_if_ssb_lo_edge_hz_table": floats([16050] * 21),
            "dsp_rx_if_lsb_center_offset_table": floats([-50] * 21),
            "dsp_rx_if_usb_center_offset_table": floats([50] * 21),
            "dsp_rx_if_lsb_center_hz_table": floats([16000] * 21),
            "dsp_rx_if_usb_center_hz_table": floats([16100] * 21),
            "dsp_cw_tx_env_raised_cosine_table": floats(
                cw_envelope.raised_cosine_table()
            ),
            "dsp_cw_tx_env_linear_table": floats(cw_envelope.linear_table()),
            "dsp_eq_contour_db_table": floats(
                [math.sqrt(10 ** (i / 10)) for i in range(-40, 41)]
            ),
        }
        self.runtime = Mock(spec=dsp_cinit.DspRuntime)
        self.runtime.table.side_effect = self.tables.__getitem__

    def check(self):
        return dsp_models.check_models(self.runtime, self.main)

    def test_count_matches_and_report_the_counterexample_separately(self):
        report = self.check()
        self.assertIn("17 MAIN widths", report)
        self.assertIn("20 mismatches", report)
        self.assertIn("81/81 exact", report)
        self.assertEqual(report.count("99/99 exact"), 2)
        self.assertNotIn("32100", report)

    def test_ssb_table_disagreement_is_not_a_dsp_offset(self):
        self.main[dsp_models.SSB_WORDS + 41] ^= 1
        with self.assertRaisesRegex(ValueError, "standalone SSB widths"):
            self.check()

    def test_check_both_cross_board_and_internal_relationships(self):
        for name, message in (
            ("dsp_rx_if_cw_lo_edge_hz_table", "MAIN CW"),
            ("dsp_rx_if_usb_center_offset_table", "inconsistent DSP SSB"),
            ("dsp_eq_contour_db_table", "differs from model"),
        ):
            with self.subTest(name=name):
                original = self.tables[name]
                self.tables[name] = bytes(len(original))
                with self.assertRaisesRegex(ValueError, message):
                    self.check()
                self.tables[name] = original

    def test_table_guards_and_tolerance(self):
        name = "dsp_cw_tx_env_linear_table"
        original = self.tables.pop(name)
        with self.assertRaisesRegex(ValueError, "missing initialized"):
            self.check()
        for data, message in (
            (original[:-4], "99 binary32"),
            (floats([math.nan]) + original[4:], "non-finite"),
            (original[:-4] + bytes(4), "index 98"),
        ):
            self.tables[name] = data
            with self.assertRaisesRegex(ValueError, message):
                self.check()
        self.tables[name] = floats([1e-9]) + original[4:]
        self.assertIn("98/99 exact", self.check())
