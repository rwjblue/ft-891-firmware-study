"""Test H8 C against optional stock CW routines and the fixed PANEL display release."""

import argparse
import json
import shutil
import struct
import subprocess
import tempfile
from pathlib import Path

from .cw import CODE_RANGES, width_readings
from .h8cc import ROOT, binutils, compile_c, display_objects
from .stock import read_main
from .voltmeter import PATCH, bind_release_region, pinned_file


def run(sim, main, docker, upstream):
    b = binutils()
    with tempfile.TemporaryDirectory() as scratch:
        t = Path(scratch)

        def assemble(src, dst):
            subprocess.run([b / "h8300-elf-as", "-o", t / dst, src], cwd=t, check=True)

        def execute(objects, expected=0, panel_regions=None):
            elf = t / "test.elf"
            subprocess.run(
                [
                    b / "h8300-elf-ld",
                    "-m",
                    "h8300sxelf",
                    *(
                        ["-T", ROOT / "tests/h8/display.x"]
                        if panel_regions is not None
                        else ["-Ttext=0x1000"]
                    ),
                    "-e",
                    "_start",
                    "-o",
                    elf,
                    t / "start.o",
                    *[t / o for o in objects],
                ],
                check=True,
            )
            if panel_regions is not None:
                region = t / "test-display.bin"
                subprocess.run(
                    [
                        b / "h8300-elf-objcopy",
                        "-j",
                        ".display",
                        "-O",
                        "binary",
                        elf,
                        region,
                    ],
                    check=True,
                )
                bind_release_region(panel_regions, region.read_bytes())
            rc = subprocess.run(
                [sim, "--h8300sx", elf], check=False, timeout=60
            ).returncode
            if rc != expected:
                raise ValueError(f"simulator returned {rc}; expected {expected}")

        assemble(ROOT / "tests/h8/start.s", "start.o")
        # Don't let a simulator that always exits zero certify successful tests.
        fail = t / "exit37.s"
        fail.write_text(".h8300sx\n.text\n.global _main\n_main:\nmov.w #37,r0\nrts\n")
        assemble(fail, "exit37.o")
        execute(["exit37.o"], expected=37)
        assemble(ROOT / "tests/h8/semantics.s", "semantics.o")
        execute(["semantics.o"])
        headers = ("c/cw_width.h",)
        compile_c("c/cw_width.c", t / "selector.o", b, docker, headers=headers)
        compile_c("tests/cw_width_test.c", t / "vectors.o", b, docker, headers=headers)
        execute(["selector.o", "vectors.o"])
        print("H8SX: exit-status control and C self-test passed")
        if main:
            image = read_main(main)
            start, end = CODE_RANGES[0]
            (t / "selector.local").write_bytes(image[start:end])
            # Only the decision following selection, ending before transport.
            (t / "request.local").write_bytes(image[0x1F3F8:0x1F416])
            (t / "widths.local").write_bytes(
                struct.pack(">17H", *width_readings(image)[1])
            )
            assemble(ROOT / "tests/h8/oracle.s", "oracle.o")
            compile_c("tests/h8/compare.c", t / "compare.o", b, docker, headers=headers)
            execute(["selector.o", "oracle.o", "compare.o"])
            print(
                "H8SX: C vs stock: 20,480 selector cases, 16,384 request decisions and all 17 Hz entries matched"
            )
        if upstream:
            for name in ("panel_volt.c", "panel_volt_hook.s"):
                (t / name).write_bytes(
                    pinned_file(upstream, f"patch-src/voltmeter/{name}")
                )
            reference, study, _ = display_objects(t, t, b, docker)
            assemble(t / "panel_volt_hook.s", "hook.o")
            compile_c("tests/h8/overlay.c", t / "display-test.o", b, docker)
            regions = json.loads(pinned_file(upstream, PATCH))["targets"]["panel"][
                "regions"
            ]
            for obj in (reference, study):
                execute(["display-test.o", "hook.o", obj.name], panel_regions=regions)
            print(
                "H8SX: reference and study renderers passed through the byte-verified 254-byte PANEL region; simulated watchdog and flush continuation reached in order"
            )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--sim",
        type=Path,
        default=shutil.which("h8300-elf-run"),
        help="GNU H8 simulator (default: mise -E sim)",
    )
    p.add_argument("--main", type=Path, help="optional decoded stock MAIN 01-10")
    p.add_argument("--gcc-image", help="local Docker image for the H8 C front end")
    p.add_argument(
        "--voltmeter-source",
        type=Path,
        help="optional 891flash checkout to test both implementations of the fixed PANEL release",
    )
    args = p.parse_args()
    if not args.sim:
        p.error("use mise -E sim or supply --sim /path/to/h8300-elf-run")
    try:
        run(args.sim.resolve(), args.main, args.gcc_image, args.voltmeter_source)
    except (ValueError, OSError, subprocess.SubprocessError) as e:
        p.exit(1, f"h8-test: {e}\n")


if __name__ == "__main__":
    main()
