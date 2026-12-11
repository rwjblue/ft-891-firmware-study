"""Differentially verify c/panel_frame20.c against stock MAIN 01-10 & PANEL 01-01."""

import argparse
import os
import shutil
import struct
import subprocess
import tempfile
from itertools import product
from pathlib import Path

from .h8cc import ROOT, binutils
from .stock import read_decoded, read_main

FIXTURE = ROOT / "tests/h8/panel_frame20"
MAIN_MARKER = b"PF20MDONE!\n"
PANEL_MARKER = b"PF20PDONE!\n"
MAIN_INPUT_SIZE = 16
MAIN_RECORD_SIZE = 16
PANEL_INPUT_SIZE = 16
PANEL_RECORD_SIZE = 28

MAIN_SLICES = (
    ("main_panel_tx.local", 0x02226C, 0x022302),  # 150 B
    ("main_memcmp.local", 0x02A806, 0x02A844),  # 62 B
)

PANEL_SLICES = (
    ("panel_draw_op.local", 0x002496, 0x0024E4),  # 78 B
    ("panel_memcpy.local", 0x007E3A, 0x007E46),  # 12 B
    ("panel_rx_dispatch.local", 0x008E30, 0x0092B4),  # 1,156 B
)

EXPECTED_PANEL_CMD_TABLE = (
    (0x20, 182),
    (0x21, 366),
    (0x40, 384),
    (0x42, 378),
    (0x70, 379),
    (0x71, 100),
    (0x72, 240),
    (0x74, 1),
    (0x31, 1),
    (0x76, 1),
    (0x43, 291),
)


def build_main_vectors():
    """Build MAIN 0x20 TX differential vectors (96)."""
    vecs = []
    # 1. Pace timer x force bit x trigger bit x identical vs changed (16)
    for pace, pforce, trig, same in product((0, 3), (0x00, 0x80), (0x00, 0x01), (0, 1)):
        vecs.append(
            struct.pack(
                ">16B",
                pace,
                pforce,
                trig,
                0x05,
                0x30,
                same,
                0,
                0x11,
                0xA1,
                0xB2,
                0xC3,
                0xD4,
                0,
                0,
                0,
                0,
            )
        )
    # 2. Single-byte change across key payload offsets including dual-tx-meter (168..169)
    #    and voltmeter (180..181) with multiple seeds/aux values (80)
    for off, (seed, a168, a169, a180, a181) in product(
        (0, 1, 19, 40, 100, 167, 168, 169, 180, 181),
        (
            (0x00, 0x00, 0x00, 0x00, 0x00),
            (0x10, 0x01, 0x7F, 0x05, 0x28),
            (0x5A, 0x02, 0xFF, 0x13, 0x88),
            (0xFF, 0x03, 0x80, 0x0C, 0x34),
            (0x21, 0x04, 0x42, 0x0E, 0x01),
            (0x77, 0x05, 0xC0, 0x09, 0x99),
            (0xAA, 0x01, 0x00, 0x10, 0x20),
            (0xC3, 0x02, 0x15, 0x12, 0x00),
        ),
    ):
        vecs.append(
            struct.pack(
                ">16B",
                0,
                0,
                0,
                0x00,
                0x20,
                0,
                off,
                seed,
                a168,
                a169,
                a180,
                a181,
                0,
                0,
                0,
                0,
            )
        )
    return vecs


def build_panel_vectors():
    """Build PANEL 0x20 RX ring-wrap & draw_operating_screen differential vectors (48)."""
    vecs = []
    # 1. Empty ring, splash hold, startup timer nonzero (6)
    for off in (0, 217):
        vecs.append(
            struct.pack(">BBHHBBBBBB4B", 1, 0, 0, off, 0, 0x10, 1, 2, 3, 4, 0, 0, 0, 0)
        )
        vecs.append(
            struct.pack(">BBHHBBBBBB4B", 0, 1, 0, off, 0, 0x20, 5, 6, 7, 8, 0, 0, 0, 0)
        )
        vecs.append(
            struct.pack(
                ">BBHHBBBBBB4B", 0, 0, 10, off, 0, 0x30, 9, 10, 11, 12, 0, 0, 0, 0
            )
        )
    # 2. Full 0x20 RX + draw across ring wrap offsets x payload[19] bit 0 x aux payloads (42)
    ring_offs = (0, 1, 100, 215, 217, 398, 399)
    for off, p19, (seed, a168, a169, a180, a181) in product(
        ring_offs,
        (0x00, 0x01),
        (
            (0x00, 0x00, 0x00, 0x00, 0x00),
            (0x33, 0x02, 0x99, 0x0D, 0x80),
            (0xA5, 0x04, 0xFE, 0x0E, 0x22),
        ),
    ):
        vecs.append(
            struct.pack(
                ">BBHHBBBBBB4B",
                0,
                0,
                0,
                off,
                p19,
                seed,
                a168,
                a169,
                a180,
                a181,
                0,
                0,
                0,
                0,
            )
        )
    return vecs


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(returncode, stdout, expected_count, marker, rec_size):
    if returncode != 37:
        raise ValueError(f"simulator exited with {returncode}, expected 37")
    if not stdout.endswith(marker):
        raise ValueError(f"simulator output missing {marker!r} marker")
    body = stdout[: -len(marker)]
    expected_bytes = expected_count * rec_size
    if len(body) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} record bytes, got {len(body)}")
    return [body[i : i + rec_size] for i in range(0, expected_bytes, rec_size)]


def verify_panel_cmd_tables(panel_image):
    ids = list(panel_image[0x008B7A : 0x008B7A + 11])
    lens = struct.unpack(">11H", panel_image[0x008B86 : 0x008B86 + 22])
    actual = tuple(zip(ids, lens, strict=True))
    if actual != EXPECTED_PANEL_CMD_TABLE:
        raise AssertionError(
            f"PANEL rx_cmd table mismatch:\n  expected: {EXPECTED_PANEL_CMD_TABLE}\n  actual  : {actual}"
        )


HOST_DRIVER_C = r"""
#include "panel_frame20.h"
#include <stdio.h>
#include <string.h>

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(((uint16_t)p[0] << 8) | p[1]); }
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }

int main(int argc, char **argv) {
    FILE *f;
    uint8_t hdr[4];
    uint32_t count, i;
    int is_panel;
    if (argc != 3) return 2;
    is_panel = (strcmp(argv[1], "panel") == 0);
    f = fopen(argv[2], "rb");
    if (!f || fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        if (!is_panel) {
            uint8_t v[16], rec[16];
            struct pf20_main_input in;
            struct pf20_main_result out;
            if (fread(v, 1, 16, f) != 16) return 2;
            in.pace_timer = v[0];
            in.pace_force_flags = v[1];
            in.trigger_flags = v[2];
            in.tx_flags = v[3];
            in.sci5_scr = v[4];
            in.same_as_prev = v[5];
            in.diff_offset = v[6];
            in.seed = v[7];
            in.aux168 = v[8];
            in.aux169 = v[9];
            in.aux180 = v[10];
            in.aux181 = v[11];
            pf20_main_step(&in, &out);
            memset(rec, 0, sizeof(rec));
            rec[0] = out.tx_started;
            rec[1] = out.checksum;
            wr16(rec + 2, out.tx_len);
            rec[4] = out.tx_retries;
            rec[5] = out.trigger_flags;
            rec[6] = out.tx_flags;
            rec[7] = out.sci5_scr;
            rec[8] = out.shadow_aux168;
            rec[9] = out.shadow_aux169;
            rec[10] = out.shadow_aux180;
            rec[11] = out.shadow_aux181;
            rec[12] = out.saved_regs_ok;
            rec[13] = out.stage_called;
            if (fwrite(rec, 1, 16, stdout) != 16) return 2;
        } else {
            uint8_t v[16], rec[28];
            struct pf20_panel_input in;
            struct pf20_panel_result out;
            int k;
            if (fread(v, 1, 16, f) != 16) return 2;
            in.ring_empty = v[0];
            in.splash_hold = v[1];
            in.startup_timer = rd16(v + 2);
            in.ring_start_off = rd16(v + 4);
            in.payload19 = v[6];
            in.seed = v[7];
            in.aux168 = v[8];
            in.aux169 = v[9];
            in.aux180 = v[10];
            in.aux181 = v[11];
            pf20_panel_step(&in, &out);
            memset(rec, 0, sizeof(rec));
            wr16(rec + 0, out.next_ring_off);
            rec[2] = out.screen_id;
            rec[3] = out.status_flags;
            rec[4] = out.payload_ok;
            rec[5] = out.rx_aux168;
            rec[6] = out.rx_aux169;
            rec[7] = out.rx_aux180;
            rec[8] = out.rx_aux181;
            rec[9] = out.saved_regs_ok;
            rec[10] = out.call_count;
            for (k = 0; k < 16; ++k) rec[12 + k] = out.calls[k];
            if (fwrite(rec, 1, 28, stdout) != 28) return 2;
        }
    }
    fclose(f);
    return 0;
}
"""


def run_host_oracle(board, vectors, workdir):
    vec_file = workdir / f"{board}_vectors.local"
    vec_file.write_bytes(pack_vectors(vectors))
    exe = workdir / "host_driver"
    if not exe.exists():
        driver_c = workdir / "host_driver.c"
        driver_c.write_text(HOST_DRIVER_C)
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
                str(ROOT / "c/panel_frame20.c"),
                str(driver_c),
                "-o",
                str(exe),
            ],
            check=True,
        )
    out = subprocess.run(
        [str(exe), board, str(vec_file)], capture_output=True, check=True
    ).stdout
    rec_size = MAIN_RECORD_SIZE if board == "main" else PANEL_RECORD_SIZE
    expected = len(vectors) * rec_size
    if len(out) != expected:
        raise ValueError(f"host oracle returned {len(out)} bytes, expected {expected}")
    return [out[i : i + rec_size] for i in range(0, expected, rec_size)]


def _run_sim(sim_bin, board, image, slices, vectors, workdir):
    for name, start, end in slices:
        (workdir / name).write_bytes(image[start:end])
    (workdir / f"{board}_vectors.local").write_bytes(pack_vectors(vectors))
    b = binutils()
    subprocess.run(
        [
            b / "h8300-elf-as",
            "-I",
            str(workdir),
            str(FIXTURE / f"{board}_stock.s"),
            "-o",
            str(workdir / f"{board}_stock.o"),
        ],
        check=True,
    )
    subprocess.run(
        [
            b / "h8300-elf-as",
            "-I",
            str(workdir),
            str(FIXTURE / f"{board}_runner.s"),
            "-o",
            str(workdir / f"{board}_runner.o"),
        ],
        check=True,
    )
    elf = workdir / f"pf20_{board}.elf"
    subprocess.run(
        [
            b / "h8300-elf-ld",
            "-m",
            "h8300sxelf",
            "-T",
            str(FIXTURE / f"{board}_stock.x"),
            str(workdir / f"{board}_stock.o"),
            str(workdir / f"{board}_runner.o"),
            "-o",
            str(elf),
        ],
        check=True,
    )
    res = subprocess.run(
        [str(sim_bin), "--h8300sx", str(elf)], capture_output=True, check=False
    )
    marker = MAIN_MARKER if board == "main" else PANEL_MARKER
    rec_size = MAIN_RECORD_SIZE if board == "main" else PANEL_RECORD_SIZE
    return parse_records(res.returncode, res.stdout, len(vectors), marker, rec_size)


def compare(sim_bin, main_bin, panel_bin):
    main_img = read_main(main_bin)
    panel_img = read_decoded(panel_bin, "PANEL")
    verify_panel_cmd_tables(panel_img)
    m_vecs = build_main_vectors()
    p_vecs = build_panel_vectors()
    with tempfile.TemporaryDirectory(prefix="ft891-pf20-") as tmp:
        wd = Path(tmp)
        m_host = run_host_oracle("main", m_vecs, wd)
        m_stock = _run_sim(sim_bin, "main", main_img, MAIN_SLICES, m_vecs, wd)
        p_host = run_host_oracle("panel", p_vecs, wd)
        p_stock = _run_sim(sim_bin, "panel", panel_img, PANEL_SLICES, p_vecs, wd)
    for idx, (v, h, s) in enumerate(zip(m_vecs, m_host, m_stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"MAIN mismatch at vector {idx} (vec={v.hex()}):\n"
                f"  host : {h.hex()}\n  stock: {s.hex()}"
            )
    for idx, (v, h, s) in enumerate(zip(p_vecs, p_host, p_stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"PANEL mismatch at vector {idx} (vec={v.hex()}):\n"
                f"  host : {h[:12].hex()} calls={list(h[12 : 12 + h[10]])}\n"
                f"  stock: {s[:12].hex()} calls={list(s[12 : 12 + s[10]])}"
            )
    return len(m_vecs), len(p_vecs)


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
    p.add_argument(
        "--panel", type=Path, required=True, help="decoded stock PANEL 01-01 binary"
    )
    args = p.parse_args()
    if not args.sim:
        p.error("use mise -E sim or supply --sim /path/to/h8300-elf-run")
    nm, np_ = compare(args.sim.resolve(), args.main, args.panel)
    print(
        f"H8SX: panel_frame20 C vs stock MAIN 01-10 ({nm} vectors) + PANEL 01-01 ({np_} vectors): "
        f"all {nm + np_} differential vectors matched bit-for-bit"
    )


if __name__ == "__main__":
    main()
