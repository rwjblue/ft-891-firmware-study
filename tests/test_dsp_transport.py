"""Offline tests of the restricted DSP checker and its generic host transport."""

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
from hashlib import sha256
from pathlib import Path
from unittest.mock import patch

from tools import dsp_transport as transport
from tools.check_dsp_execution import load_report_catalog
from tools.dsp_transport import ExpectedReport, check_reports

ROOT = Path(__file__).resolve().parents[1]
FAILURE = "^DSP report check failed$"
NODE_ARGS = [
    "--experimental-strip-types",
    "--permission",
    "--allow-fs-read=.",
    "--disable-sigusr1",
    "main.ts",
]
ONE = ExpectedReport("one", 1, {"someCount": 0, "otherCount": 1})
TWO = ExpectedReport("two", 2, {})
DATA = {"one": b"x", "two": b"yz"}
ROW_ONE = b'{"source":"one","bytes":1,"counts":{"someCount":0,"otherCount":1}}'
ROW_TWO = b'{"source":"two","bytes":2,"counts":{}}'
REPLY = b'{"version":3,"checked":[' + ROW_ONE + b"," + ROW_TWO + b"]}\n"


class RestrictedCheckerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture = ROOT / "tests/dsp/checker-reports.ts"
        rows = json.loads(subprocess.check_output(["node", fixture], timeout=60))
        cls.expected = {
            r["source"]: ExpectedReport(r["source"], r["bytes"], r["counts"])
            for r in rows
        }
        cls.reports = {
            r["source"]: base64.b64decode(r["data"], validate=True) for r in rows
        }

    def test_same_restricted_launch_for_single_and_mixed_selections(self):
        node = Path(shutil.which("node")).resolve()
        gain = self.expected["gain-math"]
        phase = self.expected["rx-fm-phase"]
        with (
            tempfile.TemporaryDirectory() as work,
            contextlib.chdir(work),
            patch.dict(os.environ, PATH="", HOME=work, NODE_OPTIONS="--bad-option"),
            patch.object(subprocess, "Popen", wraps=subprocess.Popen) as launch,
        ):
            for expected in ([gain], [phase], [phase, gain]):
                data = {r.source: self.reports[r.source] for r in reversed(expected)}
                self.assertIsNone(check_reports(expected, data))
                (args,), options = launch.call_args
                self.assertEqual(args, [node, *NODE_ARGS])
                self.assertEqual(options["env"], {})
                self.assertEqual(options["cwd"], ROOT / "tools/dsp")
            self.assertEqual(launch.call_count, 3)

    def test_codec_and_gain_fit_one_restricted_batch_then_rx_fm_phase_splits(self):
        gain, codec, phase = (
            self.expected[source] for source in ("gain-math", "codec", "rx-fm-phase")
        )
        near_cap = {row.source: self.reports[row.source] for row in (gain, codec)}
        self.assertEqual(sum(map(len, near_cap.values())), 1045976)
        with patch.object(
            transport, "_check_batch", wraps=transport._check_batch
        ) as check:
            check_reports([gain, codec], near_cap)
            check_reports(
                [gain, codec, phase],
                near_cap | {phase.source: self.reports[phase.source]},
            )
        self.assertEqual(
            [
                [name for name, _ in call.args[0].frames]
                for call in check.call_args_list
            ],
            [[b"gain-math", b"codec"], [b"gain-math", b"codec"], [b"rx-fm-phase"]],
        )

    def test_rx_frames_match_seed_fingerprints_in_mixed_dispatch(self):
        phase = self.expected["rx-fm-phase"]
        (frames,) = (
            row.expected
            for row in load_report_catalog()
            if row.expected.source == "rx-frames"
        )
        self.assertEqual(frames, ExpectedReport("rx-frames", 69304, {}))
        data = self.reports[frames.source]
        # The former Python schedule at c6631f04 emitted 17,326 bytes per slot run.
        slot_bytes = 17326
        offset = 0
        for seed, digest in (
            (0, "9fac1f2fe1584b2579847151958fa96cd2b71382fe323b344bfe0e23128d11f0"),
            (
                0x5A5A5A5A,
                "f3da367509ee67130f0d5cd99223fb8798bca6d8338fc52240d05ad82bf29e18",
            ),
        ):
            for slot in (0x32, 0xAB57):
                with self.subTest(seed=hex(seed), slot=hex(slot)):
                    self.assertEqual(
                        sha256(data[offset : offset + slot_bytes]).hexdigest(), digest
                    )
                offset += slot_bytes
        self.assertEqual(offset, len(data))
        reports = {frames.source: data, phase.source: self.reports[phase.source]}
        self.assertIsNone(check_reports([phase, frames], reports))
        with self.assertRaisesRegex(RuntimeError, FAILURE):
            check_reports(
                [phase, frames],
                reports | {frames.source: data[:-1] + bytes([data[-1] ^ 1])},
            )

    def test_synthetic_tx_am_cannot_satisfy_stock_counts_in_a_mixed_batch(self):
        gain = self.expected["gain-math"]
        synthetic = self.expected["tx-am"]
        (stock,) = (
            report.expected
            for report in load_report_catalog()
            if report.expected.source == "tx-am"
        )
        reports = {r.source: self.reports[r.source] for r in (gain, synthetic)}
        self.assertEqual(len(reports["tx-am"]), stock.size)
        self.assertIsNone(check_reports([gain, synthetic], reports))
        with self.assertRaisesRegex(RuntimeError, FAILURE):
            check_reports([gain, stock], reports)

    def test_mixed_rx_rejects_synthetic_nb_samples_as_stock(self):
        phase = self.expected["rx-fm-phase"]
        synthetic = self.expected["nb-samples"]
        (stock,) = (
            report.expected
            for report in load_report_catalog()
            if report.expected.source == "nb-samples"
        )
        reports = {r.source: self.reports[r.source] for r in (phase, synthetic)}
        self.assertNotEqual(synthetic.size, stock.size)
        self.assertIsNone(check_reports([phase, synthetic], reports))
        with (
            patch.object(transport, "_check_batch") as check_batch,
            self.assertRaisesRegex(RuntimeError, FAILURE),
        ):
            check_reports([phase, stock], reports)
        check_batch.assert_not_called()

        # Even with a matching frame length, the returned counts identify this as synthetic.
        with (
            patch.object(
                transport, "_check_batch", wraps=transport._check_batch
            ) as check_batch,
            self.assertRaisesRegex(RuntimeError, FAILURE),
        ):
            check_reports([phase, stock._replace(size=synthetic.size)], reports)
        check_batch.assert_called_once()

    def test_checker_rejects_corruption_and_host_rejects_metadata_drift(self):
        gain = self.expected["gain-math"]
        phase = self.expected["rx-fm-phase"]
        pair = {r.source: self.reports[r.source] for r in (gain, phase)}
        data = pair[phase.source]
        with self.assertRaisesRegex(RuntimeError, FAILURE):
            check_reports(
                [gain, phase], pair | {phase.source: data[:-1] + bytes([data[-1] ^ 1])}
            )
        with self.assertRaisesRegex(RuntimeError, FAILURE):
            check_reports([gain._replace(counts={"unexpectedCount": 0}), phase], pair)
        with self.assertRaisesRegex(RuntimeError, FAILURE):
            check_reports(
                [gain, phase._replace(source="stale")],
                {gain.source: pair[gain.source], "stale": data},
            )


class ScalingCheckerTests(unittest.TestCase):
    def setUp(self):
        self.code = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        shutil.copyfile(
            ROOT / "tools/dsp/checker-batch.ts", self.code / "checker-batch.ts"
        )
        shutil.copyfile(
            ROOT / "tests/dsp/scaling-checkers.ts", self.code / "scaling-checkers.ts"
        )
        (self.code / "main.ts").write_text(
            'import { serveChecker } from "./checker-batch.ts";\n'
            'import { registrations } from "./scaling-checkers.ts";\n'
            "serveChecker(import.meta.dirname, registrations);\n",
            encoding="utf-8",
        )
        self.enterContext(patch.object(transport, "_CODE", self.code))
        self.expected = [
            ExpectedReport(
                f"synthetic-checker-{i:03}", 524288 if i < 3 else 1, {"trial": i + 1}
            )
            for i in range(125)
        ]
        self.reports = {
            r.source: bytes([i]) * r.size for i, r in enumerate(self.expected)
        }

    def test_125_names_checked_once_across_payload_and_response_splits(self):
        with patch.object(
            transport, "_exchange", wraps=transport._exchange
        ) as exchange:
            self.assertIsNone(check_reports(self.expected, self.reports))
        checked = []
        boundaries = set()
        previous = None
        for _, packet, reply, _ in (call.args for call in exchange.call_args_list):
            self.assertLessEqual(len(reply), 2048)
            rows = json.loads(reply)["checked"]
            self.assertEqual(int.from_bytes(packet[:4], "little"), len(rows))
            cursor = 4
            payload = 0
            for row in rows:
                length = packet[cursor]
                source = bytes(packet[cursor + 1 : cursor + 1 + length]).decode("ascii")
                cursor += 1 + length
                size = int.from_bytes(packet[cursor : cursor + 4], "little")
                cursor += 4
                self.assertEqual((source, size), (row["source"], row["bytes"]))
                self.assertEqual(packet[cursor : cursor + size], self.reports[source])
                cursor += size
                payload += size
                checked.append((source, size, row["counts"]))
            self.assertEqual(cursor, len(packet))
            self.assertLessEqual(payload, 1024 * 1024)
            if previous is not None:
                prior_payload, prior_response = previous
                first_row_size = len(json.dumps(rows[0], separators=(",", ":")))
                boundaries.add(
                    (
                        prior_payload + rows[0]["bytes"] > 1024 * 1024,
                        prior_response + 1 + first_row_size > 2048,
                    )
                )
            else:
                self.assertEqual(payload, 1024 * 1024)
            previous = payload, len(reply)
        self.assertEqual(checked, self.expected)
        self.assertEqual(boundaries, {(True, False), (False, True)})

    def test_bad_report_or_counts_in_last_batch_fails_the_whole_selection(self):
        last = self.expected[-1]
        for expected, reports in (
            (self.expected, self.reports | {last.source: b"x"}),
            ([*self.expected[:-1], last._replace(counts={"trial": 0})], self.reports),
        ):
            with (
                patch.object(
                    transport, "_exchange", wraps=transport._exchange
                ) as exchange,
                self.assertRaisesRegex(RuntimeError, FAILURE),
            ):
                check_reports(expected, reports)
            self.assertGreater(exchange.call_count, 2)
            self.assertIn(last.source.encode("ascii"), exchange.call_args.args[2])

    def test_child_independently_caps_response_bytes(self):
        # This unsplit selection fits the payload and count bounds, but not the response.
        frames = [
            (r.source.encode("ascii"), self.reports[r.source])
            for r in self.expected[3:43]
        ]
        child = subprocess.run(
            [Path(shutil.which("node")).resolve(), *NODE_ARGS],
            cwd=self.code,
            env={},
            input=transport._packet(frames),
            capture_output=True,
            timeout=5,
            check=False,
        )
        self.assertEqual((child.returncode, child.stdout, child.stderr), (1, b"", b""))


class TransportTests(unittest.TestCase):
    def test_stock_rx_reports_split_in_catalog_order(self):
        expected = [
            row.expected
            for row in load_report_catalog()
            if row.group == "rx" and row.route == "check"
        ]
        reports = {row.source: bytes(row.size) for row in expected}
        batches = transport._prepare_batches(expected, reports)
        self.assertEqual(
            [frame for batch in batches for frame in batch.frames],
            [(row.source.encode("ascii"), reports[row.source]) for row in expected],
        )
        # Stock nb-samples and rx-dnr-spectral are larger than their synthetic inputs;
        # reports above 1 MiB run alone in a single-report batch up to 4 MiB.
        self.assertEqual(
            [sum(len(data) for _, data in batch.frames) for batch in batches],
            [
                829824,
                441851,
                706440,
                441851,
                706440,
                441851,
                706440,
                982033,
                419603,
                1038418,
                1002278,
                606458,
                898978,
                776996,
                2867215,
                1709346,
                1638170,
                1162820,
                3164612,
                1374124,
                293450,
            ],
        )
        self.assertEqual(
            [[name for name, _ in batch.frames] for batch in batches[10:]],
            [
                [
                    b"rx-scope-gain",
                    b"rx-auto-notch-adapt",
                    b"rx-auto-notch-update",
                    b"rx-auto-notch-filter",
                    b"rx-manual-notch",
                    b"agc",
                    b"rx-contour",
                    b"rx-resets",
                    b"rx-demod-setup",
                    b"rx-low-cut",
                ],
                [b"apf-sample", b"notches"],
                [b"rx-am-envelope"],
                [b"apf", b"rx-fm-af"],
                [b"ctcss"],
                [b"cw-zerobeat"],
                [b"rx-if-width"],
                [b"rx-if-stages"],
                [b"rx-if-cw-data"],
                [b"nb-setup"],
                [b"apf-linked", b"soft-division", b"rts-tangent"],
            ],
        )

    def test_wire_bytes(self):
        (batch,) = transport._prepare_batches([ONE, TWO], DATA)
        self.assertEqual(
            transport._packet(batch.frames),
            b"\x02\0\0\0\x03one\x01\0\0\0x\x03two\x02\0\0\0yz",
        )
        self.assertEqual(batch.response, REPLY)

    def test_maximum_response_is_allowed_and_next_report_starts_a_batch(self):
        metadata = ExpectedReport("one", 1, {"a": 0})
        (small,) = transport._prepare_batches([metadata], {"one": b"x"})
        metadata = metadata._replace(counts={"a" * (2049 - len(small.response)): 0})
        first, second = transport._prepare_batches([metadata, TWO], DATA)
        self.assertEqual(len(first.response), 2048)
        self.assertEqual(second.frames, [(b"two", b"yz")])

    def test_invalid_selections_never_launch_even_if_error_is_in_a_later_batch(self):
        large = ExpectedReport("large", 1024 * 1024, {})
        solo_max = ExpectedReport("solo-max", 4 * 1024 * 1024, {})
        with patch.object(subprocess, "Popen") as launch:
            for expected, data in (
                ([], {}),
                ([ONE, ONE], {"one": b"x"}),
                ([ONE, TWO], {"one": b"x"}),
                ([ONE], DATA),
                ([ONE], {"one": b""}),
                ([ONE], {"one": b"xx"}),
                ([ONE], {"one": bytearray(b"x")}),
                ([ONE._replace(source="a" * 33)], {"a" * 33: b"x"}),
                ([ONE._replace(source="one\n")], {"one\n": b"x"}),
                ([ONE._replace(size=0)], {"one": b""}),
                ([ONE._replace(size=True)], {"one": b"x"}),
                (
                    [solo_max._replace(size=solo_max.size + 1)],
                    {"solo-max": bytes(solo_max.size + 1)},
                ),
                ([ONE._replace(counts={"a": False})], {"one": b"x"}),
                ([ONE._replace(counts={"a": -1})], {"one": b"x"}),
                ([ONE._replace(counts={"a": 2**53})], {"one": b"x"}),
                ([ONE._replace(counts={"bad-key": 0})], {"one": b"x"}),
                (
                    [large, ONE._replace(counts={"a" * 2048: 1})],
                    {"large": bytes(large.size), "one": b"x"},
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, FAILURE):
                    check_reports(expected, data)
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
                        check_reports([ONE, TWO], DATA)
                    path.unlink()
                (code / "fixture.json").touch()
                with self.assertRaisesRegex(RuntimeError, FAILURE):
                    check_reports([ONE, TWO], DATA)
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
        expected, reports = [ONE, TWO], DATA
        if blocked:
            data = bytes(1024 * 1024)
            expected, reports = [ONE._replace(size=len(data))], {ONE.source: data}
        with (
            patch.object(subprocess, "Popen", return_value=child),
            patch.object(transport, "_TIMEOUT", timeout),
            self.assertRaisesRegex(RuntimeError, FAILURE),
        ):
            check_reports(expected, reports)
        self.assertTrue(
            all(pipe.closed for pipe in (child.stdin, child.stdout, child.stderr))
        )
        with self.assertRaises(ChildProcessError):
            os.waitpid(child.pid, os.WNOHANG)
        return child.returncode

    def test_only_exact_success_is_accepted(self):
        for output in (
            b"",
            b"\xff",
            b"SENSITIVE",
            REPLY[:-1],
            REPLY + b"\n",
            REPLY * 2,
            REPLY.replace(b'"version":3', b'"version":2'),
            REPLY.replace(b'"version":3', b'"version":3,"version":3'),
            REPLY.replace(ROW_ONE + b"," + ROW_TWO, ROW_TWO + b"," + ROW_ONE),
            REPLY.replace(ROW_ONE + b",", b""),
            REPLY.replace(ROW_ONE, ROW_ONE + b"," + ROW_ONE),
            REPLY.replace(
                ROW_ONE, ROW_ONE + b"," + ROW_ONE.replace(b'"one"', b'"three"')
            ),
            REPLY.replace(b'"source":"one"', b'"source":"other"'),
            REPLY.replace(b'"bytes":1', b'"bytes":2'),
            REPLY.replace(b'"someCount":0', b'"someCount":false'),
            REPLY.replace(b'"someCount":0', b'"someCount":1'),
            REPLY.replace(
                b'"someCount":0,"otherCount":1', b'"otherCount":1,"someCount":0'
            ),
            REPLY.replace(b'"someCount":0,', b""),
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
