"""Verify public-safe progress snapshots and the offline progress CLI."""

import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from ft891study import progress, stock


class ProgressTests(unittest.TestCase):
    def test_checked_in_snapshots_validate_against_stock_profile(self):
        snapshots = progress.load_all()
        self.assertEqual(sorted(snapshots), ["DSP", "MAIN", "PANEL"])
        for board, snap in snapshots.items():
            with self.subTest(board=board):
                self.assertEqual(snap.counts["failed"], 0)
                self.assertEqual(snap.counts["timeout"], 0)
                self.assertEqual(
                    snap.counts["ok"] + snap.counts.get("truncated", 0),
                    snap.counts["functions"],
                )
                self.assertGreater(snap.counts["functions"], 0)

    def test_snapshot_from_synthetic_export_round_trips_cleanly(self):
        profile = stock.profile()
        main = next(c for c in profile["component"] if c["board"] == "MAIN")
        with tempfile.TemporaryDirectory(prefix="ft891-progress-") as tmp:
            root = Path(tmp)
            board_dir = root / "decomp" / f"MAIN-{main['version']}"
            board_dir.mkdir(parents=True)
            used = 100
            free = main["decoded_bytes"] - used
            (board_dir / "MANIFEST.toml").write_text(
                f"""format_version = 2
board = "MAIN"
version = "{main["version"]}"
image_sha256 = "{main["decoded_sha256"]}"
study_commit = "0123456789abcdef0123456789abcdef01234567"
map_sha256 = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210"
ghidra_version = "12.2"
processor_module = "http:ft891-h8"
processor_module_version = "1.1.0-ghidra12.2"

[counts]
calls = 2
data_refs = 3
failed = 0
functions = 2
inline_call_sites = 1
inline_handler_entries = 2
inline_switch_sites = 1
map_named = 1
noreturn = 1
ok = 2
strings = 0
timeout = 0
undefined_ranges = 1
warnings = 1

[bytes]
defined_data = 10
free = {free}
functions = 60
other_code = 0
total = {main["decoded_bytes"]}
undefined = 30
used = {used}

[references]
data_named = 2
data_named_share = 0.6667
data_total = 3
function_named = 1
function_named_share = 0.5
function_total = 2

[warnings]
call_fixup_injection = 1
""",
                encoding="utf-8",
            )
            (board_dir / "functions.tsv").write_text(
                "address\tsize\tname\tname_source\tcallers\tstatus\tfile\n"
                "0x000400\t40\talpha\tmap\t12\tok\t0x00/0x000400.c\n"
                "0x000430\t20\tFUN_000430\tghidra\t10\tok\t0x00/0x000430.c\n",
                encoding="utf-8",
            )
            (board_dir / "data-refs.tsv").write_text(
                "function\tsite\taddress\taccess\tregion\tname\tname_source\n"
                "0x000400\t0x000404\t0xfffe00\tread\tio\tio_reg\tmap\n"
                "0x000400\t0x000408\t0xff2000\twrite\tram\tram_flag\tmap\n"
                "0x000430\t0x000434\t0xff2001\tread\tram\t\tunnamed\n",
                encoding="utf-8",
            )

            for source in (root, root / "decomp", board_dir):
                with self.subTest(source=source.name):
                    out_root = root / f"study-{source.name}"
                    written = progress.update_from_export(
                        source, boards={"MAIN"}, root=out_root, profile=profile
                    )
                    self.assertEqual(len(written), 1)
                    snap = progress.load(written[0], profile=profile)
                    self.assertEqual(snap.bytes["map_named_functions"], 40)
                    self.assertEqual(snap.counts["top_called_named"], 1)
                    self.assertEqual(snap.counts["top_called_total"], 2)
                    self.assertEqual(snap.references["io_named"], 1)
                    self.assertEqual(snap.references["io_total"], 1)
                    self.assertEqual(snap.references["ram_named"], 1)
                    self.assertEqual(snap.references["ram_total"], 2)

            with self.assertRaisesRegex(ValueError, "is for MAIN"):
                progress.update_from_export(
                    board_dir, boards={"PANEL"}, root=root / "wrong", profile=profile
                )

    def test_load_rejects_malformed_snapshots(self):
        profile = stock.profile()
        good = (progress.ROOT / "data" / "progress" / "MAIN-01-10.toml").read_text(
            encoding="utf-8"
        )
        with tempfile.TemporaryDirectory(prefix="ft891-bad-progress-") as tmp:
            root = Path(tmp)
            cases = (
                (
                    "bad_digest",
                    "MAIN-01-10.toml",
                    good.replace(
                        'image_sha256 = "ce63',
                        'image_sha256 = "0000',
                    ),
                    "image_sha256",
                ),
                (
                    "bad_filename",
                    "PANEL-01-01.toml",
                    good,
                    "filename must match",
                ),
                (
                    "bad_bytes_sum",
                    "MAIN-01-10.toml",
                    re.sub(r"undefined = \d+", "undefined = 1", good, count=1),
                    "does not sum to bytes.used",
                ),
                (
                    "bool_count",
                    "MAIN-01-10.toml",
                    good.replace("failed = 0", "failed = false"),
                    "non-negative integer",
                ),
                (
                    "extra_key",
                    "MAIN-01-10.toml",
                    good.replace("[counts]\n", "[counts]\nextra = 1\n"),
                    "unexpected keys",
                ),
            )
            for label, filename, text, pattern in cases:
                with self.subTest(case=label):
                    path = root / filename
                    path.write_text(text, encoding="utf-8")
                    with self.assertRaisesRegex(ValueError, pattern):
                        progress.load(path, profile=profile)

    def test_cli_progress_reports_all_three_boards_offline(self):
        proc = subprocess.run(
            [sys.executable, "-m", "ft891study", "progress"],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        for expected in (
            "MAIN 01-10",
            "PANEL 01-01",
            "DSP 02-05",
            "decompile health:",
            "functions named:",
            "static snapshot (",
        ):
            self.assertIn(expected, proc.stdout)

        dsp = subprocess.run(
            [sys.executable, "-m", "ft891study", "progress", "--board", "DSP"],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertEqual(dsp.returncode, 0, dsp.stderr)
        self.assertIn("DSP 02-05", dsp.stdout)
        self.assertIn("static snapshot (", dsp.stdout)
        self.assertNotIn("MAIN 01-10", dsp.stdout)
