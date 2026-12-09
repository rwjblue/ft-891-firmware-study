"""Check real H8 links against a fictional image or a pinned 891flash patch."""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from dataclasses import replace
from pathlib import Path

from ft891study import h8cc
from ft891study import patchbuild as p

FIXTURE = Path(__file__).resolve().parent
PIN = "80c6c2838abe86ac4e0b9ad85d46b2265f705943"


def require(condition, error):
    if not condition:
        raise ValueError(error)


def writes(target):
    return {int(r["offset"], 16): bytes.fromhex(r["hex"]) for r in target["regions"]}


def link_map_symbols(listing):
    return {
        name: int(address, 16)
        for address, name in re.findall(
            r"^[ \t]*(0x[0-9a-fA-F]+)[ \t]+([A-Za-z_][A-Za-z_0-9]*)[ \t]*$",
            listing,
            flags=re.M,
        )
    }


def reject_ram(work, bindir, target):
    for i, (assembly, diagnostic) in enumerate(
        (
            (".data\n.byte 5\n", None),
            (".bss\n.space 2\n", None),
            (".comm _ram,2,2\n", "common symbol"),
            ('.section .rodata.writable,"aw",@progbits\n.byte 7\n', "ROM bytes"),
            ('.section .text.nobits,"ax",@nobits\n.space 4\n', "ROM bytes"),
        )
    ):
        source = work / f"ram{i}.s"
        source.write_text(".h8300sx\n.text\n\trts\n" + assembly, encoding="ascii")
        bad = replace(
            target,
            places=(p.Place(0x40, (source.name,), (), "erased", None),),
            hooks=(),
            edits=(),
            symbols={},
        )
        try:
            p.link_target(bad, work, bindir, None, work / f"reject{i}")
        except subprocess.CalledProcessError as error:
            if diagnostic is not None or error.cmd[0] != bindir / "h8300-elf-ld":
                raise
        except ValueError as error:
            if diagnostic is None or diagnostic not in str(error):
                raise
        else:
            raise ValueError(f"patch accepted RAM input: {assembly.splitlines()[0]}")


def synthetic(work, bindir, gcc_image):
    base = bytearray(b"\xff" * 512)
    base[:4] = b"test"
    base[0x20:0x24] = b"call"
    base[0x28:0x2C] = b"jump"
    base[0x40:0x48] = b"old code"
    base[0x180:0x182] = b"ab"
    image = work / "fictional.bin"
    image.write_bytes(base)
    profile = {
        "component": [
            {
                "board": "MAIN",
                "version": "01-10",
                "name": "fictional.SFL",
                "decoded_bytes": len(base),
                "decoded_sha256": hashlib.sha256(base).hexdigest(),
            }
        ]
    }
    spec = p.read_spec(FIXTURE / "patch.toml", profile=profile)
    target = spec.targets["main"]
    link = work / "link"
    linked = {"main": p.link_target(target, spec.root, bindir, gcc_image, link)}
    doc = p.patch_document(spec, linked, p.read_images([image], spec))["targets"][
        "main"
    ]
    regions = writes(doc)

    symbols = link_map_symbols((link / "linked.map").read_text())
    for hook in target.hooks:
        opcode = {"jsr": 0x5E, "jmp": 0x5A}[hook.insn]
        expected = bytes([opcode]) + symbols[hook.symbol].to_bytes(3, "big")
        require(
            regions[hook.address] == expected,
            f"hook {hook.address:#x} disagrees with link map",
        )

    flat = work / "flat.bin"
    subprocess.run(
        [
            bindir / "h8300-elf-objcopy",
            "--gap-fill=0xff",
            "-O",
            "binary",
            link / "linked.elf",
            flat,
        ],
        check=True,
    )
    blob = flat.read_bytes()
    start = 0x20  # The first hook is the lowest address in the ELF.
    for place in target.places:
        code = regions[place.address]
        offset = place.address - start
        require(
            code == blob[offset : offset + len(code)],
            f"place {place.address:#x} disagrees with objcopy",
        )
    table = symbols["_fixture_words"] - start
    require(
        blob[table : table + 8] == bytes.fromhex("123456789abcdef0"),
        "missing C read-only table",
    )

    applied = bytearray(base)
    for row in doc["regions"]:
        offset = int(row["offset"], 16)
        end = offset + len(regions[offset])
        require(
            bytes.fromhex(row["expect"]) == applied[offset:end], "wrong expect bytes"
        )
        applied[offset:end] = regions[offset]
    expected = bytearray(base)
    expected[start : start + len(blob)] = blob
    expected[0x180:0x182] = b"\xd0\xc0"
    require(
        applied == expected,
        "patched image disagrees with whole-ELF objcopy and literal edit",
    )
    require(
        doc["result_sha256"] == hashlib.sha256(expected).hexdigest(),
        "wrong result SHA-256",
    )

    reject_ram(work, bindir, target)
    compiler = ["h8300-linux-gnu-gcc", "-dumpfullversion"]
    if gcc_image:
        compiler = [
            "docker",
            "run",
            "--pull=never",
            "--rm",
            "--network",
            "none",
            "--read-only",
            gcc_image,
            *compiler,
        ]
    version = subprocess.check_output(compiler, text=True).strip()
    print(f"H8 GCC {version}: placements, both hooks and full fictional image match")


def upstream(work, bindir, checkout):
    inputs = {}
    manifest = h8cc.ROOT / "data/ifshift-source.sha256"
    for line in manifest.read_text().splitlines():
        expected, name = line.split(maxsplit=1)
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
        require(
            hashlib.sha256(data).hexdigest() == expected, f"{name}: SHA-256 mismatch"
        )
        inputs[Path(name).name] = data
    (work / "ifshift_preserve.s").write_bytes(inputs["ifshift_preserve.s"])
    spec = p.read_spec(shutil.copyfile(FIXTURE / "ifshift.toml", work / "ifshift.toml"))
    linked = {
        "main": p.link_target(
            spec.targets["main"], spec.root, bindir, None, work / "link"
        )
    }
    built = p.patch_document(spec, linked, {})["targets"]["main"]
    released = json.loads(inputs["ft891_ifshift_preserve.patch.json"])["targets"][
        "main"
    ]
    for key in ("base_name", "base_size", "base_sha256"):
        require(
            built[key] == released[key],
            f"IF-shift {key} disagrees with the published patch",
        )
    require(
        writes(built) == writes(released),
        "IF-shift regions disagree with the published patch",
    )
    print(
        "IF-shift: 86-byte placement and both jsr hooks match 891flash (no C compiler)"
    )


def main():
    cli = argparse.ArgumentParser(prog="mise run test-patch", description=__doc__)
    mode = cli.add_mutually_exclusive_group()
    mode.add_argument(
        "--gcc-image", help="local H8 GCC Docker image for the fictional build"
    )
    mode.add_argument(
        "--upstream",
        type=Path,
        help="891flash checkout; test IF-shift with binutils only",
    )
    args = cli.parse_args()
    try:
        bindir = h8cc.binutils()
        with tempfile.TemporaryDirectory(prefix="ft891-test-patch-") as temp:
            if args.upstream is None:
                synthetic(Path(temp), bindir, args.gcc_image)
            else:
                upstream(Path(temp), bindir, args.upstream)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        cli.exit(1, f"test-patch: {error}\n")


if __name__ == "__main__":
    main()
