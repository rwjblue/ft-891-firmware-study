"""Offline integrity checks for raw MAIN 01-10 FRAM captures."""

from hashlib import sha256
from pathlib import Path

SIZE = 0x8000
SIGNATURE = b"\xa5\x5a"
PROTECTED_END = 0x0150
JUMPER_SPAN = (0x0006, 0x0008)
ALIGNMENT_SPAN = (0x000A, 0x0138)
CAT_TOT_RTS_ADDR = 0x01FE
CAT_RATE_ADDR = 0x021B

REGIONS = (
    ("protected", 0x0000, 0x0150, False),
    ("runtime", 0x0150, 0x01E6, True),
    ("menus", 0x01E6, 0x02AE, True),
    ("cw_keyer", 0x02AE, 0x089E, True),
    ("vfo", 0x089E, 0x273B, True),
    ("memories", 0x273B, 0x556A, True),
    ("mods", 0x556A, SIZE, True),
)


def _validate_dump(data: bytes) -> str:
    for offset, name in ((2, "alignment"), (4, "user settings")):
        if data[offset : offset + 2] != SIGNATURE:
            raise ValueError(f"bad {name} signature at {offset:#06x}")
    alignment = data[0x000A:0x0138]
    if alignment in (bytes(len(alignment)), b"\xff" * len(alignment)):
        raise ValueError("blank factory alignment table (0x000a..0x0137)")
    return sha256(data).hexdigest()


def _count_diffs(a: bytes, b: bytes, start: int, end: int) -> tuple[int, int]:
    changed_bytes = sum(1 for i in range(start, end) if a[i] != b[i])
    pair_start = start & ~1
    pair_end = (end + 1) & ~1
    changed_pairs = 0
    for addr in range(pair_start, pair_end, 2):
        lo_diff = start <= addr < end and a[addr] != b[addr]
        hi_diff = start <= addr + 1 < end and a[addr + 1] != b[addr + 1]
        if lo_diff or hi_diff:
            changed_pairs += 1
    return changed_bytes, changed_pairs


def diff(live_path: Path, backup_path: Path) -> str:
    live = read_dump(live_path)
    backup = read_dump(backup_path)
    live_sha = _validate_dump(live)
    backup_sha = _validate_dump(backup)

    jumper_diff, _ = _count_diffs(live, backup, *JUMPER_SPAN)
    align_diff, _ = _count_diffs(live, backup, *ALIGNMENT_SPAN)
    if jumper_diff == 0 and align_diff == 0:
        fp_line = (
            "Unit fingerprint (0x0006..0x0007 jumpers, 0x000a..0x0137 alignment): MATCH"
        )
    else:
        fp_line = (
            "Unit fingerprint (0x0006..0x0007 jumpers, 0x000a..0x0137 alignment): "
            f"MISMATCH (jumpers {jumper_diff}/2 B, alignment {align_diff}/302 B; restore blocked)"
        )

    cat_notes = []
    if live[CAT_TOT_RTS_ADDR] != backup[CAT_TOT_RTS_ADDR]:
        cat_notes.append("05-07/05-08 CAT TOT/RTS (0x01fe)")
    if live[CAT_RATE_ADDR] != backup[CAT_RATE_ADDR]:
        cat_notes.append("05-06 CAT RATE (0x021b)")
    cat_line = (
        f"CAT serial settings differ: {', '.join(cat_notes)}"
        if cat_notes
        else "CAT serial settings (0x01fe, 0x021b): unchanged"
    )

    total_bytes, total_pairs = _count_diffs(live, backup, PROTECTED_END, SIZE)
    lines = [
        f"Live SHA-256:   {live_sha}",
        f"Backup SHA-256: {backup_sha}",
        fp_line,
        cat_line,
        f"Restorable user data (0x0150..0x7fff): {total_bytes} B ({total_pairs} SPW pairs) differ",
    ]
    for region_id, start, end, restorable in REGIONS:
        c_bytes, c_pairs = _count_diffs(live, backup, start, end)
        scope = "restorable" if restorable else "protected"
        lines.append(
            f"  {region_id:<10} 0x{start:04x}..0x{end - 1:04x}  "
            f"{c_bytes:5d}/{end - start:5d} B  ({c_pairs} pairs, {scope})"
        )
    return "\n".join(lines)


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
