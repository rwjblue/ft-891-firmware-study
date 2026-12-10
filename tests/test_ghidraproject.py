"""Check the private project wrapper with fictional board fingerprints."""

import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import ghidraproject, stock


class GhidraProjectTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="ft891 demo ")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.image = self.root / "any filename"
        self.out = self.root / "new project"
        self.boards = {"MAIN": b"demo-MAIN!", "PANEL": b"demo-PANEL"}
        self.image.write_bytes(self.boards["MAIN"])
        reference = {
            "component": [
                {
                    "board": board,
                    "version": {"MAIN": "01-10", "PANEL": "01-01"}[board],
                    "decoded_bytes": len(data),
                    "decoded_sha256": hashlib.sha256(data).hexdigest(),
                }
                for board, data in self.boards.items()
            ]
        }
        profiles = patch.object(stock, "profile", return_value=reference)
        self.addCleanup(profiles.stop)
        profiles.start()
        self.headless = Path("/fictional/Ghidra install/support/analyzeHeadless")
        launcher = patch.object(ghidraproject, "headless", return_value=self.headless)
        self.addCleanup(launcher.stop)
        self.launcher = launcher.start()
        launch = patch.object(ghidraproject.subprocess, "check_call")
        self.addCleanup(launch.stop)
        self.launch = launch.start()

    def test_refuses_wrong_size_or_hash_before_launch(self):
        for data in (b"short", self.boards["MAIN"] + b"!", self.boards["PANEL"]):
            with self.subTest(data=data):
                self.image.write_bytes(data)
                with self.assertRaisesRegex(ValueError, "decoded stock MAIN"):
                    ghidraproject.create_project("MAIN", self.image, self.out)
        self.launcher.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.image])

    def test_refuses_existing_destination_and_destinations_in_checkouts(self):
        self.out.mkdir()
        with self.assertRaisesRegex(ValueError, "existing"):
            ghidraproject.create_project("MAIN", self.image, self.out)
        for marker in (".git", ".jj"):
            with self.subTest(marker=marker):
                repo = self.root / f"checkout-{marker[1:]}"
                repo.mkdir()
                (repo / marker).mkdir()
                with self.assertRaisesRegex(ValueError, "outside Git/jj"):
                    ghidraproject.create_project("MAIN", self.image, repo / "new")
                self.assertFalse((repo / "new").exists())
        self.launcher.assert_not_called()
        self.assertEqual(list(self.out.iterdir()), [])

    def test_main_and_panel_import_commands(self):
        for board, convention, spec in (
            ("MAIN", None, "default"),
            ("PANEL", "__regparam2", "__regparam2"),
            ("PANEL", "__regparam3", "__regparam3"),
            ("MAIN", "__stdcall", "default"),
        ):
            with self.subTest(board=board, convention=convention):
                data = self.boards[board]
                self.image.write_bytes(data)
                out = self.root / f"{board} {convention}"

                def import_checked(argv, *, env):
                    stage = Path(argv[1])
                    work = stage.parent.parent
                    self.assertEqual(work.parent, self.root)
                    self.assertFalse(work.name.startswith("."))
                    self.assertEqual(stage, work / "staging" / out.name)
                    self.assertFalse(out.exists())
                    self.assertEqual(env["XDG_CONFIG_HOME"], str(work / "config"))
                    self.assertEqual(env["XDG_CACHE_HOME"], str(work / "cache"))
                    self.assertEqual(
                        argv,
                        [
                            str(self.headless),
                            str(stage),
                            board,
                            "-import",
                            str(work / f"{board}.bin"),
                            "-loader",
                            "BinaryLoader",
                            "-loader-baseAddr",
                            "0x0",
                            "-processor",
                            "h8sx:BE:32:advanced",
                            "-cspec",
                            spec,
                            "-scriptPath",
                            str(ghidraproject.ROOT / "tools" / "ghidra"),
                            "-preScript",
                            "SetupH8sx.java",
                            str(work / "setup.result"),
                            "-log",
                            str(work / "headless.log"),
                        ],
                    )
                    self.image.write_bytes(b"changed after validation")
                    self.assertEqual((work / f"{board}.bin").read_bytes(), data)
                    self.save_project(argv)

                self.launch.side_effect = import_checked
                self.assertEqual(
                    ghidraproject.create_project(board, self.image, out, convention),
                    out / f"{board}.gpr",
                )
                self.assertEqual(
                    {p.name for p in out.iterdir()}, {f"{board}.gpr", f"{board}.rep"}
                )
                self.assertEqual(out.stat().st_mode & 0o077, 0)
        self.assertEqual(self.launch.call_count, 4)

    def test_does_not_publish_when_headless_exits_zero_without_setup_analysis_or_save(
        self,
    ):
        for missing in ("setup", "analysis", "save"):
            with self.subTest(missing=missing):
                self.launch.side_effect = lambda argv, **_: self.save_project(
                    argv, missing
                )
                with self.assertRaisesRegex(RuntimeError, missing):
                    ghidraproject.create_project("MAIN", self.image, self.out)
                self.assertEqual(list(self.root.iterdir()), [self.image])

    def test_passes_configured_non_returning_addresses_to_setup(self):
        settings = ghidraproject.BoardSettings(
            "MAIN",
            "01-10",
            "h8sx:BE:32:advanced",
            0,
            "SetupH8sx.java",
            "__stdcall",
            "http:ft891-h8",
            non_returning=(0x4A0, 0x520),
        )
        self.assertEqual(settings.allowed_non_returning(), (0x4A0, 0x520))
        self.assertEqual(settings.non_returning_arg(), "--non-returning=0x4a0,0x520")
        seen = []

        def record(argv, *, env):
            seen.append(argv)
            self.save_project(argv)

        self.launch.side_effect = record
        with patch.object(ghidraproject, "settings_for", return_value=settings):
            ghidraproject.create_project("MAIN", self.image, self.out)
        self.assertIn("--non-returning=0x4a0,0x520", seen[0])

    @staticmethod
    def save_project(argv, missing=None):
        stage, board = Path(argv[1]), argv[2]
        (stage / f"{board}.gpr").touch()
        (stage / f"{board}.rep").mkdir()
        if missing != "setup":
            Path(argv[argv.index("-preScript") + 2]).write_text("PASS\n")
        log = ""
        if missing != "analysis":
            log += f"INFO REPORT: Analysis succeeded for file: {stage.parent.parent}/{board}.bin\n"
        if missing != "save":
            log += f"INFO REPORT: Save succeeded for: /{board}.bin ({board}:/{board}.bin)\n"
        Path(argv[argv.index("-log") + 1]).write_text(log)
