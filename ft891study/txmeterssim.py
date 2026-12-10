"""Differentially verify c/tx_meters.c against stock MAIN 01-10 and PANEL 01-01."""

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

FIXTURE = ROOT / "tests/h8/tx_meters"

MAIN_MARKER = b"MMTR-DONE!\n"
MAIN_INPUT_SIZE = 26
MAIN_RECORD_SIZE = 16
MAIN_SLICES = (
    ("meter_core.local", 0x02B37E, 0x02B4EA),  # 364 B
    ("inline_switch.local", 0x02A6AA, 0x02A6C8),  # 30 B
)

PANEL_MARKER = b"PMTR-DONE!\n"
PANEL_INPUT_SIZE = 16
PANEL_RECORD_SIZE = 256
PANEL_SLICES = (
    ("panel_meter_draw.local", 0x004EE2, 0x005062),  # 384 B
    ("panel_meter_ticks.local", 0x007F28, 0x008132),  # 522 B
)


def synth_scales_blob():
    """Build 6 x 118 big-endian synthetic scale words (zero vendor artwork)."""
    words = []
    for scale_idx in range(6):
        for col in range(118):
            lo = ((scale_idx + 1) * 0x13 + col) & 0x0F
            hi = ((scale_idx + 1) * 0x29 + col * 3) & 0x0F
            words.append((hi << 8) | lo)
    return struct.pack(f">{len(words)}H", *words)


def _mvec(
    op,
    *,
    dial=0x01,
    wait_disp=0x00,
    swr_flags=0xFF,
    radio_mode=0x00,
    wait_tuner=0x00,
    atas=0x00,
    phdr=0x00,
    tx_sel=0,
    align_sel=0,
    panel_val=0x77,
    tx_rx_nz=0,
    rx_smeter=0x44,
    po_bar=0x61,
    po_cat=0x62,
    alc=0x71,
    alc_sc=0x72,
    swr_bar=0x81,
    swr_cat=0x82,
    comp_bar=0x91,
    comp_cat=0x92,
    id_bar=0xA1,
    id_sc=0xA2,
    vdd_dv=0x8A,
    vdd_sc=0xB2,
):
    return struct.pack(
        ">26B",
        op,
        dial,
        wait_disp,
        swr_flags,
        radio_mode,
        wait_tuner,
        atas,
        phdr,
        tx_sel,
        align_sel,
        panel_val,
        tx_rx_nz,
        rx_smeter,
        po_bar,
        po_cat,
        alc,
        alc_sc,
        swr_bar,
        swr_cat,
        comp_bar,
        comp_cat,
        id_bar,
        id_sc,
        vdd_dv,
        vdd_sc,
        0,
    )


def build_main_vectors():
    """Build MAIN 01-10 meter update & TX/alignment selection vectors."""
    vectors = []

    # 1. meter_select_tx_display: all 16 nibble values x 4 ATAS/tuner SWR override combos (64)
    for tx_sel, atas, tuner in product(range(16), (0x00, 0x20), (0x00, 0x80)):
        vectors.append(_mvec(1, tx_sel=tx_sel | 0xA0, atas=atas, wait_tuner=tuner))

    # 2. meter_select_alignment_display: all selectors 0..7 x RX/TX wait_display_flags (16)
    for align_sel, wait_disp in product(range(8), (0x00, 0x80)):
        vectors.append(_mvec(2, align_sel=align_sel, wait_disp=wait_disp))

    # 3. meter_update_task: gate off, RX, TX gated off/on, alignment, and all 6 TX meters (48)
    vectors.append(_mvec(0, dial=0x00))
    for radio_mode, wait_disp, phdr, tx_rx_nz in product(
        (0x00, 0x80), (0x00, 0x80), (0x00, 0x04), (0, 1)
    ):
        vectors.append(
            _mvec(
                0,
                dial=0x01,
                radio_mode=radio_mode,
                wait_disp=wait_disp,
                phdr=phdr,
                tx_rx_nz=tx_rx_nz,
            )
        )
    for tx_sel in range(7):
        vectors.append(
            _mvec(0, dial=0x01, wait_disp=0x80, phdr=0x04, tx_rx_nz=0, tx_sel=tx_sel)
        )
    for align_sel in range(6):
        vectors.append(
            _mvec(0, dial=0x01, radio_mode=0x80, wait_disp=0x80, align_sel=align_sel)
        )

    return vectors


def _pvec(
    op,
    *,
    mode=0x00,
    val=0,
    boot=0x02,
    sched=0x10,
    disp=0x40,
    bcd=0x00,
    tx_cached=0,
    peak_val=0,
    peak_sub=50,
    peak_tmr=1,
    peak_dur=1,
    target=0,
    cur=0,
    decay=1,
    fb_seed=0x81,
):
    return struct.pack(
        ">16B",
        op,
        mode,
        val,
        boot,
        sched,
        disp,
        bcd,
        tx_cached,
        peak_val,
        peak_sub,
        peak_tmr,
        peak_dur,
        target,
        cur,
        decay,
        fb_seed,
    )


def build_panel_vectors():
    """Build PANEL 01-01 meter rendering, decay, and peak-hold vectors."""
    vectors = []

    # 1. draw_meter_and_scale: all 256 raw values (0..255) verifying exact rounding to 0..98 cols (256)
    for v in range(256):
        vectors.append(
            _pvec(
                0,
                mode=0x50,  # peak=1, TX=1, scale=0 (PO)
                val=v,
                disp=0x40,
                bcd=0x02,
                tx_cached=0,
                peak_dur=1,
                peak_val=max(0, v - 10),
                cur=0,
                fb_seed=0x81,
            )
        )

    # 2. Scale/mode transitions, SWR 1-col floor, peak duration decoding (0/1/2/3->4),
    #    first-time init (disp bit 6 = 0), and damped downward step (48)
    for tx_bit, scale in product((0x00, 0x10), range(6)):
        vectors.append(
            _pvec(
                0,
                mode=0x40 | tx_bit | scale,
                val=0,
                disp=0x40,
                bcd=(0x02 if tx_bit else 0x00),
                tx_cached=scale,
                peak_dur=1,
                peak_val=128,
                cur=0,
            )
        )
    for peak_bits, prev_dur, val, peak_val in product(
        (0x00, 0x40, 0x80, 0xC0), (0, 1, 4), (40, 200), (100,)
    ):
        vectors.append(
            _pvec(
                0,
                mode=peak_bits | 0x10 | 2,  # TX SWR
                val=val,
                disp=0x40,
                bcd=0x02,
                tx_cached=2,
                peak_dur=prev_dur,
                peak_val=peak_val,
                cur=60,
            )
        )
    # First-time init + scale/TX mode change resets
    for disp, bcd, tx_cached in ((0x00, 0x00, 0), (0x40, 0x00, 0), (0x40, 0x02, 1)):
        vectors.append(
            _pvec(
                0,
                mode=0xD0,  # peak=3->4, TX=1, scale=0
                val=180,
                disp=disp,
                bcd=bcd,
                tx_cached=tx_cached,
                peak_dur=2,
                peak_val=220,
                cur=50,
            )
        )

    # 3. tick_meter_decay: boot/sched/equal/timer gates + active decay step + SWR 0 floor (12)
    for boot, sched, cur, target, decay in (
        (0x00, 0x10, 20, 10, 1),
        (0x02, 0x00, 20, 10, 1),
        (0x02, 0x10, 10, 10, 1),
        (0x02, 0x10, 20, 10, 2),
        (0x02, 0x10, 20, 10, 1),
        (0x02, 0x10, 1, 0, 1),
        (0x02, 0x10, 5, 40, 1),
    ):
        vectors.append(
            _pvec(
                1,
                mode=0x52,
                val=20,
                boot=boot,
                sched=sched,
                disp=0x40,
                bcd=0x02,
                tx_cached=2,
                peak_dur=1,
                peak_val=150,
                target=target,
                cur=cur,
                decay=decay,
                fb_seed=0xFF,
            )
        )

    # 4. tick_meter_peak_hold: inactive, subtimer tick, timer tick, and expiry redraw+flush (6)
    for disp, sub, tmr, cur in (
        (0x00, 1, 1, 20),
        (0x40, 1, 0, 20),
        (0x40, 5, 2, 20),
        (0x40, 1, 2, 20),
        (0x40, 1, 1, 20),
        (0x40, 1, 1, 0),
    ):
        vectors.append(
            _pvec(
                2,
                mode=0x52,
                disp=disp,
                bcd=0x02,
                tx_cached=2,
                peak_dur=2,
                peak_val=200,
                peak_sub=sub,
                peak_tmr=tmr,
                cur=cur,
                fb_seed=0xFF,
            )
        )

    # 5. meter_state_reset (op 3) and meter_peak_reset (op 4) (2)
    vectors.append(_pvec(3, peak_val=120, peak_sub=12, peak_tmr=3, cur=45))
    vectors.append(_pvec(4, peak_val=120, peak_sub=12, peak_tmr=3, cur=45))

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(returncode, stdout, expected_count, marker, record_size):
    if returncode != 37:
        raise ValueError(f"simulator exited with {returncode}, expected 37")
    if not stdout.endswith(marker):
        raise ValueError(f"simulator output missing {marker!r} marker")
    body = stdout[: -len(marker)]
    expected_bytes = expected_count * record_size
    if len(body) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} record bytes, got {len(body)}")
    return [body[i : i + record_size] for i in range(0, expected_bytes, record_size)]


HOST_DRIVER_C = r"""
#include "tx_meters.h"
#include <stdio.h>
#include <string.h>

static int run_main(const char *path) {
    FILE *f = fopen(path, "rb");
    uint8_t hdr[4];
    uint32_t count, i;
    if (!f || fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        uint8_t v[26], rec[16];
        struct main_meter_input in;
        struct main_meter_result out;
        int k;
        if (fread(v, 1, 26, f) != 26) return 2;
        in.op = v[0]; in.dial_motion_flags = v[1]; in.wait_display_flags = v[2];
        in.swr_display_flags = v[3]; in.radio_mode_flags = v[4]; in.wait_tuner_flags = v[5];
        in.atas_active_and_tx = v[6]; in.io_phdr = v[7]; in.tx_meter_select = v[8];
        in.align_meter_select = v[9]; in.panel_meter_value = v[10]; in.tx_rx_state_nz = v[11];
        in.rx_smeter_ret = v[12]; in.tx_meter_po_bar = v[13]; in.tx_meter_po_cat = v[14];
        in.tx_meter_alc = v[15]; in.alc_scaled_ret = v[16]; in.tx_meter_swr_bar = v[17];
        in.tx_meter_swr_cat = v[18]; in.comp_bar_ret = v[19]; in.comp_cat_ret = v[20];
        in.tx_meter_id = v[21]; in.id_scaled_ret = v[22]; in.vdd_decivolts = v[23];
        in.vdd_meter_scaled = v[24];
        main_meter_step(&in, &out);
        rec[0] = out.ret_r0l; rec[1] = out.ret_r1l; rec[2] = out.panel_meter_value;
        rec[3] = out.swr_display_flags; rec[4] = out.saved_regs_ok; rec[5] = out.call_count;
        for (k = 0; k < 10; ++k) rec[6 + k] = out.calls[k];
        if (fwrite(rec, 1, 16, stdout) != 16) return 2;
    }
    fclose(f);
    return 0;
}

static int run_panel(const char *path) {
    FILE *f = fopen(path, "rb");
    uint8_t hdr[4];
    uint32_t count, i;
    if (!f || fread(hdr, 1, 4, f) != 4) return 2;
    count = ((uint32_t)hdr[0] << 24) | ((uint32_t)hdr[1] << 16)
          | ((uint32_t)hdr[2] << 8) | hdr[3];
    for (i = 0; i < count; ++i) {
        uint8_t v[16], rec[256];
        struct panel_meter_input in;
        struct panel_meter_result out;
        int k;
        if (fread(v, 1, 16, f) != 16) return 2;
        in.op = v[0]; in.op_meter_mode = v[1]; in.op_meter_value = v[2];
        in.panel_boot_flags = v[3]; in.scheduler_tick_flags = v[4]; in.display_state = v[5];
        in.meter_and_bcd_flags = v[6]; in.meter_tx_scale_cached = v[7];
        in.meter_peak_value = v[8]; in.meter_peak_subtimer = v[9];
        in.meter_peak_timer = v[10]; in.meter_peak_duration_cfg = v[11];
        in.meter_target_cols = v[12]; in.meter_current_cols = v[13];
        in.meter_decay_timer = v[14]; in.fb_seed_byte = v[15];
        panel_meter_step(&in, &out);
        rec[0] = out.render_bit_offset; rec[1] = out.display_state;
        rec[2] = out.meter_and_bcd_flags; rec[3] = out.meter_tx_scale_cached;
        rec[4] = out.meter_peak_value; rec[5] = out.meter_peak_subtimer;
        rec[6] = out.meter_peak_timer; rec[7] = out.meter_peak_duration_cfg;
        rec[8] = out.meter_target_cols; rec[9] = out.meter_current_cols;
        rec[10] = out.meter_decay_timer; rec[11] = out.badge_idx;
        rec[12] = out.saved_regs_ok; rec[13] = out.call_count;
        for (k = 0; k < 6; ++k) rec[14 + k] = out.calls[k];
        memcpy(rec + 20, out.fb_page2, 118);
        memcpy(rec + 138, out.fb_page3, 118);
        if (fwrite(rec, 1, 256, stdout) != 256) return 2;
    }
    fclose(f);
    return 0;
}

int main(int argc, char **argv) {
    if (argc != 3) return 2;
    if (strcmp(argv[1], "main") == 0) return run_main(argv[2]);
    if (strcmp(argv[1], "panel") == 0) return run_panel(argv[2]);
    return 2;
}
"""


def _compile_host(workdir):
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
            str(ROOT / "c/tx_meters.c"),
            str(driver_c),
            "-o",
            str(exe),
        ],
        check=True,
    )
    return exe


def run_host_oracle(board, vectors, workdir):
    exe = _compile_host(workdir)
    vec_file = workdir / f"{board}_vectors.local"
    vec_file.write_bytes(pack_vectors(vectors))
    out = subprocess.run(
        [str(exe), board, str(vec_file)], capture_output=True, check=True
    ).stdout
    rec_size = MAIN_RECORD_SIZE if board == "main" else PANEL_RECORD_SIZE
    expected = len(vectors) * rec_size
    if len(out) != expected:
        raise ValueError(
            f"host {board} oracle returned {len(out)} bytes, expected {expected}"
        )
    return [out[i : i + rec_size] for i in range(0, expected, rec_size)]


def _run_h8(sim_bin, stock_s, runner_s, linker_x, vectors, workdir, marker, rec_size):
    (workdir / "vectors.local").write_bytes(pack_vectors(vectors))
    b = binutils()
    subprocess.run(
        [
            b / "h8300-elf-as",
            "-I",
            str(workdir),
            str(FIXTURE / stock_s),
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
            str(FIXTURE / runner_s),
            "-o",
            str(workdir / "runner.o"),
        ],
        check=True,
    )
    elf = workdir / "diff.elf"
    subprocess.run(
        [
            b / "h8300-elf-ld",
            "-m",
            "h8300sxelf",
            "-T",
            str(FIXTURE / linker_x),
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
    return parse_records(res.returncode, res.stdout, len(vectors), marker, rec_size)


def compare_main(sim_bin, main_bin):
    vectors = build_main_vectors()
    with tempfile.TemporaryDirectory(prefix="ft891-main-meters-") as tmp:
        wd = Path(tmp)
        image = read_main(main_bin)
        for name, start, end in MAIN_SLICES:
            (wd / name).write_bytes(image[start:end])
        host = run_host_oracle("main", vectors, wd)
        stock = _run_h8(
            sim_bin,
            "main_stock.s",
            "main_runner.s",
            "main_stock.x",
            vectors,
            wd,
            MAIN_MARKER,
            MAIN_RECORD_SIZE,
        )
    for idx, (v, h, s) in enumerate(zip(vectors, host, stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"MAIN mismatch at vector {idx} (op={v[0]} tx_sel=0x{v[8]:02x}):\n"
                f"  host : {h[:6].hex()} calls={list(h[6 : 6 + h[5]])}\n"
                f"  stock: {s[:6].hex()} calls={list(s[6 : 6 + s[5]])}"
            )
    return len(vectors)


def compare_panel(sim_bin, panel_bin):
    vectors = build_panel_vectors()
    with tempfile.TemporaryDirectory(prefix="ft891-panel-meters-") as tmp:
        wd = Path(tmp)
        image = read_decoded(panel_bin, "PANEL")
        for name, start, end in PANEL_SLICES:
            (wd / name).write_bytes(image[start:end])
        (wd / "synth_scales.local").write_bytes(synth_scales_blob())
        host = run_host_oracle("panel", vectors, wd)
        stock = _run_h8(
            sim_bin,
            "panel_stock.s",
            "panel_runner.s",
            "panel_stock.x",
            vectors,
            wd,
            PANEL_MARKER,
            PANEL_RECORD_SIZE,
        )
    for idx, (v, h, s) in enumerate(zip(vectors, host, stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"PANEL mismatch at vector {idx} (op={v[0]} mode=0x{v[1]:02x} val={v[2]}):\n"
                f"  host hdr : {h[:20].hex()}\n"
                f"  stock hdr: {s[:20].hex()}\n"
                f"  p2 diff  : {h[20:138] != s[20:138]}  p3 diff: {h[138:256] != s[138:256]}"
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
    p.add_argument("--main", type=Path, help="decoded stock MAIN 01-10 binary")
    p.add_argument("--panel", type=Path, help="decoded stock PANEL 01-01 binary")
    args = p.parse_args()
    if not args.sim:
        p.error("use mise -E sim or supply --sim /path/to/h8300-elf-run")
    if not args.main and not args.panel:
        p.error("supply --main <MAIN.bin> and/or --panel <PANEL.bin>")
    sim = args.sim.resolve()
    if args.main:
        n_m = compare_main(sim, args.main)
        print(
            f"H8SX: tx_meters C vs stock MAIN 01-10: all {n_m} differential vectors matched bit-for-bit"
        )
    if args.panel:
        n_p = compare_panel(sim, args.panel)
        print(
            f"H8SX: tx_meters C vs stock PANEL 01-01: all {n_p} differential vectors matched bit-for-bit"
        )


if __name__ == "__main__":
    main()
