"""Import a verified decoded MAIN or PANEL image into a new private Ghidra project."""

import argparse
import os
import subprocess
import sys
import tempfile
import tomllib
from dataclasses import dataclass
from pathlib import Path

from . import splashdelivery, stock

ROOT = Path(__file__).resolve().parents[1]
COMPILER_SPECS = {
    "__stdcall": "default",
    "__regparam2": "__regparam2",
    "__regparam3": "__regparam3",
}


@dataclass(frozen=True)
class InlineDispatcher:
    address: int
    call_sites: int
    out_of_range: str

    def args(self):
        return f"{self.address:#x}", str(self.call_sites), self.out_of_range


@dataclass(frozen=True)
class BoardSettings:
    board: str
    version: str
    language: str
    image_base: int
    setup_script: str
    calling_convention: str
    module: str
    inline_dispatcher: InlineDispatcher | None = None
    non_returning: tuple[int, ...] = ()

    @property
    def key(self):
        return f"{self.board}-{self.version}"

    def allowed_non_returning(self):
        addrs = set(self.non_returning)
        if self.inline_dispatcher is not None:
            addrs.add(self.inline_dispatcher.address)
        return tuple(sorted(addrs))

    def non_returning_arg(self):
        if not self.non_returning:
            return None
        return "--non-returning=" + ",".join(
            f"{addr:#x}" for addr in self.non_returning
        )


def settings_for(board, version=None):
    if version is None:
        version = next(
            c["version"] for c in stock.profile()["component"] if c["board"] == board
        )
    path = ROOT / "data" / "ghidra" / f"{board}-{version}.toml"
    with path.open("rb") as file:
        values = tomllib.load(file)
    if "inline_dispatcher" in values:
        values["inline_dispatcher"] = InlineDispatcher(**values["inline_dispatcher"])
    if "non_returning" in values:
        raw = values["non_returning"]
        if not isinstance(raw, list) or any(
            type(addr) is not int or addr < 0 for addr in raw
        ):
            raise ValueError(f"{path}: non_returning must be a list of addresses")
        if len(set(raw)) != len(raw):
            raise ValueError(f"{path}: duplicate address in non_returning")
        values["non_returning"] = tuple(sorted(raw))
    return BoardSettings(board, version, **values)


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


def run_headless(
    settings, project, work, data, *, convention=None, map_file=None, post=()
):
    launcher = headless()
    board = settings.board
    convention = convention or settings.calling_convention
    spec = COMPILER_SPECS.get(convention, convention)
    project.mkdir(mode=0o700, parents=True)
    checked = work / f"{board}.bin"
    # Import the checked bytes, not a second read of the input path.
    checked.write_bytes(data)
    setup = work / "setup.result"
    log = work / "headless.log"
    config, cache = work / "config", work / "cache"
    config.mkdir()
    cache.mkdir()
    argv = [
        str(launcher),
        str(project),
        board,
        "-import",
        str(checked),
        "-loader",
        "BinaryLoader",
        "-loader-baseAddr",
        f"{settings.image_base:#x}",
        "-processor",
        settings.language,
        "-cspec",
        spec,
        "-scriptPath",
        str(ROOT / "tools" / "ghidra"),
        "-preScript",
        settings.setup_script,
        str(setup),
    ]
    if map_file is not None:
        argv.append(str(map_file))
        if settings.inline_dispatcher is not None:
            argv.extend(settings.inline_dispatcher.args())
    if (nr_arg := settings.non_returning_arg()) is not None:
        argv.append(nr_arg)
    if post:
        argv.extend(["-postScript", *map(str, post), "-max-cpu", "1", "-deleteProject"])
    argv.extend(["-log", str(log)])
    env = {**os.environ, "XDG_CONFIG_HOME": str(config), "XDG_CACHE_HOME": str(cache)}
    if post:
        # Do not echo model warnings or firmware-derived text to the terminal.
        with (work / "console.log").open("wb") as console:
            subprocess.check_call(
                argv, env=env, stdout=console, stderr=subprocess.STDOUT
            )
    else:
        subprocess.check_call(argv, env=env)
    # Headless reports some failures in its log without returning nonzero.
    if not setup.is_file() or setup.read_text() != "PASS\n":
        raise RuntimeError("Ghidra setup did not complete")
    report = log.read_text(errors="replace") if log.is_file() else ""
    if "REPORT: Analysis succeeded for file:" not in report:
        raise RuntimeError("Ghidra did not report analysis success")
    if not post and (
        "REPORT: Save succeeded for:" not in report
        or not (project / f"{board}.gpr").is_file()
        or not (project / f"{board}.rep").is_dir()
    ):
        raise RuntimeError("Ghidra did not save the project")


def create_project(board, image, path, convention=None):
    data = stock.read_decoded(image, board)
    out = splashdelivery.destination(path)
    settings = settings_for(board)
    # Ghidra rejects project paths with dot-prefixed components. Use the final
    # name so Ghidra validates it before delivery.
    with tempfile.TemporaryDirectory(prefix="ft891-ghidra-", dir=out.parent) as tmp:
        work = Path(tmp)
        stage = work / "staging" / out.name
        run_headless(settings, stage, work, data, convention=convention)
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
        help="override the board's default calling convention",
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
