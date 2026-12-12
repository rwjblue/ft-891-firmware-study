"""Rebuild the study's LE decoder from geepot/ghidra-c6000 v1.3.0 (Apache-2.0)."""

import hashlib
import os
import subprocess
import tempfile
import tomllib
from pathlib import Path

MANUAL_SHA256 = "1c7b010e4b63dd599641d4a348f670a77257d116ed95938aba01e517ae15772c"


def install():
    ghidra = Path(os.environ["MISE_TOOL_INSTALL_PATH"]).resolve(strict=True)
    with (Path(__file__).resolve().parents[1] / "mise.toml").open("rb") as config:
        version = tomllib.load(config)["tools"]["http:ft891-ghidra"]["version"]
    if ghidra.parent.name != "http-ft891-ghidra" or ghidra.name != version:
        raise ValueError("expected the dedicated mise Ghidra install")
    languages = ghidra / "Ghidra/Extensions/C6000/data/languages"
    source = languages / "c6000_manual.sinc"
    output = languages / "c6000_le.sla"
    spec = languages / "c6000_le.slaspec"
    compiler = ghidra / "support/sleigh"
    for path in (source, spec, compiler, output):
        if path.resolve(strict=True) != path or not path.is_file():
            raise ValueError(f"expected a regular file in the Ghidra install: {path}")

    # Each loop encoding can match a compact header. SLEIGH then fails
    # resolving Cond instead of trying CPKT, even with primed packet context.
    patched = source.read_bytes()
    if hashlib.sha256(patched).hexdigest() != MANUAL_SHA256:
        raise ValueError("unexpected ghidra-c6000 source; review the loop fix")
    for name in ("SPLOOP", "SPLOOPD", "SPLOOPW"):
        pattern = f':^Cond^"{name}" LoopII is c_is16=0 & Cond'.encode("ascii")
        if patched.count(pattern) != 1:
            raise ValueError(f"expected exactly one {name} constructor")
        replacement = (
            b"# FT-891 study modification: exclude compact fetch-packet headers.\n"
            + pattern.replace(b"& Cond", b"& c_isheader=0 & Cond")
        )
        patched = patched.replace(pattern, replacement)
    # The scheduler sets c_branch_terminal for register branches. The
    # unconditional BNOP has its own terminal constructor, but a predicated
    # one still needs the existing predicate test and fallthrough path.
    pattern = b"& creg!=7 & c_branch_terminal=0 & Src2 & bnopc"
    if patched.count(pattern) != 1:
        raise ValueError("expected one predicated BNOP register constructor")
    patched = patched.replace(
        pattern, b"& creg!=7 & (c_branch_terminal=0 | creg!=0) & Src2 & bnopc"
    )
    source.write_bytes(patched)
    # A successful launch alone must not leave us using the packaged decoder.
    output.unlink()
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(
            [compiler, spec],
            env={**os.environ, "XDG_CONFIG_HOME": tmp, "XDG_CACHE_HOME": tmp},
            check=True,
        )
    if not output.is_file() or not output.stat().st_size:
        raise RuntimeError("SLEIGH did not build c6000_le.sla")


if __name__ == "__main__":
    install()
