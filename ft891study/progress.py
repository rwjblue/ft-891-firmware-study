"""Load, validate and report public-safe decompilation progress snapshots."""

import csv
import json
import tomllib
from dataclasses import dataclass
from pathlib import Path

from . import firmware_map, stock

ROOT = Path(__file__).resolve().parents[1]
TOP_CALLED_MIN_CALLERS = 10
REQUIRED_COUNTS = frozenset(
    {
        "calls",
        "data_refs",
        "failed",
        "functions",
        "map_named",
        "noreturn",
        "ok",
        "strings",
        "timeout",
        "top_called_min_callers",
        "top_called_named",
        "top_called_total",
        "undefined_ranges",
        "warnings",
    }
)
OPTIONAL_COUNTS = frozenset(
    {"truncated", "inline_call_sites", "inline_handler_entries", "inline_switch_sites"}
)
REQUIRED_BYTES = frozenset(
    {
        "defined_data",
        "free",
        "functions",
        "map_named_functions",
        "other_code",
        "total",
        "undefined",
        "used",
    }
)
REQUIRED_REFERENCES = frozenset(
    {
        "data_named",
        "data_total",
        "flash_named",
        "flash_total",
        "function_named",
        "function_total",
        "io_named",
        "io_total",
        "ram_named",
        "ram_total",
    }
)


@dataclass(frozen=True)
class ProgressSnapshot:
    board: str
    version: str
    image_sha256: str
    study_commit: str
    map_sha256: str
    ghidra_version: str
    processor_module: str
    processor_module_version: str
    counts: dict[str, int]
    bytes: dict[str, int]
    references: dict[str, int]
    warnings: dict[str, int]

    @property
    def key(self):
        return f"{self.board}-{self.version}"


def _check_nonneg_ints(section, name, required, optional=frozenset()):
    if not isinstance(section, dict):
        raise ValueError(f"[{name}] must be a table")
    keys = set(section)
    missing = required - keys
    extra = keys - (required | optional)
    if missing:
        raise ValueError(f"[{name}] missing keys: {sorted(missing)}")
    if extra:
        raise ValueError(f"[{name}] unexpected keys: {sorted(extra)}")
    for key, value in section.items():
        if type(value) is not int or value < 0:
            raise ValueError(f"[{name}].{key} must be a non-negative integer")
    return dict(section)


def load(path, *, profile=None):
    """Load and validate one checked-in aggregate progress snapshot."""
    with Path(path).open("rb") as file:
        raw = tomllib.load(file)
    if raw.get("format_version") != 1:
        raise ValueError(f"{path}: expected format_version = 1")
    for field in (
        "board",
        "version",
        "image_sha256",
        "study_commit",
        "map_sha256",
        "ghidra_version",
        "processor_module",
        "processor_module_version",
    ):
        value = raw.get(field)
        if not isinstance(value, str) or not value:
            raise ValueError(f"{path}: missing string field {field!r}")
    board, version = raw["board"], raw["version"]
    if Path(path).name != f"{board}-{version}.toml":
        raise ValueError(f"{path}: filename must match {board}-{version}.toml")
    if profile is None:
        profile = stock.profile()
    component = next(
        (
            c
            for c in profile["component"]
            if c["board"] == board and c["version"] == version and "decoded_sha256" in c
        ),
        None,
    )
    if component is None:
        raise ValueError(f"{path}: no decoded stock component for {board} {version}")
    if raw["image_sha256"] != component["decoded_sha256"]:
        raise ValueError(f"{path}: image_sha256 does not match stock release profile")

    counts = _check_nonneg_ints(
        raw.get("counts"), "counts", REQUIRED_COUNTS, OPTIONAL_COUNTS
    )
    if (
        counts["ok"] + counts.get("truncated", 0) + counts["failed"] + counts["timeout"]
        != counts["functions"]
    ):
        raise ValueError(
            f"{path}: ok + truncated + failed + timeout must equal functions"
        )
    if counts["map_named"] > counts["functions"]:
        raise ValueError(f"{path}: map_named exceeds functions")
    if counts["top_called_named"] > counts["top_called_total"]:
        raise ValueError(f"{path}: top_called_named exceeds top_called_total")

    byte_counts = _check_nonneg_ints(raw.get("bytes"), "bytes", REQUIRED_BYTES)
    if byte_counts["total"] != component["decoded_bytes"]:
        raise ValueError(f"{path}: bytes.total does not match decoded_bytes")
    if byte_counts["used"] + byte_counts["free"] != byte_counts["total"]:
        raise ValueError(f"{path}: bytes.used + bytes.free must equal bytes.total")
    if (
        byte_counts["functions"]
        + byte_counts["other_code"]
        + byte_counts["defined_data"]
        + byte_counts["undefined"]
        != byte_counts["used"]
    ):
        raise ValueError(f"{path}: used-flash breakdown does not sum to bytes.used")
    if byte_counts["map_named_functions"] > byte_counts["functions"]:
        raise ValueError(f"{path}: bytes.map_named_functions exceeds bytes.functions")

    references = _check_nonneg_ints(
        raw.get("references"), "references", REQUIRED_REFERENCES
    )
    for prefix in ("function", "data", "io", "ram", "flash"):
        if references[f"{prefix}_named"] > references[f"{prefix}_total"]:
            raise ValueError(f"{path}: {prefix}_named exceeds {prefix}_total")
    if references["function_total"] != counts["calls"]:
        raise ValueError(f"{path}: references.function_total must equal counts.calls")
    if references["data_total"] != counts["data_refs"]:
        raise ValueError(f"{path}: references.data_total must equal counts.data_refs")

    raw_warnings = raw.get("warnings")
    if not isinstance(raw_warnings, dict) or any(
        not isinstance(k, str) or type(v) is not int or v < 0
        for k, v in raw_warnings.items()
    ):
        raise ValueError(f"{path}: [warnings] must map names to non-negative integers")
    if sum(raw_warnings.values()) != counts["warnings"]:
        raise ValueError(f"{path}: sum of [warnings] must equal counts.warnings")

    return ProgressSnapshot(
        board=board,
        version=version,
        image_sha256=raw["image_sha256"],
        study_commit=raw["study_commit"],
        map_sha256=raw["map_sha256"],
        ghidra_version=raw["ghidra_version"],
        processor_module=raw["processor_module"],
        processor_module_version=raw["processor_module_version"],
        counts=counts,
        bytes=byte_counts,
        references=references,
        warnings=dict(sorted(raw_warnings.items())),
    )


def load_all(*, root=ROOT, profile=None):
    directory = Path(root) / "data" / "progress"
    if not directory.is_dir():
        return {}
    snapshots = {}
    for path in sorted(directory.glob("*.toml")):
        snap = load(path, profile=profile)
        snapshots[snap.board] = snap
    return snapshots


def format_toml(snapshot):
    """Render a deterministic, public-safe TOML snapshot with zero firmware text."""
    lines = [
        f"# Aggregate, public-safe static-analysis milestone snapshot for {snapshot.board} {snapshot.version}.",
        "# Generated from a private decomp-export board directory with:",
        '#   mise run study progress --update-from "$DECOMP/decomp"',
        "# Contains integer counts, tool versions and digests only — no code or strings.",
        "",
    ]
    for name, value in (
        ("format_version", 1),
        ("board", snapshot.board),
        ("version", snapshot.version),
        ("image_sha256", snapshot.image_sha256),
        ("study_commit", snapshot.study_commit),
        ("map_sha256", snapshot.map_sha256),
        ("ghidra_version", snapshot.ghidra_version),
        ("processor_module", snapshot.processor_module),
        ("processor_module_version", snapshot.processor_module_version),
    ):
        lines.append(f"{name} = {json.dumps(value)}")
    for section, mapping in (
        ("counts", snapshot.counts),
        ("bytes", snapshot.bytes),
        ("references", snapshot.references),
        ("warnings", snapshot.warnings),
    ):
        lines.append("")
        lines.append(f"[{section}]")
        for key, value in sorted(mapping.items()):
            lines.append(f"{key} = {value}")
    lines.append("")
    return "\n".join(lines)


def snapshot_from_export(board_dir, *, min_callers=TOP_CALLED_MIN_CALLERS):
    """Extract only aggregate integer counts and metadata from a private export dir."""
    board_dir = Path(board_dir)
    manifest_path = board_dir / "MANIFEST.toml"
    with manifest_path.open("rb") as file:
        manifest = tomllib.load(file)

    map_named_fn_bytes = 0
    top_named = 0
    top_total = 0
    with (board_dir / "functions.tsv").open(encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file, delimiter="\t")
        for row in reader:
            size = int(row["size"])
            callers = int(row["callers"])
            is_named = row["name_source"] == "map"
            if is_named:
                map_named_fn_bytes += size
            if callers >= min_callers:
                top_total += 1
                if is_named:
                    top_named += 1

    unique_all = {region: set() for region in ("io", "ram", "flash")}
    unique_named = {region: set() for region in ("io", "ram", "flash")}
    with (board_dir / "data-refs.tsv").open(encoding="utf-8", newline="") as file:
        reader = csv.DictReader(file, delimiter="\t")
        for row in reader:
            region = row["region"]
            if region not in unique_all:
                continue
            addr = row["address"]
            unique_all[region].add(addr)
            if row["name_source"] == "map":
                unique_named[region].add(addr)

    counts = {
        k: int(v)
        for k, v in manifest["counts"].items()
        if k in REQUIRED_COUNTS | OPTIONAL_COUNTS
    }
    counts["top_called_min_callers"] = min_callers
    counts["top_called_named"] = top_named
    counts["top_called_total"] = top_total

    byte_counts = {k: int(v) for k, v in manifest["bytes"].items()}
    byte_counts["map_named_functions"] = map_named_fn_bytes

    refs = manifest["references"]
    references = {
        "function_named": int(refs["function_named"]),
        "function_total": int(refs["function_total"]),
        "data_named": int(refs["data_named"]),
        "data_total": int(refs["data_total"]),
        "io_named": len(unique_named["io"]),
        "io_total": len(unique_all["io"]),
        "ram_named": len(unique_named["ram"]),
        "ram_total": len(unique_all["ram"]),
        "flash_named": len(unique_named["flash"]),
        "flash_total": len(unique_all["flash"]),
    }

    return ProgressSnapshot(
        board=manifest["board"],
        version=manifest["version"],
        image_sha256=manifest["image_sha256"],
        study_commit=manifest["study_commit"],
        map_sha256=manifest["map_sha256"],
        ghidra_version=manifest["ghidra_version"],
        processor_module=manifest["processor_module"],
        processor_module_version=manifest["processor_module_version"],
        counts=counts,
        bytes=byte_counts,
        references=references,
        warnings={k: int(v) for k, v in manifest.get("warnings", {}).items()},
    )


def update_from_export(export_root, *, boards=None, root=ROOT, profile=None):
    """Refresh checked-in data/progress/<BOARD>-<VERSION>.toml files from an export.

    Accepts a private decomp repo root ($OUT), its decomp/ directory ($OUT/decomp),
    or a single board export directory ($OUT/decomp/<BOARD>-<VERSION>).
    """
    export_root = Path(export_root)
    if profile is None:
        profile = stock.profile()
    if (export_root / "MANIFEST.toml").is_file():
        snap = snapshot_from_export(export_root)
        if boards and snap.board not in boards:
            raise ValueError(
                f"export directory {export_root} is for {snap.board}, not {sorted(boards)}"
            )
        out = Path(root) / "data" / "progress" / f"{snap.key}.toml"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(format_toml(snap), encoding="utf-8")
        load(out, profile=profile)
        return [out]
    if (export_root / "decomp").is_dir():
        export_root = export_root / "decomp"
    written = []
    for component in profile["component"]:
        if "decoded_sha256" not in component:
            continue
        board = component["board"]
        if boards and board not in boards:
            continue
        key = f"{board}-{component['version']}"
        board_dir = export_root / key
        if not (board_dir / "MANIFEST.toml").is_file():
            continue
        snap = snapshot_from_export(board_dir)
        out = Path(root) / "data" / "progress" / f"{key}.toml"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(format_toml(snap), encoding="utf-8")
        # Re-validate what we wrote against the stock release profile.
        load(out, profile=profile)
        written.append(out)
    if not written:
        raise ValueError(f"no matching board MANIFEST.toml found under {export_root}")
    return written


def _pct(part, whole):
    return f"{part / whole:.1%}" if whole else "0.0%"


def format_report(*, board=None, root=ROOT):
    """Format an offline progress summary across MAIN, PANEL and DSP."""
    profile = stock.profile()
    tables = {table.board: table for table in firmware_map.load_all()}
    snapshots = load_all(root=root, profile=profile)
    blocks = []
    for component in profile["component"]:
        name = component["board"]
        if board is not None and name != board:
            continue
        version = component["version"]
        lines = [f"{name} {version}"]
        table = tables.get(name)
        if table is None:
            lines.append(
                f"  stock file: {component['name']} ({component['bytes']:,} B) — not decoded yet"
            )
            lines.append(
                "  status: no address map, Ghidra board profile, or decomp snapshot yet"
            )
            blocks.append("\n".join(lines))
            continue

        counts, mapped, available = firmware_map.coverage(table)
        evidence_text = "  ".join(f"{k}={v}" for k, v in counts.items())
        lines.append(
            f"  public map: {mapped:,}/{available:,} used flash bytes mapped ({_pct(mapped, available)})"
        )
        lines.append(f"  evidence rows: {evidence_text}")

        snap = snapshots.get(name)
        if snap is None:
            lines.append("  static snapshot: none checked in")
            blocks.append("\n".join(lines))
            continue

        freshness = (
            "matches current map"
            if snap.map_sha256 == table.map_sha256
            else f"milestone {snap.study_commit[:8]}; map updated since"
        )
        sc = snap.counts
        sb = snap.bytes
        sr = snap.references
        lines.append(f"  static snapshot ({freshness}, Ghidra {snap.ghidra_version}):")
        lines.append(
            f"    decompile health: {sc['ok']:,}/{sc['functions']:,} ok "
            + (
                f"({sc['truncated']} truncated, "
                if "truncated" in sc
                else "(truncation not measured, "
            )
            + f"{sc['failed']} failed, {sc['timeout']} timeout, {sc['warnings']} warnings)"
        )
        if "inline_call_sites" in sc:
            lines.append(
                f"    inline switches:  {sc['inline_call_sites']} call sites, "
                f"{sc['inline_switch_sites']} switches recovered, "
                f"{sc['inline_handler_entries']:,} handler entries"
            )
        lines.append(
            f"    functions named:  {sc['map_named']:,}/{sc['functions']:,} "
            f"({_pct(sc['map_named'], sc['functions'])}); "
            f"{sb['map_named_functions']:,}/{sb['functions']:,} function bytes "
            f"({_pct(sb['map_named_functions'], sb['functions'])})"
        )
        lines.append(
            f"    high-fan-in (>={sc['top_called_min_callers']} callers): "
            f"{sc['top_called_named']}/{sc['top_called_total']} named "
            f"({_pct(sc['top_called_named'], sc['top_called_total'])})"
        )
        lines.append(
            f"    call edges named: {sr['function_named']:,}/{sr['function_total']:,} "
            f"({_pct(sr['function_named'], sr['function_total'])})"
        )
        lines.append(
            f"    unique refs:      I/O {sr['io_named']}/{sr['io_total']} ({_pct(sr['io_named'], sr['io_total'])}), "
            f"RAM {sr['ram_named']}/{sr['ram_total']} ({_pct(sr['ram_named'], sr['ram_total'])}), "
            f"flash {sr['flash_named']}/{sr['flash_total']} ({_pct(sr['flash_named'], sr['flash_total'])})"
        )
        lines.append(
            f"    undefined flash:  {sb['undefined']:,}/{sb['used']:,} used bytes "
            f"({_pct(sb['undefined'], sb['used'])}; {sc['undefined_ranges']} ranges)"
        )
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)
