"""Keep stock-bearing output out of source control."""

import os
import subprocess
from pathlib import Path


def private_parent(path):
    parent = path.resolve(strict=True)
    # An explicit Git worktree may have no .git marker to discover below.
    worktree = os.environ.get("GIT_WORK_TREE")
    if not worktree and os.environ.get("GIT_DIR"):
        # Git can take the worktree from core.worktree in that repository.
        configured = subprocess.run(
            ["git", "rev-parse", "--show-toplevel"],
            capture_output=True,
            check=False,
        )
        if configured.returncode == 0:
            worktree = os.fsdecode(configured.stdout.removesuffix(b"\n"))
    if (
        not parent.is_dir()
        or (worktree and parent.is_relative_to(Path(worktree).resolve()))
        or any(
            os.path.lexists(p / k)
            for p in (parent, *parent.parents)
            for k in (".git", ".jj")
        )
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
