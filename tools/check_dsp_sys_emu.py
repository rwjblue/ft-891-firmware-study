"""Compatibility shim forwarding to `tools/check-dsp-sys-emu.ts`.

Retained only until `rwjblue/ft-891-patches` switches from
`python -m tools.check_dsp_sys_emu` to `node tools/check-dsp-sys-emu.ts`.
Forwards all CLI flags (including `--fail-on-overrun`) directly to Node.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

from ft891study.simbuild import cargo_build_artifact, sim_backend

ROOT = Path(__file__).resolve().parents[1]
TS_ENTRY = Path(__file__).with_name("check-dsp-sys-emu.ts")


def ensure_native_runner() -> Path:
    """Build (or reuse a cached build of) the Rust `c674x-run` CLI from `rwjblue/ft891-sim`."""
    sim_backend()
    return cargo_build_artifact(
        ["--release", "-p", "ft891-sim-cli", "--bin", "c674x-run"],
        target_name="c674x-run",
        kind="bin",
        repo_root=ROOT,
    )


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else list(argv)
    os.execvp("node", ["node", str(TS_ENTRY), *args])


if __name__ == "__main__":
    raise SystemExit(main())
