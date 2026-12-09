"""Construct fictional table contents in memory; these are not firmware fixtures."""

import io
import struct
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from ft891study import __main__ as cli
from ft891study import cw
from ft891study import panel_ui as ui


def fictional_image():
    b = bytearray(160_000)
    # 18 groups totalling 159; intentionally unlike the stock group boundaries.
    counts = [9] * 17 + [6]
    b[ui.COUNTS : ui.COUNTS + 18] = bytes(counts)
    index = 0
    for s, count in enumerate(counts, 1):
        b[ui.BASES + s - 1] = index
        for i in range(1, count + 1):
            start = ui.MENU_ROWS + index * ui.MENU_STRIDE
            b[start : start + 35] = f"{s:02}-{i:02}{'GROUP':10}{'EXAMPLE':20}".encode()
            index += 1
    for i in range(ui.FUNCTION_COUNT):
        start = ui.FUNCTION_ROWS + i * ui.FUNCTION_STRIDE
        b[start : start + 6] = b"1\x87    " if i == 3 else b"2ZX   "
    b[cw.DISPLAY_BIAS] = 7
    b[cw.NORMAL_DEFAULT], b[cw.NARROW_DEFAULT] = 12, 5
    words = [90 + 7 * i for i in range(17)]
    for start in (cw.CW_WORDS, cw.DISPLAY_WORDS + 14):
        struct.pack_into(">17H", b, start, *words)
    return b


class StudyTests(unittest.TestCase):
    def setUp(self):
        self.image = fictional_image()

    def test_menu_stride_padding_and_sections(self):
        rows = ui.menus(self.image)
        self.assertEqual(len(rows), 159)
        self.assertEqual(
            (rows[9].number, rows[9].group, rows[9].label),
            ("02-01", "GROUP", "EXAMPLE"),
        )
        self.assertEqual(rows[-1].offset, ui.MENU_ROWS + 158 * 35)
        self.assertEqual(rows[-1].manual_page, 55)

    def test_malformed_number_or_section_is_not_accepted(self):
        for pos in (ui.COUNTS, ui.BASES + 1, ui.MENU_ROWS + 35):
            image = self.image.copy()
            image[pos] += 1
            with self.assertRaises(ValueError):
                ui.menus(image)

    def test_manual_verification_compares_membership_per_page(self):
        rows = ui.menus(self.image)
        pages = [""] * 58
        for r in reversed(rows):  # print order needn't match ROM order
            pages[r.manual_page + 1] += " " + r.number
        text = "\f".join(pages)
        ui.check_manual(rows, text)
        with self.assertRaisesRegex(ValueError, "OM p. 51"):
            ui.check_manual(rows, text.replace("01-01", "01-99"))
        with self.assertRaisesRegex(ValueError, "page breaks"):
            ui.check_manual(rows, "wrong input")

    def test_functions_decode_length_and_keep_glyphs_distinct(self):
        rows = ui.functions(self.image)
        self.assertEqual(len(rows), 44)
        self.assertEqual((rows[3].index, rows[3].label), (3, "glyph 0x87"))
        self.assertEqual(rows[4].label, "ZX")
        self.image[ui.FUNCTION_ROWS] = ord("9")
        with self.assertRaisesRegex(ValueError, "length"):
            ui.functions(self.image)

    def test_function_padding_and_truncation(self):
        self.image[ui.FUNCTION_ROWS + 5] = ord("x")
        with self.assertRaisesRegex(ValueError, "padding"):
            ui.functions(self.image)
        with self.assertRaises(ValueError):
            ui.functions(self.image[: ui.FUNCTION_ROWS])

    def test_reads_bias_codes_and_big_endian_widths_from_image(self):
        bias, hz, normal, narrow = cw.width_readings(self.image)
        self.assertEqual((bias, normal, narrow), (7, 12, 5))
        self.assertEqual(hz[12], 174)

    def test_inconsistent_width_evidence_fails(self):
        self.image[cw.DISPLAY_WORDS + 14] ^= 1
        with self.assertRaisesRegex(ValueError, "disagree"):
            cw.width_readings(self.image)
        self.image[cw.DISPLAY_WORDS + 14] ^= 1
        self.image[cw.NARROW_DEFAULT] = 255
        with self.assertRaisesRegex(ValueError, "codes"):
            cw.width_readings(self.image)

    def test_filtered_cli_and_no_match(self):
        with patch("ft891study.stock.read_main", return_value=self.image):
            out = io.StringIO()
            with redirect_stdout(out):
                self.assertEqual(
                    cli.run(
                        cli.parser().parse_args(["functions", "file", "--id", "3"])
                    ),
                    0,
                )
            self.assertIn("glyph 0x87", out.getvalue())
            self.assertEqual(len(out.getvalue().splitlines()), 1)
            with self.assertRaisesRegex(ValueError, "no menus"):
                cli.run(cli.parser().parse_args(["menus", "file", "--id", "99-99"]))
