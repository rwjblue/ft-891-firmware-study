"""Live comparison of the public Python and TypeScript TX audio fixtures."""

import base64
import json
import struct
import subprocess
import unittest
from pathlib import Path

from test_dsp_tx_input import RAMP

from tools.dsp_output_model import outputs
from tools.dsp_tx_input_model import tx_inputs


class TxAudioModelParityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        fixture = Path(__file__).resolve().parent / "dsp" / "checker-reports.ts"
        cls.reports = {
            row["source"]: row
            for row in json.loads(
                subprocess.check_output(["node", fixture, "--tx-audio"], timeout=10)
            )
        }

    def assert_records_match(self, source, expected):
        report = self.reports[source]
        lengths = report["recordLengths"]
        self.assertEqual(lengths, list(map(len, expected)))
        data = base64.b64decode(report["data"], validate=True)
        self.assertEqual(len(data), sum(lengths))
        pos = 0
        for index, (size, record) in enumerate(zip(lengths, expected, strict=True)):
            self.assertEqual(data[pos : pos + size], record, f"{source} record {index}")
            pos += size

    def test_audio_out_both_runs_in_each_seed(self):
        # Each seed runs live TX then dropped TX, with 104 blocks and 4 snapshots each.
        records = [
            record
            for _ in (0, 0x5A5A5A5A)
            for drop_tx in (False, True)
            for record in outputs(drop_tx)
        ]
        self.assertEqual(len(records), 432)
        self.assert_records_match("audio-out", records)

    def test_tx_input_synthetic_curve_prefix_and_both_seed_runs(self):
        blocks = [block for _ in (0, 0x5A5A5A5A) for block in tx_inputs(RAMP)]
        self.assertEqual(len(blocks), 108)
        self.assert_records_match("tx-input", [struct.pack("<99f", *RAMP), *blocks])
