"""Synthetic tests for DSP 02-05 TI C674x boot-table parsing and L2 decoding."""

import hashlib
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import decompexport, dsp_image, firmware_map, stock


def build_boot_table(
    entry_point, sections, *, bad_length=None, bad_checksum=None, trailing=b""
):
    body = bytearray()
    body.extend(struct.pack("<I", entry_point))
    for addr, payload in sections:
        body.extend(struct.pack("<II", len(payload), addr))
        body.extend(payload)
    body.extend(struct.pack("<I", 0))
    body.extend(trailing)
    total_len = (8 + len(body)) if bad_length is None else bad_length
    checksum = (sum(body) & 0xFFFFFFFF) if bad_checksum is None else bad_checksum
    return struct.pack("<II", total_len, checksum) + bytes(body)


class DspImageTests(unittest.TestCase):
    def test_parse_and_decode_synthetic_boot_table(self):
        sec0 = b"\x01\x02\x03\x04" * 4
        sec1 = b"\xaa\xbb\xcc\xdd" * 8
        raw = build_boot_table(
            0x11802204,
            [(0x11802000, sec0), (0x11802200, sec1)],
        )
        table, l2 = dsp_image.decode_l2_image(raw)
        self.assertEqual(table.file_length, len(raw))
        self.assertEqual(table.entry_point, 0x11802204)
        self.assertEqual(len(table.sections), 2)
        self.assertEqual(table.loaded_bytes, len(sec0) + len(sec1))
        self.assertEqual(len(l2), dsp_image.L2_RAM_SIZE)
        self.assertEqual(l2[0x2000 : 0x2000 + len(sec0)], sec0)
        self.assertEqual(l2[0x2200 : 0x2200 + len(sec1)], sec1)
        self.assertEqual(l2[:0x2000], bytes(0x2000))
        summary = dsp_image.format_summary(table, l2)
        self.assertIn("entry=0x11802204", summary)
        self.assertIn("Loaded sections: 2", summary)

    def test_rejects_corrupt_header_and_section_invariants(self):
        good = [(0x11802200, b"\x00\x01\x02\x03" * 2)]
        cases = [
            ("truncated", b"\x00" * 10, "truncated"),
            (
                "wrong length",
                build_boot_table(0x11802200, good, bad_length=999),
                "header length",
            ),
            (
                "bad checksum",
                build_boot_table(0x11802200, good, bad_checksum=0xDEADBEEF),
                "checksum mismatch",
            ),
            (
                "trailing bytes",
                build_boot_table(0x11802200, good, trailing=b"\x01\x02\x03\x04"),
                "trailing bytes",
            ),
            (
                "outside L2",
                build_boot_table(0x11802200, [(0x117FF000, b"\x00" * 8)]),
                "outside C674x L2 RAM",
            ),
            (
                "unaligned",
                build_boot_table(0x11802202, [(0x11802202, b"\x00" * 4)]),
                "not 4-byte aligned",
            ),
            (
                "overlapping",
                build_boot_table(
                    0x11802200,
                    [(0x11802200, b"\x00" * 16), (0x11802208, b"\x00" * 8)],
                ),
                "overlaps",
            ),
            (
                "entry outside sections",
                build_boot_table(0x11805000, good),
                "entry point",
            ),
            (
                "empty sections",
                build_boot_table(0x11802200, []),
                "contains no sections",
            ),
        ]
        for label, payload, pattern in cases:
            with self.subTest(label=label):
                with self.assertRaisesRegex(ValueError, pattern):
                    dsp_image.parse_boot_table(payload)

    def test_read_stock_dat_and_decode_destination_guard(self):
        raw = build_boot_table(0x11802200, [(0x11802200, b"\x11\x22\x33\x44")])
        fake_profile = {
            "component": [
                {
                    "board": "DSP",
                    "version": "demo",
                    "bytes": len(raw),
                    "sha256": hashlib.sha256(raw).hexdigest(),
                }
            ]
        }
        with tempfile.TemporaryDirectory() as tmp:
            dat = Path(tmp) / "demo.dat"
            dat.write_bytes(raw)
            with patch.object(stock, "profile", return_value=fake_profile):
                self.assertEqual(dsp_image.read_stock_dat(dat), raw)
                dat.write_bytes(raw[:-1] + b"\xff")
                with self.assertRaisesRegex(ValueError, "stock DSP"):
                    dsp_image.read_stock_dat(dat)
            out = Path(tmp) / "decoded.bin"
            _, l2, written = dsp_image.write_decoded_l2(raw, out)
            self.assertEqual(written, out.resolve())
            self.assertEqual(out.read_bytes(), l2)
            self.assertEqual(written.stat().st_mode & 0o777, 0o600)
            # Refuses overwriting an existing destination.
            with self.assertRaises(ValueError):
                dsp_image.write_decoded_l2(raw, out)
            # Refuses writing inside the study checkout.
            with self.assertRaises(ValueError):
                dsp_image.write_decoded_l2(raw, firmware_map.ROOT / "bad-dsp.bin")

    def test_cli_rejects_wrong_dat_cleanly(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad = Path(tmp) / "bad.dat"
            bad.write_bytes(b"not a stock dsp dat")
            proc = subprocess.run(
                [sys.executable, "-m", "ft891study", "dsp", bad],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertEqual(proc.returncode, 1)
            self.assertIn("study:", proc.stderr)
            self.assertNotIn("Traceback", proc.stderr)

    def test_32bit_function_index_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            stage = Path(tmp)
            fn_file = stage / "0x1180" / "0x11802200.c"
            fn_file.parent.mkdir(parents=True)
            fn_file.write_text("void dsp_entry(void) {}\n", encoding="utf-8")
            (stage / "functions.tsv").write_text(
                "address\tsize\tname\tname_source\tcallers\tstatus\tfile\n"
                "0x11802200\t16\tdsp_entry\tmap\t0\tok\t0x1180/0x11802200.c\n",
                encoding="utf-8",
            )
            counts, functions, warnings = decompexport.read_functions(stage)
            self.assertEqual(counts["functions"], 1)
            self.assertEqual(counts["map_named"], 1)
            self.assertEqual(functions[0]["address"], "0x11802200")
            self.assertEqual(warnings, {})

    def test_nonzero_image_base_map_validation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "doc.md").write_text("# doc\n", encoding="utf-8")
            tsv = root / "DSP-demo.tsv"
            header = "address\tsize\tkind\tname\tevidence\tsource\tnote\n"
            fake_profile = {
                "component": [
                    {
                        "board": "DSP",
                        "version": "demo",
                        "image_base": 0x11800000,
                        "image_writable": True,
                        "decoded_bytes": 256,
                        "decoded_sha256": "0" * 64,
                    }
                ]
            }
            # Valid writable L2 map: I/O below base (including adjacent end == base),
            # ram nested inside free L2 span, code inside loaded span, external ram.
            tsv.write_text(
                header
                + "0x01c00000\t4\tio\tc674x_reg\tmanual\tdoc.md\tPeripheral register.\n"
                + "0x117ffffc\t4\tio\tadjacent_io\tmanual\tdoc.md\tEnds right at image_base.\n"
                + "0x11800000\t64\tfree\tl2_low\tstock-binary\tdoc.md\tUnloaded low L2.\n"
                + "0x11800010\t4\tram\tl2_bss_var\tstock-binary\tdoc.md\tBSS inside free L2.\n"
                + "0x11800040\t\tcode\tdsp_fn\tstock-binary\tdoc.md\tEntry.\n"
                + "0x80000000\t4\tram\tshared_var\tstock-binary\tdoc.md\tShared RAM.\n",
                encoding="utf-8",
            )
            with patch.object(stock, "profile", return_value=fake_profile):
                table = firmware_map.load(tsv, root=root)
            self.assertEqual(table.image_base, 0x11800000)
            _, mapped, available = firmware_map.coverage(table)
            self.assertEqual((mapped, available), (0, 192))

            # stage_map must preserve kind=ram inside writable free spans.
            staged = root / "staged.tsv"
            firmware_map.stage_map(table.rows, staged)
            self.assertIn("0x11800010\t4\tram\tl2_bss_var\t", staged.read_text())

            # Negative controls on writable image:
            bad_writable = [
                (
                    "code below image_base",
                    "0x117ffffc\t4\tcode\tbad_lo\tstock-binary\tdoc.md\t\n",
                    "inside",
                ),
                (
                    "data past image_end",
                    "0x118000fc\t8\tdata\tbad_hi\tstock-binary\tdoc.md\t\n",
                    "inside",
                ),
                (
                    "io inside image",
                    "0x11800010\t4\tio\tbad_io\tmanual\tdoc.md\t\n",
                    "outside",
                ),
                (
                    "io straddling image_base",
                    "0x117ffffc\t8\tio\tbad_straddle\tmanual\tdoc.md\t\n",
                    "outside",
                ),
                (
                    "io enclosing image",
                    "0x117ffff0\t512\tio\tbad_enclose\tmanual\tdoc.md\t\n",
                    "outside",
                ),
                (
                    "ram straddling image_base",
                    "0x117ffffc\t8\tram\tbad_ram_straddle\tstock-binary\tdoc.md\t\n",
                    "free span or outside",
                ),
                (
                    "ram inside loaded section (not free)",
                    "0x11800040\t4\tram\tbad_loaded_ram\tstock-binary\tdoc.md\t\n",
                    "nest inside a free span",
                ),
            ]
            with patch.object(stock, "profile", return_value=fake_profile):
                for label, body, pattern in bad_writable:
                    with self.subTest(label=label):
                        tsv.write_text(header + body, encoding="utf-8")
                        with self.assertRaisesRegex(ValueError, pattern):
                            firmware_map.load(tsv, root=root)

            # Negative controls on non-writable image (image_writable=False):
            ro_profile = {
                "component": [{**fake_profile["component"][0], "image_writable": False}]
            }
            bad_ro = [
                (
                    "ram inside free span on read-only image",
                    "0x11800000\t64\tfree\tl2_low\tstock-binary\tdoc.md\t\n"
                    "0x11800010\t4\tram\tbad_ro_ram\tstock-binary\tdoc.md\t\n",
                    "outside",
                ),
                (
                    "ram straddling image_base on read-only image",
                    "0x117ffffc\t8\tram\tbad_ro_straddle\tstock-binary\tdoc.md\t\n",
                    "outside",
                ),
            ]
            with patch.object(stock, "profile", return_value=ro_profile):
                for label, body, pattern in bad_ro:
                    with self.subTest(label=label):
                        tsv.write_text(header + body, encoding="utf-8")
                        with self.assertRaisesRegex(ValueError, pattern):
                            firmware_map.load(tsv, root=root)
