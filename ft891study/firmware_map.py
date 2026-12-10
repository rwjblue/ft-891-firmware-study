"""Read and validate the checked-in MAIN and PANEL address maps."""

import re
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from . import stock

ROOT = Path(__file__).resolve().parents[1]
BOARDS = ("MAIN", "PANEL")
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
    rows: tuple[Row, ...]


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


def load(path, *, root=ROOT):
    """Use the table's filename to bind its rows to the decoded stock digest."""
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
    image_size = component["decoded_bytes"]
    root = root.resolve()
    rows = []
    names = set()
    spans = set()
    enclosing = []
    previous = None
    with path.open(encoding="utf-8") as file:
        if tuple(file.readline().removesuffix("\n").split("\t")) != COLUMNS:
            raise ValueError(f"{path}:1: expected header: {' '.join(COLUMNS)}")
        for number, line in enumerate(file, start=2):
            try:
                row = parse_row(line, root)
                key = (row.address, -(row.size or 0))
                if row.name in names:
                    raise ValueError(f"duplicate name {row.name!r}")
                if key in spans:
                    raise ValueError("duplicate address and size")
                if previous is not None and key < previous:
                    raise ValueError("sort by address, then largest size first")
                end = row.address + (row.size or 0)
                if row.kind in FLASH_KINDS:
                    if row.address >= image_size or end > image_size:
                        raise ValueError(
                            f"{row.kind} must lie inside the decoded image"
                        )
                elif row.address < image_size:
                    raise ValueError(f"{row.kind} must lie outside the decoded image")
                if row.size is not None:
                    # Only ranges participate. The innermost open range must
                    # contain this one; a sibling that ended here is disjoint.
                    while enclosing and row.address >= enclosing[-1][0]:
                        enclosing.pop()
                    if enclosing and end > enclosing[-1][0]:
                        raise ValueError(
                            f"{row.name} overlaps {enclosing[-1][1]} without nesting"
                        )
                    enclosing.append((end, row.name))
            except ValueError as error:
                raise ValueError(f"{path}:{number}: {error}") from error
            rows.append(row)
            names.add(row.name)
            spans.add(key)
            previous = key

    return FirmwareMap(
        component["board"],
        component["version"],
        image_size,
        component["decoded_sha256"],
        tuple(rows),
    )


def load_all():
    return tuple(load(path) for path in sorted((ROOT / "data" / "map").glob("*.tsv")))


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
