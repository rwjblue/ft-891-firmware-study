"""Check MAIN 01-10's DSP queue, DVS replies, deviation and AM/FM GPIO paths on the H8SX core."""

import argparse
import os
import subprocess
import tempfile
from pathlib import Path

from ft891study.stock import read_main


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("main_image", type=Path)
    image = read_main(cli.parse_args().main_image)
    for source in (
        "dsp_queue.c",
        "dvs_setup.c",
        "dvs_receive.c",
        "fm_deviation.c",
        "mode_gpio.c",
    ):
        run_probe(image, source)


def run_probe(image, source):
    tests = Path(__file__).resolve().parent
    core = tests.parent / "core"
    with tempfile.TemporaryDirectory() as tmp:
        exe = Path(tmp) / "probe"
        subprocess.run(
            [
                os.environ.get("CC", "cc"),
                "-std=c99",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-O2",
                "-I",
                core,
                core / "h8sx.c",
                tests / source,
                "-o",
                exe,
            ],
            check=True,
        )
        subprocess.run([exe], input=image, check=True, timeout=60)


if __name__ == "__main__":
    main()
