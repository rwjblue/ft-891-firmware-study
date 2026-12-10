"""Export Ghidra C for a verified stock board into a separate directory."""

import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
from pathlib import Path

from . import firmware_map, ghidraproject, stock
from .localfiles import rename_directory

ROOT = ghidraproject.ROOT
TIMEOUT_SECONDS = 15
COLUMNS = ("address", "size", "name", "name_source", "callers", "status", "file")
STUDY_REMOTE = re.compile(
    r"github\.com[:/]rwjblue/ft-891-firmware-study(?:\.git)?/?$", re.I
)


def repo_command(root, *args, check=True):
    return subprocess.run(
        args,
        cwd=root,
        env={k: v for k, v in os.environ.items() if not k.startswith("GIT_")},
        capture_output=True,
        check=check,
    )


def study_commit(root):
    checkout = repo_command(root, "git", "rev-parse", "--show-toplevel").stdout
    if not Path(os.fsdecode(checkout.removesuffix(b"\n"))).samefile(root):
        raise ValueError("run from a Git checkout of the study repo")
    if repo_command(
        root, "git", "status", "--porcelain=v1", "-z", "--untracked-files=all"
    ).stdout:
        raise ValueError("the study checkout has uncommitted changes")
    return (
        repo_command(root, "git", "rev-parse", "--verify", "HEAD")
        .stdout.decode("ascii")
        .strip()
    )


def study_worktrees(root):
    yield root
    listed = repo_command(root, "git", "worktree", "list", "--porcelain", "-z").stdout
    for field in listed.split(b"\0"):
        if field.startswith(b"worktree "):
            yield Path(os.fsdecode(field.removeprefix(b"worktree ")))
    if (root / ".jj").is_dir():
        # Git sees the colocated worktrees; jj also knows about workspaces
        # created without --colocate. Do not snapshot any of them.
        names = repo_command(
            root,
            "jj",
            "--ignore-working-copy",
            "workspace",
            "list",
            "-T",
            r'name ++ "\n"',
        ).stdout
        for name in names.splitlines():
            value = repo_command(
                root,
                "jj",
                "--ignore-working-copy",
                "workspace",
                "root",
                "--name",
                os.fsdecode(name),
            ).stdout
            yield Path(os.fsdecode(value.removesuffix(b"\n")))


def destination(output, key, root):
    output = output.resolve()
    parents = (output, *output.parents)
    existing = [p for p in parents if p.exists()]
    for worktree in study_worktrees(root):
        worktree = worktree.resolve()
        if output.is_relative_to(worktree) or (
            worktree.exists() and any(parent.samefile(worktree) for parent in existing)
        ):
            raise ValueError(
                "export output must be outside the study repo and its workspaces"
            )
    # Also refuse another clone with the public study remote, even though
    # it has a separate Git database and isn't listed as a linked worktree.
    for folder in existing:
        if not (folder / ".git").exists():
            continue
        remotes = repo_command(
            folder,
            "git",
            "config",
            "--local",
            "--get-regexp",
            r"^remote\..*\.url$",
            check=False,
        )
        if any(
            STUDY_REMOTE.search(os.fsdecode(line))
            for line in remotes.stdout.splitlines()
        ):
            raise ValueError(
                "export output must be outside the study repo and its workspaces"
            )
    board = output / "decomp" / key
    for part in (output, board.parent, board):
        if part.is_symlink():
            raise ValueError(f"refusing symlink at export destination: {part}")
        if part.exists() and not part.is_dir():
            raise ValueError(f"export destination is not a directory: {part}")
    return board


def stage_map(rows, path):
    free = [
        (r.address, r.address + r.size) for r in rows if r.kind == "free" and r.size
    ]
    with path.open("w", encoding="utf-8", newline="\n") as file:
        for row in rows:
            # Patch allocations still get labels, but aren't stock code/data.
            kind = row.kind
            if kind == "free" or any(start <= row.address < end for start, end in free):
                kind = "label"
            file.write(f"{row.address:#x}\t{row.size or ''}\t{kind}\t{row.name}\n")


def read_functions(stage):
    counts = dict.fromkeys(("functions", "map_named", "ok", "timeout", "failed"), 0)
    last = -1
    with (stage / "functions.tsv").open(encoding="utf-8", newline="") as file:
        rows = csv.reader(file, delimiter="\t", quoting=csv.QUOTE_NONE)
        if tuple(next(rows, ())) != COLUMNS:
            raise ValueError("invalid functions.tsv header")
        for address, size, name, source, callers, status, filename in rows:
            offset = int(address, 16)
            if (
                offset <= last
                or int(size) <= 0
                or int(callers) < 0
                or not name
                or source not in {"map", "ghidra"}
                or status not in {"ok", "timeout", "failed"}
                or filename != f"0x{offset >> 16:02x}/0x{offset:06x}.c"
            ):
                raise ValueError(f"invalid functions.tsv row at {address}")
            if not (stage / filename).is_file():
                raise ValueError(f"missing function file at {address}")
            counts["functions"] += 1
            counts["map_named"] += source == "map"
            counts[status] += 1
            last = offset
    return counts


def read_inline_report(path, expected):
    with path.open("rb") as file:
        counts = tomllib.load(file)
    if (
        set(counts)
        != {"inline_call_sites", "inline_handler_entries", "inline_switch_sites"}
        or any(type(n) is not int or n < 0 for n in counts.values())
        or counts["inline_call_sites"] != expected
        or counts["inline_handler_entries"] == 0
        or counts["inline_switch_sites"] > expected
    ):
        raise ValueError("incomplete inline table recovery report")
    return counts


def manifest(
    settings, commit, image_digest, map_digest, version, module_version, counts
):
    inline = settings.inline_dispatcher
    dispatch = (
        (
            ("inline_dispatcher", inline.address),
            ("inline_out_of_range", inline.out_of_range),
        )
        if inline
        else ()
    )
    return "\n".join(
        f"{name} = {json.dumps(value)}" if name else value
        for name, value in (
            ("format_version", 1),
            ("board", settings.board),
            ("version", settings.version),
            ("image_sha256", image_digest),
            ("study_commit", commit),
            ("map_sha256", map_digest),
            ("ghidra_version", version),
            ("processor_module", settings.module),
            ("processor_module_version", module_version),
            (None, "\n[settings]"),
            ("language", settings.language),
            ("image_base", settings.image_base),
            ("setup_script", settings.setup_script),
            ("calling_convention", settings.calling_convention),
            ("decompile_timeout_seconds", TIMEOUT_SECONDS),
            *dispatch,
            (None, "\n[counts]"),
            *sorted(counts.items()),
            (None, ""),
        )
    )


def replace_board(stage, board):
    board.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".ft891-export-", dir=board.parent) as tmp:
        ready = Path(tmp) / "board"
        shutil.copytree(stage, ready)
        fd = os.open(board.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            # Exchange two whole directories on the same filesystem. The
            # previous board then lives in tmp and is removed with it.
            rename_directory(
                fd, ready.relative_to(board.parent), board.name, exchange=board.exists()
            )
        finally:
            os.close(fd)


def export(board, image, output):
    commit = study_commit(ROOT)
    settings = ghidraproject.settings_for(board)
    target = destination(output, settings.key, ROOT)
    data = stock.read_decoded(image, board)
    path = ROOT / "data" / "map" / f"{settings.key}.tsv"
    map_bytes = path.read_bytes()
    map_digest = hashlib.sha256(map_bytes).hexdigest()
    module_version = subprocess.check_output(
        ["mise", "current", settings.module], cwd=ROOT, text=True
    ).strip()
    with tempfile.TemporaryDirectory(prefix="ft891-decomp-") as tmp:
        work = Path(tmp).resolve()
        stage = work / "export"
        stage.mkdir(mode=0o700)
        snapshot = work / path.name
        snapshot.write_bytes(map_bytes)
        table = firmware_map.load(snapshot, root=ROOT)
        map_file = work / "map.tsv"
        stage_map(table.rows, map_file)
        version_file = work / "export.result"
        inline = settings.inline_dispatcher
        report = work / "inline-result.toml"
        extra = (*inline.args()[:2], report) if inline else ()
        ghidraproject.run_headless(
            settings,
            work / "project",
            work,
            data,
            map_file=map_file,
            post=(
                "ExportDecomp.java",
                map_file,
                stage,
                TIMEOUT_SECONDS,
                version_file,
                *extra,
            ),
        )
        if not version_file.is_file():
            raise RuntimeError("Ghidra export did not complete")
        version = version_file.read_text().strip()
        counts = read_functions(stage)
        if inline:
            counts.update(read_inline_report(report, inline.call_sites))
        (stage / "MANIFEST.toml").write_text(
            manifest(
                settings,
                commit,
                table.decoded_sha256,
                map_digest,
                version,
                module_version,
                counts,
            ),
            encoding="utf-8",
        )
        if (
            study_commit(ROOT) != commit
            or hashlib.sha256(path.read_bytes()).hexdigest() != map_digest
        ):
            raise ValueError("the study checkout changed during export")
        replace_board(stage, destination(target.parent.parent, settings.key, ROOT))
    return target, counts


def main(argv=None):
    cli = argparse.ArgumentParser(prog="mise run decomp-export", description=__doc__)
    cli.add_argument("board", choices=stock.DECODED_BOARDS)
    cli.add_argument(
        "decoded_image", type=Path, help="decoded stock image for the board"
    )
    cli.add_argument("output_dir", type=Path, help="directory outside the study repo")
    args = cli.parse_args(argv)
    try:
        target, counts = export(args.board, args.decoded_image, args.output_dir)
    except (ValueError, OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"decomp-export: {error}", file=sys.stderr)
        return 1
    print(
        f"{target}: {counts['functions']} functions, {counts['map_named']} map names, "
        f"{counts['failed']} failed, {counts['timeout']} timed out"
    )
    if "inline_call_sites" in counts:
        print(
            f"{counts['inline_call_sites']} inline calls resolved, "
            f"{counts['inline_handler_entries']} handler entries, "
            f"{counts['inline_switch_sites']} switches recognized"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
