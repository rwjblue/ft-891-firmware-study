"""Extract H8SX/1653 register facts and generate both boards' I/O maps."""

import argparse
import csv
import re
import sys
from collections import Counter
from dataclasses import dataclass, replace
from pathlib import Path

from ft891study import firmware_map

ROOT = firmware_map.ROOT
SOURCE = ROOT / "data" / "h8sx1653" / "registers.tsv"
BOARD_KEYS = ("MAIN-01-10", "PANEL-01-01")
MANUAL = "https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual"
# §13.6.1, Figure 13.4: these word-write addresses alias the byte-wide
# registers in §23.1. They are access spans, not additional registers.
WDT_ACCESS = (
    firmware_map.Row(
        0xFFFFA4,
        2,
        "io",
        "io_wdt_tcnt_tcsr_write",
        "manual",
        f"{MANUAL}#page=589",
        "Watchdog timer: word-write address shared by TCNT and TCSR.",
    ),
    firmware_map.Row(
        0xFFFFA6,
        2,
        "io",
        "io_wdt_rstcsr_write",
        "manual",
        f"{MANUAL}#page=589",
        "Watchdog timer: word-write address for RSTCSR.",
    ),
)
REVISION = "REJ09B0219-0100"
REGISTER_COLUMNS = ("address", "bits", "abbreviation", "module", "register")
IO_RANGES = ((0xFFEA00, 0xFFFEFF), (0xFFFF20, 0xFFFFFF))
# Use Number of Bits, not Data Width (the peripheral bus width). WDT has
# no value in the latter column, so that field is optional.
MANUAL_ROW = re.compile(
    r"\s*(.+?)\s{2,}([A-Za-z][A-Za-z0-9_]*)\s+(8|16|32)\s+H'([0-9A-F]{5})"
    r"\s+(\S+(?: port)?)\s+(?:(?:8|16|32)\s+)?\S+/\S+\s*"
)


@dataclass(frozen=True)
class Register:
    address: int
    bits: int
    abbreviation: str
    module: str
    register: str

    @property
    def size(self):
        return self.bits // 8

    def fields(self):
        return (
            f"{self.address:#x}",
            self.bits,
            self.abbreviation,
            self.module,
            self.register,
        )


def parse_manual_page(page):
    registers = []
    for line in page.splitlines():
        if line.lstrip().startswith("Note:"):
            break  # The last page's footnote repeats PPG addresses.
        if match := MANUAL_ROW.fullmatch(line):
            name, abbr, bits, address, module = match.groups()
            # §23.1 prints only the low 20 bits of these 24-bit I/O addresses.
            registers.append(
                Register(
                    0xF00000 | int(address, 16),
                    int(bits),
                    abbr,
                    module,
                    " ".join(name.split()).removesuffix("*"),
                )
            )
        elif line.strip() == "register" and registers:
            prior = registers[-1]
            registers[-1] = replace(prior, register=f"{prior.register} register")
        elif re.search(r"H'[0-9A-F]{5}\b", line):
            raise ValueError(f"unrecognized register row: {line.strip()}")
    return registers


def extract(text):
    pages = text.split("\f")[927:938]  # PDF pages 928–938, printed pp. 878–888.
    if len(pages) != 11 or any(
        REVISION not in page or "Rev.1.00" not in page for page in pages
    ):
        raise ValueError(
            f"expected form-feed-separated PDF pages 928–938 of {REVISION} Rev. 1.00"
        )
    registers = sorted(
        (r for page in pages for r in parse_manual_page(page)), key=lambda r: r.address
    )
    if len(registers) != 370:
        raise ValueError(f"expected 370 register entries, found {len(registers)}")
    validate_registers(registers)
    return registers


def validate_registers(registers):
    end = 0
    for r in registers:
        if (
            r.bits not in (8, 16, 32)
            or r.address < end
            or not any(
                first <= r.address and r.address + r.size - 1 <= last
                for first, last in IO_RANGES
            )
            or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*", r.abbreviation)
            or not r.module
            or not r.register
        ):
            raise ValueError(f"invalid, overlapping or unsorted register: {r}")
        end = r.address + r.size


def read_registers(path=SOURCE):
    with path.open(encoding="utf-8", newline="") as file:
        rows = csv.reader(file, delimiter="\t", quoting=csv.QUOTE_NONE)
        if tuple(next(rows, ())) != REGISTER_COLUMNS:
            raise ValueError(f"{path}: invalid register header")
        registers = [
            Register(int(address, 16), int(bits), abbr, module, name)
            for address, bits, abbr, module, name in rows
        ]
    validate_registers(registers)
    return registers


def map_tsv(registers, *, access=()):
    abbr_counts = Counter(r.abbreviation.lower() for r in registers)
    names = []
    for r in registers:
        abbr = r.abbreviation.lower()
        if abbr_counts[abbr] > 1:
            # The abbreviation already includes the channel number.
            family = re.sub(r"_[0-9]+$", "", r.module.lower())
            module = re.sub(r"[^a-z0-9]+", "_", family)
            abbr = f"{module}_{abbr}"
        names.append(abbr)
    name_counts = Counter(names)
    rows = list(access)
    for r, name in zip(registers, names, strict=True):
        if name_counts[name] > 1:
            name = f"{name}_{r.address:x}"
        rows.append(
            firmware_map.Row(
                r.address,
                r.size,
                "io",
                f"io_{name}",
                "manual",
                f"{MANUAL}#page=928",
                f"{r.register} ({r.module}).",
            )
        )
    lines = ["\t".join(firmware_map.COLUMNS)]
    lines.extend(
        "\t".join(row.fields()) for row in sorted(rows, key=firmware_map.row_key)
    )
    return "\n".join(lines) + "\n"


def board_tsv():
    return map_tsv(read_registers(), access=WDT_ACCESS)


def board_paths(root=ROOT):
    return tuple(root / "data" / "map" / key / "registers.tsv" for key in BOARD_KEYS)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    extract_parser = sub.add_parser(
        "extract", help="print the source TSV from local manual text"
    )
    extract_parser.add_argument("text", type=Path)
    sub.add_parser("generate", help="regenerate both board tables from the source TSV")
    args = parser.parse_args()
    try:
        if args.action == "extract":
            rows = extract(args.text.read_text(encoding="utf-8"))
            writer = csv.writer(sys.stdout, delimiter="\t", lineterminator="\n")
            writer.writerow(REGISTER_COLUMNS)
            writer.writerows(r.fields() for r in rows)
        else:
            tsv = board_tsv()
            for path in board_paths():
                path.parent.mkdir(exist_ok=True)
                path.write_text(tsv, encoding="utf-8", newline="\n")
    except (OSError, ValueError) as error:
        parser.exit(1, f"register tables: {error}\n")


if __name__ == "__main__":
    main()
