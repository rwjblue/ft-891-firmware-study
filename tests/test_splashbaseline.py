"""Exercise the bounded rebuild's rejection paths without firmware or an H8 tool."""

import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import splashbaseline as baseline
from ft891study import splashproof as proof
from ft891study import splashsim as sim


class BoundedTests(unittest.TestCase):
    def test_boundaries_reject_overlap_empty_or_out_of_range(self):
        for spans in ([(0, 0)], [(-1, 1)], [(7, 2)], [(2, 2), (3, 1)]):
            with (
                self.subTest(spans=spans),
                self.assertRaisesRegex(ValueError, "out-of-range"),
            ):
                baseline.bounds({k: (a, b, "") for k, (a, b) in enumerate(spans)}, 8)

    def test_decoded_proof_checks_entire_image_and_linked_payload(self):
        original = b"abcdefgh"
        decoded = b"abXYefZh"
        parts = {".one": proof.Section(2, b"XY"), ".two": proof.Section(6, b"Z")}
        layout = {
            k: (v.address, len(v.data), proof.digest(v.data)) for k, v in parts.items()
        }
        with patch.object(baseline, "LAYOUT", layout):
            rec = baseline.validate_image(original, decoded, parts)
            self.assertEqual([r["bytes_different_from_stock"] for r in rec], [2, 1])
            for offset in range(len(decoded)):
                changed = bytearray(decoded)
                changed[offset] ^= 1
                with self.subTest(offset=offset), self.assertRaises(ValueError):
                    baseline.validate_image(original, changed, parts)
            for wrong in (
                {},
                {**parts, ".extra": proof.Section(5, b"Z")},
                {**parts, ".one": proof.Section(3, b"XY")},
                {**parts, ".one": proof.Section(2, b"XZ")},
            ):
                with self.assertRaises(ValueError):
                    baseline.validate_image(original, decoded, wrong)
            with self.assertRaises(ValueError):
                baseline.validate_image(original, decoded + b"!", parts)

    def test_wrong_board_or_revision_before_build(self):
        for board, version, name in (
            ("MAIN", "01-10", baseline.FILENAME),
            ("PANEL", "01-02", baseline.FILENAME),
            ("PANEL", "01-01", "not-panel.SFL"),
        ):
            with (
                self.subTest(board=board, version=version, name=name),
                patch.object(
                    baseline.stock,
                    "profile",
                    return_value={
                        "component": [
                            {"board": board, "version": version, "name": name}
                        ]
                    },
                ),
                self.assertRaises(ValueError),
            ):
                baseline.panel_profile()

    def test_wrong_decoded_revision_and_failed_link_leave_no_wrapper(self):
        wrapped = b"fictional wrapper"
        profile = {
            "decoded_bytes": 7,
            "decoded_sha256": proof.digest(b"fiction"),
            "sha256": proof.digest(wrapped),
        }
        with (
            tempfile.TemporaryDirectory() as work,
            patch.object(baseline, "panel_profile", return_value=profile),
        ):
            t = Path(work)
            with (
                patch.object(baseline, "build", side_effect=AssertionError("compiled")),
                self.assertRaisesRegex(ValueError, "stock PANEL image"),
            ):
                baseline.prepare(t, None, None, b"wrong!!")
            (t / "panel.SFL").write_bytes(wrapped)
            with (
                patch.object(baseline, "metadata", return_value=(b"", {})),
                patch.object(
                    baseline,
                    "build",
                    side_effect=subprocess.CalledProcessError(1, "ld"),
                ),
                self.assertRaises(subprocess.CalledProcessError),
            ):
                baseline.prepare(t, None, None, b"fiction")
            self.assertFalse(list(t.rglob(baseline.FILENAME)))

    def test_pc_probe_requires_trap_at_right_boundary_and_normal_off_path_run(self):
        obj = sim.Fixture.__new__(sim.Fixture)
        obj.sim = "test"
        obj.folder = Path(".")
        full = bytes(998 * 7) + sim.MARKER

        def reply(code, data):
            return subprocess.CompletedProcess(
                [], code, data, b"program stopped with signal 5"
            )

        success = [
            reply(5, full[:1996]),
            reply(5, full[:1996]),
            reply(5, full[:2994]),
            reply(37, full),
        ]

        def evaluate(replies):
            with patch.object(sim.subprocess, "run", side_effect=replies):
                obj.check_pcs(Path("fiction.elf"), full)

        evaluate(success)
        for idx, bad in (
            (0, reply(37, full)),
            (1, reply(5, full[:1995])),
            (2, reply(5, full[:1996])),
            (3, reply(5, full)),
        ):
            with self.subTest(idx=idx), self.assertRaises(ValueError):
                evaluate([bad if i == idx else s for i, s in enumerate(success)])
