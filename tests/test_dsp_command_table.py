"""Offline failure checks for the optional DSP 02-05 packet probe."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import check_dsp_command_table as probe


class DspCommandTableTests(unittest.TestCase):
    def test_wrong_digest_stops_before_ghidra(self):
        with tempfile.TemporaryDirectory() as tmp:
            image = Path(tmp) / "synthetic"
            image.write_bytes(bytes(0x40000))
            with patch.object(probe.ghidraproject, "headless") as launcher:
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    probe.check(image)
                launcher.assert_not_called()

    def test_headless_success_without_script_result_is_not_a_pass(self):
        with (
            patch.object(probe.stock, "read_decoded", return_value=b"synthetic"),
            patch.object(probe.ghidraproject, "headless", return_value="unused"),
            patch.object(probe, "subprocess"),
        ):
            with self.assertRaisesRegex(RuntimeError, "did not complete"):
                probe.check(Path(__file__))

    def test_matching_counts_do_not_hide_swapped_slots(self):
        mask = bytes([0, 1]) * 64
        self.assertEqual(probe.compare_masks(mask, mask), 64)
        with self.assertRaisesRegex(ValueError, "2/128"):
            probe.compare_masks(mask, mask[:-2] + bytes([1, 0]))

    def test_reject_incomplete_and_nonbinary_results_even_if_equal(self):
        for bad in (bytes(127), bytes(129), bytes(127) + b"\x02"):
            with self.subTest(size=len(bad)):
                with self.assertRaisesRegex(ValueError, "128 binary"):
                    probe.compare_masks(bad, bad)
