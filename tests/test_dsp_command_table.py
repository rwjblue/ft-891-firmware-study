"""Offline failure checks for the optional DSP 02-05 packet probe."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import DEFAULT, patch

from tools import check_dsp_execution as probe


class DspCommandTableTests(unittest.TestCase):
    def setUp(self):
        # Most fake producers exercise only the legacy schedule.
        self.catalog = self.enterContext(
            patch.object(
                probe,
                "load_report_catalog",
                wraps=probe.load_report_catalog,
                return_value=[],
            )
        )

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
        seen = []
        for group, names in probe.GROUP_OUTPUTS.items():
            self.assertTrue(names, f"empty group {group}")
            seen.extend(names)
        self.assertEqual(len(seen), len(set(seen)), "duplicate output across groups")
        self.assertEqual(len(seen), 29)
        for source in (
            "result",
            "commands",
            "interrupts",
            "recordings",
            "playback",
            "tx-voice",
            "ramps",
            "tx-processor",
            "tx-eq",
            "erases",
            "timers",
            "filters",
            "runs",
            "voice",
            "codec",
            "mcasp",
            "startup",
            "epwm",
            "epwm-output",
            "epwm-timebase",
            "meters",
            "blocks",
            "switches",
            "mod-resets",
            "mod-dispatch",
            "dma",
            "audio-out",
            "tx-input",
        ):
            self.assertNotIn(source, seen)
        self.assertNotIn("uart-startup", seen)
        self.assertNotIn("startup-interrupts", seen)
        self.assertNotIn("istp-vectors", seen)
        self.assertNotIn("memory-helpers", seen)
        self.assertNotIn("rts-rounding", seen)
        self.assertNotIn("nb-samples", seen)
        self.assertNotIn("rx-fm-phase", seen)
        self.assertNotIn("rx-frames", seen)
        self.assertNotIn("tx-cw", seen)
        self.assertNotIn("tx-am", seen)
        self.assertNotIn("tx-fm", seen)
        self.assertNotIn("tx-fm-subtone", seen)
        self.assertNotIn("tx-ssb", seen)
        self.assertNotIn("tx-compression", seen)
        self.assertNotIn("nco-math", seen)
        self.assertIn("rts-tangent", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("ctcss", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("cw-zerobeat", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("apf-linked", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("apf-sample", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("rx-contour", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("fft", probe.GROUP_OUTPUTS["core"])
        self.assertIn("rts-cosine", probe.GROUP_OUTPUTS["core"])
        self.assertIn("rx-if-width", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("rx-if-stages", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("rx-if-cw-data", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("rx-fm-af", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("rx-low-cut", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("nb-setup", probe.GROUP_OUTPUTS["rx"])
        self.assertIn("af-cut-init", probe.GROUP_OUTPUTS["io"])
        self.assertIn("fir-steps", probe.GROUP_OUTPUTS["io"])

    def test_missing_output_fails_its_group(self):
        self.catalog.return_value = DEFAULT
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
        self.catalog.return_value = DEFAULT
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
