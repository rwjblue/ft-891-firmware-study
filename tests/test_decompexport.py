"""Exercise the export wrapper without a radio image or a Ghidra install."""

import hashlib
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import decompexport, firmware_map, ghidraproject


class ExportTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="ft891 export test ")
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name).resolve()
        self.study = self.folder / "study"
        self.study.mkdir()
        self.git("init", "-q")
        self.git("config", "user.name", "Firmware Study Test")
        self.git("config", "user.email", "test@example.invalid")
        self.git("config", "commit.gpgsign", "false")
        (self.study / "study.md").write_text("synthetic\n")
        self.git("add", ".")
        self.git("commit", "-qm", "Initial test checkout")

    def git(self, *args, cwd=None):
        return subprocess.check_output(
            ["git", "-C", cwd or self.study, *args], stderr=subprocess.PIPE, text=True
        ).strip()

    def test_records_clean_commit_and_refuses_dirty_tree(self):
        self.assertEqual(
            decompexport.study_commit(self.study), self.git("rev-parse", "HEAD")
        )
        for path, staged in (
            ("new.md", False),
            ("study.md", False),
            ("study.md", True),
        ):
            with self.subTest(path=path, staged=staged):
                file = self.study / path
                file.write_text("changed\n")
                if staged:
                    self.git("add", path)
                with self.assertRaisesRegex(ValueError, "uncommitted"):
                    decompexport.study_commit(self.study)
                if path == "new.md":
                    file.unlink()
                else:
                    self.git("restore", "--worktree", "--staged", path)

    def test_refuses_study_and_linked_worktree_including_symlink_paths(self):
        linked = self.folder / "other workspace"
        self.git("worktree", "add", "--detach", linked)
        alias = self.folder / "indirect"
        alias.symlink_to(linked, target_is_directory=True)
        for directory in (
            self.study,
            linked,
            alias,
            linked / "missing",
            alias / "missing",
        ):
            with (
                self.subTest(directory=directory),
                self.assertRaisesRegex(ValueError, "study repo"),
            ):
                decompexport.destination(directory, "MAIN-01-10", self.study)
        self.assertFalse((linked / "missing").exists())

    def test_accepts_other_repo_but_refuses_symlinked_decomp_or_board(self):
        unrelated = self.folder / "private repo"
        unrelated.mkdir()
        self.git("init", "-q", cwd=unrelated)
        out = decompexport.destination(unrelated, "MAIN-01-10", self.study)
        self.assertEqual(out, unrelated / "decomp" / "MAIN-01-10")
        out.parent.symlink_to(self.study, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "symlink"):
            decompexport.destination(unrelated, out.name, self.study)
        out.parent.unlink()
        out.parent.mkdir()
        out.symlink_to(self.study, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "symlink"):
            decompexport.destination(unrelated, out.name, self.study)

    def test_staged_map_preserves_names_but_does_not_seed_code_or_data_in_free_space(
        self,
    ):
        rows = [
            firmware_map.Row(0x10, 4, "code", "entry", "cpu", "note.md", "test"),
            firmware_map.Row(0x11, 1, "label", "operand", "cpu", "note.md", "test"),
            firmware_map.Row(0x14, 2, "data", "values", "cpu", "note.md", "test"),
            firmware_map.Row(0x20, 32, "free", "erased", "cpu", "note.md", "test"),
            firmware_map.Row(0x22, 4, "code", "patch", "cpu", "note.md", "test"),
            firmware_map.Row(0x26, 4, "data", "patch_data", "cpu", "note.md", "test"),
        ]
        path = self.folder / "map.tsv"
        decompexport.stage_map(rows, path)
        self.assertEqual(
            path.read_text().splitlines(),
            [
                "0x10	4	code	entry",
                "0x11	1	label	operand",
                "0x14	2	data	values",
                "0x20	32	label	erased",
                "0x22	4	label	patch",
                "0x26	4	label	patch_data",
            ],
        )

    def test_manifest_and_board_replacement(self):
        settings = ghidraproject.settings_for("MAIN", "01-10")
        stage = self.folder / "stage"
        stage.mkdir()
        for path in ("0x00/0x000400.c", "0x1180/0x11802200.c", "0x1180/0x11802300.c"):
            file = stage / path
            file.parent.mkdir(exist_ok=True)
            file.write_text("/* test */\n")
        functions = stage / "functions.tsv"
        functions.write_text(
            "address	size	name	name_source	callers	status	file\n"
            "0x000400	4	ent	map	1	ok	0x00/0x000400.c\n"
            "0x11802200	8	FUN_11802200	ghidra	0	timeout	0x1180/0x11802200.c\n"
            "0x11802300	2	FUN_11802300	ghidra	0	failed	0x1180/0x11802300.c\n"
        )
        counts = decompexport.read_functions(stage)
        sha = self.git("rev-parse", "HEAD")
        image_digest = hashlib.sha256(b"test image").hexdigest()
        map_digest = hashlib.sha256(b"test map").hexdigest()
        manifest = decompexport.manifest(
            settings, sha, image_digest, map_digest, "12.2", "1.1.0-test", counts
        )
        receipt = tomllib.loads(manifest)
        self.assertEqual(receipt["study_commit"], sha)
        self.assertEqual(receipt["image_sha256"], image_digest)
        self.assertEqual(receipt["map_sha256"], map_digest)
        self.assertEqual(receipt["ghidra_version"], "12.2")
        self.assertEqual(receipt["processor_module_version"], "1.1.0-test")
        self.assertEqual(
            receipt["counts"],
            {"functions": 3, "map_named": 1, "ok": 1, "timeout": 1, "failed": 1},
        )
        self.assertIn("decompile_timeout_seconds", receipt["settings"])
        self.assertEqual(receipt["settings"]["inline_dispatcher"], 0x2A6AA)
        self.assertEqual(receipt["settings"]["inline_out_of_range"], "return-to-parent")
        (stage / "MANIFEST.toml").write_text(manifest)
        out = self.folder / "new output" / "decomp" / "MAIN-01-10"
        out.mkdir(parents=True)
        (out / "stale.c").touch()
        neighbor = out.with_name("PANEL-01-01")
        neighbor.mkdir()
        (neighbor / "untouched").touch()
        decompexport.replace_board(stage, out)
        self.assertFalse((out / "stale.c").exists())
        self.assertEqual((out / functions.name).read_bytes(), functions.read_bytes())
        self.assertEqual(
            (out / "MANIFEST.toml").read_bytes(), (stage / "MANIFEST.toml").read_bytes()
        )
        self.assertTrue((neighbor / "untouched").exists())
        (stage / "0x00/0x000400.c").unlink()
        with self.assertRaisesRegex(ValueError, "missing function file"):
            decompexport.read_functions(stage)

    def test_inline_report_requires_expected_call_count(self):
        report = self.folder / "inline-result.toml"
        report.write_text(
            "inline_call_sites = 2\ninline_handler_entries = 4\ninline_switch_sites = 2\n"
        )
        self.assertEqual(
            decompexport.read_inline_report(report, 2)["inline_handler_entries"], 4
        )
        with self.assertRaisesRegex(ValueError, "incomplete inline table"):
            decompexport.read_inline_report(report, 3)

    def test_dirty_checkout_stops_before_launch(self):
        with patch.object(
            decompexport, "study_commit", side_effect=ValueError("uncommitted")
        ):
            with patch.object(ghidraproject, "run_headless") as ghidra:
                with self.assertRaisesRegex(ValueError, "uncommitted"):
                    decompexport.export(
                        "MAIN",
                        self.folder / "not an image",
                        self.folder / "not created",
                    )
        ghidra.assert_not_called()
        self.assertFalse((self.folder / "not created").exists())
