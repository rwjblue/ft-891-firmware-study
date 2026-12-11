"""Differentially verify c/vfo_band_copy.c against stock MAIN 01-10 in H8SX sim."""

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

FIXTURE = ROOT / "tests/h8/vfo_band_copy"
MARKER = b"VBCOPYDONE\n"
INPUT_SIZE = 24
RECORD_SIZE = 32

SLICES = (
    ("vfo_loaders.local", 0x003A52, 0x003AE0),  # 142 B
    ("vfo_copy.local", 0x007100, 0x007258),  # 344 B
    ("select_band.local", 0x00B004, 0x00B1E2),  # 478 B
)

OP_LOAD_RX = 0
OP_LOAD_OPP = 1
OP_LOAD_A = 2
OP_LOAD_B = 3
OP_COPY_RAW_A_TO_B = 4
OP_COPY_RAW_B_TO_A = 5
OP_COPY_A_TO_B = 6
OP_COPY_B_TO_A = 7
OP_SELECT_BAND = 8


def _vec(
    op,
    *,
    key_evt=0,
    synth=0,
    temp_tx=0,
    qdial=0,
    scan=0,
    atas=0,
    mem_mode=0,
    split=0,
    band_idx=0x53,
    target_band=0,
    cond=0x06,
    stack=(0x00, 0x55, 0xAA, 0x24, 0x00, 0x55, 0xAA, 0x24),
    seed_a=0x10,
    seed_b=0x90,
):
    return struct.pack(
        ">24B",
        op,
        key_evt,
        synth,
        temp_tx,
        qdial,
        scan,
        atas,
        mem_mode,
        split,
        band_idx,
        target_band,
        cond,
        stack[0],
        stack[1],
        stack[2],
        stack[3],
        stack[4],
        stack[5],
        stack[6],
        stack[7],
        seed_a,
        seed_b,
        0,
        0,
    )


def build_vectors():
    """Build differential vectors across loaders, raw copies, A->B/B->A, and band select."""
    vectors = []

    # 1. vfo_load_{rx,opp,a,b} & vfo_copy_record_{a_to_b,b_to_a} (12)
    for op, split in product((OP_LOAD_RX, OP_LOAD_OPP), (0x00, 0x80)):
        vectors.append(_vec(op, split=split, synth=0x08 if split == 0 else 0x00))
    for op, sa, sb in (
        (OP_LOAD_A, 0x11, 0x88),
        (OP_LOAD_A, 0x33, 0xAA),
        (OP_LOAD_B, 0x11, 0x88),
        (OP_LOAD_B, 0x33, 0xAA),
        (OP_COPY_RAW_A_TO_B, 0x12, 0x90),
        (OP_COPY_RAW_A_TO_B, 0x55, 0xCC),
        (OP_COPY_RAW_B_TO_A, 0x12, 0x90),
        (OP_COPY_RAW_B_TO_A, 0x55, 0xCC),
    ):
        vectors.append(_vec(op, seed_a=sa, seed_b=sb))

    # 2. vfo_copy_a_to_b & vfo_copy_b_to_a: all 5 guards + 4 plain/split refresh paths (18)
    for op in (OP_COPY_A_TO_B, OP_COPY_B_TO_A):
        vectors.append(_vec(op, qdial=0x40))
        vectors.append(_vec(op, temp_tx=0x01))
        vectors.append(_vec(op, cond=0x01))  # band_step_ready blocked
        vectors.append(_vec(op, atas=0x20))
        vectors.append(_vec(op, scan=0x80))
        for split, plain_c in product((0x00, 0x80), (0x00, 0x02)):
            vectors.append(_vec(op, split=split, cond=plain_c))

    # 3. vfo_select_band: all memory-mode exits x get_active_mem carry (16)
    for mm, mem_c in product(
        (0x00, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x7E), (0x00, 0x04)
    ):
        vectors.append(
            _vec(
                OP_SELECT_BAND,
                mem_mode=mm,
                cond=mem_c,
                band_idx=0x53,
                target_band=7,
            )
        )

    # 4. vfo_select_band: different-band switches for VFO-A and VFO-B across bands 0..12 (26)
    for synth, target in product((0x00, 0x08), range(13)):
        cur = (target + 1) % 13
        bidx = cur if synth == 0 else (cur << 4)
        vectors.append(
            _vec(OP_SELECT_BAND, synth=synth, band_idx=bidx, target_band=target)
        )

    # 5. vfo_select_band: same-band stack cycling (0->1->2->0, 3->0) for all 13 bands x VFO-A/B x 4 slots (104)
    for synth, band, slot_val in product((0x00, 0x08), range(13), range(4)):
        bidx = band if synth == 0 else (band << 4)
        byte_idx = (band >> 2) + (0 if synth == 0 else 4)
        shift = (band & 3) * 2
        stk = [0xAA] * 8
        stk[byte_idx] = (0xAA & ~(0x03 << shift)) | (slot_val << shift)
        vectors.append(
            _vec(
                OP_SELECT_BAND,
                synth=synth,
                band_idx=bidx,
                target_band=band,
                stack=tuple(stk),
            )
        )

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(returncode, stdout, expected_count):
    if returncode != 37:
        raise ValueError(f"simulator exited with {returncode}, expected 37")
    if not stdout.endswith(MARKER):
        raise ValueError("simulator output missing VBCOPYDONE marker")
    body = stdout[: -len(MARKER)]
    expected_bytes = expected_count * RECORD_SIZE
    if len(body) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} record bytes, got {len(body)}")
    return [body[i : i + RECORD_SIZE] for i in range(0, expected_bytes, RECORD_SIZE)]


HOST_DRIVER_C = r"""
#include "vfo_band_copy.h"
#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
    FILE *f;
    uint8_t hdr[4];
    uint32_t count, i;
    if (argc != 2) return 2;
    f = fopen(argv[1], "rb");
    if (!f || fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        uint8_t v[24], rec[32];
        struct vbc_input in;
        struct vbc_result out;
        int k;
        if (fread(v, 1, 24, f) != 24) return 2;
        in.op = v[0];
        in.key_event_flags = v[1];
        in.vfo_synth_flags = v[2];
        in.vfo_temp_and_tx_flags = v[3];
        in.quick_dial_rounding_flags = v[4];
        in.scan_status_flags = v[5];
        in.atas_active_and_tx_flags = v[6];
        in.vfo_memory_mode_flags = v[7];
        in.proc_eq_and_split_flags = v[8];
        in.vfo_band_indices = v[9];
        in.target_band = v[10];
        in.cond_flags = v[11];
        memcpy(in.band_stack, v + 12, 8);
        in.seed_a = v[20];
        in.seed_b = v[21];
        vfo_band_copy_step(&in, &out);
        memset(rec, 0, sizeof(rec));
        rec[0] = out.key_event_flags;
        rec[1] = out.vfo_synth_flags;
        rec[2] = out.vfo_memory_mode_flags;
        rec[3] = out.vfo_band_indices;
        memcpy(rec + 4, out.band_stack, 8);
        rec[12] = out.work_matches;
        rec[13] = out.copy_state;
        rec[14] = out.saved_regs_ok;
        rec[15] = out.call_count;
        for (k = 0; k < 16; ++k) rec[16 + k] = out.calls[k];
        if (fwrite(rec, 1, 32, stdout) != 32) return 2;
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
            str(ROOT / "c/vfo_band_copy.c"),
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
    for name, start, end in SLICES:
        (workdir / name).write_bytes(image[start:end])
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
    elf = workdir / "vfo_band_copy_diff.elf"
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
    with tempfile.TemporaryDirectory(prefix="ft891-vbc-") as tmp:
        wd = Path(tmp)
        host = run_host_oracle(vectors, wd)
        stock = run_stock_sim(sim_bin, main_bin, vectors, wd)
    for idx, (v, h, s) in enumerate(zip(vectors, host, stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"mismatch at vector {idx} (op={v[0]} synth=0x{v[2]:02x} band=0x{v[10]:02x}):\n"
                f"  host : {h[:16].hex()} calls={list(h[16 : 16 + h[15]])}\n"
                f"  stock: {s[:16].hex()} calls={list(s[16 : 16 + s[15]])}"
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
        f"H8SX: vfo_band_copy C vs stock MAIN 01-10: all {n} differential vectors matched bit-for-bit"
    )


if __name__ == "__main__":
    main()
