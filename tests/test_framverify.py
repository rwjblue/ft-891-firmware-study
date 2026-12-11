import io
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from ft891study import framverify
from ft891study.__main__ import main


class FramVerifyTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.first = Path(directory.name) / "first"
        self.second = Path(directory.name) / "second"
        self.data = bytearray(32768)
        self.data[2:6] = b"\xa5\x5a" * 2
        self.data[0x137] = 1
        self.first.write_bytes(self.data)

    def test_single_and_pair(self):
        report = framverify.verify(self.first)
        self.assertIn("NOT verified", report)
        self.assertIn("0/10902", report)
        self.second.write_bytes(self.data)
        self.assertIn("pair matches", framverify.verify(self.first, self.second))
        with self.assertRaisesRegex(ValueError, "separate"):
            framverify.verify(self.first, self.first)

    def test_cli_rejects_difference_even_in_arena(self):
        self.data[-1] = 23
        self.second.write_bytes(self.data)
        argv = ["study", "fram-verify", str(self.first), str(self.second)]
        with patch.object(sys, "argv", argv), redirect_stderr(io.StringIO()) as err:
            self.assertEqual(main(), 1)
            self.assertIn("differ", err.getvalue())

    def test_arena_boundaries(self):
        self.data[0x5569:0x556C] = b"\x01\x01\xff"
        self.data[-1] = 1
        self.first.write_bytes(self.data)
        argv = ["study", "fram-verify", str(self.first)]
        with patch.object(sys, "argv", argv), redirect_stdout(io.StringIO()) as out:
            self.assertEqual(main(), 0)
            self.assertIn("2/10902", out.getvalue())

    def test_invalid_files(self):
        for data in (self.data[:-1], self.data + b"\0"):
            self.first.write_bytes(data)
            with self.assertRaisesRegex(ValueError, "32768"):
                framverify.verify(self.first)
        for offset in range(2, 6):
            corrupt = self.data.copy()
            corrupt[offset] = 0
            self.first.write_bytes(corrupt)
            with self.assertRaisesRegex(ValueError, "signature"):
                framverify.verify(self.first)
        for fill in (0, 255):
            self.data[0xA:0x138] = bytes([fill]) * 302
            self.first.write_bytes(self.data)
            with self.assertRaisesRegex(ValueError, "blank"):
                framverify.verify(self.first)
