"""Auto-build and resolve the clean-room MIT Rust H8SX ELF runner (`h8sx-elf-run`).

Provides a drop-in `h8300-elf-run --h8300sx` replacement built from the pinned
`rwjblue/ft891-sim` workspace (`ft891-sim-cli`).
"""

from __future__ import annotations

import os
import shutil
from pathlib import Path

from ft891study.simbuild import cargo_build_artifact, sim_backend

REPO_ROOT = Path(__file__).resolve().parents[1]


def build_elf_sim(*, cc: str | None = None, force: bool = False) -> Path:
    """Build and return the Rust `h8sx-elf-run` binary from `rwjblue/ft891-sim`."""
    del cc, force
    sim_backend()
    return cargo_build_artifact(
        ["--release", "-p", "ft891-sim-cli", "--bin", "h8sx-elf-run"],
        target_name="h8sx-elf-run",
        kind="bin",
        repo_root=REPO_ROOT,
    )


def _resolve_sim_path(raw: str | Path) -> Path:
    text = str(raw)
    candidate = Path(text)
    if candidate.is_file():
        return candidate.resolve()
    if os.sep not in text and (os.altsep is None or os.altsep not in text):
        if found := shutil.which(text):
            return Path(found).resolve()
        return candidate
    return candidate.resolve()


def default_sim() -> Path:
    """Return `$H8_SIM` if set, otherwise the cached Rust `h8sx-elf-run` binary."""
    if env_sim := os.environ.get("H8_SIM"):
        return _resolve_sim_path(env_sim)
    return build_elf_sim()


def resolve_sim(explicit: Path | None = None) -> Path:
    """Resolve an explicit `--sim` override or fall back to `default_sim()`."""
    if explicit is not None:
        return _resolve_sim_path(explicit)
    return default_sim()
