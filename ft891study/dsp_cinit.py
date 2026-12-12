"""Reconstruct DSP 02-05 L2 immediately after .cinit, before module initialization."""

import hashlib
import struct
from dataclasses import dataclass, field
from pathlib import Path

from . import dsp_image, firmware_map
from .dsp_image import L2_RAM_BASE, L2_RAM_END

DSP_MAP = firmware_map.ROOT / "data/map/DSP-02-05.tsv"
CINIT_SHARDS = ("ram-cinit.tsv", "ram-cinit-near.tsv")
EXPECTED_RECORDS = 152  # Includes initialized near data named in other RAM shards.


@dataclass(frozen=True)
class CinitRecord:
    address: int
    data: bytes = field(repr=False)

    @property
    def end(self) -> int:
        return self.address + len(self.data)


@dataclass(frozen=True)
class DspRuntime:
    """Private L2 snapshot; unloaded bytes outside .cinit retain the decoder's zeros."""

    image: bytes = field(repr=False)
    rows: tuple[firmware_map.Row, ...] = field(repr=False)
    decoded_sha256: str
    shard_counts: dict[str, int]

    def table(self, name: str) -> bytes:
        """Return a complete initialized symbol, never BSS or alignment padding."""
        for row in self.rows:
            if row.name == name:
                start = row.address - L2_RAM_BASE
                return self.image[start : start + row.size]
        raise KeyError(name)


def parse_cinit(data: bytes) -> tuple[CinitRecord, ...]:
    """Parse section 5: little-endian byte count, destination, data, zero pad to 8."""
    records = []
    offset = 0
    while True:
        if offset + 4 > len(data):
            raise ValueError("DSP .cinit missing terminator")
        (size,) = struct.unpack_from("<I", data, offset)
        if size == 0:
            if offset + 4 != len(data):
                raise ValueError("DSP .cinit trailing bytes after terminator")
            if not records:
                raise ValueError("DSP .cinit contains no records")
            break
        if offset + 8 > len(data):
            raise ValueError(f"truncated .cinit header at offset {offset:#x}")
        (address,) = struct.unpack_from("<I", data, offset + 4)
        start = offset + 8
        end = start + size
        if end > len(data):
            raise ValueError(f"truncated .cinit payload at offset {offset:#x}")
        if address < L2_RAM_BASE or address + size > L2_RAM_END:
            raise ValueError(f".cinit destination {address:#x} outside C674x L2 RAM")
        offset = (end + 7) & ~7
        if offset > len(data) or any(data[end:offset]):
            raise ValueError(f"invalid .cinit padding at offset {end:#x}")
        records.append(CinitRecord(address, data[start:end]))

    previous_end = L2_RAM_BASE
    for record in sorted(records, key=lambda r: r.address):
        if record.address < previous_end:
            raise ValueError(f"overlapping .cinit destinations at {record.address:#x}")
        previous_end = record.end
    return tuple(records)


def _match_rows(records, layout):
    """Require exact RAM extents in both directions for the dedicated shards."""
    ram = {(r.address, r.size): r for r in layout.rows if r.kind == "ram"}
    matched = []
    for record in records:
        key = (record.address, len(record.data))
        if key not in ram:
            for row in ram.values():
                if row.address < record.end and record.address < row.address + (
                    row.size or 1
                ):
                    raise ValueError(
                        f"partial .cinit match at {record.address:#x} ({len(record.data)} B) "
                        f"with {row.name} at {row.address:#x} ({row.size} B)"
                    )
            raise ValueError(f"unmapped .cinit destination at {record.address:#x}")
        matched.append(ram[key])

    # The merged firmware map has no shard provenance. Only the dedicated
    # shards require every row to be initialized; other shards also name BSS.
    initialized = set(matched)
    counts = {}
    for shard in CINIT_SHARDS:
        path = DSP_MAP.with_suffix("") / shard
        rows = firmware_map.read_rows(
            path,
            path.read_bytes(),
            firmware_map.ROOT,
            layout.decoded_bytes,
            image_base=layout.image_base,
            image_writable=True,
        )
        counts[shard] = 0
        for row, location in rows:
            if row not in initialized:
                raise ValueError(f"{location}: missing .cinit record for {row.name}")
            counts[shard] += 1
    return tuple(matched), counts


def read_stock_runtime(path: Path) -> DspRuntime:
    """Verify the stock .dat and decoded L2, then audit and apply .cinit in memory."""
    boot, image = dsp_image.decode_l2_image(dsp_image.read_stock_dat(path))
    layout = firmware_map.load(DSP_MAP)
    if (
        layout.image_base != L2_RAM_BASE
        or len(image) != layout.decoded_bytes
        or hashlib.sha256(image).hexdigest() != layout.decoded_sha256
    ):
        raise ValueError("expected decoded stock DSP 02-05 L2 size, base and SHA-256")
    source = next((r for r in layout.rows if r.name == "dsp_boot_sec5"), None)
    if (
        source is None
        or len(boot.sections) <= 5
        or source.address != boot.sections[5].address
        or source.size != boot.sections[5].size
        or source.address % 8
    ):
        raise ValueError("DSP .cinit section does not match aligned dsp_boot_sec5")
    records = parse_cinit(boot.sections[5].data)
    if len(records) != EXPECTED_RECORDS:
        raise ValueError(
            f"expected {EXPECTED_RECORDS} DSP .cinit records, got {len(records)}"
        )
    runtime = bytearray(image)
    for record in records:
        for section in boot.sections:
            if record.address < section.end and section.address < record.end:
                raise ValueError(
                    f".cinit destination overlaps boot section {section.index}"
                )
        runtime[record.address - L2_RAM_BASE : record.end - L2_RAM_BASE] = record.data
    rows, counts = _match_rows(records, layout)
    return DspRuntime(bytes(runtime), rows, layout.decoded_sha256, counts)


def format_summary(runtime: DspRuntime) -> str:
    size = sum(row.size for row in runtime.rows)
    other = len(runtime.rows) - sum(runtime.shard_counts.values())
    shards = ", ".join(f"{name}: {n}" for name, n in runtime.shard_counts.items())
    return (
        f"DSP 02-05 .cinit: {len(runtime.rows)} exact RAM extents ({size:,} B)\n"
        f"Verified {shards}, other RAM rows: {other}\n"
        f"Decoded L2 RAM SHA-256: {runtime.decoded_sha256}\n"
        f"Post-.cinit L2 RAM SHA-256: {hashlib.sha256(runtime.image).hexdigest()}"
    )
