"""Read and validate the checked-in MAIN, PANEL, and DSP address maps."""

import hashlib
import io
import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from . import stock

ROOT = Path(__file__).resolve().parents[1]
BOARDS = ("MAIN", "PANEL", "DSP")
COLUMNS = ("address", "size", "kind", "name", "evidence", "source", "note")
EVIDENCE = ("manual", "stock-binary", "cpu", "bench", "upstream")
FLASH_KINDS = {"code", "data", "free", "label"}
CPU_KINDS = {"ram", "io"}


@dataclass(frozen=True)
class Row:
    address: int
    size: int | None
    kind: str
    name: str
    evidence: str
    source: str
    note: str

    def fields(self):
        return (
            f"{self.address:#x}",
            str(self.size) if self.size is not None else "",
            self.kind,
            self.name,
            self.evidence,
            self.source,
            self.note,
        )


@dataclass(frozen=True)
class FirmwareMap:
    board: str
    version: str
    decoded_bytes: int
    decoded_sha256: str
    map_sha256: str
    rows: tuple[Row, ...]
    image_base: int = 0


def check_source(source, root):
    if "://" not in source:
        path = (root / source).resolve()
        if (
            not source
            or Path(source).is_absolute()
            or not path.is_relative_to(root)
            or not path.exists()
        ):
            raise ValueError(
                f"source {source!r} must be a repository path or an https URL"
            )
        return

    try:
        url = urlsplit(source)
        # urlsplit() defers validation of the port until it is accessed.
        host, _port = url.hostname, url.port
    except ValueError as error:
        raise ValueError(f"invalid https source {source!r}: {error}") from error
    if url.scheme != "https" or not host or any(char.isspace() for char in source):
        raise ValueError(f"invalid https source {source!r}")
    host = unquote(host).lower().removesuffix(".")
    if host == "github.com" or host.endswith((".github.com", ".githubusercontent.com")):
        segments = unquote(url.path).replace("\\", "/").split("/")
        if any(segment in {".", ".."} for segment in segments):
            raise ValueError("GitHub source path must not use dot segments")
        repo = r"/[^/]+/[^/]+/"
        sha = r"[0-9a-fA-F]{40}"
        prefix = {
            "github.com": repo + r"(?:blob|tree|commit|raw)/",
            "raw.githubusercontent.com": repo,
            "api.github.com": "/repos" + repo + r"(?:commits|git/(?:commits|trees))/",
        }.get(host.removeprefix("www."))
        pinned = prefix and re.match(prefix + sha + r"(?:/|$)", url.path)
        if host == "api.github.com" and re.match(
            "/repos" + repo + r"contents(?:/|$)", url.path
        ):
            refs = parse_qs(url.query, keep_blank_values=True).get("ref", ())
            pinned = len(refs) == 1 and re.fullmatch(sha, refs[0])
        if not pinned:
            raise ValueError("GitHub source must pin a 40-character commit")


def parse_row(line, root):
    fields = line.removesuffix("\n").split("\t")
    if len(fields) != len(COLUMNS):
        raise ValueError(f"expected {len(COLUMNS)} tab-separated columns")
    address, size, kind, name, evidence, source, note = fields
    if not re.fullmatch(r"0x[0-9a-f]+", address):
        raise ValueError("address must be lower-case hex starting with 0x")
    if size and (not re.fullmatch(r"[0-9]+", size) or int(size) == 0):
        raise ValueError("size must be a positive decimal byte count or blank")
    if kind not in FLASH_KINDS | CPU_KINDS:
        raise ValueError(f"invalid kind {kind!r}")
    if not re.fullmatch(r"[a-z][a-z0-9_]*", name):
        raise ValueError(f"invalid name {name!r}")
    if evidence not in EVIDENCE:
        raise ValueError(f"invalid evidence {evidence!r}")
    check_source(source, root)
    return Row(
        int(address, 16),
        int(size) if size else None,
        kind,
        name,
        evidence,
        source,
        note,
    )


def read_tables(path):
    """Read the base table and any shards, keyed by paths relative to its parent."""
    tables = {Path(path.name): path.read_bytes()}
    for shard in sorted(path.with_suffix("").glob("*.tsv")):
        if shard.is_file():
            tables[shard.relative_to(path.parent)] = shard.read_bytes()
    return tables


def table_digest(tables):
    """Fingerprint table paths and raw bytes, independently of the checkout path."""
    digest = hashlib.sha256()
    entries = ((path.as_posix().encode("utf-8"), data) for path, data in tables.items())
    for name, data in sorted(entries):
        for field in (name, data):
            digest.update(len(field).to_bytes(8, "big"))
            digest.update(field)
    return digest.hexdigest()


def row_key(row):
    return row.address, -(row.size or 0)


def read_rows(path, data, root, image_size, *, image_base=0, image_writable=False):
    file = io.StringIO(data.decode("utf-8"), newline=None)
    if tuple(file.readline().removesuffix("\n").split("\t")) != COLUMNS:
        raise ValueError(f"{path}:1: expected header: {' '.join(COLUMNS)}")
    image_end = image_base + image_size
    previous = None
    for number, line in enumerate(file, start=2):
        try:
            row = parse_row(line, root)
            key = row_key(row)
            if previous is not None and key < previous:
                raise ValueError("sort by address, then largest size first")
            end = row.address + (row.size or 0)
            in_image = image_base <= row.address < image_end and end <= image_end
            overlaps_image = row.address < image_end and (
                row.address >= image_base or end > image_base
            )
            if row.kind in FLASH_KINDS:
                if not in_image:
                    raise ValueError(f"{row.kind} must lie inside the decoded image")
            elif row.kind == "ram" and image_writable:
                if overlaps_image and not in_image:
                    raise ValueError(
                        "ram must lie completely inside a free span or outside the decoded image"
                    )
            elif overlaps_image:
                raise ValueError(f"{row.kind} must lie outside the decoded image")
        except ValueError as error:
            raise ValueError(f"{path}:{number}: {error}") from error
        yield row, f"{path}:{number}"
        previous = key


def load(path, *, root=ROOT):
    """Bind the board's tables to its stock digest and validate them together."""
    component = next(
        (
            c
            for c in stock.profile()["component"]
            if path.name == f"{c['board']}-{c['version']}.tsv" and "decoded_sha256" in c
        ),
        None,
    )
    if component is None:
        raise ValueError(f"{path}: no decoded stock component for this filename")
    image_base = component.get("image_base", 0)
    image_writable = bool(component.get("image_writable", False))
    image_size = component["decoded_bytes"]
    image_end = image_base + image_size
    root = root.resolve()
    tables = read_tables(path)
    ordered = sorted(
        (
            entry
            for name, data in tables.items()
            for entry in read_rows(
                path.parent / name,
                data,
                root,
                image_size,
                image_base=image_base,
                image_writable=image_writable,
            )
        ),
        key=lambda entry: row_key(entry[0]),
    )
    names = {}
    spans = {}
    enclosing = []
    for row, location in ordered:
        key = row_key(row)
        if row.name in names:
            raise ValueError(
                f"{location}: duplicate name {row.name!r} (also at {names[row.name]})"
            )
        if key in spans:
            raise ValueError(
                f"{location}: duplicate address and size (also at {spans[key]})"
            )
        while enclosing and row.address >= enclosing[-1][0]:
            enclosing.pop()
        if (
            row.kind == "ram"
            and image_writable
            and image_base <= row.address < image_end
            and not any(outer_kind == "free" for _, _, _, outer_kind in enclosing)
        ):
            raise ValueError(
                f"{location}: ram inside a writable image must nest inside a free span"
            )
        if row.size is not None:
            # Only ranges participate. The innermost open range must
            # contain this one; a sibling that ended here is disjoint.
            end = row.address + row.size
            if enclosing and end > enclosing[-1][0]:
                _, outer, outer_location, _ = enclosing[-1]
                raise ValueError(
                    f"{location}: {row.name} overlaps {outer} without nesting ({outer_location})"
                )
            enclosing.append((end, row.name, location, row.kind))
        names[row.name] = location
        spans[key] = location

    return FirmwareMap(
        component["board"],
        component["version"],
        image_size,
        component["decoded_sha256"],
        table_digest(tables),
        tuple(row for row, _ in ordered),
        image_base=image_base,
    )


def load_all():
    return tuple(load(path) for path in sorted((ROOT / "data" / "map").glob("*.tsv")))


def stage_map(rows, path):
    """Write a flat tab-separated map for Ghidra scripts, demoting patch caves."""
    free = [
        (r.address, r.address + r.size) for r in rows if r.kind == "free" and r.size
    ]
    with path.open("w", encoding="utf-8", newline="\n") as file:
        for row in rows:
            # Keep free spans as "free" for byte accounting and preserve ram
            # globals inside writable free spans (such as DSP L2 BSS), while
            # demoting patch allocations (code/data) inside free space to labels.
            kind = row.kind
            if kind not in {"free", "ram"} and any(
                start <= row.address < end for start, end in free
            ):
                kind = "label"
            note = " ".join(row.note.split())
            file.write(
                f"{row.address:#x}\t{row.size or ''}\t{kind}\t{row.name}\t{note}\n"
            )


def coverage(table):
    """Count every row, and count only top-level, non-erased flash spans."""
    counts = dict.fromkeys(EVIDENCE, 0)
    mapped = erased = top_end = free_end = 0
    for row in table.rows:
        counts[row.evidence] += 1
        if row.size is None or row.kind not in {"code", "data", "free"}:
            continue
        end = row.address + row.size
        if row.kind == "free" and row.address >= free_end:
            erased += row.size
            free_end = end
            if row.address < top_end:
                # This erased span is inside a counted code or data range,
                # not another free span (which would have covered it above).
                mapped -= row.size
        if row.address >= top_end:
            if row.kind != "free":
                mapped += row.size
            top_end = end
    return counts, mapped, table.decoded_bytes - erased
