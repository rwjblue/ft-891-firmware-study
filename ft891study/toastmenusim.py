"""Differentially verify c/toast_menu.c against stock MAIN 01-10 in H8SX sim."""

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

FIXTURE = ROOT / "tests/h8/toast_menu"
MARKER = b"TOASTDONE!\n"
INPUT_SIZE = 28
RECORD_SIZE = 64

SLICES = (
    ("menu_save_if_dirty.local", 0x004E38, 0x004E54),  # 28 B
    ("softkey_focused.local", 0x00BA8C, 0x00BAEC),  # 96 B
    ("menu_edit_step.local", 0x00FE20, 0x00FE36),  # 22 B
    ("payload_tail.local", 0x022F66, 0x022FB0),  # 74 B
    ("toast_overlay.local", 0x0234C8, 0x02403A),  # 2,930 B
    ("inline_switch.local", 0x02A6AA, 0x02A6C8),  # 30 B
)

OP_MENU_SAVE = 0
OP_MENU_EDIT = 1
OP_SOFTKEY_FOCUSED = 2
OP_TOAST_TAIL = 3


def _vec(
    op,
    *,
    radio_mode_flags=0,
    band_step_flags=0,
    cw_edit_flags=0,
    popup_flags=0,
    scope_flags=0,
    temp_func=0,
    focused_func=0,
    soft_a=0x01,
    soft_b=0x02,
    soft_c=0x03,
    status_ovl=0,
    focus_timer=0,
    op_mode=0,
    rx_mode=0,
    moni_level=0,
    agc_state=0,
    width_hz=0,
    flag_byte=0,
    aux_u8=0,
    shift_hz=0,
    freq_10hz=0,
):
    return struct.pack(
        ">BBBBBBBBBBBBHBBBBHBBhHH",
        op,
        radio_mode_flags,
        band_step_flags,
        cw_edit_flags,
        popup_flags,
        scope_flags,
        temp_func,
        focused_func,
        soft_a,
        soft_b,
        soft_c,
        status_ovl,
        focus_timer,
        op_mode,
        rx_mode,
        moni_level,
        agc_state,
        width_hz,
        flag_byte,
        aux_u8,
        shift_hz,
        freq_10hz,
        0,
    )


def build_vectors():
    """Generate comprehensive differential vectors across all toast & menu paths."""
    vectors = []

    # 1. menu_save_if_dirty: dirty bit clear/set with unrelated bits (8)
    for dirty, other in product((0x00, 0x02), (0x00, 0x01, 0x80, 0xFD)):
        vectors.append(_vec(OP_MENU_SAVE, radio_mode_flags=dirty | (other & ~0x02)))

    # 2. menu_edit_step: direction bit 2 clear/set with unrelated bits (8)
    for dec, other in product((0x00, 0x04), (0x00, 0x01, 0x80, 0xFB)):
        vectors.append(_vec(OP_MENU_EDIT, band_step_flags=dec | (other & ~0x04)))

    # 3. softkey_get_focused_func_id: full priority matrix (2*2*4 = 16)
    for temp_en, popup_en, sel in product((0x00, 0x02), (0x00, 0x80), range(4)):
        vectors.append(
            _vec(
                OP_SOFTKEY_FOCUSED,
                cw_edit_flags=temp_en | 0x40,
                popup_flags=popup_en | 0x10,
                scope_flags=sel | 0xFC,
                temp_func=0x0A,
                focused_func=0x09,
                soft_a=0x01,
                soft_b=0x02,
                soft_c=0x03,
            )
        )

    # 4. Toast timer == 0 (inactive) across status_overlay_flags values (4)
    for st in (0x00, 0x01, 0x80, 0xFE):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x0A,
                status_ovl=st,
                focus_timer=0,
            )
        )

    # 5. All 47 function IDs (0..44 + out-of-range 45, 255) with flag off & on (94)
    for fid in (*range(45), 45, 255):
        for flag_byte in (0x00, 0xFF):
            vectors.append(
                _vec(
                    OP_TOAST_TAIL,
                    cw_edit_flags=0x02,
                    temp_func=fid,
                    focus_timer=5,
                    op_mode=2,
                    rx_mode=2,
                    moni_level=50,
                    agc_state=0x50 if flag_byte else 0x00,
                    width_hz=2400,
                    flag_byte=flag_byte,
                    aux_u8=12,
                    shift_hz=-150 if flag_byte else 0,
                    freq_10hz=125,
                )
            )

    # 6. MONI (0x03): all modes 0..12 x off/on x boundary levels (78)
    for mode in range(13):
        for flag_byte, lvl in (
            (0x00, 0),
            (0x01, 0),
            (0x01, 7),
            (0x01, 42),
            (0x01, 100),
            (0x01, 255),
        ):
            vectors.append(
                _vec(
                    OP_TOAST_TAIL,
                    cw_edit_flags=0x02,
                    temp_func=0x03,
                    focus_timer=1,
                    op_mode=mode,
                    moni_level=lvl,
                    flag_byte=flag_byte,
                )
            )

    # 7. NAR (0x07): all effective RX modes 0..11 x narrow bit clear/set x width boundaries (72)
    for rx_mode in range(12):
        for flag_byte, hz in (
            (0x00, 50),
            (0xFF, 300),
            (0x00, 2400),
            (0xFF, 9999),
            (0x00, 10000),
            (0xFF, 12000),
        ):
            vectors.append(
                _vec(
                    OP_TOAST_TAIL,
                    cw_edit_flags=0x02,
                    temp_func=0x07,
                    focus_timer=2,
                    op_mode=rx_mode,
                    rx_mode=rx_mode,
                    width_hz=hz,
                    flag_byte=flag_byte,
                )
            )

    # 8. SHIFT (0x09): all modes 0..11 x signed Hz boundaries (84)
    for mode in range(12):
        for hz in (-1200, -100, -10, -1, 0, 1, 1200):
            vectors.append(
                _vec(
                    OP_TOAST_TAIL,
                    cw_edit_flags=0x02,
                    temp_func=0x09,
                    focus_timer=3,
                    op_mode=mode,
                    shift_hz=hz,
                )
            )

    # 9. NOTCH (0x0B), DNF (0x10), CONTOUR (0x11): all modes 0..12 x off/on (78)
    for fid in (0x0B, 0x10, 0x11):
        for mode in range(13):
            for flag_byte in (0x00, 0xFF):
                vectors.append(
                    _vec(
                        OP_TOAST_TAIL,
                        cw_edit_flags=0x02,
                        temp_func=fid,
                        focus_timer=4,
                        op_mode=mode,
                        flag_byte=flag_byte,
                        freq_10hz=320,
                    )
                )

    # 10. Numeric/table edge cases: PROC, NB, WDH, MTR, AGC, DNR, CW SPEED, APF, PITCH, TONE, CTCSS, DCS, RPT, SPAN
    for lvl in (0, 1, 9, 10, 99, 100, 255):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x02,
                focus_timer=1,
                flag_byte=0x04,
                aux_u8=lvl,
            )
        )
    for nb in range(16):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x08,
                focus_timer=1,
                flag_byte=0x02,
                aux_u8=nb,
            )
        )
    for hz in (0, 5, 50, 500, 2400, 9999, 10000, 12000, 65535):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x0A,
                focus_timer=1,
                width_hz=hz,
            )
        )
    for mtr in range(5):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x0C,
                focus_timer=1,
                aux_u8=mtr,
            )
        )
    for agc in (0x00, 0x40, 0x50, 0x60, 0x70):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x0E,
                focus_timer=1,
                agc_state=agc,
            )
        )
    for dnr in (0x00, 0x10, 0x11, 0x19, 0x1A, 0x1F):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x0F,
                focus_timer=1,
                flag_byte=dnr,
            )
        )
    for wpm in (4, 9, 10, 20, 60):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x1E,
                focus_timer=1,
                aux_u8=wpm,
            )
        )
    for apf in (0xE7, 0xFF, 0x00, 0x01, 0x19):  # -25, -1, 0, +1, +25 (x10 Hz)
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x20,
                focus_timer=1,
                flag_byte=0x20,
                aux_u8=apf,
            )
        )
    for pitch in (0, 10, 40, 75):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x21,
                focus_timer=1,
                aux_u8=pitch,
            )
        )
    for tone_flags in (0x00, 0x40, 0x50, 0x60, 0x70):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x24,
                focus_timer=1,
                flag_byte=tone_flags,
            )
        )
    for idx in (0, 10, 49):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x25,
                focus_timer=1,
                aux_u8=idx,
            )
        )
    for idx in (0, 50, 103):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x26,
                focus_timer=1,
                aux_u8=idx,
            )
        )
    for rpt in (0x00, 0x04, 0x08, 0x0C):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x27,
                focus_timer=1,
                flag_byte=rpt,
            )
        )
    for span in range(5):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x02,
                temp_func=0x2C,
                focus_timer=1,
                aux_u8=span,
            )
        )

    # 11. Focus selection via normal soft-key A/B/C/CLAR and popup focus inside payload tail (5)
    for popup, sel in ((0x80, 0), (0x00, 0), (0x00, 1), (0x00, 2), (0x00, 3)):
        vectors.append(
            _vec(
                OP_TOAST_TAIL,
                cw_edit_flags=0x00,
                popup_flags=popup,
                scope_flags=sel,
                focused_func=0x21,
                soft_a=0x01,
                soft_b=0x05,
                soft_c=0x1E,
                focus_timer=1,
                flag_byte=0xFF,
                aux_u8=25,
            )
        )

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(returncode, stdout, expected_count):
    if returncode != 37:
        raise ValueError(f"simulator exited with {returncode}, expected 37")
    if not stdout.endswith(MARKER):
        raise ValueError("simulator output missing TOASTDONE! marker")
    body = stdout[: -len(MARKER)]
    expected_bytes = expected_count * RECORD_SIZE
    if len(body) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} record bytes, got {len(body)}")
    return [body[i : i + RECORD_SIZE] for i in range(0, expected_bytes, RECORD_SIZE)]


HOST_DRIVER_C = r"""
#include "toast_menu.h"
#include <stdio.h>

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(((uint16_t)p[0] << 8) | p[1]); }
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)(v >> 8); p[1] = (uint8_t)v; }
static void wr32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v >> 24); p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);  p[3] = (uint8_t)v;
}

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
        uint8_t v[28], rec[64];
        struct toast_menu_input in;
        struct toast_menu_result out;
        int k;
        if (fread(v, 1, 28, f) != 28) return 2;
        in.op = v[0];
        in.radio_mode_flags = v[1];
        in.band_step_flags = v[2];
        in.cw_edit_and_list_flags = v[3];
        in.panel_popup_screen_flags = v[4];
        in.softkey_and_scope_flags = v[5];
        in.softkey_temp_func_id = v[6];
        in.softkey_focused_func_id = v[7];
        in.soft_key_a = v[8];
        in.soft_key_b = v[9];
        in.soft_key_c = v[10];
        in.status_overlay_flags = v[11];
        in.softkey_focus_timer = rd16(v + 12);
        in.op_mode_id = v[14];
        in.eff_rx_mode_id = v[15];
        in.moni_level = v[16];
        in.agc_state = v[17];
        in.width_hz = rd16(v + 18);
        in.flag_byte = v[20];
        in.aux_u8 = v[21];
        in.shift_hz = (int16_t)rd16(v + 22);
        in.freq_10hz = rd16(v + 24);
        toast_menu_step(&in, &out);
        for (k = 0; k < 64; ++k) rec[k] = 0;
        rec[0] = out.ret_r0l;
        rec[1] = out.status_overlay_flags;
        wr16(rec + 2, out.er2_delta);
        rec[4] = out.saved_regs_ok;
        rec[5] = out.call_count;
        for (k = 0; k < 10; ++k) rec[6 + k] = out.calls[k];
        rec[16] = out.memcpy_count;
        wr32(rec + 17, out.memcpys[0].src_addr);
        rec[21] = out.memcpys[0].dst_off;
        rec[22] = out.memcpys[0].len;
        wr32(rec + 23, out.memcpys[1].src_addr);
        rec[27] = out.memcpys[1].dst_off;
        rec[28] = out.memcpys[1].len;
        for (k = 0; k < 28; ++k) rec[30 + k] = out.toast_buf[k];
        if (fwrite(rec, 1, 64, stdout) != 64) return 2;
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
            str(ROOT / "c/toast_menu.c"),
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
    elf = workdir / "toast_menu_diff.elf"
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
    with tempfile.TemporaryDirectory(prefix="ft891-toast-menu-") as tmp:
        wd = Path(tmp)
        host = run_host_oracle(vectors, wd)
        stock = run_stock_sim(sim_bin, main_bin, vectors, wd)
    for idx, (v, h, s) in enumerate(zip(vectors, host, stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"mismatch at vector {idx} (op={v[0]} func=0x{v[6]:02x} mode={v[14]}):\n"
                f"  host : hdr={h[:30].hex()} buf={h[30:58].hex()}\n"
                f"  stock: hdr={s[:30].hex()} buf={s[30:58].hex()}"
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
        f"H8SX: toast_menu C vs stock MAIN 01-10: all {n} differential vectors matched bit-for-bit"
    )


if __name__ == "__main__":
    main()
