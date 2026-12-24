"""Offline failure checks for the optional DSP 02-05 packet probe."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import check_dsp_execution as probe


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

    def test_parse_jobs_and_disjoint_group_partition(self):
        self.assertEqual(probe.parse_jobs(None), 1)
        self.assertEqual(probe.parse_jobs(""), 1)
        self.assertEqual(probe.parse_jobs(1), 1)
        self.assertEqual(probe.parse_jobs("4"), 4)
        self.assertGreaterEqual(probe.parse_jobs("auto"), 1)
        for bad in (0, -1, True, "0", "-2", "abc"):
            with self.subTest(raw=bad):
                with self.assertRaises(ValueError):
                    probe.parse_jobs(bad)

        self.assertEqual(tuple(probe.GROUP_OUTPUTS), probe.PROBE_GROUPS)
        for group, names in probe.GROUP_OUTPUTS.items():
            self.assertEqual(names, (), f"unexpected legacy outputs in {group}")
        catalog = probe.load_report_catalog()
        by_group = {group: set() for group in probe.PROBE_GROUPS}
        for row in catalog:
            self.assertEqual(row.route, "check")
            by_group[row.group].add(row.expected.source)
        for group, names in by_group.items():
            self.assertTrue(names, f"empty catalog group {group}")
        for group, source in (
            ("core", "fft"),
            ("rx", "rx-fm-af"),
            ("rx", "ctcss"),
            ("rx", "cw-zerobeat"),
            ("rx", "rx-if-width"),
            ("rx", "rx-if-stages"),
            ("rx", "rx-if-cw-data"),
            ("rx", "nb-setup"),
            ("rx", "apf-linked"),
            ("rx", "soft-division"),
            ("rx", "rts-tangent"),
            ("io", "fir-steps"),
            ("io", "cascades"),
            ("io", "live"),
            ("tx", "gain-math"),
        ):
            self.assertIn(source, by_group[group])

    def test_missing_output_fails_its_group(self):
        catalog = probe.load_report_catalog()

        def incomplete_group(cmd, **kwargs):
            self.assertEqual(cmd[-2], group)
            work = cmd[cmd.index("C674xProbe.java") + 2].parent
            names = set(probe.GROUP_OUTPUTS[group]) | {
                row.expected.source
                for row in catalog
                if row.group == group and row.route == "check"
            }
            self.assertIn(missing, names)
            for name in names - {missing}:
                (work / name).touch()

        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(probe.stock, "read_decoded", return_value=b"synthetic"),
            patch.object(probe.localfiles, "private_parent", return_value=Path(tmp)),
            patch.object(probe.ghidraproject, "headless", return_value="unused"),
            patch.object(probe.subprocess, "run", side_effect=incomplete_group),
        ):
            for group, missing in (
                ("core", "rts-cosine"),
                ("tx", "tx-fm-subtone"),
                ("io", "af-cut-init"),
                ("rx", "rx-if-width"),
                ("rx", "rx-if-stages"),
                ("rx", "rx-if-cw-data"),
                ("rx", "ctcss"),
                ("rx", "cw-zerobeat"),
                ("rx", "apf-linked"),
                ("rx", "apf-sample"),
                ("rx", "rx-contour"),
                ("rx", "rts-tangent"),
                ("rx", "rx-low-cut"),
            ):
                with (
                    self.subTest(missing=missing),
                    self.assertRaisesRegex(RuntimeError, "missing report"),
                ):
                    probe.check(Path(__file__), groups=group)

    def test_parallel_jobs_dispatches_all_groups_with_isolated_dirs(self):
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append((cmd, kwargs["env"]))
            self.assertEqual(cmd[cmd.index("C674xProbe.java") + 1 + 7], "true")
            self.assertEqual(kwargs["timeout"], 3600)

        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(probe.stock, "read_decoded", return_value=b"synthetic"),
                patch.object(
                    probe.localfiles, "private_parent", return_value=Path(tmp)
                ),
                patch.object(probe.ghidraproject, "headless", return_value="unused"),
                patch.object(probe.subprocess, "run", side_effect=fake_run),
            ):
                with self.assertRaisesRegex(RuntimeError, "did not complete"):
                    probe.check(Path(__file__), jobs=4, full_spi=True)

        self.assertEqual(len(calls), len(probe.PROBE_GROUPS))
        groups = [cmd[-2] for cmd, _ in calls]
        self.assertEqual(set(groups), set(probe.PROBE_GROUPS))
        proj_dirs = [cmd[1] for cmd, _ in calls]
        xdg_dirs = [env["XDG_CONFIG_HOME"] for _, env in calls]
        self.assertEqual(len(set(proj_dirs)), len(probe.PROBE_GROUPS))
        self.assertEqual(len(set(xdg_dirs)), len(probe.PROBE_GROUPS))

    def test_parse_groups_and_single_group_dispatch(self):
        self.assertEqual(probe.parse_groups(None), probe.PROBE_GROUPS)
        self.assertEqual(probe.parse_groups("all"), probe.PROBE_GROUPS)
        self.assertEqual(probe.parse_groups("tx,core"), ("core", "tx"))
        for bad in ("bogus", "core,,rx", ","):
            with self.subTest(raw=bad):
                with self.assertRaises(ValueError):
                    probe.parse_groups(bad)

    def test_missing_nb_samples_fails_rx_with_all_other_reports_present(self):
        rx_reports = {
            row.expected.source
            for row in probe.load_report_catalog()
            if row.group == "rx" and row.route == "check"
        }
        self.assertIn("nb-samples", rx_reports)
        other_reports = (rx_reports | set(probe.GROUP_OUTPUTS["rx"])) - {"nb-samples"}
        calls = []

        def omit_nb_samples(cmd, **kwargs):
            calls.append(cmd)
            result = Path(cmd[cmd.index("C674xProbe.java") + 2])
            for name in other_reports:
                result.with_name(name).touch()

        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(probe.stock, "read_decoded", return_value=b"synthetic"),
                patch.object(
                    probe.localfiles, "private_parent", return_value=Path(tmp)
                ),
                patch.object(probe.ghidraproject, "headless", return_value="unused"),
                patch.object(probe.subprocess, "run", side_effect=omit_nb_samples),
            ):
                with self.assertRaisesRegex(RuntimeError, "missing report"):
                    probe.check(Path(__file__), groups="rx")

        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][-2], "rx")
