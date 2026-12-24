"""Auto-build and resolve the clean-room MIT H8SX ELF runner (`sim/tools/h8sx_elf_run.c`).

Provides a drop-in `h8300-elf-run --h8300sx` replacement built from `sim/core/h8sx.c`
with zero external simulator dependencies, cached outside the checkout.
"""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

from ft891study.simbuild import cargo_build_artifact, sim_backend

REPO_ROOT = Path(__file__).resolve().parents[1]
SIM_CORE_DIR = REPO_ROOT / "sim" / "core"
SIM_RUNNER_SRC = REPO_ROOT / "sim" / "tools" / "h8sx_elf_run.c"

_INPUTS = (
    SIM_CORE_DIR / "h8sx.h",
    SIM_CORE_DIR / "ft891_board.h",
    SIM_CORE_DIR / "h8sx.c",
    SIM_RUNNER_SRC,
)


def _source_digest() -> str:
    h = hashlib.sha256()
    for path in _INPUTS:
        h.update(path.name.encode("utf-8"))
        h.update(b"\0")
        h.update(path.read_bytes())
        h.update(b"\0")
    return h.hexdigest()[:16]


def _build_rust_elf_sim() -> Path:
    return cargo_build_artifact(
        ["--release", "-p", "ft891-sim-cli", "--bin", "h8sx-elf-run"],
        target_name="h8sx-elf-run",
        kind="bin",
        repo_root=REPO_ROOT,
    )


def build_elf_sim(*, cc: str | None = None, force: bool = False) -> Path:
    """Build `h8sx-elf-run` (Rust ft891-sim default, or C99 when FT891_SIM_BACKEND=c)."""
    if sim_backend() == "rust":
        return _build_rust_elf_sim()
    compiler = cc or os.environ.get("CC") or "cc"
    cache_dir = Path(tempfile.gettempdir()) / f"ft891-elfsim-{_source_digest()}"
    exe = cache_dir / "h8sx_elf_run"
    if exe.is_file() and not force:
        return exe

    cache_dir.mkdir(parents=True, exist_ok=True)
    tmp_exe = cache_dir / f".h8sx_elf_run.{os.getpid()}.tmp"
    cmd = [
        compiler,
        "-std=c99",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-pedantic",
        "-O2",
        f"-I{SIM_CORE_DIR}",
        str(SIM_CORE_DIR / "h8sx.c"),
        str(SIM_RUNNER_SRC),
        "-o",
        str(tmp_exe),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        tmp_exe.unlink(missing_ok=True)
        raise RuntimeError(
            f"failed to compile h8sx_elf_run ({compiler}):\n"
            f"stdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
        )
    os.replace(tmp_exe, exe)
    return exe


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
    """Return `$H8_SIM` if set, otherwise the cached MIT `h8sx_elf_run` binary."""
    if env_sim := os.environ.get("H8_SIM"):
        return _resolve_sim_path(env_sim)
    return build_elf_sim()


def resolve_sim(explicit: Path | None = None) -> Path:
    """Resolve an explicit `--sim` override or fall back to `default_sim()`."""
    if explicit is not None:
        return _resolve_sim_path(explicit)
    return default_sim()
