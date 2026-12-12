"""Fetch and SHA-256-verify the 891flash WebSerial JS engine into sim/web/vendor/891flash/.

Keeps Franco Venturi's (K4VZ) 891flash runtime JS out of Git in this study repo while
making local `mise run sim-web` and GitHub Pages builds deterministic and tamper-checked.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import tomllib
import urllib.request
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MANIFEST = REPO_ROOT / "data" / "891flash-web.toml"
DEFAULT_DEST_DIR = REPO_ROOT / "sim" / "web" / "vendor" / "891flash"
HEX40_RE = re.compile(r"^[0-9a-f]{40}$")
HEX64_RE = re.compile(r"^[0-9a-f]{64}$")
SAFE_REF_RE = re.compile(r"^[A-Za-z0-9._][A-Za-z0-9._/-]*$")
SAFE_REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
SOURCE_SUBDIR = Path("cmd") / "891flash" / "web" / "src"


def load_manifest(manifest_path: Path = DEFAULT_MANIFEST) -> dict:
    raw = tomllib.loads(manifest_path.read_text(encoding="utf-8"))
    repo = str(raw.get("repo", "")).strip()
    ref = str(raw.get("ref", "")).strip()
    files = raw.get("files_sha256")
    if not SAFE_REPO_RE.match(repo):
        raise ValueError(f"invalid repo in {manifest_path}: {repo!r}")
    if not SAFE_REF_RE.match(ref) or ".." in ref:
        raise ValueError(f"invalid ref in {manifest_path}: {ref!r}")
    if not isinstance(files, dict) or not files:
        raise ValueError(f"missing [files_sha256] table in {manifest_path}")
    validated: dict[str, str] = {}
    for name, digest in files.items():
        if "/" in name or "\\" in name or name in ("", ".", ".."):
            raise ValueError(f"unsafe filename in {manifest_path}: {name!r}")
        d = str(digest).strip().lower()
        if not HEX64_RE.match(d):
            raise ValueError(f"invalid SHA-256 for {name} in {manifest_path}: {d!r}")
        validated[name] = d
    return {"repo": repo, "ref": ref, "files_sha256": validated}


def raw_file_url(repo: str, ref: str, filename: str) -> str:
    ref_part = ref if HEX40_RE.match(ref) else f"refs/heads/{ref}"
    return f"https://raw.githubusercontent.com/{repo}/{ref_part}/cmd/891flash/web/src/{filename}"


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def is_up_to_date(dest_dir: Path, manifest: dict) -> bool:
    meta_path = dest_dir / "meta.json"
    if not meta_path.is_file():
        return False
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except OSError, json.JSONDecodeError:
        return False
    if meta.get("repo") != manifest["repo"] or meta.get("ref") != manifest["ref"]:
        return False
    for name, expected in manifest["files_sha256"].items():
        path = dest_dir / name
        if not path.is_file():
            return False
        if sha256_bytes(path.read_bytes()) != expected:
            return False
    return True


def _resolve_local_file(local_dir: Path, filename: str) -> Path:
    nested = local_dir / SOURCE_SUBDIR / filename
    if nested.is_file():
        return nested
    direct = local_dir / filename
    if direct.is_file():
        return direct
    raise FileNotFoundError(
        f"could not find {filename} under {local_dir / SOURCE_SUBDIR} or {local_dir}"
    )


def _fetch_remote_bytes(url: str, timeout: float = 30.0) -> bytes:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "ft-891-firmware-study/fetch-web-flasher"},
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        status = getattr(resp, "status", 200)
        if status != 200:
            raise RuntimeError(f"HTTP {status} fetching {url}")
        return resp.read()


def fetch_web_flasher(
    manifest_path: Path = DEFAULT_MANIFEST,
    dest_dir: Path = DEFAULT_DEST_DIR,
    *,
    from_local: Path | None = None,
    allow_unpinned: bool = False,
    force: bool = False,
) -> dict:
    """Fetch/copy and SHA-256-verify the pinned 891flash web engine files."""
    if allow_unpinned and from_local is None:
        raise ValueError("--allow-unpinned requires --from-local")

    manifest = load_manifest(manifest_path)
    if not force and not allow_unpinned and is_up_to_date(dest_dir, manifest):
        return json.loads((dest_dir / "meta.json").read_text(encoding="utf-8"))

    staged: dict[str, bytes] = {}
    actual_hashes: dict[str, str] = {}
    source_kind = "local" if from_local is not None else "remote"

    for name, expected in manifest["files_sha256"].items():
        if from_local is not None:
            src_path = _resolve_local_file(from_local, name)
            data = src_path.read_bytes()
            origin = str(src_path)
        else:
            url = raw_file_url(manifest["repo"], manifest["ref"], name)
            data = _fetch_remote_bytes(url)
            origin = url

        actual = sha256_bytes(data)
        if not allow_unpinned and actual != expected:
            raise ValueError(
                f"SHA-256 mismatch for {name} from {origin}: "
                f"expected {expected}, got {actual}"
            )
        staged[name] = data
        actual_hashes[name] = actual

    dest_dir.mkdir(parents=True, exist_ok=True)
    for name, data in staged.items():
        (dest_dir / name).write_bytes(data)

    meta = {
        "repo": manifest["repo"],
        "ref": manifest["ref"],
        "source": source_kind,
        "unpinned": bool(allow_unpinned),
        "files_sha256": actual_hashes,
    }
    (dest_dir / "meta.json").write_text(
        json.dumps(meta, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    return meta


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Fetch and SHA-256-verify 891flash WebSerial JS files into sim/web/vendor/891flash/."
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=DEFAULT_MANIFEST,
        help="Path to 891flash-web.toml manifest",
    )
    parser.add_argument(
        "--dest-dir",
        type=Path,
        default=DEFAULT_DEST_DIR,
        help="Destination directory for vendored runtime JS (gitignored)",
    )
    parser.add_argument(
        "--from-local",
        type=Path,
        default=None,
        help="Copy files from a local 891flash checkout (or flat fixture dir) instead of GitHub Raw",
    )
    parser.add_argument(
        "--allow-unpinned",
        action="store_true",
        help="With --from-local, skip SHA-256 pin check for local prototyping",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-fetch/re-copy even if destination already matches manifest SHA-256s",
    )
    args = parser.parse_args(argv)

    try:
        meta = fetch_web_flasher(
            manifest_path=args.manifest,
            dest_dir=args.dest_dir,
            from_local=args.from_local.resolve() if args.from_local else None,
            allow_unpinned=args.allow_unpinned,
            force=args.force,
        )
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1

    print(
        f"Ready: {len(meta['files_sha256'])} 891flash web files in {args.dest_dir} "
        f"({meta['repo']}@{meta['ref']}, source={meta['source']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
