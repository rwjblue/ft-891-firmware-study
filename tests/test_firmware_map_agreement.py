"""Check that the map keeps up with the in-tree readers."""

import unittest
from types import SimpleNamespace

from ft891study import cat, cw, dsp_models, firmware_map, panel_ui, stock


def reader_addresses(module):
    # Inspect evaluated constants so changing an offset to decimal or an
    # expression cannot silently remove it from the test.
    geometry = {
        "WIDTHS",
        "SECTIONS",
        "MENU_COUNT",
        "MENU_STRIDE",
        "FUNCTION_STRIDE",
        "FUNCTION_COUNT",
        "COMMAND_COUNT",
        "COMMAND_STRIDE",
        "HANDLER_STRIDE",
    }

    def flatten(value):
        if isinstance(value, tuple):
            for item in value:
                yield from flatten(item)
        else:
            yield value

    for name, value in vars(module).items():
        if name.isupper() and name not in geometry:
            for address in flatten(value):
                if type(address) is not int:
                    raise ValueError(
                        f"unsupported reader address for {name}: {address!r}"
                    )
                yield name, address


class AgreementExtractorTests(unittest.TestCase):
    def test_reader_checks_addresses_independently_of_literal_base(self):
        reader = SimpleNamespace(CW_WORDS=131072, WIDTHS=17, CODE_RANGES=((64, 80),))
        self.assertEqual(
            list(reader_addresses(reader)),
            [
                ("CW_WORDS", 131072),
                ("CODE_RANGES", 64),
                ("CODE_RANGES", 80),
            ],
        )


class MapAgreementTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tables = firmware_map.load_all()
        cls.addresses = {
            table.board: {row.address for row in table.rows} for table in cls.tables
        }

    def test_checked_in_tables_pass_lint(self):
        self.assertEqual(
            [(table.board, table.version) for table in self.tables],
            [("DSP", "02-05"), ("MAIN", "01-10"), ("PANEL", "01-01")],
        )
        release = {
            component["board"]: component for component in stock.profile()["component"]
        }
        for table in self.tables:
            with self.subTest(board=table.board):
                self.assertEqual(
                    table.decoded_sha256, release[table.board]["decoded_sha256"]
                )
                self.assertTrue(table.rows)

    def test_main_reader_addresses_have_rows(self):
        for module in (cat, cw, dsp_models, panel_ui):
            with self.subTest(module=module.__name__):
                addresses = list(reader_addresses(module))
                self.assertTrue(addresses)
                for symbol, address in addresses:
                    with self.subTest(symbol=symbol, address=hex(address)):
                        self.assertIn(address, self.addresses["MAIN"])
