"""Sync public (zero-expect) 891flash patch JSONs from ft-891-patches into site/web/patches/.

Builds each bundled patch via ft-891-patches' `build-patch` (public mode, no stock
firmware required), validates zero `expect` bytes and zero flash collisions across the
entire bundle, and writes deterministic formatted JSON to `site/web/patches/`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
import tomllib
from collections.abc import Iterable
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_PATCHES_DIR = REPO_ROOT / "site" / "web" / "patches"
PATCH_EVIDENCE_PATH = REPO_ROOT / "site" / "web" / "patch_evidence.js"
CATALOG_PATH = REPO_ROOT / "site" / "web" / "catalog.js"
PATCHER_PATH = REPO_ROOT / "site" / "web" / "patcher.js"
MAJOR_MINOR_RE = re.compile(r"^(\d+\.\d+)(?:\.\d+)?$")
_FLASH_PIN_REPO = "rwjblue/891flash"
_FLASH_PIN_TOP_KEYS = frozenset({"repo", "revision", "recommended", "patches"})
_FLASH_PIN_PATCH_KEYS = frozenset({"file", "version", "sha256"})
_FLASH_PIN_REV_RE = re.compile(r"^[0-9a-f]{40}$")
_FLASH_PIN_ID_RE = re.compile(r"^[a-z0-9_-]+$")
_FLASH_PIN_FILE_RE = re.compile(r"^ft891_[a-z0-9_-]+\.patch\.json$")
_FLASH_PIN_VERSION_RE = re.compile(r"^\d+\.\d+(?:\.\d+)?$")
_FLASH_PIN_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_FLASH_PATCHES_REF_RE = re.compile(
    r'^(export const FLASH_891_PATCHES_REF = ")([0-9a-f]{40})(";)$', re.MULTILINE
)
_REMOTE_CATALOG_ENTRY_RE = re.compile(
    r'(id:\s*"([a-z0-9_-]+)",\n'
    r'(?:(?!\bid:\s*")[\s\S])*?'
    r'\bversion:\s*")([^"]*)("'
    r'(?:(?!\bid:\s*")[\s\S])*?'
    r'source:\s*\{\s*type:\s*"remote",\s*url:\s*`\$\{FLASH_891_RAW_BASE\}/([^`/\s]+)`'
    r',\s*sha256:\s*")([0-9a-f]{64})(")'
)

BUNDLED_PATCH_IDS: tuple[str, ...] = (
    "atas-tune",
    "badge-bus",
    "band-badge",
    "band-filters",
    "band-key",
    "build-version",
    "cat-atas-tune",
    "cat-dvs-upload",
    "cessb",
    "clar-xit",
    "cw-decode",
    "data-wide-default",
    "display-bus",
    "dsp-idle",
    "dual-tx-meter",
    "dynamic-power",
    "eco-dim",
    "function-pages",
    "idle-sleep",
    "key-bus",
    "lifecycle-bus",
    "menu-bus",
    "menu-favorites",
    "mode-select",
    "panel-relay",
    "profiles",
    "quick-tune",
    "s-meter-hold",
    "scope-auto-level",
    "scratch-bus",
    "shift-multi",
    "smart-quick-dial",
    "softkey-pages",
    "swr-hold",
    "swr-meter",
    "swr-replay",
    "swr-sweep",
    "swr-tone",
    "true-ipo",
    "tx-bus",
    "us-60m-vfo",
    "vfo-dial-steps",
    "voice-memory-repeat",
)


def validate_aliases(patch_docs: dict[str, dict], catalog: str = "") -> None:
    # The bundle includes providers, but not remote or retired v1 bits.
    claimed = set(patch_docs)
    claimed.update(re.findall(r'id: "([a-z0-9_-]+)",\s*bitIndex:', catalog))
    for patch_id, doc in patch_docs.items():
        aliases = doc.get("aliases", [])
        if not isinstance(aliases, list):
            raise ValueError(f"{patch_id}: aliases must be an array")
        for alias in aliases:
            if not isinstance(alias, str) or not re.fullmatch(
                r"[a-z][a-z0-9_-]{1,39}", alias
            ):
                raise ValueError(f"{patch_id}: invalid patch alias {alias!r}")
            if alias in claimed:
                raise ValueError(f"{patch_id}: duplicate patch ID or alias {alias!r}")
            claimed.add(alias)


DSP_L2_BASE = 0x11800000
DSP_L2_WRITE_MIN = 0x11802000  # exclude l2_unloaded_low [0x11800000, 0x11802000)
DSP_L2_END = 0x11840000


def validate_dsp_hardware_guard(patch_id: str, doc: dict, target: dict) -> None:
    """Require CS4270 + 02-05 hardware_guard on bundled dat-l2 DSP patches."""
    has_target_guard = "hardware_guard" in target
    has_doc_guard = "hardware_guard" in doc
    if (
        has_target_guard
        and has_doc_guard
        and target["hardware_guard"] != doc["hardware_guard"]
    ):
        raise ValueError(
            f"{patch_id} (dsp): conflicting hardware_guard on patch and dsp target"
        )
    guard = target["hardware_guard"] if has_target_guard else doc.get("hardware_guard")
    if not isinstance(guard, dict):
        raise ValueError(
            f"{patch_id} (dsp): dat-l2 patch requires a 'hardware_guard' object"
        )
    codec = guard.get("codec")
    if codec != "CS4270":
        raise ValueError(
            f"{patch_id} (dsp): hardware_guard.codec must be 'CS4270', got {codec!r}"
        )
    compat = guard.get("compatible_versions")
    if compat != ["02-05"]:
        raise ValueError(
            f"{patch_id} (dsp): hardware_guard.compatible_versions must be ['02-05'], got {compat!r}"
        )


def validate_public_bundle(patch_docs: dict[str, dict]) -> None:
    """Reject missing dependencies, stock `expect` bytes, invalid DSP guards, and overlaps."""
    validate_aliases(patch_docs)
    touched: dict[str, dict[int, str]] = {"main": {}, "panel": {}, "dsp": {}}
    for patch_id, doc in patch_docs.items():
        for dependency in doc.get("requires", []):
            if dependency not in patch_docs:
                raise ValueError(f"{patch_id}: missing bundled dependency {dependency}")
        targets = doc.get("targets")
        if not isinstance(targets, dict) or not targets:
            raise ValueError(f"{patch_id}: missing or empty 'targets' object")
        for board_raw, target in targets.items():
            board = board_raw.lower()
            if board not in touched:
                continue
            if board == "dsp":
                fmt = target.get("format", "dat")
                if fmt == "dat-l2":
                    validate_dsp_hardware_guard(patch_id, doc, target)
                    sections = target.get("sections", [])
                    regions = target.get("regions", [])
                    if not isinstance(sections, list) or not isinstance(regions, list):
                        raise ValueError(
                            f"{patch_id} (dsp): dat-l2 'sections' and 'regions' must be lists"
                        )
                    if not sections and not regions:
                        raise ValueError(
                            f"{patch_id} (dsp): dat-l2 target must declare sections or regions"
                        )
                    for idx, sec in enumerate(sections):
                        if not isinstance(sec, dict):
                            raise ValueError(
                                f"{patch_id} (dsp.sections[{idx}]): section must be an object"
                            )
                        if "address" not in sec:
                            raise ValueError(
                                f"{patch_id} (dsp.sections[{idx}]): missing required 'address' field"
                            )
                        addr_raw = sec["address"]
                        if isinstance(addr_raw, bool) or not isinstance(
                            addr_raw, (int, str)
                        ):
                            raise ValueError(
                                f"{patch_id} (dsp.sections[{idx}]): invalid 'address' {addr_raw!r}"
                            )
                        addr = (
                            int(addr_raw, 0) if isinstance(addr_raw, str) else addr_raw
                        )
                        raw_hex = sec.get("hex")
                        if not isinstance(raw_hex, str):
                            raise ValueError(
                                f"{patch_id} (dsp.sections[{idx}]): missing required string 'hex' field"
                            )
                        data_hex = re.sub(r"[\s_]+", "", raw_hex)
                        if (
                            len(data_hex) % 2 != 0
                            or len(data_hex) == 0
                            or not re.fullmatch(r"[0-9a-fA-F]+", data_hex)
                        ):
                            raise ValueError(
                                f"{patch_id} (dsp.sections[{idx}]): invalid hex string"
                            )
                        length = len(data_hex) // 2
                        if (
                            addr % 4 != 0
                            or length % 4 != 0
                            or addr < DSP_L2_WRITE_MIN
                            or addr + length > DSP_L2_END
                        ):
                            raise ValueError(
                                f"{patch_id} (dsp.sections[{idx}]): section out of aligned writable L2 bounds (0x{DSP_L2_WRITE_MIN:x}..0x{DSP_L2_END:x})"
                            )
                        for va in range(addr, addr + length):
                            prev = touched["dsp"].get(va)
                            if prev is not None:
                                raise ValueError(
                                    f"DSP L2 byte collision at 0x{va:x}: {prev} vs {patch_id}"
                                )
                            touched["dsp"][va] = patch_id
                    for idx, reg in enumerate(regions):
                        if not isinstance(reg, dict):
                            raise ValueError(
                                f"{patch_id} (dsp.regions[{idx}]): region must be an object"
                            )
                        if "expect" in reg:
                            raise ValueError(
                                f"{patch_id} (dsp.regions[{idx}]): public bundle must not embed stock 'expect' bytes"
                            )
                        if "offset" not in reg:
                            raise ValueError(
                                f"{patch_id} (dsp.regions[{idx}]): missing required 'offset' field"
                            )
                        addr_raw = reg["offset"]
                        if isinstance(addr_raw, bool) or not isinstance(
                            addr_raw, (int, str)
                        ):
                            raise ValueError(
                                f"{patch_id} (dsp.regions[{idx}]): invalid 'offset' {addr_raw!r}"
                            )
                        addr = (
                            int(addr_raw, 0) if isinstance(addr_raw, str) else addr_raw
                        )
                        raw_hex = reg.get("hex")
                        if not isinstance(raw_hex, str):
                            raise ValueError(
                                f"{patch_id} (dsp.regions[{idx}]): missing required string 'hex' field"
                            )
                        data_hex = re.sub(r"[\s_]+", "", raw_hex)
                        if len(data_hex) % 2 != 0 or not re.fullmatch(
                            r"[0-9a-fA-F]*", data_hex
                        ):
                            raise ValueError(
                                f"{patch_id} (dsp.regions[{idx}]): invalid hex string"
                            )
                        length = len(data_hex) // 2
                        if addr < DSP_L2_WRITE_MIN or addr + length > DSP_L2_END:
                            raise ValueError(
                                f"{patch_id} (dsp.regions[{idx}]): region outside writable L2 RAM (0x{DSP_L2_WRITE_MIN:x}..0x{DSP_L2_END:x})"
                            )
                        for va in range(addr, addr + length):
                            prev = touched["dsp"].get(va)
                            if prev is not None:
                                raise ValueError(
                                    f"DSP L2 byte collision at 0x{va:x}: {prev} vs {patch_id}"
                                )
                            touched["dsp"][va] = patch_id
                continue
            regions = target.get("regions")
            if not isinstance(regions, list):
                raise ValueError(f"{patch_id} ({board}): missing 'regions' list")
            for idx, reg in enumerate(regions):
                if "expect" in reg:
                    raise ValueError(
                        f"{patch_id} ({board}.regions[{idx}]): public bundle must not embed stock 'expect' bytes"
                    )
                off_raw = reg["offset"]
                off = int(off_raw, 0) if isinstance(off_raw, str) else int(off_raw)
                data_hex = str(reg.get("hex", "")).replace(" ", "")
                if len(data_hex) % 2 != 0:
                    raise ValueError(
                        f"{patch_id} ({board}.regions[{idx}]): odd hex length"
                    )
                length = len(data_hex) // 2
                for addr in range(off, off + length):
                    prev = touched[board].get(addr)
                    if prev is not None:
                        raise ValueError(
                            f"flash byte collision on {board} at 0x{addr:x}: {prev} vs {patch_id}"
                        )
                    touched[board][addr] = patch_id


def build_public_patch_json(patches_dir: Path, patch_id: str) -> dict:
    spec_path = patches_dir / "patches" / patch_id / "patch.toml"
    if not spec_path.is_file():
        raise FileNotFoundError(f"missing patch spec: {spec_path}")
    with tempfile.TemporaryDirectory(prefix="ft891-sync-web-") as tmp:
        out_path = Path(tmp) / f"{patch_id}.patch.json"
        cmd = [
            "mise",
            "-E",
            "h8",
            "run",
            "build-patch",
            str(spec_path.relative_to(patches_dir)),
            "--out",
            str(out_path),
        ]
        proc = subprocess.run(
            cmd,
            cwd=patches_dir,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"build-patch failed for {patch_id} (rc={proc.returncode}):\n"
                f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
            )
        doc = json.loads(out_path.read_text(encoding="utf-8"))
        # Older builders validate allocation claims but omit them from JSON.
        # Preserve the public ranges from the very spec used for this build.
        if "allocations" not in doc:
            spec = tomllib.loads(spec_path.read_text(encoding="utf-8"))
            claims = {k: v for k, v in spec.get("allocations", {}).items() if v}
            if claims:
                doc["allocations"] = claims
        return doc


def format_patch_json(doc: dict) -> str:
    return json.dumps(doc, indent=2) + "\n"


def _major_minor(version: str) -> str:
    match = MAJOR_MINOR_RE.fullmatch(str(version).strip())
    if not match:
        raise ValueError(f"invalid patch version {version!r}")
    return match.group(1)


def render_local_evidence_block(patch_docs: dict[str, dict]) -> str:
    lines = ["const LOCAL_TESTED = ["]
    for patch_id in sorted(patch_docs):
        doc = patch_docs[patch_id]
        mm = _major_minor(doc["version"])
        testing = doc.get("testing") or {}
        status = testing.get("status", "untested")
        note = testing.get("note")
        # The 0.2.0 and 0.3.0 manifests carried forward the 0.1 bench note verbatim.
        # Keep #70 on 0.1 only, as documented in idle-multi/README.md and #532.
        if (
            patch_id == "idle-multi"
            and doc["version"] in ("0.2.0", "0.3.0")
            and status == "issue"
            and note
            == "F + turn beeped and dismissed preview; plain MULTI had no visible WDH response (#70)."
        ):
            status, note = "cpu", None
        if note:
            lines.append("  {")
            lines.append(f"    id: {json.dumps(patch_id)},")
            lines.append(f"    version: {json.dumps(mm)},")
            lines.append(f"    status: {json.dumps(status)},")
            lines.append(f"    note: {json.dumps(note)},")
            lines.append("  },")
        else:
            lines.append(
                f"  {{ id: {json.dumps(patch_id)}, version: {json.dumps(mm)}, status: {json.dumps(status)} }},"
            )
    lines.append("];")
    return "\n".join(lines)


def sync_patch_evidence(
    patch_docs: dict[str, dict],
    evidence_path: Path = PATCH_EVIDENCE_PATH,
    *,
    check_only: bool = False,
) -> bool:
    if not evidence_path.is_file():
        return False
    text = evidence_path.read_text(encoding="utf-8")
    start_marker = "// local-evidence:start"
    end_marker = "// local-evidence:end"
    if start_marker not in text or end_marker not in text:
        raise ValueError(f"{evidence_path}: missing local-evidence markers")
    before, rest = text.split(start_marker, 1)
    _, after = rest.split(end_marker, 1)
    rendered = f"{before}{start_marker}\n{render_local_evidence_block(patch_docs)}\n{end_marker}{after}"
    if rendered == text:
        return False
    if not check_only:
        evidence_path.write_text(rendered, encoding="utf-8")
    return True


def compute_dsp_dat_overhead(doc: dict) -> int | None:
    """Compute exact `.dat` byte overhead for a patch targeting DSP, or None if not a DSP patch."""
    targets = doc.get("targets")
    if not isinstance(targets, dict):
        return None
    dsp = None
    for board_raw, target in targets.items():
        if board_raw.lower() == "dsp":
            dsp = target
            break
    if not isinstance(dsp, dict):
        return None
    fmt = dsp.get("format", "dat")
    if fmt == "dat-l2":
        overhead = 0
        for sec in dsp.get("sections", []):
            if not isinstance(sec, dict) or not isinstance(sec.get("hex"), str):
                continue
            data_hex = re.sub(r"[\s_]+", "", sec["hex"])
            if len(data_hex) % 2 != 0 or not data_hex:
                continue
            overhead += 8 + len(data_hex) // 2
        return overhead
    if fmt == "dat":
        base_size = dsp.get("base_size")
        result_size = dsp.get("result_size")
        if (
            isinstance(base_size, int)
            and isinstance(result_size, int)
            and result_size > base_size
        ):
            return result_size - base_size
        return 0
    return 0


def sync_catalog_metadata(
    patch_docs: dict[str, dict],
    rendered_jsons: dict[str, str],
    catalog_path: Path = CATALOG_PATH,
    *,
    check_only: bool = False,
) -> bool:
    if not catalog_path.is_file():
        return False
    text = catalog_path.read_text(encoding="utf-8")
    validate_aliases(patch_docs, text)
    updated = text
    for patch_id, doc in patch_docs.items():
        version = doc["version"]
        sha256 = hashlib.sha256(rendered_jsons[patch_id].encode("utf-8")).hexdigest()
        # Keep the canonical ID and permanent bit explicit in the curated catalog.
        aliases = (
            f"    aliases: {json.dumps(doc['aliases'])},\n"
            if doc.get("aliases")
            else ""
        )
        dsp_overhead = compute_dsp_dat_overhead(doc)
        dsp_overhead_line = (
            f"    dspDatOverhead: {dsp_overhead},\n" if dsp_overhead is not None else ""
        )
        pattern = re.compile(
            rf'(id:\s*"{re.escape(patch_id)}",\n(?:\s*bitIndex: \d+,\n)?)'
            r'(?:\s*aliases: \[[^\n]*\],\n)?(\s*version:\s*")[^"]*(",\n)'
            r"(?:\s*dspDatOverhead:\s*\d+,\n)?"
            rf'(.*?url:\s*"\./patches/{re.escape(patch_id)}\.patch\.json",\n\s*sha256:\s*")[0-9a-f]{{64}}',
            re.DOTALL,
        )
        updated, count = pattern.subn(
            rf"\g<1>{aliases}\g<2>{version}\g<3>{dsp_overhead_line}\g<4>{sha256}",
            updated,
            count=1,
        )
        if count == 0 and (aliases or f"./patches/{patch_id}.patch.json" in updated):
            raise ValueError(
                f"{catalog_path}: could not update catalog metadata for {patch_id}"
            )
    if updated == text:
        return False
    if not check_only:
        catalog_path.write_text(updated, encoding="utf-8")
    return True


def load_upstream_flash_pin(patches_dir: Path) -> dict:
    """Load and strictly validate <patches_dir>/data/891flash.toml (new schema only)."""
    pin_path = patches_dir / "data" / "891flash.toml"
    if not pin_path.is_file():
        raise FileNotFoundError(f"missing upstream 891flash pin manifest: {pin_path}")
    raw = tomllib.loads(pin_path.read_text(encoding="utf-8"))
    if not isinstance(raw, dict):
        raise ValueError(f"{pin_path}: expected TOML table")
    missing_top = _FLASH_PIN_TOP_KEYS - set(raw)
    extra_top = set(raw) - _FLASH_PIN_TOP_KEYS
    if missing_top:
        raise ValueError(
            f"{pin_path}: missing required keys (legacy schema is not supported): "
            f"{', '.join(sorted(missing_top))}"
        )
    if extra_top:
        raise ValueError(f"{pin_path}: unexpected keys: {', '.join(sorted(extra_top))}")
    repo = raw["repo"]
    if repo != _FLASH_PIN_REPO:
        raise ValueError(f"{pin_path}: repo must be {_FLASH_PIN_REPO!r}, got {repo!r}")
    revision = raw["revision"]
    if not isinstance(revision, str) or not _FLASH_PIN_REV_RE.fullmatch(revision):
        raise ValueError(
            f"{pin_path}: revision must be 40 lowercase hex chars, got {revision!r}"
        )
    patches_raw = raw["patches"]
    if not isinstance(patches_raw, dict) or not patches_raw:
        raise ValueError(f"{pin_path}: [patches] must be a non-empty table")

    patches: dict[str, dict[str, str]] = {}
    seen_files: set[str] = set()
    for patch_id, entry in patches_raw.items():
        if (
            not isinstance(patch_id, str)
            or not _FLASH_PIN_ID_RE.fullmatch(patch_id)
            or patch_id.startswith("ft891_")
        ):
            raise ValueError(
                f"{pin_path}: invalid patch ID {patch_id!r} (expected catalog ID without 'ft891_' prefix)"
            )
        if not isinstance(entry, dict):
            raise ValueError(f"{pin_path}: [patches.{patch_id}] must be a table")
        missing_keys = _FLASH_PIN_PATCH_KEYS - set(entry)
        extra_keys = set(entry) - _FLASH_PIN_PATCH_KEYS
        if missing_keys:
            raise ValueError(
                f"{pin_path}: [patches.{patch_id}] missing keys: {', '.join(sorted(missing_keys))}"
            )
        if extra_keys:
            raise ValueError(
                f"{pin_path}: [patches.{patch_id}] unexpected keys: {', '.join(sorted(extra_keys))}"
            )
        filename = entry["file"]
        if not isinstance(filename, str) or not _FLASH_PIN_FILE_RE.fullmatch(filename):
            raise ValueError(
                f"{pin_path}: [patches.{patch_id}].file invalid: {filename!r}"
            )
        if filename in seen_files:
            raise ValueError(
                f"{pin_path}: duplicate patch file {filename!r} in [patches.{patch_id}]"
            )
        seen_files.add(filename)
        version = entry["version"]
        if not isinstance(version, str) or not _FLASH_PIN_VERSION_RE.fullmatch(version):
            raise ValueError(
                f"{pin_path}: [patches.{patch_id}].version invalid: {version!r}"
            )
        sha256 = entry["sha256"]
        if not isinstance(sha256, str) or not _FLASH_PIN_SHA256_RE.fullmatch(sha256):
            raise ValueError(
                f"{pin_path}: [patches.{patch_id}].sha256 must be 64 lowercase hex chars"
            )
        patches[patch_id] = {
            "file": filename,
            "version": version,
            "sha256": sha256,
        }

    recommended_raw = raw["recommended"]
    if not isinstance(recommended_raw, list) or not recommended_raw:
        raise ValueError(
            f"{pin_path}: recommended must be a non-empty array of patch IDs"
        )
    seen_recommended: set[str] = set()
    recommended: list[str] = []
    for item in recommended_raw:
        if not isinstance(item, str) or item not in patches:
            raise ValueError(
                f"{pin_path}: recommended entry {item!r} must reference a key in [patches]"
            )
        if item in seen_recommended:
            raise ValueError(f"{pin_path}: duplicate recommended entry {item!r}")
        seen_recommended.add(item)
        recommended.append(item)

    return {
        "repo": repo,
        "revision": revision,
        "recommended": recommended,
        "patches": patches,
    }


def upstream_patches_sha256(pin: dict, remote_ids: Iterable[str]) -> str:
    """Compute canonical SHA-256 of upstream 891flash patch pins for the given remote IDs."""
    ids = list(remote_ids)
    if not ids:
        raise ValueError("remote_ids must be non-empty")
    if len(ids) != len(set(ids)):
        raise ValueError("duplicate patch ID in remote_ids")
    patches = pin["patches"]
    lines = [f"repo {pin['repo']}\n", f"revision {pin['revision']}\n"]
    for patch_id in sorted(ids):
        if patch_id not in patches:
            raise ValueError(
                f"remote patch ID {patch_id!r} missing from upstream 891flash pin"
            )
        entry = patches[patch_id]
        lines.append(
            f"{patch_id} {entry['file']} {entry['version']} {entry['sha256']}\n"
        )
    return hashlib.sha256("".join(lines).encode("utf-8")).hexdigest()


def sync_upstream_catalog_metadata(
    patches_dir: Path,
    catalog_path: Path = CATALOG_PATH,
    *,
    check_only: bool = False,
) -> bool:
    """Sync FLASH_891_PATCHES_REF and remote patch version/sha256 one-way from data/891flash.toml."""
    if not catalog_path.is_file():
        return False
    text = catalog_path.read_text(encoding="utf-8")
    ref_matches = list(_FLASH_PATCHES_REF_RE.finditer(text))
    remote_markers = re.findall(r'type:\s*"remote"', text)
    if not ref_matches and not remote_markers:
        return False
    if len(ref_matches) != 1 or not remote_markers:
        raise ValueError(
            f"{catalog_path}: expected one FLASH_891_PATCHES_REF alongside remote catalog entries"
        )

    pin = load_upstream_flash_pin(patches_dir)
    updated = _FLASH_PATCHES_REF_RE.sub(rf"\g<1>{pin['revision']}\g<3>", text, count=1)

    seen_ids: set[str] = set()
    matched_count = 0

    def _replace_remote(match: re.Match[str]) -> str:
        nonlocal matched_count
        matched_count += 1
        patch_id = match.group(2)
        catalog_file = match.group(5)
        if patch_id in seen_ids:
            raise ValueError(
                f"{catalog_path}: duplicate remote catalog entry {patch_id!r}"
            )
        seen_ids.add(patch_id)
        entry = pin["patches"].get(patch_id)
        if entry is None:
            raise ValueError(
                f"{catalog_path}: remote catalog entry {patch_id!r} is missing from "
                f"{patches_dir / 'data' / '891flash.toml'}"
            )
        if catalog_file != entry["file"]:
            raise ValueError(
                f"{catalog_path}: remote catalog entry {patch_id!r} filename mismatch "
                f"(catalog has {catalog_file!r}, pin has {entry['file']!r})"
            )
        return (
            f"{match.group(1)}{entry['version']}{match.group(4)}"
            f"{entry['sha256']}{match.group(7)}"
        )

    updated = _REMOTE_CATALOG_ENTRY_RE.sub(_replace_remote, updated)
    if matched_count != len(remote_markers):
        raise ValueError(
            f"{catalog_path}: parsed {matched_count} of {len(remote_markers)} remote catalog entries"
        )
    if updated == text:
        return False
    if not check_only:
        catalog_path.write_text(updated, encoding="utf-8")
    return True


def sync_patcher_pins(
    rendered_jsons: dict[str, str],
    patcher_path: Path = PATCHER_PATH,
    *,
    check_only: bool = False,
) -> bool:
    if not patcher_path.is_file():
        return False
    text = patcher_path.read_text(encoding="utf-8")
    updated = text
    for patch_id, const_name in (
        ("build-version", "BUILD_VERSION_SHA256"),
        ("panel-relay", "PANEL_RELAY_SHA256"),
    ):
        if patch_id not in rendered_jsons:
            continue
        sha256 = hashlib.sha256(rendered_jsons[patch_id].encode("utf-8")).hexdigest()
        pattern = re.compile(rf'(const {const_name} = ")[0-9a-f]{{64}}(";)')
        updated, count = pattern.subn(rf"\g<1>{sha256}\g<2>", updated, count=1)
        if count == 0:
            raise ValueError(f"{patcher_path}: missing {const_name} pin")
    if updated == text:
        return False
    if not check_only:
        patcher_path.write_text(updated, encoding="utf-8")
    return True


def sync_web_patches(
    patches_dir: Path,
    dest_dir: Path = WEB_PATCHES_DIR,
    patch_ids: tuple[str, ...] = BUNDLED_PATCH_IDS,
    *,
    check_only: bool = False,
) -> list[str]:
    """Build and validate all bundled public patches; return list of changed/stale IDs."""
    built: dict[str, dict] = {}
    for patch_id in patch_ids:
        built[patch_id] = build_public_patch_json(patches_dir, patch_id)

    validate_public_bundle(built)

    changed: list[str] = []
    rendered_jsons: dict[str, str] = {}
    dest_dir.mkdir(parents=True, exist_ok=True)
    for patch_id in patch_ids:
        rendered = format_patch_json(built[patch_id])
        rendered_jsons[patch_id] = rendered
        target = dest_dir / f"{patch_id}.patch.json"
        current = target.read_text(encoding="utf-8") if target.is_file() else None
        if current != rendered:
            changed.append(patch_id)
            if not check_only:
                target.write_text(rendered, encoding="utf-8")

    if dest_dir.resolve() == WEB_PATCHES_DIR.resolve():
        if sync_patch_evidence(built, check_only=check_only):
            changed.append("patch_evidence.js")
        local_catalog_changed = sync_catalog_metadata(
            built, rendered_jsons, check_only=check_only
        )
        upstream_catalog_changed = sync_upstream_catalog_metadata(
            patches_dir, check_only=check_only
        )
        if local_catalog_changed or upstream_catalog_changed:
            changed.append("catalog.js")
        if sync_patcher_pins(rendered_jsons, check_only=check_only):
            changed.append("patcher.js")
    return changed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Sync public (zero-expect) patch JSONs from ft-891-patches into site/web/patches/."
    )
    parser.add_argument(
        "--patches-dir",
        type=Path,
        default=REPO_ROOT.parent / "ft-891-patches",
        help="Path to local rwjblue/ft-891-patches checkout (default: ../ft-891-patches)",
    )
    parser.add_argument(
        "--dest-dir",
        type=Path,
        default=WEB_PATCHES_DIR,
        help="Destination directory for bundled public JSONs (default: site/web/patches)",
    )
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--check",
        action="store_true",
        help="Fail with nonzero exit code if any bundled patch JSON differs from ft-891-patches",
    )
    mode.add_argument(
        "--list", action="store_true", help="Print the configured patch IDs"
    )
    args = parser.parse_args(argv)
    if args.list:
        print("\n".join(BUNDLED_PATCH_IDS))
        return 0

    patches_dir = args.patches_dir.resolve()
    if not patches_dir.is_dir():
        print(f"error: patches directory not found: {patches_dir}", file=sys.stderr)
        return 2

    changed = sync_web_patches(patches_dir, args.dest_dir, check_only=args.check)
    if args.check:
        if changed:
            print(
                f"STALE bundled web patches (run mise run sync-web-patches): {', '.join(changed)}",
                file=sys.stderr,
            )
            return 1
        print(
            f"All {len(BUNDLED_PATCH_IDS)} bundled web patches match {patches_dir.name}."
        )
        return 0

    if changed:
        print(f"Updated {len(changed)} bundled web patch(es): {', '.join(changed)}")
    else:
        print(f"All {len(BUNDLED_PATCH_IDS)} bundled web patches already up to date.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
