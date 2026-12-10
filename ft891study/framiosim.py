"""Differentially verify c/fram_io.c against stock MAIN 01-10 in H8SX sim."""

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

FIXTURE = ROOT / "tests/h8/fram_io"
MARKER = b"FRAM-DONE!\n"
INPUT_SIZE = 24
RECORD_SIZE = 140
MAX_EVENTS = 28

SLICE_START = 0x003762
SLICE_END = 0x003988  # 550 bytes: fram_read_byte .. fram_spi_read_byte

OP_READ_BYTE = 0
OP_READ_BLOCK = 1
OP_WRITE_BYTE = 2
OP_WRITE_BLOCK = 3
OP_SPI_WRITE_BYTE = 4
OP_SPI_READ_BYTE = 5


def _vec(op, count, addr, ier_init, pfdr_init, r0h_init, data):
    payload = bytes(data).ljust(16, b"\x00")[:16]
    return (
        struct.pack(">BBHBBBB", op, count, addr, ier_init, pfdr_init, r0h_init, 0)
        + payload
    )


def build_vectors():
    """Build 768 differential vectors covering all 6 FRAM SPI driver routines."""
    vectors = []

    # 1. Exhaustive 256 byte values through fram_spi_write_byte (256)
    for b in range(256):
        vectors.append(_vec(OP_SPI_WRITE_BYTE, 1, 0x0000, 0x04, 0xF9, 0x77, [b]))

    # 2. Exhaustive 256 byte values through fram_spi_read_byte (256)
    for b in range(256):
        vectors.append(_vec(OP_SPI_READ_BYTE, 1, 0x0000, 0x04, 0xF9, 0x77, [b]))

    # 3. fram_read_byte: addresses x IER x PFDR x byte patterns (64)
    addrs_single = (0x0000, 0x00FF, 0x0100, 0x5800, 0x5804, 0x7FFF, 0xFFFE, 0xFFFF)
    for addr, ier, pfdr, val in product(
        addrs_single, (0x00, 0xFF), (0x09, 0xF9), (0x00, 0xA5)
    ):
        vectors.append(_vec(OP_READ_BYTE, 1, addr, ier, pfdr, 0x33, [val]))

    # 4. fram_write_byte: addresses x IER x PFDR x byte patterns (64)
    for addr, ier, pfdr, val in product(
        addrs_single, (0x00, 0xFF), (0x09, 0xF9), (0x55, 0xFF)
    ):
        vectors.append(_vec(OP_WRITE_BYTE, 1, addr, ier, pfdr, 0xCC, [val]))

    # 5. fram_read_block: lengths 1..16 x 4 (addr, ier, pfdr) profiles (64)
    block_profiles = (
        (0x0000, 0x04, 0x09),
        (0x5800, 0x00, 0xF9),
        (0xFFF8, 0xFB, 0xA9),
        (0xFFFF, 0xFF, 0x59),
    )
    for length, (addr, ier, pfdr) in product(range(1, 17), block_profiles):
        data = bytes((0x10 * i + length) & 0xFF for i in range(16))
        vectors.append(_vec(OP_READ_BLOCK, length, addr, ier, pfdr, 0x12, data))

    # 6. fram_write_block: lengths 1..16 x 4 (addr, ier, pfdr) profiles (64)
    for length, (addr, ier, pfdr) in product(range(1, 17), block_profiles):
        data = bytes((0xF0 - 0x0D * i + length) & 0xFF for i in range(16))
        vectors.append(_vec(OP_WRITE_BLOCK, length, addr, ier, pfdr, 0x34, data))

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(returncode, stdout, expected_count):
    if returncode != 37:
        raise ValueError(f"simulator exited with {returncode}, expected 37")
    if not stdout.endswith(MARKER):
        raise ValueError("simulator output missing FRAM-DONE! marker")
    body = stdout[: -len(MARKER)]
    expected_bytes = expected_count * RECORD_SIZE
    if len(body) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} record bytes, got {len(body)}")
    return [body[i : i + RECORD_SIZE] for i in range(0, expected_bytes, RECORD_SIZE)]


HOST_DRIVER_C = r"""
#include "fram_io.h"
#include <stdio.h>
#include <stdlib.h>

static uint16_t rd16(const uint8_t *p) {
    return (uint16_t)(((uint16_t)p[0] << 8) | p[1]);
}
static void wr16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v >> 8);
    p[1] = (uint8_t)(v & 0xFFu);
}

int main(int argc, char **argv) {
    FILE *f;
    uint8_t hdr[4];
    uint32_t count, i;
    if (argc != 2) return 2;
    f = fopen(argv[1], "rb");
    if (!f) return 2;
    if (fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        uint8_t v[24], rec[140];
        struct fram_io_input in;
        struct fram_io_result out;
        int k;
        if (fread(v, 1, 24, f) != 24) return 2;
        in.op = v[0];
        in.count = v[1];
        in.addr = rd16(v + 2);
        in.ier_init = v[4];
        in.pfdr_init = v[5];
        in.r0h_init = v[6];
        for (k = 0; k < 16; ++k) in.data[k] = v[8 + k];
        fram_io_step(&in, &out);
        rec[0] = out.ret_r0l;
        rec[1] = out.final_ier;
        rec[2] = out.final_pfdr;
        rec[3] = out.wdog_count;
        wr16(rec + 4, out.final_r1);
        wr16(rec + 6, out.final_r2);
        wr16(rec + 8, out.er3_delta);
        rec[10] = out.saved_regs_ok;
        rec[11] = out.event_count;
        for (k = 0; k < 16; ++k) rec[12 + k] = out.dst_buf[k];
        for (k = 0; k < 28; ++k) {
            rec[28 + 4 * k + 0] = out.events[k].kind;
            rec[28 + 4 * k + 1] = out.events[k].byte_val;
            rec[28 + 4 * k + 2] = out.events[k].pfdr;
            rec[28 + 4 * k + 3] = out.events[k].ier;
        }
        if (fwrite(rec, 1, 140, stdout) != 140) return 2;
    }
    fclose(f);
    return 0;
}
"""


def run_host_oracle(vectors, workdir):
    vec_file = workdir / "vectors.local"
    vec_file.write_bytes(pack_vectors(vectors))
    driver_c = workdir / "host_driver.c"
    driver_c.write_text(HOST_DRIVER_C)
    exe = workdir / "host_driver"
    cc = os.environ.get("CC", "cc")
    subprocess.run(
        [
            cc,
            "-std=c99",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-O2",
            f"-I{ROOT / 'c'}",
            str(ROOT / "c/fram_io.c"),
            str(driver_c),
            "-o",
            str(exe),
        ],
        check=True,
    )
    out = subprocess.run(
        [str(exe), str(vec_file)], capture_output=True, check=True
    ).stdout
    expected = len(vectors) * RECORD_SIZE
    if len(out) != expected:
        raise ValueError(f"host oracle returned {len(out)} bytes, expected {expected}")
    return [out[i : i + RECORD_SIZE] for i in range(0, expected, RECORD_SIZE)]


def run_stock_sim(sim_bin, main_bin, vectors, workdir):
    image = read_main(main_bin)
    (workdir / "fram_io.local").write_bytes(image[SLICE_START:SLICE_END])
    (workdir / "vectors.local").write_bytes(pack_vectors(vectors))
    b = binutils()
    subprocess.run(
        [
            b / "h8300-elf-as",
            "-I",
            str(workdir),
            str(FIXTURE / "stock.s"),
            "-o",
            str(workdir / "stock.o"),
        ],
        check=True,
    )
    subprocess.run(
        [
            b / "h8300-elf-as",
            "-I",
            str(workdir),
            str(FIXTURE / "runner.s"),
            "-o",
            str(workdir / "runner.o"),
        ],
        check=True,
    )
    elf = workdir / "fram_io_diff.elf"
    subprocess.run(
        [
            b / "h8300-elf-ld",
            "-m",
            "h8300sxelf",
            "-T",
            str(FIXTURE / "stock.x"),
            str(workdir / "stock.o"),
            str(workdir / "runner.o"),
            "-o",
            str(elf),
        ],
        check=True,
    )
    res = subprocess.run(
        [str(sim_bin), "--h8300sx", str(elf)], capture_output=True, check=False
    )
    return parse_records(res.returncode, res.stdout, len(vectors))


def compare(sim_bin, main_bin):
    vectors = build_vectors()
    with tempfile.TemporaryDirectory(prefix="ft891-fram-io-") as tmp:
        wd = Path(tmp)
        host = run_host_oracle(vectors, wd)
        stock = run_stock_sim(sim_bin, main_bin, vectors, wd)
    for idx, (v, h, s) in enumerate(zip(vectors, host, stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"mismatch at vector {idx} (op={v[0]} count={v[1]} addr=0x{v[2]:02x}{v[3]:02x}):\n"
                f"  host : {h[:28].hex()} ev={h[28 : 28 + 4 * h[11]].hex()}\n"
                f"  stock: {s[:28].hex()} ev={s[28 : 28 + 4 * s[11]].hex()}"
            )
    return len(vectors)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument(
        "--sim",
        type=Path,
        default=shutil.which("h8300-elf-run"),
        help="GNU H8 simulator (default: mise -E sim)",
    )
    p.add_argument(
        "--main", type=Path, required=True, help="decoded stock MAIN 01-10 binary"
    )
    args = p.parse_args()
    if not args.sim:
        p.error("use mise -E sim or supply --sim /path/to/h8300-elf-run")
    n = compare(args.sim.resolve(), args.main)
    print(
        f"H8SX: fram_io C vs stock MAIN 01-10: all {n} differential vectors matched bit-for-bit"
    )


if __name__ == "__main__":
    main()
