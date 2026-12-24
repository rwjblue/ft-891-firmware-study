"""Shared backend selection and pinned Rust `ft891-sim` artifact builder."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tomllib
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
SIM_PIN_PATH = REPO_ROOT / "data" / "ft891-sim.toml"
VALID_SIM_BACKENDS = ("c", "rust")
DEFAULT_SIM_BACKEND = "rust"


def sim_backend() -> str:
    """Return the active simulator backend (`rust` by default, or `c`)."""
    raw = os.environ.get("FT891_SIM_BACKEND", DEFAULT_SIM_BACKEND).strip().lower()
    if raw not in VALID_SIM_BACKENDS:
        raise ValueError(
            f"unsupported FT891_SIM_BACKEND={raw!r} "
            f"(expected one of: {', '.join(VALID_SIM_BACKENDS)})"
        )
    return raw


def load_sim_pin(repo_root: Path = REPO_ROOT) -> tuple[str, str]:
    """Read `(repo_url, rev)` from `data/ft891-sim.toml`."""
    pin_path = repo_root / "data" / "ft891-sim.toml"
    doc = tomllib.loads(pin_path.read_text(encoding="utf-8"))
    repo = str(doc["repo"]).strip()
    rev = str(doc["rev"]).strip()
    if not repo or len(rev) != 40 or any(c not in "0123456789abcdef" for c in rev):
        raise ValueError(
            f"invalid ft891-sim pin in {pin_path}: repo={repo!r}, rev={rev!r}"
        )
    return repo, rev


def _cache_root() -> Path:
    xdg = os.environ.get("XDG_CACHE_HOME", "").strip()
    base = Path(xdg).expanduser() if xdg else (Path.home() / ".cache")
    return base / "ft891-sim"


def resolve_rust_sim_dir(repo_root: Path = REPO_ROOT) -> Path:
    """Resolve `FT891_SIM_DIR`, sibling `../ft891-sim`, or cached pinned checkout."""
    raw = os.environ.get("FT891_SIM_DIR", "").strip()
    if raw:
        sim_dir = Path(raw).expanduser().resolve()
        if not (sim_dir / "Cargo.toml").is_file():
            raise FileNotFoundError(
                f"FT891_SIM_BACKEND=rust requires an ft891-sim checkout at {sim_dir} "
                "(set FT891_SIM_DIR=/path/to/ft891-sim)"
            )
        return sim_dir

    sibling = (repo_root.parent / "ft891-sim").resolve()
    if (sibling / "Cargo.toml").is_file():
        return sibling

    _repo, rev = load_sim_pin(repo_root)
    cached = _cache_root() / rev
    if (cached / "Cargo.toml").is_file():
        return cached

    raise FileNotFoundError(
        f"pinned ft891-sim checkout ({rev[:12]}) not found at {cached}; "
        "run `mise run setup` (or set FT891_SIM_DIR=/path/to/ft891-sim)"
    )


def cargo_build_artifact(
    cargo_args: list[str],
    *,
    target_name: str,
    kind: str,
    suffix: str | None = None,
    repo_root: Path = REPO_ROOT,
) -> Path:
    """Build a Rust simulator artifact and return Cargo's exact JSON-reported path."""
    sim_dir = resolve_rust_sim_dir(repo_root)
    cargo = os.environ.get("CARGO") or shutil.which("cargo")
    if not cargo:
        raise RuntimeError("FT891_SIM_BACKEND=rust requires 'cargo' on PATH (or CARGO)")
    cmd = [cargo, "build", "--quiet", "--message-format=json"]
    raw_target_dir = os.environ.get("CARGO_TARGET_DIR", "").strip()
    if raw_target_dir:
        cmd.extend(["--target-dir", str(Path(raw_target_dir).expanduser().resolve())])
    cmd.extend(cargo_args)
    proc = subprocess.run(
        cmd,
        cwd=sim_dir,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"failed to build Rust artifact {target_name!r} ({' '.join(cmd)}):\n"
            f"stderr:\n{proc.stderr}"
        )
    resolved: Path | None = None
    for line in proc.stdout.splitlines():
        if not line.startswith("{"):
            continue
        msg = json.loads(line)
        if msg.get("reason") != "compiler-artifact":
            continue
        target = msg.get("target") or {}
        if target.get("name") != target_name or kind not in (target.get("kind") or ()):
            continue
        if kind == "bin":
            exe = msg.get("executable")
            if isinstance(exe, str) and exe:
                resolved = Path(exe)
        else:
            for fname in msg.get("filenames") or ():
                if isinstance(fname, str) and (
                    suffix is None or fname.endswith(suffix)
                ):
                    resolved = Path(fname)
                    break
    if resolved is None or not resolved.is_file():
        raise FileNotFoundError(
            f"cargo build succeeded but did not emit expected {kind} artifact {target_name!r}"
        )
    return resolved
