"""Provenance checks for read-only CPU fixtures. Never construct a firmware image."""

import hashlib
import re
import subprocess
from dataclasses import dataclass

# Half-open spans actually imported by tests/h8/splash/stock.s. The two
# nonzero tails belong to the test harness, not to the stock firmware.
STOCK_INPUTS = {
    ".startup": (0x11BE, 0x1212, 0),
    ".render": (0x1A00, 0x5A72, 0),
    ".render_tables": (0x5B88, 0x7C72, 0),
    ".main_loop": (0x7C72, 0x7C7E, 4),
    ".copy_helper": (0x7E22, 0x7E46, 0),
    ".other_caller": (0x8F92, 0x8F9E, 4),
    ".operating": (0x90DA, 0x9102, 0),
    ".art_tables": (0x96A0, 0xC630, 0),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True, repr=False)
class Section:
    address: int
    data: bytes
    flags: frozenset = frozenset()


def loadable(report, data, *, executable=True):
    """Use the pinned BFD tool's load addresses and offsets. Never log contents."""
    if "file format elf32-h8300" not in report or "File off" not in report:
        raise ValueError("unexpected H8 section table")
    found = {}
    for line in report.splitlines():
        row = line.split(maxsplit=7)
        if not row or not row[0].isdecimal():
            continue
        if len(row) < 7 or not row[6].startswith("2**"):
            raise ValueError("unrecognized H8 section row")
        flags = set(row[7].split(", ")) if len(row) == 8 else set()
        name = row[1]
        size, vma, lma, offset = (int(i, 16) for i in row[2:6])
        if not all(0 <= n <= 0xFFFFFFFF for n in (size, vma, lma, offset)):
            raise ValueError("invalid H8 section extent")
        if not size or "ALLOC" not in flags and "LOAD" not in flags:
            continue
        if (
            not {"CONTENTS", "ALLOC", "LOAD"} <= flags
            or vma + size > 0x100000000
            or lma != vma
            or offset + size > len(data)
        ):
            raise ValueError("invalid loadable section")
        if name in found:
            raise ValueError("duplicate loadable section")
        if executable and any(
            vma < s.address + len(s.data) and s.address < vma + size
            for s in found.values()
        ):
            raise ValueError("overlapping fixture sections")
        found[name] = Section(vma, data[offset : offset + size], frozenset(flags))
    if not found:
        raise ValueError("no loadable sections")
    return found


def sections(bindir, path, *, executable=True):
    report = subprocess.check_output(
        [bindir / "h8300-elf-objdump", "-w", "-h", path], text=True
    )
    return loadable(report, path.read_bytes(), executable=executable)


def compare_stock(loaded, authenticated_image, spans=STOCK_INPUTS):
    """Compare every admitted stock prefix; ignore *only* declared fixture tails."""
    for name, (start, end, tail) in spans.items():
        sec = loaded.get(name)
        if (
            not 0 <= start < end <= len(authenticated_image)
            or sec is None
            or sec.address != start
            or len(sec.data) != end - start + tail
            or sec.data[: end - start] != authenticated_image[start:end]
        ):
            raise ValueError(f"linked stock fixture mismatch in {name}")


def model_contributions(map_text, loaded, obj):
    """GNU ld resolves code relocations; measure the bytes in its final ELF.

    The map ties those final ranges to display.o. Original lettering has no
    relocations, so also require byte identity with the input object there.
    """
    lines = re.findall(
        r"^\s+(\.text|\.rodata)\s+(0x[0-9a-f]+)\s+(0x[0-9a-f]+)\s+display\.o[ \t]*$",
        map_text,
        re.M,
    )
    if len(lines) != 2 or {row[0] for row in lines} != {".text", ".rodata"}:
        raise ValueError("missing or ambiguous display.o map contribution")
    fixture = loaded.get(".fixture")
    if fixture is None or fixture.address != 0x70000:
        raise ValueError("not the synthetic C fixture")
    result = {}
    outputs = {".text": ".model_text", ".rodata": ".model_glyphs"}
    for name, raw_addr, raw_len in lines:
        address, size = int(raw_addr, 16), int(raw_len, 16)
        region = loaded.get(outputs[name])
        if (
            name not in obj
            or region is None
            or address != region.address
            or not size
            or size != len(obj[name].data)
            or size != len(region.data)
        ):
            raise ValueError("invalid display.o contribution")
        payload = region.data
        if name == ".rodata" and payload != obj[name].data:
            raise ValueError("linked original lettering differs from source object")
        result[name] = {"test_vma": address, "bytes": size, "sha256": digest(payload)}
    return result
