"""Differentially verify c/vfo_swap.c against stock MAIN 01-10 in H8SX sim."""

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

FIXTURE = ROOT / "tests/h8/vfo_swap"
MARKER = b"VFOSWPDONE\n"
INPUT_SIZE = 24
RECORD_SIZE = 36

SLICES = (
    ("vfo_flush_mf.local", 0x002992, 0x002A42),  # 176 B
    ("vfo_save_and_flush.local", 0x002B72, 0x002D1C),  # 426 B
    ("vfo_calc_band.local", 0x002E40, 0x002EE0),  # 160 B
    ("vfo_swap_raw.local", 0x003AE0, 0x003B00),  # 32 B
    ("vfo_swap_ab.local", 0x007046, 0x0070FA),  # 180 B
)

OP_CALC_BAND = 0
OP_SWAP_RAW = 1
OP_SAVE_ACTIVE = 2
OP_FLUSH = 3
OP_SWAP_AB = 4


def _vec(
    op,
    *,
    dial=0,
    synth=0,
    temp_tx=0,
    qdial=0,
    cw_edit=0,
    scan=0,
    list_scr=0,
    atas=0,
    mem_mode=0,
    home_mt=0,
    split=0,
    band_idx=0x53,
    field_off=0x11,
    data_byte=0x42,
    cond=0x01,
    home_addr=0x2300,
    mem_addr=0x2800,
    seed_a=0x10,
    seed_b=0x90,
):
    return struct.pack(
        ">16BHHBBBB",
        op,
        dial,
        synth,
        temp_tx,
        qdial,
        cw_edit,
        scan,
        list_scr,
        atas,
        mem_mode,
        home_mt,
        split,
        band_idx,
        field_off,
        data_byte,
        cond,
        home_addr,
        mem_addr,
        seed_a,
        seed_b,
        0,
        0,
    )


def build_vectors():
    """Build differential vectors across all 8 VFO swap & FRAM persistence routines."""
    vectors = []

    # 1. vfo_calc_band_fram_addr: all 16 nibble values for both VFO-A and VFO-B (32)
    for synth, band in product((0x00, 0x08), range(16)):
        bidx = band if synth == 0 else (band << 4)
        vectors.append(_vec(OP_CALC_BAND, synth=synth, band_idx=bidx))

    # 2. vfo_swap_records_raw: multiple distinct seed pairs verifying all 90 B swap (4)
    for sa, sb in ((0x00, 0x80), (0x11, 0xAA), (0x55, 0xCC), (0xFE, 0x01)):
        vectors.append(_vec(OP_SWAP_RAW, seed_a=sa, seed_b=sb))

    # 3. vfo_save_active_to_fram: VFO-A/B x home_mt bits x all mem_mode bits x resolve_band C (80)
    mem_modes = (0x00, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x7E)
    for synth, home_mt, mm, cond in product(
        (0x00, 0x08), (0x00, 0x20, 0x80, 0xC0), mem_modes, (0x00, 0x01)
    ):
        if synth == 0x08 and mm not in (0x00, 0x08):
            continue
        vectors.append(
            _vec(
                OP_SAVE_ACTIVE,
                synth=synth,
                home_mt=home_mt,
                mem_mode=mm,
                cond=cond,
                band_idx=0x74,
                field_off=0x2B,
                data_byte=0x9E,
            )
        )

    # 4. vfo_flush_to_fram (including mode_and_freq_a/b & save_mode_and_freq_to_fram):
    #    VFO-A/B x split x dirty bits (clean, mf-only, full, both) x home_mt bit 5 x mem_modes (216)
    for synth, split, dial, home_mt, mm in product(
        (0x00, 0x08),
        (0x00, 0x80),
        (0x00, 0x40, 0x80, 0x10, 0x20, 0xF0),
        (0x00, 0x20),
        (0x00, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40),
    ):
        # Skip redundant clean/wrong-VFO dirty combos where only 1 representative is needed
        if home_mt == 0x20 and mm not in (0x00, 0x08):
            continue
        vectors.append(
            _vec(
                OP_FLUSH,
                synth=synth,
                split=split,
                dial=dial,
                home_mt=home_mt,
                mem_mode=mm,
            )
        )

    # 5. vfo_swap_a_b: every guard bit, scan stop, and full two-sided swap across split/dirty/mode (31)
    vectors.append(_vec(OP_SWAP_AB, cond=0x02))  # band_step_ready blocked (Z=0)
    vectors.append(_vec(OP_SWAP_AB, atas=0x20))
    vectors.append(_vec(OP_SWAP_AB, cw_edit=0x80))
    vectors.append(_vec(OP_SWAP_AB, list_scr=0x80))
    vectors.append(_vec(OP_SWAP_AB, qdial=0x40))
    vectors.append(_vec(OP_SWAP_AB, temp_tx=0x01))
    vectors.append(_vec(OP_SWAP_AB, scan=0x80))  # scan_stop early exit
    for split, dial, mm in product(
        (0x00, 0x80), (0x00, 0x10, 0x20, 0x40, 0x80, 0xF0), (0x00, 0x08)
    ):
        vectors.append(_vec(OP_SWAP_AB, split=split, dial=dial, mem_mode=mm))

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(returncode, stdout, expected_count):
    if returncode != 37:
        raise ValueError(f"simulator exited with {returncode}, expected 37")
    if not stdout.endswith(MARKER):
        raise ValueError("simulator output missing VFOSWPDONE marker")
    body = stdout[: -len(MARKER)]
    expected_bytes = expected_count * RECORD_SIZE
    if len(body) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} record bytes, got {len(body)}")
    return [body[i : i + RECORD_SIZE] for i in range(0, expected_bytes, RECORD_SIZE)]


HOST_DRIVER_C = r"""
#include "vfo_swap.h"
#include <stdio.h>

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(((uint16_t)p[0] << 8) | p[1]); }
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }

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
        uint8_t v[24], rec[36];
        struct vfo_swap_input in;
        struct vfo_swap_result out;
        int k;
        if (fread(v, 1, 24, f) != 24) return 2;
        in.op = v[0];
        in.dial_motion_flags = v[1];
        in.vfo_synth_flags = v[2];
        in.vfo_temp_and_tx_flags = v[3];
        in.quick_dial_rounding_flags = v[4];
        in.cw_edit_and_list_flags = v[5];
        in.scan_status_flags = v[6];
        in.panel_list_screen_flags = v[7];
        in.atas_active_and_tx_flags = v[8];
        in.vfo_memory_mode_flags = v[9];
        in.vfo_home_and_mt_flags = v[10];
        in.proc_eq_and_split_flags = v[11];
        in.vfo_band_indices = v[12];
        in.field_offset = v[13];
        in.data_byte = v[14];
        in.cond_flags = v[15];
        in.home_fram_addr = rd16(v + 16);
        in.mem_fram_addr = rd16(v + 18);
        in.vfo_a_seed = v[20];
        in.vfo_b_seed = v[21];
        vfo_swap_step(&in, &out);
        wr16(rec + 0, out.ret_r4);
        wr16(rec + 2, out.fram_write_addr);
        rec[4] = out.fram_write_byte;
        rec[5] = out.dial_motion_flags;
        rec[6] = out.vfo_synth_flags;
        rec[7] = out.vfo_home_and_mt_flags;
        rec[8] = out.records_swapped;
        rec[9] = out.saved_regs_ok;
        rec[10] = out.call_count;
        rec[11] = 0;
        for (k = 0; k < 24; ++k) rec[12 + k] = out.calls[k];
        if (fwrite(rec, 1, 36, stdout) != 36) return 2;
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
            str(ROOT / "c/vfo_swap.c"),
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
    elf = workdir / "vfo_swap_diff.elf"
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
    with tempfile.TemporaryDirectory(prefix="ft891-vfo-swap-") as tmp:
        wd = Path(tmp)
        host = run_host_oracle(vectors, wd)
        stock = run_stock_sim(sim_bin, main_bin, vectors, wd)
    for idx, (v, h, s) in enumerate(zip(vectors, host, stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"mismatch at vector {idx} (op={v[0]} synth=0x{v[2]:02x} dial=0x{v[1]:02x}):\n"
                f"  host : {h[:12].hex()} calls={list(h[12 : 12 + h[10]])}\n"
                f"  stock: {s[:12].hex()} calls={list(s[12 : 12 + s[10]])}"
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
        f"H8SX: vfo_swap C vs stock MAIN 01-10: all {n} differential vectors matched bit-for-bit"
    )


if __name__ == "__main__":
    main()
