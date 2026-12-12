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
            firmware_map.Row(0x10, 4, "code", "entry", "cpu", "note.md", "Entry note"),
            firmware_map.Row(0x11, 1, "label", "operand", "cpu", "note.md", ""),
            firmware_map.Row(0x14, 2, "data", "values", "cpu", "note.md", "Table"),
            firmware_map.Row(0x20, 32, "free", "erased", "cpu", "note.md", "Free span"),
            firmware_map.Row(0x22, 4, "code", "patch", "cpu", "note.md", "Patch code"),
            firmware_map.Row(
                0x26, 4, "data", "patch_data", "cpu", "note.md", "Patch data"
            ),
        ]
        path = self.folder / "map.tsv"
        decompexport.stage_map(rows, path)
        self.assertEqual(
            path.read_text().splitlines(),
            [
                "0x10\t4\tcode\tentry\tEntry note",
                "0x11\t1\tlabel\toperand\t",
                "0x14\t2\tdata\tvalues\tTable",
                "0x20\t32\tfree\terased\tFree span",
                "0x22\t4\tlabel\tpatch\tPatch code",
                "0x26\t4\tlabel\tpatch_data\tPatch data",
            ],
        )

    def test_manifest_and_board_replacement(self):
        settings = ghidraproject.settings_for("MAIN", "01-10")
        stage = self.folder / "stage"
        stage.mkdir()
        (stage / "0x00").mkdir()
        (stage / "0x00/0x000400.c").write_text(
            "/* Map note: WARNING: synthetic note text must not count. */\n\n"
            "/* WARNING: Removing unreachable block (ram,0x00000404) */\n"
            "/* WARNING: Removing unreachable block (ram,0x00000408) */\n"
            "void ent(void) {}\n"
        )
        (stage / "0x1180").mkdir()
        (stage / "0x1180/0x11802200.c").write_text(
            "/* WARNING: This function may have set the stack pointer */\n"
        )
        (stage / "0x1180/0x11802300.c").write_text("/* failed */\n")
        functions = stage / "functions.tsv"
        functions.write_text(
            "address\tsize\tname\tname_source\tcallers\tstatus\tfile\n"
            "0x000400\t4\tent\tmap\t1\tok\t0x00/0x000400.c\n"
            "0x11802200\t8\tFUN_11802200\tghidra\t0\ttimeout\t0x1180/0x11802200.c\n"
            "0x11802300\t2\tFUN_11802300\tghidra\t0\tfailed\t0x1180/0x11802300.c\n"
        )
        counts, _, warnings = decompexport.read_functions(stage)
        self.assertEqual(
            warnings,
            {
                "removing_unreachable_block": 2,
                "stack_pointer_modified": 1,
            },
        )
        byte_counts = {
            "defined_data": 1024,
            "free": 64,
            "functions": 14,
            "other_code": 0,
            "total": 1280,
            "undefined": 178,
            "used": 1216,
        }
        references = {
            "data_named": 1,
            "data_named_share": 0.5,
            "data_total": 2,
            "function_named": 1,
            "function_named_share": 0.25,
            "function_total": 4,
        }
        sha = self.git("rev-parse", "HEAD")
        image_digest = hashlib.sha256(b"test image").hexdigest()
        map_digest = hashlib.sha256(b"test map").hexdigest()
        manifest = decompexport.manifest(
            settings,
            sha,
            image_digest,
            map_digest,
            "12.2",
            "12.2-study-test",
            "1.1.0-test",
            counts,
            byte_counts,
            references,
            warnings,
        )
        receipt = tomllib.loads(manifest)
        self.assertEqual(receipt["format_version"], 2)
        self.assertEqual(receipt["study_commit"], sha)
        self.assertEqual(receipt["image_sha256"], image_digest)
        self.assertEqual(receipt["map_sha256"], map_digest)
        self.assertEqual(receipt["ghidra_version"], "12.2")
        self.assertEqual(receipt["ghidra_build"], "12.2-study-test")
        self.assertEqual(receipt["processor_module_version"], "1.1.0-test")
        self.assertEqual(
            receipt["counts"],
            {
                "functions": 3,
                "map_named": 1,
                "ok": 1,
                "truncated": 0,
                "timeout": 1,
                "failed": 1,
            },
        )
        self.assertEqual(receipt["bytes"], byte_counts)
        self.assertEqual(receipt["references"], references)
        self.assertEqual(receipt["warnings"], warnings)
        self.assertIn("decompile_timeout_seconds", receipt["settings"])
        self.assertEqual(receipt["settings"]["non_returning"], [])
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

    def test_warning_classification_strips_site_specifics(self):
        self.assertEqual(
            decompexport.classify_warning("Subroutine does not return"),
            "subroutine_does_not_return",
        )
        self.assertEqual(
            decompexport.classify_warning(
                "Function: inline_switch_dispatch replaced with injection: ft891_inline_dispatch"
            ),
            "call_fixup_injection",
        )
        self.assertEqual(
            decompexport.classify_warning(
                "Heritage AFTER dead removal. Example location: er0 : 0x0002236a"
            ),
            "heritage_after_dead_removal",
        )
        self.assertEqual(
            decompexport.classify_warning(
                "Switch with 1 destination removed at 0x0002b5aa : 5 cases all go to same destination"
            ),
            "switch_single_destination_removed",
        )
        self.assertEqual(
            decompexport.classify_warning(
                "Could not recover jumptable at 0x0002a6c4. Too many branches"
            ),
            "jumptable_not_recovered",
        )
        self.assertEqual(
            decompexport.classify_warning("Novel warning at 0x00001234 (ram,0x000044)"),
            "novel_warning",
        )

    def test_truncations_require_ordered_sites_in_truncated_functions(self):
        functions = [
            {"address": "0x000400", "status": "truncated"},
            {"address": "0x000500", "status": "ok"},
            {"address": "0x11802200", "status": "truncated"},
        ]
        path = self.folder / "truncations.tsv"
        header = "function\tsite\tkind\n"
        first = "0x000400\t0x000404\thalt_baddata\n"
        second = "0x000400\t0x000410\thalt_unimplemented\n"
        dsp = "0x11802200\t0x1180220a\thalt_baddata\n"
        path.write_text(header)
        self.assertEqual(decompexport.read_truncations(self.folder, functions), [])
        path.write_text(header + first + second + dsp)
        self.assertEqual(len(decompexport.read_truncations(self.folder, functions)), 3)
        for invalid in (
            first,
            header + first + first,
            header + second + first,
            header + dsp + first,
            header + first.replace("0x000400", "0x000500"),
            header + first.replace("0x000400", "0x000600"),
            header + first.replace("0x000404", "-1"),
            header + first.replace("halt_baddata", "halt_unknown"),
        ):
            with (
                self.subTest(invalid=invalid),
                self.assertRaisesRegex(ValueError, "truncations.tsv"),
            ):
                path.write_text(invalid)
                decompexport.read_truncations(self.folder, functions)

    def test_noreturn_validation(self):
        stage = self.folder / "stage-nr"
        stage.mkdir()
        (stage / "noreturn.tsv").write_text(
            "address\tname\tname_source\treason\n"
            "0x000420\thalt_thunk\tmap\tthunk:0x0004a0\n"
            "0x0004a0\tconfigured_halt\tmap\tsettings\n"
            "0x02a6aa\tinline_switch_dispatch\tmap\tinline_dispatcher\n"
        )
        rows = decompexport.read_noreturn(stage, (0x4A0, 0x2A6AA))
        self.assertEqual(len(rows), 3)

        # Reject an unconfigured non-returning function.
        (stage / "noreturn.tsv").write_text(
            "address\tname\tname_source\treason\n"
            "0x003a52\tFUN_00003a52\tghidra\tsettings\n"
        )
        with self.assertRaisesRegex(ValueError, "invalid noreturn.tsv"):
            decompexport.read_noreturn(stage, (0x2A6AA,))

        # Reject a thunk to an unconfigured address.
        (stage / "noreturn.tsv").write_text(
            "address\tname\tname_source\treason\n"
            "0x000420\tbad_thunk\tghidra\tthunk:0x003a52\n"
        )
        with self.assertRaisesRegex(ValueError, "invalid noreturn.tsv"):
            decompexport.read_noreturn(stage, (0x2A6AA,))

    def test_undefined_and_bytes_report_validation(self):
        stage = self.folder / "stage-bytes"
        stage.mkdir()
        (stage / "undefined.tsv").write_text(
            "address\tend\tsize\n0x000410\t0x000420\t16\n0x000430\t0x000440\t16\n"
        )
        ranges, total = decompexport.read_undefined(stage)
        self.assertEqual(len(ranges), 2)
        self.assertEqual(total, 32)

        report = self.folder / "bytes.toml"
        report.write_text(
            "defined_data = 100\nfree = 68\nfunctions = 200\n"
            "other_code = 0\ntotal = 400\nundefined = 32\nused = 332\n"
        )
        parsed = decompexport.read_bytes_report(report, 400, 332, 32)
        self.assertEqual(parsed["functions"], 200)

        # Mismatched undefined total fails.
        with self.assertRaisesRegex(ValueError, "inconsistent byte accounting"):
            decompexport.read_bytes_report(report, 400, 332, 30)

        # Overlapping undefined range fails.
        (stage / "undefined.tsv").write_text(
            "address\tend\tsize\n0x000410\t0x000420\t16\n0x000418\t0x000428\t16\n"
        )
        with self.assertRaisesRegex(ValueError, "invalid undefined.tsv"):
            decompexport.read_undefined(stage)

    def test_calls_data_refs_strings_priority_and_shares(self):
        stage = self.folder / "stage-xrefs"
        stage.mkdir()
        functions = [
            {
                "address": "0x000400",
                "offset": 0x400,
                "size": 16,
                "name": "mapped_fn",
                "name_source": "map",
                "callers": 5,
                "status": "ok",
                "file": "0x00/0x000400.c",
            },
            {
                "address": "0x000500",
                "offset": 0x500,
                "size": 12,
                "name": "FUN_00000500",
                "name_source": "ghidra",
                "callers": 2,
                "status": "ok",
                "file": "0x00/0x000500.c",
            },
            {
                "address": "0x000600",
                "offset": 0x600,
                "size": 8,
                "name": "FUN_00000600",
                "name_source": "ghidra",
                "callers": 3,
                "status": "ok",
                "file": "0x00/0x000600.c",
            },
            {
                "address": "0x000700",
                "offset": 0x700,
                "size": 8,
                "name": "FUN_00000700",
                "name_source": "ghidra",
                "callers": 0,
                "status": "ok",
                "file": "0x00/0x000700.c",
            },
        ]
        (stage / "calls.tsv").write_text(
            "caller\tsite\tcallee\tcaller_name\tcallee_name\tcallee_source\n"
            "0x000400\t0x000402\t0x000400\tmapped_fn\tmapped_fn\tmap\n"
            "0x000400\t0x000406\t0x000500\tmapped_fn\tFUN_00000500\tghidra\n"
            "0x000400\t0x00040a\t0x000600\tmapped_fn\tFUN_00000600\tghidra\n"
            "0x000500\t0x000502\t0x000600\tFUN_00000500\tFUN_00000600\tghidra\n"
        )
        (stage / "data-refs.tsv").write_text(
            "function\tsite\taddress\taccess\tregion\tname\tname_source\n"
            "0x000400\t0x000400\t0x000900\tread\tflash\tmenu_labels\tmap\n"
            "0x000400\t0x000404\t0xff2000\tread\tram\tflag\tmap\n"
            "0x000400\t0x000408\t0xff2100\twrite\tram\t\tunnamed\n"
            "0x000500\t0x000500\t0xff2100\tread_write\tram\t\tunnamed\n"
            "0x000500\t0x000504\t0xffea00\twrite\tio\t\tunnamed\n"
        )
        (stage / "strings.tsv").write_text(
            "address\tsize\trefs\tname\tname_source\tvalue\n"
            "0x000900\t8\t1\tmenu_labels\tmap\tTEST_STR\n"
        )

        calls = decompexport.read_calls(stage)
        data_refs = decompexport.read_data_refs(stage)
        strings = decompexport.read_strings(stage)
        self.assertEqual(len(calls), 4)
        self.assertEqual(len(data_refs), 5)
        self.assertEqual(len(strings), 1)

        shares = decompexport.reference_shares(calls, data_refs)
        self.assertEqual(
            shares,
            {
                "data_named": 2,
                "data_named_share": 0.4,
                "data_total": 5,
                "function_named": 1,
                "function_named_share": 0.25,
                "function_total": 4,
            },
        )

        count = decompexport.write_priority(stage, functions, calls, data_refs)
        self.assertEqual(count, 4)
        self.assertEqual(
            (stage / "priority.tsv").read_text().splitlines(),
            [
                "kind\taddress\tname\tpriority\treferences\tfunctions",
                "function\t0x000600\tFUN_00000600\t3\t2\t3",
                "function\t0x000500\tFUN_00000500\t2\t1\t2",
                "ram\t0xff2100\t\t2\t2\t2",
                "io\t0xffea00\t\t1\t1\t1",
            ],
        )

        # Unsorted calls.tsv is rejected.
        (stage / "calls.tsv").write_text(
            "caller\tsite\tcallee\tcaller_name\tcallee_name\tcallee_source\n"
            "0x000500\t0x000502\t0x000600\tFUN_00000500\tFUN_00000600\tghidra\n"
            "0x000400\t0x000402\t0x000400\tmapped_fn\tmapped_fn\tmap\n"
        )
        with self.assertRaisesRegex(ValueError, "invalid calls.tsv"):
            decompexport.read_calls(stage)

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
