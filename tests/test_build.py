"""Negative controls for local candidate packaging; no firmware is required."""

import hashlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from ft891study import voltmeter as v


class PackageTests(unittest.TestCase):
    def setUp(self):
        self.scratch = tempfile.TemporaryDirectory()
        self.addCleanup(self.scratch.cleanup)
        self.root = Path(self.scratch.name).resolve()

    def test_cli_separates_build_only_and_output_modes(self):
        for args, reason in [
            ([], "supply the stock ZIP"),
            (["archive.zip"], "supply the stock ZIP"),
            (
                ["archive.zip", "new-dir", "--source-only"],
                "does not accept a stock ZIP",
            ),
        ]:
            with self.subTest(args=args):
                proc = subprocess.run(
                    [
                        sys.executable,
                        "-m",
                        "ft891study.voltmeter",
                        str(self.root),
                        *args,
                    ],
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(proc.returncode, 2, proc.stderr)
                self.assertIn(reason, proc.stderr)

    def test_wont_replace_existing_output(self):
        out = self.root / "existing"
        out.mkdir()
        sentinel = out / "keep"
        sentinel.write_bytes(b"keep")
        with self.assertRaisesRegex(ValueError, "new output"):
            v.prepare(self.root, self.root / "missing", out, None)
        self.assertEqual(sentinel.read_bytes(), b"keep")

    def test_no_output_in_git(self):
        subprocess.run(["git", "init", "-q", self.root], check=True)
        with self.assertRaisesRegex(ValueError, "outside any Git"):
            v.prepare(self.root, self.root / "missing", self.root / "out", None)

    def test_worktree_marker_and_git_diagnostic_fail_closed(self):
        nested = self.root / "linked" / "output"
        nested.mkdir(parents=True)
        (nested.parent / ".git").write_text("gitdir: elsewhere")
        with self.assertRaisesRegex(ValueError, "outside any Git"):
            v.prepare(self.root, self.root / "missing", nested / "run", None)
        diagnostic = subprocess.CompletedProcess(
            [], 128, "", "fatal: cannot access repository"
        )
        with (
            patch.object(subprocess, "run", return_value=diagnostic),
            self.assertRaisesRegex(ValueError, "could not verify"),
        ):
            v.prepare(self.root, self.root / "missing", self.root / "new", None)
        self.assertFalse((self.root / "new").exists())

    def test_verifier_checked_even_if_patch_data_is_unchanged(self):
        data = {"tool": b"reference program", "patch": b"unchanged metadata"}
        manifest = self.root / "manifest"
        manifest.write_text(
            "".join(f"{hashlib.sha256(b).hexdigest()}  {n}\n" for n, b in data.items())
        )
        data["tool"] = b"unexpected program"

        def blob(command):
            self.assertIn("--no-replace-objects", command)
            return data[command[-1].split(":")[-1]]

        with (
            patch.object(v, "SOURCE_DIGESTS", manifest),
            patch.object(subprocess, "check_output", side_effect=blob),
        ):
            with self.assertRaisesRegex(ValueError, "source SHA-256 mismatch"):
                v.source_tree(self.root, self.root / "work")
        self.assertFalse((self.root / "work/tool").exists())

    def test_unknown_zip_stops_before_compilation(self):
        p = self.root / "FT-891_Firmware_Update_2022_12.zip"
        with ZipFile(p, "w") as z:
            z.writestr("AH065_M_V0110.SFL", b"synthetic")
        with (
            patch.object(v, "source_tree") as build,
            self.assertRaisesRegex(ValueError, "stock"),
        ):
            v.prepare(self.root, p, self.root / "out", None)
        build.assert_not_called()
        self.assertFalse((self.root / "out").exists())

    def test_only_a_unique_identical_compiler_result_can_be_packaged(self):
        blob = b"original fixture"
        regions = [{"hex": blob.hex().upper()}, {"hex": "00"}]
        info = v.bind_release_region(regions, blob)
        self.assertEqual(regions[0]["hex"], blob.hex())
        self.assertEqual(info["bytes"], len(blob))
        self.assertEqual(info["sha256"], hashlib.sha256(blob).hexdigest())
        for bad in (b"", blob[:-1] + b"x"):
            with self.assertRaisesRegex(ValueError, "unique"):
                v.bind_release_region(regions, bad)
        with self.assertRaisesRegex(ValueError, "unique"):
            v.bind_release_region(regions + [regions[0]], blob)

    def test_same_size_one_byte_change_fails(self):
        f = self.root / "demo"
        expected = hashlib.sha256(b"synthetic").hexdigest()
        f.write_bytes(b"synthetic")
        self.assertEqual(v.checked(f, expected), expected)
        f.write_bytes(b"synthetiC")
        with self.assertRaisesRegex(ValueError, "mismatch"):
            v.checked(f, expected)
