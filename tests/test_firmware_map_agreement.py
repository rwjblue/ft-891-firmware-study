"""Check that the map keeps up with the in-tree readers and linker scripts."""

import re
import unittest
from types import SimpleNamespace

from ft891study import cat, cw, dsp_models, firmware_map, panel_ui, stock


def linker_addresses(source):
    # Check the fixed placements used here, not a full GNU ld grammar.
    source = re.sub(r"/\*.*?\*/", "", source, flags=re.S)
    fixture_sections = {".fixture", ".input"}
    literal = r"0[xX][0-9a-fA-F]+|[0-9]+"
    sections = {}

    def number(token):
        return int(token, 16 if token.lower().startswith("0x") else 10)

    def fixed_address(name, expression):
        match = re.fullmatch(
            rf"(?:({literal})|ADDR\(\s*(\.[\w.]+)\s*\))(?:\s*([+-])\s*({literal}))?",
            expression.strip(),
        )
        if match is None:
            raise ValueError(
                f"unsupported linker address for {name}: {expression.strip()}"
            )
        base, section, op, offset = match.groups()
        if section is not None and section not in sections:
            raise ValueError(f"{name} refers to {section}, which has no fixed address")
        address = number(base) if section is None else sections[section]
        if offset is not None:
            address += number(offset) * (-1 if op == "-" else 1)
        return address, section

    for section, expression in re.findall(
        r"^[ \t]*(\.[\w.]+)[ \t]*([^:{\n]*):", source, re.M
    ):
        if expression.strip():
            address, _ = fixed_address(section, expression)
            sections[section] = address
            if section not in fixture_sections:
                yield section, address
    for symbol, expression in re.findall(
        r"\b([A-Za-z_][\w.]*)\s*=(?!=)\s*([^;]+);", source
    ):
        if (symbol, expression.strip()) == ("_panel_splash_watchdog", "_observe_watch"):
            continue  # The model's callback has no firmware address.
        address, section = fixed_address(symbol, expression)
        if section not in fixture_sections:
            yield symbol, address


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
    def test_linker_checks_offset_symbols_and_skips_fixture_aliases(self):
        source = """
SECTIONS {
    .fixture 0x70000 : { *(.fixture) }
    .seed 0xff24f5 : { *(.seed) }
    _extra = 0xff2000 + 1;
    _framebuffer = ADDR(.seed) + 1;
    _model_entry = ADDR(.fixture);
    _panel_splash_watchdog = _observe_watch;
    /* _example = 0; */
}
"""
        self.assertEqual(
            dict(linker_addresses(source)),
            {
                ".seed": 0xFF24F5,
                "_extra": 0xFF2001,
                "_framebuffer": 0xFF24F6,
            },
        )

    def test_linker_rejects_an_unsupported_assignment(self):
        with self.assertRaisesRegex(ValueError, "_extra"):
            list(linker_addresses("_extra = ORIGIN(flash);"))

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

    def test_panel_linker_addresses_have_rows(self):
        root = firmware_map.ROOT
        paths = sorted(root.glob("c/*.x")) + sorted(root.glob("tests/h8/splash/*.x"))
        for path in paths:
            with self.subTest(file=path.relative_to(root)):
                addresses = list(linker_addresses(path.read_text(encoding="utf-8")))
                self.assertTrue(addresses)
                for symbol, address in addresses:
                    with self.subTest(symbol=symbol, address=hex(address)):
                        self.assertIn(address, self.addresses["PANEL"])

    def test_main_reader_addresses_have_rows(self):
        for module in (cat, cw, dsp_models, panel_ui):
            with self.subTest(module=module.__name__):
                addresses = list(reader_addresses(module))
                self.assertTrue(addresses)
                for symbol, address in addresses:
                    with self.subTest(symbol=symbol, address=hex(address)):
                        self.assertIn(address, self.addresses["MAIN"])

    def test_main_linker_addresses_have_rows(self):
        root = firmware_map.ROOT
        paths = sorted(root.glob("tests/h8/key_dispatch/*.x")) + sorted(
            root.glob("tests/h8/multi_knob/*.x")
        )
        for path in paths:
            with self.subTest(file=path.relative_to(root)):
                addresses = list(linker_addresses(path.read_text(encoding="utf-8")))
                self.assertTrue(addresses)
                for symbol, address in addresses:
                    with self.subTest(symbol=symbol, address=hex(address)):
                        self.assertIn(address, self.addresses["MAIN"])
