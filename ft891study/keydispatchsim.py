"""Differentially verify c/key_dispatch.c against stock MAIN 01-10 in H8SX sim."""

import argparse
import os
import shutil
import struct
import subprocess
import tempfile
from itertools import product
from pathlib import Path

from .h8cc import ROOT, binutils
from .stock import read_main

FIXTURE = ROOT / "tests/h8/key_dispatch"
MARKER = b"KDISP-DONE\n"
RECORD_SIZE = 24
INPUT_SIZE = 12

RAM_NAMES = (
    "dial_motion_flags",
    "boot_link_ready_flags",
    "key_event_flags",
    "rx_audio_mute_flags",
    "tx_band_and_1750_flags",
    "quick_dial_rounding_flags",
    "cw_beacon_and_ui_flags",
    "dispatch_state",
    "active_key_code",
    "key_scan_code",
    "key_hold_timer",
)


def build_vectors():
    """Generate an exhaustive differential test suite covering all branches and hooks.

    Every relevant flag bit, dispatch state (0..3 plus out-of-range 0xff), hold
    timer boundary (0, 1, 2, 200), beacon latch combination, teardown flag bits,
    and simulated hook side-effect bitmask is exercised.
    """
    vectors = []

    # 1. State 0 (idle): full product of boot_ready, lockout, key_event_flags
    #    bits 3/2/1/0, beacon bits 1/0, and press hook suppress (2*2*16*4*2 = 512)
    for boot_ready, lockout, ev_low, beacon, hook in product(
        (0x00, 0x08),
        (0x00, 0x80),
        range(16),
        (0x00, 0x01, 0x02, 0x03),
        (0x00, 0x02),
    ):
        vectors.append(
            bytes(
                (
                    0x02,  # dial_motion_flags
                    boot_ready | 0x20,  # preserve unrelated bits
                    ev_low | 0xC0,  # bit 7 + bit 6 present
                    0x0F,  # rx_audio_mute_flags
                    0x07,  # tx_band_and_1750_flags
                    lockout | 0x10,  # quick_dial_rounding_flags
                    beacon | 0x40,  # cw_beacon_and_ui_flags
                    0,  # dispatch_state = 0
                    0x11,  # active_key_code (distinct from scan code)
                    0x2A,  # key_scan_code
                    0x55,  # key_hold_timer
                    hook,
                )
            )
        )

    # 2. State 1 (single key held): full product of tick bit 1, key_event_flags
    #    bits 3/2/1/0, hold_timer (0, 1, 2, 200), and short_release/multi_press
    #    hook suppress flags (2*16*4*4 = 512)
    for tick, ev_low, timer, hook in product(
        (0x00, 0x02),
        range(16),
        (0, 1, 2, 200),
        (0x00, 0x01, 0x04, 0x05),
    ):
        vectors.append(
            bytes(
                (
                    tick | 0x04,
                    0x08,
                    ev_low | 0xD0,  # bits 7, 6, 4 set to verify exact clear masks
                    0xFF,
                    0xFF,
                    0x55,  # includes bit 4 teardown flag
                    0xAA,
                    1,  # dispatch_state = 1
                    0x03,
                    0x09,
                    timer,
                    hook,
                )
            )
        )

    # 3. State 2 (multi-key / wait release): full product of key_event_flags
    #    bits 3/2/1/0 and teardown bit patterns (16*4 = 64)
    for ev_low, td_bits in product(
        range(16),
        (0x00, 0x40, 0x80, 0xC0),
    ):
        vectors.append(
            bytes(
                (
                    0x02,
                    0x08,
                    ev_low | td_bits | 0x10,
                    0x3C,
                    0x13,
                    0x90,
                    0x03,
                    2,  # dispatch_state = 2
                    0x01,
                    0x04,
                    0x77,
                    0x00,
                )
            )
        )

    # 4. Out-of-range states (3, 4, 255): must return immediately after debounce+edge_scan
    for state in (3, 4, 255):
        vectors.append(
            bytes(
                (
                    0x02,
                    0x08,
                    0xCF,
                    0x0F,
                    0x07,
                    0x10,
                    0x02,
                    state,
                    0x01,
                    0x02,
                    0x01,
                    0x07,
                )
            )
        )

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(rc, stdout, expected_count):
    if rc != 37 or not stdout.endswith(MARKER):
        raise ValueError(
            f"key_dispatch H8 sim failed (rc={rc}, marker={stdout.endswith(MARKER)})"
        )
    payload = stdout[: -len(MARKER)]
    if len(payload) != expected_count * RECORD_SIZE:
        raise ValueError(
            f"unexpected record payload length {len(payload)}; "
            f"expected {expected_count * RECORD_SIZE}"
        )
    return [payload[i : i + RECORD_SIZE] for i in range(0, len(payload), RECORD_SIZE)]


def run_host_oracle(vectors, workdir):
    cc = os.environ.get("CC", "cc")
    exe = workdir / "key_dispatch_oracle"
    subprocess.run(
        [
            cc,
            "-std=c99",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-pedantic",
            "-O2",
            f"-I{ROOT / 'c'}",
            str(ROOT / "c/key_dispatch.c"),
            str(ROOT / "tests/key_dispatch_test.c"),
            "-o",
            str(exe),
        ],
        check=True,
    )
    proc = subprocess.run(
        [str(exe), "--batch"],
        input=b"".join(vectors),
        capture_output=True,
        check=True,
    )
    if len(proc.stdout) != len(vectors) * RECORD_SIZE:
        raise ValueError(
            f"host oracle returned {len(proc.stdout)} bytes; "
            f"expected {len(vectors) * RECORD_SIZE}"
        )
    return [
        proc.stdout[i : i + RECORD_SIZE]
        for i in range(0, len(proc.stdout), RECORD_SIZE)
    ]


def format_record(rec):
    ram = ", ".join(f"{name}=0x{rec[i]:02x}" for i, name in enumerate(RAM_NAMES))
    cnt = rec[11]
    evs = list(rec[12 : 12 + min(cnt, 12)])
    return f"RAM({ram}) events({cnt})={evs}"


def run(sim, main_path):
    image = read_main(main_path)
    b = binutils()
    vectors = build_vectors()
    with tempfile.TemporaryDirectory() as scratch:
        t = Path(scratch)
        (t / "main.bin").write_bytes(image)
        (t / "vectors.bin").write_bytes(pack_vectors(vectors))

        def assemble(src, dst):
            subprocess.run(
                [str(b / "h8300-elf-as"), "-o", str(t / dst), str(src)],
                cwd=t,
                check=True,
            )

        assemble(FIXTURE / "stock.s", "stock.o")
        assemble(FIXTURE / "runner.s", "runner.o")
        elf = t / "key_dispatch.elf"
        subprocess.run(
            [
                str(b / "h8300-elf-ld"),
                "-m",
                "h8300sxelf",
                "-T",
                str(FIXTURE / "stock.x"),
                "-e",
                "_start",
                "-o",
                str(elf),
                str(t / "runner.o"),
                str(t / "stock.o"),
            ],
            check=True,
        )
        proc = subprocess.run(
            [str(sim), "--h8300sx", str(elf)],
            capture_output=True,
            check=False,
            timeout=60,
        )
        stock_recs = parse_records(proc.returncode, proc.stdout, len(vectors))
        model_recs = run_host_oracle(vectors, t)

        for idx, (vec, got, want) in enumerate(
            zip(vectors, stock_recs, model_recs, strict=True)
        ):
            if got != want:
                raise ValueError(
                    f"mismatch at vector {idx} (input={vec.hex()}):\n"
                    f"  stock H8SX: {format_record(got)}\n"
                    f"  C model:    {format_record(want)}"
                )

    print(
        f"H8SX key_dispatch: {len(vectors)} differential vectors matched "
        f"(all 11 RAM bytes + ordered callee trace bit-for-bit identical)"
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--sim",
        type=Path,
        default=shutil.which("h8300-elf-run"),
        help="GNU H8 simulator (default: mise -E sim)",
    )
    p.add_argument(
        "--main",
        type=Path,
        required=True,
        help="verified decoded stock MAIN 01-10 image (AH065_M_V0110.bin)",
    )
    args = p.parse_args()
    if not args.sim:
        p.error("use mise -E h8 -E sim or supply --sim /path/to/h8300-elf-run")
    try:
        run(Path(args.sim).resolve(), args.main)
    except (ValueError, OSError, subprocess.SubprocessError) as e:
        p.exit(1, f"key-dispatch-sim: {e}\n")


if __name__ == "__main__":
    main()
