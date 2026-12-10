"""Check manual extraction and generated map data without the PDF or firmware."""

import unittest

from tools import h8sx1653_registers as registers


class RegisterTests(unittest.TestCase):
    def test_extract_uses_register_bits_and_folds_wrapped_names(self):
        page = """
        Example input enable    EIE0      8       H'FEA40    EXAMPLE_0    16       2Pφ/3Pφ
        register
        Example status          ES        16      H'FFF20    EXAMPLE                 2Pφ/—
        Note: Other text can refer to H'FFF21 without defining a register.
        """
        self.assertEqual(
            registers.parse_manual_page(page),
            [
                registers.Register(
                    0xFFEA40, 8, "EIE0", "EXAMPLE_0", "Example input enable register"
                ),
                registers.Register(0xFFFF20, 16, "ES", "EXAMPLE", "Example status"),
            ],
        )
        with self.assertRaisesRegex(ValueError, "unrecognized register row"):
            registers.parse_manual_page("Unreadable row H'FEA40")

    def test_duplicate_abbreviations_are_qualified(self):
        table = registers.map_tsv(
            [
                registers.Register(0xFFEA01, 8, "EX", "TEST_0", "Example one"),
                registers.Register(0xFFEA02, 8, "EX", "TEST_0", "Example one alias"),
                registers.Register(0xFFEA03, 8, "EX", "OTHER_0", "Example two"),
            ]
        )
        rows = [line.split("\t") for line in table.splitlines()[1:]]
        self.assertEqual(
            [row[3] for row in rows],
            ["io_test_ex_ffea01", "io_test_ex_ffea02", "io_other_ex"],
        )
        self.assertTrue(
            all(row[1] == "1" and row[2] == "io" and row[4] == "manual" for row in rows)
        )
        self.assertEqual(rows[0][-1], "Example one (TEST_0).")

    def test_checked_in_board_tables_match_the_shared_source(self):
        facts = registers.read_registers()
        self.assertEqual(len(facts), 370)
        expected = registers.board_tsv().encode("utf-8")
        for path in registers.board_paths():
            with self.subTest(path=path):
                self.assertEqual(path.read_bytes(), expected)

    def test_watchdog_word_aliases_preserve_the_byte_registers(self):
        rows = [line.split("\t") for line in registers.board_tsv().splitlines()[1:]]
        watchdog = [
            (address, size, name)
            for address, size, _, name, _, _, _ in rows
            if 0xFFFFA4 <= int(address, 16) <= 0xFFFFA7
        ]
        self.assertEqual(
            watchdog,
            [
                ("0xffffa4", "2", "io_wdt_tcnt_tcsr_write"),
                ("0xffffa4", "1", "io_tcsr"),
                ("0xffffa5", "1", "io_tcnt"),
                ("0xffffa6", "2", "io_wdt_rstcsr_write"),
                ("0xffffa7", "1", "io_rstcsr"),
            ],
        )
