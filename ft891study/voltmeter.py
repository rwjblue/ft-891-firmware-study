"""Reproduce one pinned, published C feature. No arbitrary patches or device access."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import BadZipFile, ZipFile

from . import stock
from .h8cc import binutils, display_objects

PIN = "80c6c2838abe86ac4e0b9ad85d46b2265f705943"
PATCH = "patches/ft891_voltmeter.patch.json"
SOURCE_DIGESTS = Path(__file__).resolve().parents[1] / "data/voltmeter-source.sha256"
# Full decoded images (upstream), and independently reproduced SFL wrappers.
EXPECTED = {
    "MAIN": (
        "6a47ab4f3e428a2e0f745cb974fb25b6efe13be280efa9377b74fd00e5542fae",
        "0bcc75f6ac5ab75f72107e5332c3c4a28f39d7382302fcc2580449fe982a651c",
    ),
    "PANEL": (
        "dbff9e00b344f798cd8950f54e3a8d809ae337df4a625a6f96fecdc59f93ef08",
        "83aea0f3c43df387469b975b55c098bb020b63985958685aadbc154b146d6a3f",
    ),
}


def checked(path, expected):
    got = hashlib.sha256(path.read_bytes()).hexdigest()
    if got != expected:
        raise ValueError(f"{path.name}: SHA-256 mismatch (got {got})")
    return got


def pinned_file(checkout, name):
    hashes = dict(
        line.split(maxsplit=1)[::-1] for line in SOURCE_DIGESTS.read_text().splitlines()
    )
    data = subprocess.check_output(
        [
            "git",
            "--no-replace-objects",
            "-C",
            checkout,
            "cat-file",
            "blob",
            f"{PIN}:{name}",
        ]
    )
    if hashlib.sha256(data).hexdigest() != hashes[name]:
        raise ValueError(f"{name}: source SHA-256 mismatch")
    return data


def source_tree(checkout, tmp):
    # Only export the ten audited compiler, verifier and packager inputs.
    for line in SOURCE_DIGESTS.read_text().splitlines():
        _, name = line.split(maxsplit=1)
        data = pinned_file(checkout, name)
        dest = tmp / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)


def bind_release_region(regions, blob):
    # Retain the published layout; only a byte-identical linked result is admissible.
    matches = [r for r in regions if bytes.fromhex(r["hex"]) == blob]
    if len(matches) != 1:
        raise ValueError("linked region is not a unique byte-for-byte release match")
    matches[0]["hex"] = blob.hex()
    return {"bytes": len(blob), "sha256": hashlib.sha256(blob).hexdigest()}


def linked_regions(tree, bindir, docker):
    src = tree / "patch-src" / "voltmeter"
    compiler = ["h8300-linux-gnu-gcc"]
    if docker:
        compiler = [
            "docker",
            "run",
            "--pull=never",
            "--rm",
            "--network",
            "none",
            "--read-only",
            "--tmpfs",
            "/tmp",
            "-i",
            docker,
            *compiler,
        ]
    version = subprocess.check_output(
        [*compiler, "-dumpfullversion"], text=True
    ).strip()
    reference, study, evidence = display_objects(tree, src, bindir, docker)
    # Keep the pinned verifier's own link and region checks for both inputs.
    # It receives a compiled relocatable, never a prebuilt release region.
    script = (src / "verify.sh").read_text()
    compile_line = next(
        line for line in script.splitlines() if line.startswith("$GCC ")
    )
    if script.count("2>/dev/null || true") != 2:
        raise ValueError("unexpected upstream verifier")
    strict = script.replace(compile_line, 'cp "$PANEL_OBJECT" "$TMP/panel_volt.o"')
    verifier = src / "verify-strict.sh"
    strict = strict.replace("2>/dev/null || true", "")
    verifier.write_text(
        strict + '\ncp "$TMP/main.bin" "$TMP/panel.bin" "$LINKED_DIR/"\n'
    )
    linked = tree / "linked"
    linked.mkdir()
    env = {
        **os.environ,
        "PATH": f"{bindir}{os.pathsep}{os.environ['PATH']}",
    }
    for label, obj in (("upstream", reference), ("study", study)):
        dest = linked / label
        dest.mkdir()
        subprocess.run(
            ["bash", verifier],
            cwd=src,
            check=True,
            env={**env, "PANEL_OBJECT": str(obj), "LINKED_DIR": str(dest)},
        )
    assembler = subprocess.check_output(
        [bindir / "h8300-elf-as", "--version"], text=True
    )
    layout = json.loads((tree / PATCH).read_bytes())
    measurements = {}
    for board in ("main", "panel"):
        data = (linked / "study" / f"{board}.bin").read_bytes()
        if data != (linked / "upstream" / f"{board}.bin").read_bytes():
            raise ValueError(f"{board}: study and reference links differ")
        measurements[board] = bind_release_region(
            layout["targets"][board]["regions"], data
        )
    built_patch = linked / "voltmeter.json"
    built_patch.write_text(json.dumps(layout))
    return built_patch, {
        "gcc": version,
        "assembler": assembler.splitlines()[0],
        "linked_regions": measurements,
        "panel_renderer": evidence,
    }


def prepare(checkout, zip_path, out, docker):
    if os.path.lexists(out):
        raise ValueError("choose a new output directory; refusing an existing path")
    out = out.resolve()
    if not out.parent.is_dir():
        raise ValueError(
            "choose a new output directory under an existing private directory"
        )
    if any(
        os.path.lexists(p / ".git") or os.path.lexists(p / ".jj") for p in out.parents
    ):
        raise ValueError("output must be outside any Git or jj checkout")
    in_git = subprocess.run(
        ["git", "-C", out.parent, "rev-parse", "--git-dir"],
        capture_output=True,
        text=True,
        env={**os.environ, "LC_ALL": "C"},
        check=False,
    )
    if in_git.returncode == 0:
        raise ValueError("output must be outside any Git checkout")
    if in_git.returncode != 128 or not in_git.stderr.startswith(
        "fatal: not a git repository"
    ):
        raise ValueError("could not verify that the output is outside Git")
    release = stock.profile()
    if not all(ok for ok, _ in stock.inventory(zip_path, release)):
        raise ValueError("expected the exact stock December 2022 ZIP and components")
    bindir = binutils()
    with tempfile.TemporaryDirectory(dir=out.parent) as name:
        tmp = Path(name)
        tree = tmp / "source"
        source_tree(checkout, tree)
        built_patch, build = linked_regions(tree, bindir, docker)
        tool = tmp / "ft891patch"
        # Use the Go pin from the same 891flash contributor setup.
        go = (
            Path(
                subprocess.check_output(
                    ["mise", "where", "go@1.21.13"], text=True
                ).strip()
            )
            / "bin/go"
        )
        subprocess.run(
            [go, "build", "-o", tool, "./cmd/ft891patch"],
            cwd=tree,
            env={
                **os.environ,
                "GOROOT": str(go.parent.parent),
                "CGO_ENABLED": "0",
                "GOENV": "off",
                "GOFLAGS": "",
                "GOWORK": "off",
                "GOPROXY": "off",
                "GOTOOLCHAIN": "local",
            },
            check=True,
        )
        stage = tmp / "result"
        stage.mkdir(mode=0o700)
        report = {
            "feature": "891flash voltmeter 1.0",
            "source": PIN,
            "compiler_check": build,
            "stock_zip_sha256": release["archive"]["sha256"],
            "files": {},
        }
        with ZipFile(zip_path) as z:
            for part in release["component"]:
                board = part["board"]
                if board not in EXPECTED:
                    continue
                filename = part["name"]
                packed = tmp / filename
                (member,) = [
                    m for m in z.namelist() if m.rsplit("/", 1)[-1] == filename
                ]
                packed.write_bytes(z.read(member))
                checked(packed, part["sha256"])
                result = stage / filename
                subprocess.run(
                    [
                        tool,
                        "patch",
                        "-patch",
                        built_patch,
                        "-in",
                        packed,
                        "-out",
                        result,
                    ],
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
                decoded = tmp / (board + ".bin")
                subprocess.run(
                    [tool, "decode", "-in", result, "-out", decoded],
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
                raw_sha, sfl_sha = EXPECTED[board]
                report["files"][filename] = {
                    "decoded_sha256": checked(decoded, raw_sha),
                    "sfl_sha256": checked(result, sfl_sha),
                }
        if set(report["files"]) != {"AH065_M_V0110.SFL", "AH065_P_V0101.SFL"}:
            raise ValueError("expected precisely the MAIN/PANEL pair")
        (stage / "verification.json").write_text(json.dumps(report, indent=2) + "\n")
        # Reserve the destination exclusively only after both results passed.
        out.mkdir(mode=0o700)
        try:
            for p in stage.iterdir():
                p.replace(out / p.name)
        except OSError:
            shutil.rmtree(out)
            raise
    return out


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "upstream",
        type=Path,
        help="891flash Git checkout containing the pinned revision",
    )
    p.add_argument("stock_zip", nargs="?", type=Path)
    p.add_argument(
        "output", nargs="?", type=Path, help="new private directory outside Git"
    )
    p.add_argument(
        "--source-only",
        action="store_true",
        help="verify the two source builds; no stock files, packager or simulator needed",
    )
    p.add_argument(
        "--gcc-image",
        help="local Docker image with the H8 C front end; otherwise use PATH",
    )
    args = p.parse_args()
    if args.source_only and (args.stock_zip or args.output):
        p.error("--source-only does not accept a stock ZIP or output directory")
    if not args.source_only and not (args.stock_zip and args.output):
        p.error("supply the stock ZIP and a new output directory, or use --source-only")
    os.umask(0o077)
    try:
        if args.source_only:
            with tempfile.TemporaryDirectory() as scratch:
                tree = Path(scratch)
                source_tree(args.upstream, tree)
                _, proof = linked_regions(tree, binutils(), args.gcc_image)
                print(json.dumps(proof, indent=2))
        else:
            print(prepare(args.upstream, args.stock_zip, args.output, args.gcc_image))
    except (OSError, ValueError, BadZipFile, subprocess.CalledProcessError) as e:
        p.exit(1, f"reproduce-voltmeter: {e}\n")


if __name__ == "__main__":
    main()
