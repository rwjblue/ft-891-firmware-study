"""Catch accidental publication of local research inputs, including force-added files."""

import os
import subprocess
import sys
from pathlib import PurePosixPath

PRIVATE_EXTENSIONS = {
    ".zip",
    ".sfl",
    ".dat",
    ".bin",
    ".exe",
    ".pdf",
    ".lst",
    ".elf",
    ".o",
    ".gpr",
    ".gzf",
    ".srec",
}


def private_path(name):
    path = PurePosixPath(name.lower())
    return (
        path.parts[0] in {"private", "work", "build"}
        or "decomp" in path.parts[:-1]
        or any(part.endswith(".rep") for part in path.parts)
        or path.suffix in PRIVATE_EXTENSIONS
    )


def main():
    files = subprocess.check_output(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"]
    )
    bad = [
        name
        for raw in files.split(b"\0")
        if raw and private_path(name := os.fsdecode(raw))
    ]
    for name in bad:
        print(
            f"Private research input in public file inventory: {name}", file=sys.stderr
        )
    return int(bool(bad))


if __name__ == "__main__":
    sys.exit(main())
