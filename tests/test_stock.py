"""The reference can be exercised without redistributing any of its inputs."""

import hashlib
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from ft891study import stock
from tools.check_public_files import private_path


def sha(data):
    return hashlib.sha256(data).hexdigest()


class StockTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "example bundle.zip"
        self.demo = b"original synthetic UI example"
        self.member = {
            "board": "PANEL",
            "version": "demo",
            "name": "PANEL.example",
            "bytes": len(self.demo),
            "sha256": sha(self.demo),
        }
        self.write_zip(
            [("package/PANEL.example", self.demo), ("package/notes", b"ignored")]
        )
        self.reference = {
            "archive": {"sha256": sha(self.path.read_bytes())},
            "component": [self.member],
        }

    def write_zip(self, members):
        with ZipFile(self.path, "w") as z:
            for name, data in members:
                z.writestr(name, data)

    def check_results(self):
        return [match for match, _ in stock.inventory(self.path, self.reference)]

    def test_archive_and_members_match_independently(self):
        self.assertEqual(self.check_results(), [True, True])
        self.write_zip([("different folder/PANEL.example", self.demo)])
        self.assertEqual(self.check_results(), [False, True])

    def test_duplicate_and_missing_member(self):
        self.write_zip(
            [("one/PANEL.example", self.demo), ("two/PANEL.example", self.demo)]
        )
        self.assertEqual(self.check_results(), [False, False])
        self.write_zip([("not-panel", self.demo)])
        self.assertEqual(self.check_results(), [False, False])

    def test_size_and_contents(self):
        for changed in (b"short", bytes(len(self.demo))):
            with self.subTest(changed=changed):
                self.write_zip([("PANEL.example", changed)])
                self.assertEqual(self.check_results(), [False, False])

    def test_main_requires_size_and_digest_not_filename(self):
        fake_profile = {
            "component": [
                {
                    "board": "MAIN",
                    "decoded_bytes": len(self.demo),
                    "decoded_sha256": sha(self.demo),
                }
            ]
        }
        path = self.path.with_name("arbitrary filename")
        with patch.object(stock, "profile", return_value=fake_profile):
            path.write_bytes(self.demo)
            self.assertEqual(stock.read_main(path), self.demo)
            for data in (b"", bytes(len(self.demo)), self.demo + b"!"):
                path.write_bytes(data)
                with self.assertRaisesRegex(ValueError, "decoded stock MAIN"):
                    stock.read_main(path)

    def test_real_catalog_has_three_distinct_boards(self):
        release = stock.profile()
        self.assertEqual(
            {(c["board"], c["menu"]) for c in release["component"]},
            {("MAIN", "18-01"), ("DSP", "18-02"), ("PANEL", "18-03")},
        )
        for c in [release["archive"], *release["component"]]:
            self.assertGreater(c["bytes"], 0)
            self.assertEqual(len(bytes.fromhex(c["sha256"])), 32)

    def test_cli_rejects_bad_zip_and_wrong_main_cleanly(self):
        self.path.write_bytes(b"this is not a zip")
        for command in ("inventory", "menus", "functions", "cw-width"):
            proc = subprocess.run(
                [sys.executable, "-m", "ft891study", command, self.path],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 1)
            self.assertIn("study:", proc.stderr)
            self.assertNotIn("Traceback", proc.stderr)

    def test_public_file_check(self):
        for name in [
            "notes/MAIN.SfL",
            "archive/DSP.DAT",
            "doc/Notes.PdF",
            "work/file",
            "decompile/MAIN.rep/idata",
            "decomp/MAIN-01-10/0x00/0x000400.c",
            "private/file.md",
            "sample.bin",
            "stock.o",
            "scenario.O",
            "frame.bin",
            "handoff.bin",
            "asset.bin",
        ]:
            self.assertTrue(private_path(name), name)
        for name in [
            "docs/studies/cw-width.md",
            "docs/ghidra-decomp.md",
            "data/progress/MAIN-01-10.toml",
            "tests/test_stock.py",
            "data/stock-2022-12.toml",
        ]:
            self.assertFalse(private_path(name), name)
