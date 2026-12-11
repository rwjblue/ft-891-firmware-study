"""Offline integrity checks for raw MAIN 01-10 FRAM captures."""

from hashlib import sha256
from pathlib import Path

SIZE = 0x8000
SIGNATURE = b"\xa5\x5a"


def read_dump(path: Path) -> bytes:
    if not path.is_file():
        raise ValueError("expected a regular FRAM dump file")
    with path.open("rb") as stream:
        data = stream.read(SIZE + 1)
    if len(data) != SIZE:
        raise ValueError(f"expected exactly {SIZE} bytes per FRAM dump")
    return data


def verify(first: Path, second: Path | None = None) -> str:
    data = read_dump(first)
    digest = sha256(data).hexdigest()
    comparison = "single dump; pre-flash pair NOT verified"
    if second is not None:
        if first.samefile(second):
            raise ValueError("supply two separate captures, not the same file")
        other = read_dump(second)
        if sha256(other).hexdigest() != digest or other != data:
            raise ValueError("FRAM dumps differ; repeat both captures")
        comparison = "pair matches byte for byte"

    for offset, name in ((2, "alignment"), (4, "user settings")):
        if data[offset : offset + 2] != SIGNATURE:
            raise ValueError(f"bad {name} signature at {offset:#06x}")
    alignment = data[0x000A:0x0138]
    if alignment in (bytes(len(alignment)), b"\xff" * len(alignment)):
        raise ValueError("blank factory alignment table (0x000a..0x0137)")

    arena = data[0x556A:]
    used = sum(byte not in (0, 0xFF) for byte in arena)
    return (
        f"{SIZE} bytes; SHA-256 {digest}; {comparison}\n"
        "Alignment and user settings signatures OK; 302-byte alignment table populated\n"
        f"Patch arena 0x556a..0x7fff: {used}/{len(arena)} bytes outside 0x00/0xff"
    )
