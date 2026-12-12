"""Sync public (zero-expect) 891flash patch JSONs from ft-891-patches into sim/web/patches/.

Builds each bundled patch via ft-891-patches' `build-patch` (public mode, no stock
firmware required), validates zero `expect` bytes and zero flash collisions across the
entire bundle, and writes deterministic formatted JSON to `sim/web/patches/`.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_PATCHES_DIR = REPO_ROOT / "sim" / "web" / "patches"

BUNDLED_PATCH_IDS: tuple[str, ...] = (
    "atas-tune",
    "band-filters",
    "build-version",
    "data-wide-default",
    "dual-tx-meter",
    "idle-multi",
    "key-bus",
    "menu-favorites",
    "panel-relay",
    "profiles",
    "quick-tune",
    "softkey-pages",
)


def validate_public_bundle(patch_docs: dict[str, dict]) -> None:
    """Reject any stock `expect` bytes or byte-level flash overlaps across the bundle."""
    touched: dict[str, dict[int, str]] = {"main": {}, "panel": {}}
    for patch_id, doc in patch_docs.items():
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
    dest_dir.mkdir(parents=True, exist_ok=True)
    for patch_id in patch_ids:
        rendered = format_patch_json(built[patch_id])
        target = dest_dir / f"{patch_id}.patch.json"
        current = target.read_text(encoding="utf-8") if target.is_file() else None
        if current != rendered:
            changed.append(patch_id)
            if not check_only:
                target.write_text(rendered, encoding="utf-8")
    return changed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Sync public (zero-expect) patch JSONs from ft-891-patches into sim/web/patches/."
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
        help="Destination directory for bundled public JSONs (default: sim/web/patches)",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help="Fail with nonzero exit code if any bundled patch JSON differs from ft-891-patches",
    )
    args = parser.parse_args(argv)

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
