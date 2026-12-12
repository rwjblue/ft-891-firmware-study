"""Reproduce YFSW023's PC-side checksum, not a radio verification.

Only inspect the fingerprinted December 2022 updater in memory. Never run it,
extract it, or infer a memory range from its arithmetic. See docs/main-sum.md.
"""

import argparse
import hashlib
import io
import struct
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

from ft891study import stock

UPDATER_SHA256 = "48cc935b530d6a4c586438fd85ee67e03b84857024e09600e8b47fcbe5079ef9"


def pc_sum_parameters(path: Path) -> tuple[int, int]:
    reference = stock.profile()["archive"]
    with path.open("rb") as stream:
        archive = stream.read(reference["bytes"] + 1)
    if hashlib.sha256(archive).hexdigest() != reference["sha256"]:
        raise ValueError("expected the original December 2022 factory ZIP")
    with ZipFile(io.BytesIO(archive)) as files:
        (member,) = (
            m
            for m in files.infolist()
            if PurePosixPath(m.filename).name == "YFSW023.exe"
        )
        updater = files.read(member)
    if hashlib.sha256(updater).hexdigest() != UPDATER_SHA256:
        raise ValueError("unrecognized updater; refusing version-specific offsets")
    # Little-endian immediates: loop count and post-loop addition. These are
    # file offsets in the updater, not addresses in the radio or MAIN image.
    count = struct.unpack_from("<I", updater, 0x8E6F0)[0]
    addend = struct.unpack_from("<I", updater, 0x8E705)[0]
    return count, addend


VECTORS = {"MAIN": 0x7C8, "PANEL": 0x10F6}


def mcu_sums(image: bytes, count: int, addend: int, board: str) -> tuple[int, int]:
    if len(image) != count or int.from_bytes(image[:4], "big") != VECTORS.get(board):
        raise ValueError(
            f"expected a decoded {board} candidate (size and reset vector)"
        )
    raw = sum(image)
    return raw, (raw + addend) & 0xFFFFFFFF


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("factory_zip", type=Path)
    parser.add_argument("image", type=Path, nargs="?")
    parser.add_argument("--board", choices=VECTORS, default="MAIN")
    args = parser.parse_args()
    try:
        count, addend = pc_sum_parameters(args.factory_zip)
        print(f"YFSW023: {count} bytes, then add 0x{addend:08X}")
        if args.image is not None:
            with args.image.open("rb") as stream:
                image = stream.read(count + 1)
            raw, pc = mcu_sums(image, count, addend, args.board)
            print(f"{args.board} SHA-256: {hashlib.sha256(image).hexdigest()}")
            print(f"Raw image: 0x{raw:08X}; PC display: 0x{pc:08X}")
        print("Offline arithmetic only. No radio or flash contents verified.")
    except (OSError, ValueError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
