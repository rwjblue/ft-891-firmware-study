"""Import a verified decoded MAIN or PANEL image into a new private Ghidra project."""

import argparse
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from . import splashdelivery, stock

ROOT = Path(__file__).resolve().parents[1]
COMPILER_SPECS = {
    "__stdcall": "default",
    "__regparam2": "__regparam2",
    "__regparam3": "__regparam3",
}


def headless():
    try:
        install = subprocess.check_output(
            ["mise", "where", "http:ft891-ghidra"], cwd=ROOT, text=True
        ).strip()
    except subprocess.CalledProcessError as error:
        raise RuntimeError("run 'mise install' from the study checkout") from error
    launcher = Path(install) / "support" / "analyzeHeadless"
    if not os.access(launcher, os.X_OK):
        raise RuntimeError("missing analyzeHeadless; run 'mise install'")
    return launcher


def create_project(board, image, path, convention=None):
    data = stock.read_decoded(image, board)
    out = splashdelivery.destination(path)
    spec = "default" if convention is None else COMPILER_SPECS[convention]
    launcher = headless()

    # Ghidra rejects project paths with dot-prefixed components.
    with tempfile.TemporaryDirectory(prefix="ft891-ghidra-", dir=out.parent) as tmp:
        work = Path(tmp)
        checked = work / f"{board}.bin"
        # Import the checked bytes, not a second read of the input path.
        checked.write_bytes(data)
        setup = work / "setup.result"
        log = work / "headless.log"
        # Use the final name so Ghidra validates it before delivery.
        stage = work / "staging" / out.name
        stage.mkdir(mode=0o700, parents=True)
        config, cache = work / "config", work / "cache"
        config.mkdir()
        cache.mkdir()
        subprocess.check_call(
            [
                str(launcher),
                str(stage),
                board,
                "-import",
                str(checked),
                "-loader",
                "BinaryLoader",
                "-loader-baseAddr",
                "0x0",
                "-processor",
                "h8sx:BE:32:advanced",
                "-cspec",
                spec,
                "-scriptPath",
                str(ROOT / "tools" / "ghidra"),
                "-preScript",
                "SetupH8sx.java",
                str(setup),
                "-log",
                str(log),
            ],
            env={
                **os.environ,
                "XDG_CONFIG_HOME": str(config),
                "XDG_CACHE_HOME": str(cache),
            },
        )
        # Headless reports some failures in its log without returning nonzero.
        if not setup.is_file() or setup.read_text() != "PASS\n":
            raise RuntimeError("Ghidra setup did not complete")
        report = log.read_text(errors="replace") if log.is_file() else ""
        if "REPORT: Analysis succeeded for file:" not in report:
            raise RuntimeError("Ghidra did not report analysis success")
        if (
            "REPORT: Save succeeded for:" not in report
            or not (stage / f"{board}.gpr").is_file()
            or not (stage / f"{board}.rep").is_dir()
        ):
            raise RuntimeError("Ghidra did not save the project")

        splashdelivery.destination(out)
        fd = os.open(out.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            splashdelivery.rename_new(fd, stage.relative_to(out.parent), out.name)
        finally:
            os.close(fd)
    return out / f"{board}.gpr"


def main(argv=None):
    cli = argparse.ArgumentParser(prog="mise run ghidra-project", description=__doc__)
    cli.add_argument("board", choices=stock.DECODED_BOARDS)
    cli.add_argument(
        "decoded_image", type=Path, help="decoded stock image for the board"
    )
    cli.add_argument("project_dir", type=Path, help="new directory outside Git and jj")
    cli.add_argument(
        "--convention",
        choices=COMPILER_SPECS,
        help="program's default calling convention (omit for the module default)",
    )
    args = cli.parse_args(argv)
    try:
        path = create_project(
            args.board, args.decoded_image, args.project_dir, args.convention
        )
    except (ValueError, OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"ghidra-project: {error}", file=sys.stderr)
        return 1
    print(f"Open {path} with 'mise exec -- ghidraRun'.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
