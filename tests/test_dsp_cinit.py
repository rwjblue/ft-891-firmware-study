"""Synthetic, offline tests of DSP .cinit reconstruction and the stock audit."""

import hashlib
import io
import struct
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from ft891study import __main__ as study
from ft891study import dsp_cinit, dsp_image, firmware_map, stock
from tests.test_dsp_image import build_boot_table

BASE = dsp_image.L2_RAM_BASE
END = dsp_image.L2_RAM_END
TERMINATOR = bytes(4)


def record(address, payload):
    return (
        struct.pack("<II", len(payload), address) + payload + bytes(-len(payload) % 8)
    )


class ParseCinitTests(unittest.TestCase):
    def test_byte_counts_source_alignment_and_unsorted_adjacent_destinations(self):
        entries = [(END - 2, b"ab"), (BASE + 6, b"12345678"), (BASE, b"123456")]
        data = b"".join(record(*entry) for entry in entries) + TERMINATOR
        parsed = dsp_cinit.parse_cinit(data)
        self.assertEqual([(r.address, r.data) for r in parsed], entries)
        self.assertNotIn("12345678", repr(parsed))

    def test_rejects_malformed_streams(self):
        good = record(BASE, b"test")
        for error, stream in (
            ("no records", TERMINATOR),
            ("missing terminator", b""),
            ("missing terminator", good),
            ("missing terminator", good + bytes(3)),
            ("trailing bytes", good + TERMINATOR * 2),
            ("truncated .cinit header", good[:7]),
            ("truncated .cinit payload", good[:11]),
            ("padding", good[:15]),
            ("padding", good[:-1] + b"x" + TERMINATOR),
            ("outside", record(BASE - 2, b"abcd") + TERMINATOR),
            ("outside", record(END - 2, b"abcd") + TERMINATOR),
            ("outside", record(0xFFFFFFFE, b"abcd") + TERMINATOR),
            ("overlapping", good * 2 + TERMINATOR),
            ("overlapping", record(BASE + 2, b"abcd") + good + TERMINATOR),
        ):
            with (
                self.subTest(error=error, size=len(stream)),
                self.assertRaisesRegex(ValueError, error),
            ):
                dsp_cinit.parse_cinit(stream)


class StockRuntimeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.dat = self.root / "synthetic.dat"
        self.source = BASE + 0x40
        self.dest = BASE + 0x200
        self.map_path = self.root / "DSP-02-05.tsv"
        self.shards = self.map_path.with_suffix("")
        self.shards.mkdir()
        self.write_table(self.shards / "ram-cinit.tsv", (self.dest, 8, "ram", "coeffs"))
        self.write_table(
            self.shards / "ram-cinit-near.tsv", (self.dest + 14, 2, "ram", "slot")
        )
        self.write_table(
            self.shards / "other.tsv",
            (self.dest + 16, 4, "ram", "gain"),
            (self.dest + 20, 4, "ram", "bss"),
        )
        self.entry = {
            "board": "DSP",
            "version": "02-05",
            "image_base": BASE,
            "image_writable": True,
        }
        self.make_image()
        for replacement in (
            patch.object(stock, "profile", return_value={"component": [self.entry]}),
            patch.object(dsp_cinit, "DSP_MAP", self.map_path),
            patch.object(dsp_cinit, "EXPECTED_RECORDS", 3),
        ):
            replacement.start()
            self.addCleanup(replacement.stop)

    def write_table(self, path, *rows):
        header = "\t".join(firmware_map.COLUMNS) + "\n"
        path.write_text(
            header
            + "".join(
                f"{address:#x}\t{size}\t{kind}\t{name}\tstock-binary\tdocs/dsp.md\tSynthetic.\n"
                for address, size, kind, name in rows
            ),
            encoding="utf-8",
        )

    def make_image(self, *, gain_address=None):
        cinit = (
            record(self.dest + 14, b"ab")
            + record(self.dest, b"fake1234")
            + record(gain_address or self.dest + 16, bytes(4))
            + TERMINATOR
        )
        sections = [(BASE + i * 4, bytes([i]) * 4) for i in range(5)] + [
            (self.source, cinit)
        ]
        self.write_table(
            self.map_path,
            (self.source, len(cinit), "label", "dsp_boot_sec5"),
            (self.dest, 64, "free", "gap"),
        )
        raw = build_boot_table(BASE, sections)
        self.dat.write_bytes(raw)
        self.boot = bytearray(dsp_image.L2_RAM_SIZE)
        for address, payload in sections:
            self.boot[address - BASE : address - BASE + len(payload)] = payload
        self.entry.update(
            bytes=len(raw),
            sha256=hashlib.sha256(raw).hexdigest(),
            decoded_bytes=len(self.boot),
            decoded_sha256=hashlib.sha256(self.boot).hexdigest(),
        )

    def test_reconstructs_only_initialized_bytes_and_cli_is_aggregate_only(self):
        runtime = dsp_cinit.read_stock_runtime(self.dat)
        expected = self.boot.copy()
        expected[0x200:0x208] = b"fake1234"
        expected[0x20E:0x210] = b"ab"
        self.assertEqual(runtime.image, bytes(expected))
        self.assertEqual(runtime.table("coeffs"), b"fake1234")
        self.assertEqual(runtime.table("slot"), b"ab")
        self.assertEqual(runtime.table("gain"), bytes(4))
        with self.assertRaises(KeyError):
            runtime.table("bss")
        self.assertNotIn("fake1234", repr(runtime))
        args = study.parser().parse_args(["dsp", str(self.dat), "--audit-cinit"])
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertEqual(study.run(args), 0)
        self.assertEqual(
            output.getvalue().splitlines(),
            [
                "DSP 02-05 .cinit: 3 exact RAM extents (14 B)",
                "Verified ram-cinit.tsv: 1, ram-cinit-near.tsv: 1, other RAM rows: 1",
                f"Decoded L2 RAM SHA-256: {self.entry['decoded_sha256']}",
                f"Post-.cinit L2 RAM SHA-256: {hashlib.sha256(expected).hexdigest()}",
            ],
        )

    def test_audit_requires_both_stock_fingerprints_and_never_writes(self):
        self.entry["decoded_sha256"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "decoded stock"):
            dsp_cinit.read_stock_runtime(self.dat)
        self.dat.write_bytes(b"wrong input")
        argv = ["study", "dsp", str(self.dat), "--audit-cinit"]
        out = self.root / "out.bin"
        with patch.object(sys, "argv", argv), redirect_stderr(io.StringIO()) as error:
            self.assertEqual(study.main(), 1)
            self.assertIn("expected stock DSP", error.getvalue())
            with self.assertRaises(SystemExit):
                study.parser().parse_args(argv[1:] + ["--decode", str(out)])
        self.assertFalse(out.exists())

    def test_audit_checks_source_extent_record_count_and_loaded_sections(self):
        with (
            patch.object(dsp_cinit, "EXPECTED_RECORDS", 4),
            self.assertRaisesRegex(ValueError, "expected 4"),
        ):
            dsp_cinit.read_stock_runtime(self.dat)
        for dest in (BASE, self.source):
            self.make_image(gain_address=dest)
            with self.assertRaisesRegex(ValueError, "overlaps boot section"):
                dsp_cinit.read_stock_runtime(self.dat)
        self.write_table(
            self.map_path,
            (self.source, 8, "label", "dsp_boot_sec5"),
            (self.dest, 64, "free", "gap"),
        )
        with self.assertRaisesRegex(ValueError, "dsp_boot_sec5"):
            dsp_cinit.read_stock_runtime(self.dat)

    def test_audit_distinguishes_partial_unmapped_and_missing(self):
        # Other shards are not necessarily .cinit, but every record needs an exact row.
        for offset, size, error in (
            (16, 2, "partial"),
            (16, 8, "partial"),
            (18, 4, "partial"),
            (24, 4, "unmapped"),
        ):
            self.write_table(
                self.shards / "other.tsv", (self.dest + offset, size, "ram", "gain")
            )
            with (
                self.subTest(offset=offset, size=size),
                self.assertRaisesRegex(ValueError, error),
            ):
                dsp_cinit.read_stock_runtime(self.dat)

    def test_audit_requires_every_extent_in_both_dedicated_shards(self):
        for shard in dsp_cinit.CINIT_SHARDS:
            path = self.shards / shard
            original = path.read_text()
            path.write_text(
                original
                + f"{self.dest + 40:#x}\t2\tram\textra\tstock-binary\tdocs/dsp.md\tSynthetic.\n"
            )
            with (
                self.subTest(shard=shard),
                self.assertRaisesRegex(ValueError, "missing .cinit record for extra"),
            ):
                dsp_cinit.read_stock_runtime(self.dat)
            path.write_text(original)
