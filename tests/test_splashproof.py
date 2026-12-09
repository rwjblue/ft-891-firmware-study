"""Provenance failures on fictional bytes; no radio, toolchain or update required."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import splashproof as proof
from ft891study import splashsim as sim

HEADER = (
    "fiction:     file format elf32-h8300\nIdx Name Size VMA LMA File off Algn Flags\n"
)


def row(name, address, size, offset, flags="CONTENTS, ALLOC, LOAD, CODE", lma=None):
    return (
        f"  1 {name} {size:08x} {address:08x} {address if lma is None else lma:08x} "
        f"{offset:08x} 2**1 {flags}\n"
    )


class ProofTests(unittest.TestCase):
    def test_uses_each_section_file_offset_not_its_runtime_address(self):
        report = HEADER + row(".a", 0x1234, 1, 3) + row(".b", 0x2000, 2, 0)
        got = proof.loadable(report, b"ABCDEFGH")
        flags = frozenset({"CONTENTS", "ALLOC", "LOAD", "CODE"})
        self.assertEqual(
            got,
            {
                ".a": proof.Section(0x1234, b"D", flags),
                ".b": proof.Section(0x2000, b"AB", flags),
            },
        )

    def test_overlapping_truncated_or_unsupported_image_fails(self):
        r = row(".a", 10, 2, 0)
        for bad in (
            row(".b", 11, 1, 1),
            row(".a", 12, 1, 2),
            row(".b", 12, 1, 3),
            row(".b", 12, 1, 1, lma=9),
            row(".b", 12, 1, 1, flags="ALLOC"),
            row(".b", 0xFFFFFFFF, 2, 0),
            "  2 unexpected layout\n",
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                proof.loadable(HEADER + r + bad, b"ABC")

    def test_map_must_pin_the_whole_object_contribution_in_its_named_output(self):
        loaded = {
            ".fixture": proof.Section(0x70000, b"setup"),
            ".model_text": proof.Section(0x70006, b"abR"),
            ".model_glyphs": proof.Section(0x70009, b"12"),
        }
        inputs = {".text": proof.Section(0, b"ab?"), ".rodata": proof.Section(0, b"12")}
        code = " .text 0x00070006 0x3 display.o\n"
        glyph = " .rodata 0x00070009 0x2 display.o\n"
        got = proof.model_contributions(code + glyph, loaded, inputs)
        self.assertEqual(
            got[".text"],
            {"test_vma": 0x70006, "bytes": 3, "sha256": proof.digest(b"abR")},
        )
        for bad in (
            code,
            code + code + glyph,
            code.replace("06", "00") + glyph,
            code + glyph.replace("0x2", "0x1"),
            code.replace("display.o", "driver.o") + glyph,
        ):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                proof.model_contributions(bad, loaded, inputs)
        loaded[".model_glyphs"] = proof.Section(0x70009, b"13")
        with self.assertRaisesRegex(ValueError, "lettering"):
            proof.model_contributions(code + glyph, loaded, inputs)

    def test_linked_stock_prefix_not_the_harness_tail_must_match(self):
        spans = {".tiny": (1, 3, 1)}
        proof.compare_stock({".tiny": proof.Section(1, b"bc!")}, b"abcde", spans)
        for data, addr in ((b"bd!", 1), (b"bc!", 2), (b"b", 1), (b"bc!!", 1)):
            with (
                self.subTest(data=data, addr=addr),
                self.assertRaisesRegex(ValueError, "fixture mismatch"),
            ):
                proof.compare_stock(
                    {".tiny": proof.Section(addr, data)}, b"abcde", spans
                )
        with self.assertRaises(ValueError):
            proof.compare_stock({}, b"abcde", spans)

    def test_wrong_reference_script_is_never_executed(self):
        with tempfile.TemporaryDirectory() as t:
            root = Path(t)
            script = root / "untrusted.py"
            script.write_text("raise SystemExit(0)\n")
            with (
                patch.object(
                    sim.subprocess, "run", side_effect=AssertionError("executed")
                ),
                self.assertRaisesRegex(ValueError, "pinned FT-891 Internals"),
            ):
                sim.corroborate_panel(root, script, b"synthetic")
            self.assertFalse((root / "reference-decoder.py").exists())
