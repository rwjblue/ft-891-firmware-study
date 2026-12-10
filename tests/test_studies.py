"""Construct fictional table contents in memory; these are not firmware fixtures."""

import io
import struct
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from ft891study import __main__ as cli
from ft891study import cat, cw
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
    # Fictional 121-entry CAT table with distinct synthetic opcodes and handlers.
    struct.pack_into(">H", b, cat.TABLE_MAX_INDEX, cat.COMMAND_COUNT - 1)
    for i in range(cat.COMMAND_COUNT):
        code = f"{chr(ord('A') + i // 26)}{chr(ord('A') + i % 26)}".encode("ascii")
        b[cat.COMMAND_TABLE + i * 2 : cat.COMMAND_TABLE + (i + 1) * 2] = code
        handler = 0x1A000 + i * 8
        struct.pack_into(">I", b, cat.HANDLER_TABLE + i * 4, handler)
        if i == 5:
            # 4-byte bra to ERROR_HANDLER (stub)
            disp = cat.ERROR_HANDLER - (handler + 4)
            struct.pack_into(">2sh", b, handler, b"\x58\x00", disp)
        elif i == 6:
            # 4-byte bra to a different address (not an error stub)
            struct.pack_into(">2sh", b, handler, b"\x58\x00", 16)
        else:
            b[handler : handler + 2] = b"\x54\x70"  # rts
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

    def test_cat_reads_commands_and_identifies_error_stubs(self):
        rows = cat.commands(self.image)
        self.assertEqual(len(rows), cat.COMMAND_COUNT)
        self.assertEqual(
            (rows[0].code, rows[0].handler, rows[0].stub), ("AA", 0x1A000, False)
        )
        self.assertEqual(
            (rows[5].code, rows[5].handler, rows[5].stub), ("AF", 0x1A028, True)
        )
        self.assertEqual(
            (rows[6].code, rows[6].handler, rows[6].stub), ("AG", 0x1A030, False)
        )

    def test_cat_rejects_malformed_tables(self):
        # Wrong count
        bad = self.image.copy()
        struct.pack_into(">H", bad, cat.TABLE_MAX_INDEX, cat.COMMAND_COUNT)
        with self.assertRaisesRegex(ValueError, "count"):
            cat.commands(bad)
        # Duplicate code
        bad = self.image.copy()
        bad[cat.COMMAND_TABLE + 2 : cat.COMMAND_TABLE + 4] = b"AA"
        with self.assertRaisesRegex(ValueError, "duplicate"):
            cat.commands(bad)
        # Invalid ASCII code
        bad = self.image.copy()
        bad[cat.COMMAND_TABLE : cat.COMMAND_TABLE + 2] = b"a1"
        with self.assertRaisesRegex(ValueError, "invalid CAT command code"):
            cat.commands(bad)
        # Non-ASCII byte
        bad = self.image.copy()
        bad[cat.COMMAND_TABLE] = 0xFF
        with self.assertRaisesRegex(ValueError, "non-ASCII"):
            cat.commands(bad)
        # Odd (unaligned) handler address
        bad = self.image.copy()
        struct.pack_into(">I", bad, cat.HANDLER_TABLE, 0x1A001)
        with self.assertRaisesRegex(ValueError, "invalid handler"):
            cat.commands(bad)
        # Out-of-bounds handler address
        bad = self.image.copy()
        struct.pack_into(">I", bad, cat.HANDLER_TABLE, len(bad) + 4)
        with self.assertRaisesRegex(ValueError, "invalid handler"):
            cat.commands(bad)
        # Truncated image
        with self.assertRaisesRegex(ValueError, "too small"):
            cat.commands(self.image[: cat.COMMAND_TABLE])

    def test_cat_cli_filter_and_no_match(self):
        with patch("ft891study.stock.read_main", return_value=self.image):
            out = io.StringIO()
            with redirect_stdout(out):
                self.assertEqual(
                    cli.run(cli.parser().parse_args(["cat", "file", "--code", "af"])),
                    0,
                )
            self.assertEqual(out.getvalue().strip(), "5  AF  MAIN 0x01a028  stub")
            with self.assertRaisesRegex(ValueError, "no cat command"):
                cli.run(cli.parser().parse_args(["cat", "file", "--code", "ZZ"]))
