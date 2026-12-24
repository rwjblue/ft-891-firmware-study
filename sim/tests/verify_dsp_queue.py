"""Check MAIN 01-10's DSP queue, DVS replies, deviation and AM/FM GPIO paths on the H8SX core."""

import argparse
import subprocess
import tempfile
from pathlib import Path

from ft891study.simbuild import compile_rust_probe
from ft891study.stock import read_main


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("main_image", type=Path)
    image = read_main(cli.parse_args().main_image)
    for source in (
        "dsp_queue.rs",
        "dvs_setup.rs",
        "dvs_receive.rs",
        "fm_deviation.rs",
        "mode_gpio.rs",
    ):
        run_probe(image, source)


def run_probe(image, source):
    tests = Path(__file__).resolve().parent
    with tempfile.TemporaryDirectory() as tmp:
        exe = Path(tmp) / "probe"
        compile_rust_probe(tests / source, exe)
        subprocess.run([exe], input=image, check=True, timeout=60)


if __name__ == "__main__":
    main()
