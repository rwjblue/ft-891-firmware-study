"""Read the MAIN processor's operator-facing tables (not the PANEL image)."""

import re
from dataclasses import dataclass

SECTIONS = 18
MENU_COUNT = 159
COUNTS, BASES = 0x100DA, 0x100EC
MENU_ROWS, MENU_STRIDE = 0x138F0, 35
FUNCTION_ROWS, FUNCTION_STRIDE, FUNCTION_COUNT = 0x5B38, 6, 44


@dataclass(frozen=True)
class Menu:
    number: str
    group: str
    label: str
    offset: int
    manual_page: int


@dataclass(frozen=True)
class Function:
    index: int
    label: str
    offset: int


def field(data):
    if not data or any(b < 0x20 or b > 0x7E for b in data) or not data.strip():
        raise ValueError("invalid display text")
    return data.decode("ascii").rstrip(" ")


def menus(image):
    """Verify section counts, cumulative bases and the ID inside every row."""
    counts = image[COUNTS : COUNTS + SECTIONS]
    bases = image[BASES : BASES + SECTIONS]
    if len(bases) != SECTIONS or 0 in counts or sum(counts) != MENU_COUNT:
        raise ValueError("invalid menu section counts")
    rows = []
    for section, (count, base) in enumerate(zip(counts, bases, strict=True), start=1):
        if base != len(rows):
            raise ValueError(f"unexpected base for section {section}")
        for item in range(1, count + 1):
            offset = MENU_ROWS + MENU_STRIDE * len(rows)
            row = image[offset : offset + MENU_STRIDE]
            number = f"{section:02}-{item:02}"
            if len(row) != MENU_STRIDE or row[:5] != number.encode("ascii"):
                raise ValueError(f"expected menu record {number}")
            # Printed pages of the English Operating Manual, not PDF page indices.
            page = 51 + sum(
                number >= first for first in ("04-09", "08-01", "13-01", "16-18")
            )
            rows.append(Menu(number, field(row[5:15]), field(row[15:]), offset, page))
    return rows


def check_manual(rows, text):
    """Check membership, not row order. PDF page 53 is printed page 51."""
    pages = text.split("\f")
    for printed in range(51, 56):
        expected = {r.number for r in rows if r.manual_page == printed}
        page_index = printed + 1  # zero-based, including the cover
        if page_index >= len(pages):
            raise ValueError(
                "expected the English Operating Manual with PDF page breaks"
            )
        found = set(re.findall(r"(?<![\d-])\d{2}-\d{2}(?![\d-])", pages[page_index]))
        if expected != found:
            raise ValueError(
                f"OM p. {printed}: missing {sorted(expected - found)}, "
                f"unexpected {sorted(found - expected)}"
            )


def functions(image):
    rows = []
    for index in range(FUNCTION_COUNT):
        offset = FUNCTION_ROWS + index * FUNCTION_STRIDE
        row = image[offset : offset + FUNCTION_STRIDE]
        if len(row) != FUNCTION_STRIDE or row[:1] not in (b"1", b"2", b"3", b"4", b"5"):
            raise ValueError(f"invalid function length at ID {index}")
        length = int(row[:1])
        text = row[1 : 1 + length]
        if row[1 + length :] != b" " * (5 - length):
            raise ValueError(f"invalid function padding at ID {index}")
        # Two single-byte LCD glyphs are not ASCII or text encoding errors.
        label = f"glyph 0x{text[0]:02x}" if text in (b"\x86", b"\x87") else field(text)
        rows.append(Function(index, label, offset))
    return rows
