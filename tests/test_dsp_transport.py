"""Offline transport tests. All registered report data and expectations live in TS."""

import base64
import contextlib
import json
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import dsp_transport as transport
from tools.dsp_transport import Slot, check_reports

ROOT = Path(__file__).resolve().parents[1]
FAILURE = "^DSP report check failed$"


class RestrictedCheckerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture = ROOT / "tests/dsp/checker-reports.ts"
        rows = json.loads(subprocess.check_output(["node", fixture], timeout=10))
        cls.slots = [Slot(r["source"], r["bytes"], r["counts"]) for r in rows]
        cls.reports = {r["source"]: base64.b64decode(r["data"]) for r in rows}

    def test_same_restricted_launch_for_single_and_mixed_selections(self):
        node = Path(shutil.which("node")).resolve()
        first, second, *_ = self.reports
        with (
            tempfile.TemporaryDirectory() as work,
            contextlib.chdir(work),
            patch.dict(os.environ, PATH="", HOME=work, NODE_OPTIONS="--bad-option"),
            patch.object(subprocess, "Popen", wraps=subprocess.Popen) as launch,
        ):
            for selected in ({first}, {second}, {first, second}, set(self.reports)):
                data = {name: self.reports[name] for name in selected}
                self.assertIsNone(check_reports(self.slots, selected, data))
                (args,), options = launch.call_args
                self.assertEqual(
                    args,
                    [
                        node,
                        "--experimental-strip-types",
                        "--permission",
                        "--allow-fs-read=.",
                        "--disable-sigusr1",
                        "main.ts",
                    ],
                )
                self.assertEqual(options["env"], {})
                self.assertEqual(options["cwd"], ROOT / "tools/dsp")
            self.assertEqual(launch.call_count, 4)

    def test_checker_rejects_corruption_and_host_rejects_drift_even_in_skips(self):
        first, second, *rest = self.slots
        pair = {s.source: self.reports[s.source] for s in (first, second)}
        for name, data in pair.items():
            bad = data[:-1] + bytes([data[-1] ^ 1])
            with self.assertRaisesRegex(RuntimeError, FAILURE):
                check_reports(self.slots, set(pair), pair | {name: bad})
        for slots in (
            [first, second, *reversed(rest)],
            [first, second._replace(source="stale"), *rest],
            [first._replace(counts={"unexpectedCount": 0}), second, *rest],
            self.slots[:-1],
        ):
            with self.assertRaisesRegex(RuntimeError, FAILURE):
                check_reports(slots, {first.source}, {first.source: pair[first.source]})


SLOT = Slot("one", 1, {"someCount": 0})
SKIP = Slot("two", 2, {})
REPLY = (
    b'{"version":1,"registry":["one","two"],"checked":['
    b'{"source":"one","bytes":1,"counts":{"someCount":0}}]}\n'
)


class TransportTests(unittest.TestCase):
    def test_wire_bytes_and_maximum_payload(self):
        packet, expected = transport._batch([SLOT, SKIP], {"one"}, {"one": b"x"})
        self.assertEqual(packet, b"\x01\0\0\0x\0\0\0\0")
        self.assertEqual(expected, REPLY)
        limit = 1024 * 1024
        packet, _ = transport._batch(
            [Slot("all", limit, {})], {"all"}, {"all": bytes(limit)}
        )
        self.assertEqual(len(packet), limit + 4)

    def test_invalid_batches_never_launch(self):
        rows = [Slot(f"s{i}", 1, {}) for i in range(9)]
        with patch.object(subprocess, "Popen") as launch:
            for slots, selected, data in (
                ([], set(), {}),
                ([SLOT], set(), {}),
                ([SLOT, SLOT], {"one"}, {"one": b"x"}),
                (rows, {"s0"}, {"s0": b"x"}),
                ([SLOT], {"other"}, {"other": b"x"}),
                ([SLOT, SKIP], {"one", "two"}, {"one": b"x"}),
                ([SLOT, SKIP], {"one"}, {"one": b"x", "two": b"yz"}),
                ([SLOT], {"one"}, {"one": b""}),
                ([SLOT], {"one"}, {"one": b"xx"}),
                ([SLOT._replace(size=0)], {"one"}, {"one": b""}),
                ([SLOT._replace(size=True)], {"one"}, {"one": b"x"}),
                ([SLOT._replace(counts={"a": False})], {"one"}, {"one": b"x"}),
                ([SLOT._replace(counts={"a": -1})], {"one"}, {"one": b"x"}),
                ([SLOT._replace(counts={"a" * 2048: 1})], {"one"}, {"one": b"x"}),
                (
                    [SLOT, Slot("two", 1048576, {})],
                    {"one", "two"},
                    {"one": b"x", "two": bytes(1048576)},
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, FAILURE):
                    check_reports(slots, selected, data)
            launch.assert_not_called()

    def test_no_links_or_fixtures_in_read_grant(self):
        with (
            tempfile.TemporaryDirectory() as work,
            patch.object(subprocess, "Popen") as launch,
        ):
            code = Path(work).resolve() / "dsp"
            code.mkdir()
            outside = code.parent / "fixture"
            outside.touch()
            with patch.object(transport, "_CODE", code):
                path = code / "link.ts"
                for link in (path.symlink_to, path.hardlink_to):
                    link(outside)
                    with self.assertRaisesRegex(RuntimeError, FAILURE):
                        check_reports([SLOT], {"one"}, {"one": b"x"})
                    path.unlink()
                (code / "fixture.json").touch()
                with self.assertRaisesRegex(RuntimeError, FAILURE):
                    check_reports([SLOT], {"one"}, {"one": b"x"})
            launch.assert_not_called()

    def rejected_child(self, script, *, blocked=False, timeout=5):
        # Substitute only at Popen; exercise real OS pipes, wait and cleanup.
        child = subprocess.Popen(
            [sys.executable, "-IS", "-c", "import os,sys,time;" + script],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            bufsize=0,
        )
        data = bytes(1024 * 1024) if blocked else b"x"
        slots = [SLOT._replace(size=len(data))] if blocked else [SLOT, SKIP]
        with (
            patch.object(subprocess, "Popen", return_value=child),
            patch.object(transport, "_TIMEOUT", timeout),
            self.assertRaisesRegex(RuntimeError, FAILURE),
        ):
            check_reports(slots, {"one"}, {"one": data})
        self.assertTrue(
            all(pipe.closed for pipe in (child.stdin, child.stdout, child.stderr))
        )
        with self.assertRaises(ChildProcessError):
            os.waitpid(child.pid, os.WNOHANG)
        return child.returncode

    def test_only_exact_success_is_accepted(self):
        row = b'{"source":"one","bytes":1,"counts":{"someCount":0}}'
        for output in (
            b"",
            b"\xff",
            b"SENSITIVE",
            REPLY[:-1],
            REPLY + b"\n",
            REPLY * 2,
            REPLY.replace(b'"version":1', b'"version":2'),
            REPLY.replace(b'"version":1', b'"version":1,"version":1'),
            REPLY.replace(b'"one","two"', b'"two","one"'),
            REPLY.replace(row, b""),
            REPLY.replace(row, row + b"," + row),
            REPLY.replace(b'"source":"one"', b'"source":"two"'),
            REPLY.replace(b'"bytes":1', b'"bytes":2'),
            REPLY.replace(b'"someCount":0', b'"someCount":false'),
            REPLY.replace(b'"someCount":0', b'"someCount":1'),
            REPLY.replace(b'"someCount":0', b""),
        ):
            self.rejected_child(f"sys.stdin.buffer.read();os.write(1,{output!r})")
        success = f"sys.stdin.buffer.read();os.write(1,{REPLY!r});"
        self.rejected_child(success + "os.write(2,b'SENSITIVE')")
        self.assertEqual(self.rejected_child(success + "sys.exit(17)"), 17)

    def test_flood_on_either_pipe_fails_before_stdin_drains(self):
        for fd in (1, 2):
            start = time.monotonic()
            status = self.rejected_child(
                f"os.write({fd}, b'SENSITIVE' * 1000000);time.sleep(10)", blocked=True
            )
            self.assertEqual(status, -signal.SIGKILL)
            self.assertLess(time.monotonic() - start, 3)

    def test_deadline_includes_blocked_write_read_and_wait_after_eof(self):
        for prefix in (
            "",
            f"sys.stdin.buffer.read();os.write(1,{REPLY!r});",
            f"sys.stdin.buffer.read();os.write(1,{REPLY!r});os.close(1);os.close(2);",
        ):
            start = time.monotonic()
            status = self.rejected_child(
                prefix + "time.sleep(10)", blocked=not prefix, timeout=0.5
            )
            self.assertEqual(status, -signal.SIGKILL)
            self.assertGreaterEqual(time.monotonic() - start, 0.49)
            self.assertLess(time.monotonic() - start, 3)
