"""Private no-clobber delivery of the complete, pinned PANEL pair only."""

import ctypes
import errno
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from . import splashbaseline as baseline
from . import splashcallsign as callsign
from .splashproof import digest

HASHES = {
    "baseline": (baseline.DECODED, baseline.PACKED),
    "callsign": (callsign.DECODED, callsign.PACKED),
}


def private_parent(path):
    parent = path.resolve(strict=True)
    if not parent.is_dir() or any(
        os.path.lexists(p / k)
        for p in (parent, *parent.parents)
        for k in (".git", ".jj")
    ):
        raise ValueError("private files must be outside Git/jj")
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    probe = subprocess.run(
        ["git", "-C", parent, "rev-parse", "--git-dir"],
        env={**env, "LC_ALL": "C", "GIT_DISCOVERY_ACROSS_FILESYSTEM": "1"},
        capture_output=True,
        check=False,
    )
    if (
        probe.returncode != 128
        or probe.stderr.rstrip(b"\n")
        != b"fatal: not a git repository (or any of the parent directories): .git"
    ):
        raise ValueError("could not confirm private directory is outside Git")
    return parent


def destination(path):
    if os.path.lexists(path) or path.name in {"", ".", ".."}:
        raise ValueError(
            "choose a new private output directory; refusing an existing path"
        )
    return private_parent(path.parent) / path.name


def rename_new(fd, source, target):
    # POSIX rename() can replace an empty directory that appeared after our
    # initial check. Request exclusion at the kernel operation itself.
    lib = ctypes.CDLL(None, use_errno=True)
    if sys.platform == "darwin" and hasattr(lib, "renameatx_np"):
        call, flag = lib.renameatx_np, 4  # RENAME_EXCL
    elif sys.platform.startswith("linux") and hasattr(lib, "renameat2"):
        call, flag = lib.renameat2, 1  # RENAME_NOREPLACE
    else:
        raise OSError("exclusive directory rename unavailable; no pair delivered")
    call.argtypes = [
        ctypes.c_int,
        ctypes.c_char_p,
        ctypes.c_int,
        ctypes.c_char_p,
        ctypes.c_uint,
    ]
    call.restype = ctypes.c_int
    if call(fd, os.fsencode(source), fd, os.fsencode(target), flag):
        number = ctypes.get_errno()
        if number in (errno.EEXIST, errno.ENOTEMPTY):
            raise FileExistsError("refusing an existing output")
        raise OSError(number, os.strerror(number))


def deliver(path, files, receipt):
    out = destination(path)
    if (
        set(files) != set(HASHES)
        or not receipt.get("two_fresh_builds")
        or len(receipt.get("builds", ())) != 2
    ):
        raise ValueError("cannot deliver a partial or unverified pair")
    for build in receipt["builds"]:
        if set(build["variants"]) != set(HASHES):
            raise ValueError("receipt lacks one variant")
        for name, pair in HASHES.items():
            entry = build["variants"][name]
            if (entry["decoded_sha256"], entry["sfl_sha256"]) != pair or entry[
                "installed_event_records"
            ] != 364:
                raise ValueError("receipt does not verify both installed updates")
    # Stage on the target filesystem, with private permissions, and make the
    # populated directory visible only after hashing the copies AND the receipt.
    with tempfile.TemporaryDirectory(prefix=".ft891-display-", dir=out.parent) as work:
        stage = Path(work) / "ready"
        stage.mkdir(mode=0o700)
        for name, (_, sha) in HASHES.items():
            folder = stage / name
            folder.mkdir(mode=0o700)
            data = files[name].read_bytes()
            if digest(data) != sha:
                raise ValueError(f"{name} update changed before delivery")
            dst = folder / baseline.FILENAME
            with open(
                os.open(dst, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb"
            ) as w:
                w.write(data)
            if digest(dst.read_bytes()) != sha:
                raise ValueError("private output copy mismatch")
        body = (json.dumps(receipt, indent=2, sort_keys=True) + "\n").encode()
        note = stage / "receipt.json"
        with open(
            os.open(note, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb"
        ) as w:
            w.write(body)
        if note.read_bytes() != body or {
            p.relative_to(stage).as_posix() for p in stage.rglob("*") if p.is_file()
        } != {"receipt.json", *(f"{v}/{baseline.FILENAME}" for v in HASHES)}:
            raise ValueError("incomplete staged delivery")
        destination(out)
        fd = os.open(out.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            rename_new(fd, stage.relative_to(out.parent), out.name)
        finally:
            os.close(fd)
    return digest(body)
