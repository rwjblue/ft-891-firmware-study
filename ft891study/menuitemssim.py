"""Differentially verify c/menu_items.c against stock MAIN 01-10 in H8SX sim."""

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

FIXTURE = ROOT / "tests/h8/menu_items"
MARKER = b"MENUITDONE\n"
INPUT_SIZE = 24
RECORD_SIZE = 28

SLICES = (
    ("mode_pred.local", 0x003E1A, 0x003E62),  # 72 B
    ("tx_pwr_cfg.local", 0x00C926, 0x00C9C0),  # 154 B
    ("menus.local", 0x00FDCC, 0x0129FE),  # 11,314 B
    ("cw_iambic.local", 0x02107A, 0x02108C),  # 18 B
    ("inline_switch.local", 0x02A6AA, 0x02A6C8),  # 30 B
    ("tx_pwr_eff.local", 0x02BBA8, 0x02BC04),  # 92 B
    ("tx_pwr_cap.local", 0x02BD4C, 0x02BD72),  # 38 B
)

OP_SCROLL = 0
OP_INC = 1
OP_DEC = 2
OP_IS_DEFAULT = 3
OP_RESET_DEFAULT = 4
OP_CAT_PWR_LIMIT = 5
OP_PWR_GET_EFFECTIVE = 6
OP_PWR_CAP_10W = 7

IDX_KEYER_TYPE = 0x0C
IDX_SSB_BFO = 0x62
PWR_INDICES = (0x84, 0x85, 0x86, 0x87, 0x88, 0x89)


def _vec(
    op,
    *,
    idx=0,
    row=0,
    step_flags=0,
    jumper=0x18,
    radio_mode=0,
    synth=0,
    cw_force=0,
    cw_iambic=0x06,
    atas=0,
    wait_tuner=0,
    band_grp=0,
    tx_mode=0,
    bfo=0xA2,
    keyer=0xB0,
    pwrs=(50, 20, 50, 50, 20, 50),
    arg_pwr=0,
):
    return struct.pack(
        ">24B",
        op,
        idx,
        row,
        step_flags,
        jumper,
        radio_mode,
        synth,
        cw_force,
        cw_iambic,
        atas,
        wait_tuner,
        band_grp,
        tx_mode,
        bfo,
        keyer,
        pwrs[0],
        pwrs[1],
        pwrs[2],
        pwrs[3],
        pwrs[4],
        pwrs[5],
        arg_pwr,
        0,
        0,
    )


def build_vectors():
    """Build differential vectors across menu_scroll, 04-01, 11-07, 16-01..06, and TX power."""
    vectors = []

    # 1. menu_scroll_item: boundaries & cursor clamping for both directions (32)
    for step, idx, row in product((0x00, 0x04), (0, 1, 79, 158), (0, 1, 2, 3)):
        vectors.append(_vec(OP_SCROLL, idx=idx, row=row, step_flags=step))

    # 2. 04-01 KEYER TYPE (0x0c): all 8 raw 3-bit values x 4 ops (32)
    for op, val in product((OP_INC, OP_DEC, OP_IS_DEFAULT, OP_RESET_DEFAULT), range(8)):
        vectors.append(
            _vec(
                op,
                idx=IDX_KEYER_TYPE,
                keyer=0x85 | (val << 4),
                cw_iambic=0xFF,
            )
        )

    # 3. 11-07 SSB BFO (0x62): all 4 raw 2-bit values x 4 ops (16)
    for op, val in product((OP_INC, OP_DEC, OP_IS_DEFAULT, OP_RESET_DEFAULT), range(4)):
        vectors.append(_vec(op, idx=IDX_SSB_BFO, bfo=0xAC | val))

    # 4. 16-01..16-06 TX PWR (0x84..0x89): all 6 slots x all 4 jumper variants x key values x 4 ops (288)
    for slot, m_idx in enumerate(PWR_INDICES):
        for jumper in (0x00, 0x08, 0x10, 0x18):
            for val in (0, 5, 10, 20, 25, 40, 50, 99, 100):
                pwrs = [33] * 6
                pwrs[slot] = val
                for op in (OP_INC, OP_DEC, OP_IS_DEFAULT, OP_RESET_DEFAULT):
                    vectors.append(
                        _vec(
                            op,
                            idx=m_idx,
                            jumper=jumper,
                            pwrs=tuple(pwrs),
                            cw_force=0x10,
                        )
                    )
    # Trim non-essential combos? No, 6*4*9*4 = 864 is still super fast (<0.5s in h8300-elf-run)!

    # 5. cat_tx_power_limit_apply: band_grp (0..5) x tx_mode (0..7) x jumper (4) = 192
    for bg, mode, jumper in product(range(6), range(8), (0x00, 0x08, 0x10, 0x18)):
        vectors.append(
            _vec(
                OP_CAT_PWR_LIMIT,
                band_grp=bg,
                tx_mode=mode,
                jumper=jumper,
            )
        )

    # 6. tx_power_get_effective: alignment flag (0/1) x band_grp (0,3,4,5) x tx_mode (0..7) = 64
    for align, bg, mode in product((0x00, 0x80), (0, 3, 4, 5), range(8)):
        vectors.append(
            _vec(
                OP_PWR_GET_EFFECTIVE,
                radio_mode=align,
                band_grp=bg,
                tx_mode=mode,
                pwrs=(11, 22, 33, 44, 55, 66),
            )
        )

    # 7. tx_power_cap_10w_for_tuner: atas x wait_tuner x powers around 10 W boundary (24)
    for atas, wt, pwr in product((0x00, 0x20), (0x00, 0x80), (0, 5, 9, 10, 11, 100)):
        vectors.append(
            _vec(
                OP_PWR_CAP_10W,
                atas=atas,
                wait_tuner=wt,
                arg_pwr=pwr,
            )
        )

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(returncode, stdout, expected_count):
    if returncode != 37:
        raise ValueError(f"simulator exited with {returncode}, expected 37")
    if not stdout.endswith(MARKER):
        raise ValueError("simulator output missing MENUITDONE marker")
    body = stdout[: -len(MARKER)]
    expected_bytes = expected_count * RECORD_SIZE
    if len(body) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} record bytes, got {len(body)}")
    return [body[i : i + RECORD_SIZE] for i in range(0, expected_bytes, RECORD_SIZE)]


HOST_DRIVER_C = r"""
#include "menu_items.h"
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
        uint8_t v[24], rec[28];
        struct menu_items_input in;
        struct menu_items_result out;
        int k;
        if (fread(v, 1, 24, f) != 24) return 2;
        in.op = v[0];
        in.menu_selected_index = v[1];
        in.menu_cursor_row = v[2];
        in.band_step_flags = v[3];
        in.jumper_config_lo = v[4];
        in.radio_mode_flags = v[5];
        in.vfo_synth_flags = v[6];
        in.cw_force_request_flags = v[7];
        in.cw_iambic_flags = v[8];
        in.atas_active_and_tx_flags = v[9];
        in.wait_tuner_flags = v[10];
        in.synth_tx_pwr_band_group = v[11];
        in.effective_tx_mode = v[12];
        in.menu_bfo_polarity_flags = v[13];
        in.menu_cw_keyer_type = v[14];
        memcpy(in.tx_pwr_menus, v + 15, 6);
        in.arg_pwr = v[21];
        menu_items_step(&in, &out);
        memset(rec, 0, sizeof(rec));
        rec[0] = out.ret_val;
        rec[1] = out.min_pwr;
        rec[2] = out.max_pwr;
        rec[3] = out.menu_selected_index;
        rec[4] = out.menu_cursor_row;
        rec[5] = out.radio_mode_flags;
        rec[6] = out.vfo_synth_flags;
        rec[7] = out.cw_force_request_flags;
        rec[8] = out.cw_iambic_flags;
        rec[9] = out.menu_bfo_polarity_flags;
        rec[10] = out.menu_cw_keyer_type;
        memcpy(rec + 11, out.tx_pwr_menus, 6);
        rec[17] = out.saved_regs_ok;
        rec[18] = out.call_count;
        rec[19] = 0;
        for (k = 0; k < 6; ++k) rec[20 + k] = out.calls[k];
        if (fwrite(rec, 1, 28, stdout) != 28) return 2;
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
            str(ROOT / "c/menu_items.c"),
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
    elf = workdir / "menu_items_diff.elf"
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
    with tempfile.TemporaryDirectory(prefix="ft891-menu-items-") as tmp:
        wd = Path(tmp)
        host = run_host_oracle(vectors, wd)
        stock = run_stock_sim(sim_bin, main_bin, vectors, wd)
    for idx, (v, h, s) in enumerate(zip(vectors, host, stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"mismatch at vector {idx} (op={v[0]} idx=0x{v[1]:02x} jumper=0x{v[4]:02x}):\n"
                f"  host : {h[:20].hex()} calls={list(h[20 : 20 + h[18]])}\n"
                f"  stock: {s[:20].hex()} calls={list(s[20 : 20 + s[18]])}"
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
        f"H8SX: menu_items C vs stock MAIN 01-10: all {n} differential vectors matched bit-for-bit"
    )


if __name__ == "__main__":
    main()
