"""Parse and decode the stock FT-891 DSP 02-05 TI C674x boot table."""

import hashlib
import os
import struct
from dataclasses import dataclass
from pathlib import Path

from . import splashdelivery, stock

L2_RAM_BASE = 0x11800000
L2_RAM_SIZE = 0x40000  # 256 KiB internal L2 SRAM on TMS320C674x
L2_RAM_END = L2_RAM_BASE + L2_RAM_SIZE
HEADER_SIZE = 12  # [file_len:u32, byte_checksum:u32, entry_point:u32]


@dataclass(frozen=True)
class BootSection:
    index: int
    file_offset: int
    address: int
    size: int
    data: bytes

    @property
    def end(self):
        return self.address + self.size


@dataclass(frozen=True)
class DspBootTable:
    file_length: int
    checksum: int
    entry_point: int
    sections: tuple[BootSection, ...]

    @property
    def loaded_bytes(self):
        return sum(section.size for section in self.sections)


def parse_boot_table(data):
    """Parse and validate a TI C674x boot-table image targeting L2 RAM."""
    if len(data) < HEADER_SIZE + 4:
        raise ValueError("DSP boot table is truncated")
    file_length, checksum, entry_point = struct.unpack_from("<III", data, 0)
    if file_length != len(data):
        raise ValueError(
            f"DSP header length {file_length} does not match file size {len(data)}"
        )
    actual_checksum = sum(data[8:]) & 0xFFFFFFFF
    if actual_checksum != checksum:
        raise ValueError(
            f"DSP checksum mismatch: header 0x{checksum:08x}, computed 0x{actual_checksum:08x}"
        )

    offset = HEADER_SIZE
    sections = []
    occupied = []
    terminated = False
    while offset + 4 <= len(data):
        (size,) = struct.unpack_from("<I", data, offset)
        if size == 0:
            if offset + 4 != len(data):
                raise ValueError(
                    f"unexpected {len(data) - offset - 4} trailing bytes after terminator"
                )
            terminated = True
            break
        if offset + 8 > len(data):
            raise ValueError(f"truncated section header at offset 0x{offset:x}")
        (address,) = struct.unpack_from("<I", data, offset + 4)
        payload_start = offset + 8
        payload_end = payload_start + size
        if payload_end > len(data):
            raise ValueError(
                f"section {len(sections)} payload extends past end of file"
            )
        if address < L2_RAM_BASE or address + size > L2_RAM_END:
            raise ValueError(
                f"section {len(sections)} at 0x{address:08x}..0x{address + size:08x} "
                f"lies outside C674x L2 RAM"
            )
        if address % 4 != 0 or size % 4 != 0:
            raise ValueError(
                f"section {len(sections)} at 0x{address:08x} (size {size}) is not 4-byte aligned"
            )
        for prev_start, prev_end in occupied:
            if address < prev_end and prev_start < address + size:
                raise ValueError(
                    f"section {len(sections)} overlaps 0x{prev_start:08x}..0x{prev_end:08x}"
                )
        occupied.append((address, address + size))
        sections.append(
            BootSection(
                index=len(sections),
                file_offset=payload_start,
                address=address,
                size=size,
                data=bytes(data[payload_start:payload_end]),
            )
        )
        offset = payload_end

    if not terminated:
        raise ValueError("DSP boot table missing 0x00000000 terminator")
    if not sections:
        raise ValueError("DSP boot table contains no sections")
    if not any(s.address <= entry_point < s.end for s in sections):
        raise ValueError(
            f"entry point 0x{entry_point:08x} does not fall inside any loaded section"
        )
    return DspBootTable(file_length, checksum, entry_point, tuple(sections))


def decode_l2_image(data):
    """Expand a validated DSP boot table into a flat 256 KiB C674x L2 RAM image."""
    table = parse_boot_table(data)
    image = bytearray(L2_RAM_SIZE)
    for section in table.sections:
        rel = section.address - L2_RAM_BASE
        image[rel : rel + section.size] = section.data
    return table, bytes(image)


def read_stock_dat(path):
    """Read AH065_V0205.dat only if its size and SHA-256 match the stock profile."""
    entry = next(c for c in stock.profile()["component"] if c["board"] == "DSP")
    with Path(path).open("rb") as stream:
        data = stream.read(entry["bytes"] + 1)
    if (
        len(data) != entry["bytes"]
        or hashlib.sha256(data).hexdigest() != entry["sha256"]
    ):
        raise ValueError(
            "expected stock DSP .dat (size and SHA-256 must match data/stock-2022-12.toml)"
        )
    return data


def write_decoded_l2(data, output_path):
    """Decode and write the flat 256 KiB L2 RAM image privately (0600) outside any checkout."""
    target = splashdelivery.destination(Path(output_path))
    table, image = decode_l2_image(data)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as stream:
        stream.write(image)
    return table, image, target


def format_summary(table, l2_image):
    digest = hashlib.sha256(l2_image).hexdigest()
    lines = [
        f"DSP boot table: {table.file_length:,} B, checksum=0x{table.checksum:08x}, "
        f"entry=0x{table.entry_point:08x}",
        f"Loaded sections: {len(table.sections)} ({table.loaded_bytes:,}/{L2_RAM_SIZE:,} B of L2 RAM)",
        f"Decoded L2 RAM SHA-256: {digest}",
        "Idx  File Off   L2 Address  End         Size",
    ]
    for sec in table.sections:
        lines.append(
            f"{sec.index:3d}  0x{sec.file_offset:06x}   0x{sec.address:08x}  "
            f"0x{sec.end - 1:08x}  {sec.size:6d} (0x{sec.size:05x})"
        )
    return "\n".join(lines)
