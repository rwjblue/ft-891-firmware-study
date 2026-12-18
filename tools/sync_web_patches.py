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
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_PATCHES_DIR = REPO_ROOT / "site" / "web" / "patches"
PATCH_EVIDENCE_PATH = REPO_ROOT / "site" / "web" / "patch_evidence.js"
CATALOG_PATH = REPO_ROOT / "site" / "web" / "catalog.js"
PATCHER_PATH = REPO_ROOT / "site" / "web" / "patcher.js"
MAJOR_MINOR_RE = re.compile(r"^(\d+\.\d+)(?:\.\d+)?$")

BUNDLED_PATCH_IDS: tuple[str, ...] = (
    "atas-tune",
    "badge-bus",
    "band-filters",
    "build-version",
    "cat-atas-tune",
    "data-wide-default",
    "display-bus",
    "dual-tx-meter",
    "function-pages",
    "key-bus",
    "lifecycle-bus",
    "menu-favorites",
    "mode-select",
    "panel-relay",
    "profiles",
    "quick-tune",
    "s-meter-hold",
    "scratch-bus",
    "shift-multi",
    "softkey-pages",
    "swr-hold",
    "swr-meter",
    "swr-replay",
    "swr-sweep",
    "tx-bus",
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


def validate_public_bundle(patch_docs: dict[str, dict]) -> None:
    """Reject missing dependencies, stock `expect` bytes and flash overlaps."""
    validate_aliases(patch_docs)
    touched: dict[str, dict[int, str]] = {"main": {}, "panel": {}}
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
        pattern = re.compile(
            rf'(id:\s*"{re.escape(patch_id)}",\n(?:\s*bitIndex: \d+,\n)?)'
            r'(?:\s*aliases: \[[^\n]*\],\n)?(\s*version:\s*")[^"]*'
            rf'(".*?url:\s*"\./patches/{re.escape(patch_id)}\.patch\.json",\n\s*sha256:\s*")[0-9a-f]{{64}}',
            re.DOTALL,
        )
        updated, count = pattern.subn(
            rf"\g<1>{aliases}\g<2>{version}\g<3>{sha256}", updated, count=1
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
        if sync_catalog_metadata(built, rendered_jsons, check_only=check_only):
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
