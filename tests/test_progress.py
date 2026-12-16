"""Verify public-safe progress snapshots."""

import os
import re
import subprocess
import sys
import tempfile
import textwrap
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import progress, stock


class ProgressTests(unittest.TestCase):
    def test_study_python_help_and_update_errors_without_node(self):
        commands = {
            "fram-verify": "check one or compare two private 32 KiB FRAM dumps offline",
            "inventory": "check the stock update ZIP and its three images",
            "menus": "list stock MAIN's numbered menu records",
            "functions": "list stock MAIN's front-panel function records",
            "cat": "list stock MAIN's CAT commands and handler addresses",
            "dsp": "inspect or decode the stock DSP 02-05 TI C674x boot table (.dat)",
            "cw-width": "cross-check the two CW width lookups",
            "map": "list the checked-in firmware addresses or report coverage",
            "progress": "summarize map coverage and static decompilation milestones across all boards",
        }
        choices = "{" + ",".join(commands) + "}"
        options = (
            "\noptions:\n  -h, --help            show this help message and exit\n"
        )
        top = (
            f"usage: python -m ft891study [-h]\n{' ' * 28}{choices} ...\n\n"
            "Command-line interface for the study; all inputs are opened read-only.\n\n"
            f"positional arguments:\n  {choices}\n"
            + "".join(
                textwrap.fill(
                    description,
                    width=78,
                    initial_indent=f"    {name:20}",
                    subsequent_indent=" " * 24,
                )
                + "\n"
                for name, description in commands.items()
            )
            + options
        )
        usage = (
            "usage: python -m ft891study progress [-h] [--board {MAIN,DSP,PANEL}]\n"
            "                                     [--update-from UPDATE_FROM]\n"
        )
        help_text = (
            usage
            + options
            + (
                "  --board {MAIN,DSP,PANEL}\n"
                "                        show or update one board\n"
                "  --update-from UPDATE_FROM\n"
                "                        refresh data/progress/*.toml from a private decomp-\n"
                "                        export directory\n"
            )
        )
        with tempfile.TemporaryDirectory(prefix="ft891-study-cli-") as tmp:
            cwd = Path(tmp)
            (cwd / "python").symlink_to(sys.executable)
            env = {
                **os.environ,
                "PATH": str(cwd),
                "PYTHONPATH": str(progress.ROOT),
                "PYTHONDONTWRITEBYTECODE": "1",
                "COLUMNS": "80",
                "NO_COLOR": "1",
            }
            for args, status, stdout, stderr in (
                (["--help"], 0, top, ""),
                (["progress", "--help"], 0, help_text, ""),
                (["progress", "--he"], 0, help_text, ""),
                (["progress", "-h"], 0, help_text, ""),
                (
                    ["progress", "--u"],
                    2,
                    "",
                    usage
                    + "python -m ft891study progress: error: argument --update-from: expected one argument\n",
                ),
                (
                    ["progress", "--update-f", "missing export"],
                    1,
                    "",
                    "study: no matching board MANIFEST.toml found under missing export\n",
                ),
            ):
                with self.subTest(args=args):
                    result = subprocess.run(
                        ["/bin/bash", progress.ROOT / "mise/tasks/study", *args],
                        cwd=cwd,
                        env=env,
                        capture_output=True,
                        check=False,
                    )
                    self.assertEqual(result.returncode, status, result.stderr)
                    self.assertEqual(result.stdout, stdout.encode())
                    self.assertEqual(result.stderr, stderr.encode())
            self.assertEqual(list(cwd.iterdir()), [cwd / "python"])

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

    def test_legacy_report_snapshot_version_and_malformed_inputs(self):
        source = progress.ROOT / "data/progress/MAIN-01-10.toml"
        good = source.read_text(encoding="utf-8")
        maps = progress.firmware_map.load_all()
        with tempfile.TemporaryDirectory(prefix="ft891-progress-legacy-") as tmp:
            root = Path(tmp)
            path = root / "data/progress" / source.name
            path.parent.mkdir(parents=True)
            # Keep public table inputs while supplying only the snapshot under test.
            with patch.object(progress.firmware_map, "load_all", return_value=maps):
                for value in ("true", "1.0"):
                    with self.subTest(version=value):
                        path.write_text(
                            good.replace(
                                "format_version = 1", f"format_version = {value}"
                            ),
                            encoding="utf-8",
                        )
                        self.assertIn(
                            "static snapshot (",
                            progress.format_report(board="MAIN", root=root),
                        )
                for bad, reason in (
                    (
                        good.replace(
                            "format_version = 1",
                            "format_version = 1\nformat_version = 2",
                        ),
                        "Cannot overwrite a value",
                    ),
                    ("[counts", r"Expected '\]'"),
                ):
                    path.write_text(bad, encoding="utf-8")
                    with self.assertRaisesRegex(tomllib.TOMLDecodeError, reason):
                        progress.format_report(board="MAIN", root=root)
                inline = re.sub(r"^inline_.*\n", "", good, flags=re.MULTILINE)
                for present, absent in (
                    ("inline_call_sites = 1", "inline_switch_sites"),
                    (
                        "inline_call_sites = 1\ninline_switch_sites = 0",
                        "inline_handler_entries",
                    ),
                ):
                    path.write_text(
                        inline.replace("[counts]", f"[counts]\n{present}"),
                        encoding="utf-8",
                    )
                    with self.assertRaisesRegex(KeyError, absent):
                        progress.format_report(board="MAIN", root=root)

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
