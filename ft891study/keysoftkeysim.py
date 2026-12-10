"""Differentially verify c/key_softkey.c against stock MAIN 01-10 in H8SX sim."""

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

FIXTURE = ROOT / "tests/h8/key_softkey"
MARKER = b"KEYSKDONE!\n"
INPUT_SIZE = 28
RECORD_SIZE = 36

SLICES = (
    ("grid_cursor.local", 0x0042E0, 0x00433E),  # 94 B
    ("abc_press.local", 0x004FB4, 0x00515C),  # 424 B
    ("abc_rel_hold_grid.local", 0x005586, 0x00570C),  # 390 B
    ("clar_press.local", 0x005C40, 0x005DB2),  # 370 B
    ("noop_rts.local", 0x00D012, 0x00D014),  # 2 B
    ("key_tables.local", 0x00D23C, 0x00D584),  # 840 B
    ("inline_switch.local", 0x02A6AA, 0x02A6C8),  # 30 B
)

OP_GRID_CURSOR = 0
OP_GRID_BOUNDS = 1
OP_PRESS = 2
OP_SHORT_REL = 3
OP_LONG_HOLD = 4
OP_REPEAT = 5
OP_MULTI = 6
OP_FINAL_REL = 7


def _vec(
    op,
    *,
    key=2,
    key_event=0,
    f201a=0,
    radio_mode=0,
    cw_edit=0,
    f2026=0,
    tuner=0,
    popup=0,
    list_scr=0,
    special=0,
    f2054=0,
    clar=0,
    active_func=0x15,
    pressed_slot=0xEE,
    vfo_mode=0x02,
    scope_flags=0,
    soft_a=0x08,
    soft_b=0x09,
    soft_c=0x0A,
    grid_page=0,
    cursors=(0, 1, 2, 3, 4, 0),
    cond=0,
):
    return struct.pack(
        ">21B6BB",
        op,
        key,
        key_event,
        f201a,
        radio_mode,
        cw_edit,
        f2026,
        tuner,
        popup,
        list_scr,
        special,
        f2054,
        clar,
        active_func,
        pressed_slot,
        vfo_mode,
        scope_flags,
        soft_a,
        soft_b,
        soft_c,
        grid_page,
        *cursors,
        cond,
    )


def build_vectors():
    """Build differential vectors covering grid, [A]/[B]/[C], and [CLAR] dispatch."""
    vectors = []

    # 1. function_grid_cursor_to_func_id: pages 0..5 x cursor 0..5 + out-of-range 6, 255 (38)
    for page in range(6):
        for c in range(6):
            cursors = tuple((c + i) & 0x0F for i in range(6))
            vectors.append(_vec(OP_GRID_CURSOR, grid_page=page, cursors=cursors))
    for bad_page in (6, 255):
        vectors.append(_vec(OP_GRID_CURSOR, grid_page=bad_page))

    # 2. function_grid_page_bounds: pages 0..5 x cursor 0..5 (36)
    for page in range(6):
        for c in range(6):
            cursors = tuple((c + i) & 0x0F for i in range(6))
            vectors.append(_vec(OP_GRID_BOUNDS, grid_page=page, cursors=cursors))

    # 3. [A]/[B]/[C] press (keys 2, 3, 5): every individual guard & normal path (39)
    for key in (2, 3, 5):
        vectors.append(_vec(OP_PRESS, key=key))  # clean normal soft-key press
        vectors.append(_vec(OP_PRESS, key=key, cw_edit=0x80))
        vectors.append(_vec(OP_PRESS, key=key, cond=0x01))  # 0x40f4 C=1
        vectors.append(_vec(OP_PRESS, key=key, special=0x80))
        vectors.append(_vec(OP_PRESS, key=key, list_scr=0x10))  # QMB list
        vectors.append(_vec(OP_PRESS, key=key, popup=0x80))  # F-LIST
        vectors.append(_vec(OP_PRESS, key=key, f2026=0x80))  # scan stop
        vectors.append(
            _vec(OP_PRESS, key=key, radio_mode=0x08)
        )  # menu mode (B/C only!)
        vectors.append(_vec(OP_PRESS, key=key, tuner=0x02))  # scope
        vectors.append(_vec(OP_PRESS, key=key, list_scr=0x80))  # memory list
        vectors.append(_vec(OP_PRESS, key=key, f201a=0x40))  # aux 201a
        # Guard priority checks (multiple flags set simultaneously)
        vectors.append(_vec(OP_PRESS, key=key, cw_edit=0x80, special=0x80, cond=0x01))
        vectors.append(_vec(OP_PRESS, key=key, list_scr=0x90, popup=0x80, tuner=0x02))

    # 4. [A]/[B]/[C] short-release: full product of popup, tuner, QMB list (3*8 = 24)
    for key, popup, tuner, qmb in product(
        (2, 3, 5), (0x00, 0x80), (0x00, 0x02), (0x00, 0x10)
    ):
        vectors.append(
            _vec(OP_SHORT_REL, key=key, popup=popup, tuner=tuner, list_scr=qmb)
        )

    # 5. [A]/[B]/[C] long-hold: F-LIST rebind across all 6 pages x valid_for_mode C=0/1
    #    plus non-F-LIST scope/QMB/normal paths (3*12 + 3*4 = 48)
    for key in (2, 3, 5):
        for page, valid_c in product(range(6), (0x00, 0x02)):
            vectors.append(
                _vec(
                    OP_LONG_HOLD,
                    key=key,
                    popup=0x80,
                    grid_page=page,
                    cursors=(3, 4, 2, 1, 5, 1),
                    cond=valid_c,
                )
            )
        for tuner, qmb in product((0x00, 0x02), (0x00, 0x10)):
            vectors.append(
                _vec(OP_LONG_HOLD, key=key, popup=0x00, tuner=tuner, list_scr=qmb)
            )

    # 6. [A]/[B]/[C] repeat-hold, multi-press, final-release (9)
    for op, key in product((OP_REPEAT, OP_MULTI, OP_FINAL_REL), (2, 3, 5)):
        vectors.append(_vec(op, key=key, active_func=0x10 + key))

    # 7. [CLAR] (key 4) across ALL 5 non-press dispatchers -> stock no-op rts (5)
    for op in (OP_SHORT_REL, OP_LONG_HOLD, OP_REPEAT, OP_MULTI, OP_FINAL_REL):
        vectors.append(_vec(op, key=4, popup=0x80, clar=0x80))

    # 8. [CLAR] (key 4) press: every guard, menu edit/browse, alignment, VFO/MEM/QMB modes,
    #    and clarifier OFF->ON vs ON->OFF (40)
    vectors.append(_vec(OP_PRESS, key=4, special=0x80))
    vectors.append(_vec(OP_PRESS, key=4, radio_mode=0x08))  # menu browse
    vectors.append(_vec(OP_PRESS, key=4, radio_mode=0x0C))  # menu edit -> cancel
    vectors.append(_vec(OP_PRESS, key=4, cond=0x04))  # 0x40a4 C=1
    vectors.append(_vec(OP_PRESS, key=4, cond=0x08))  # 0x40ea C=1
    vectors.append(_vec(OP_PRESS, key=4, radio_mode=0x80, cond=0x00))  # align C=0
    vectors.append(_vec(OP_PRESS, key=4, radio_mode=0x80, cond=0x80))  # align C=1
    vectors.append(_vec(OP_PRESS, key=4, cond=0x10))  # TX busy (0x2eebe Z=0)
    vectors.append(_vec(OP_PRESS, key=4, f2054=0x20))
    vectors.append(_vec(OP_PRESS, key=4, tuner=0x02))
    vectors.append(_vec(OP_PRESS, key=4, cw_edit=0x80))
    vectors.append(_vec(OP_PRESS, key=4, list_scr=0x80))
    vectors.append(_vec(OP_PRESS, key=4, f2026=0x80))  # scan stop
    # Normal CLAR toggle across vfo_memory_mode_flags bit patterns x clarifier 0x00/0x80
    for vfo_mode, clar in product(
        (0x00, 0x02, 0x04, 0x06, 0x08, 0x10, 0x20, 0x40), (0x00, 0x80)
    ):
        if vfo_mode == 0x40:
            # Memory mode: no channel (Z=1), has channel + C=0, has channel + C=1
            vectors.append(_vec(OP_PRESS, key=4, vfo_mode=0x40, clar=clar, cond=0x00))
            vectors.append(_vec(OP_PRESS, key=4, vfo_mode=0x40, clar=clar, cond=0x20))
            vectors.append(_vec(OP_PRESS, key=4, vfo_mode=0x40, clar=clar, cond=0x60))
        else:
            vectors.append(_vec(OP_PRESS, key=4, vfo_mode=vfo_mode, clar=clar))

    # 9. Out-of-range key codes across all 6 key dispatch tables (12)
    for op, key in product(
        (OP_PRESS, OP_SHORT_REL, OP_LONG_HOLD, OP_REPEAT, OP_MULTI, OP_FINAL_REL),
        (32, 255),
    ):
        vectors.append(_vec(op, key=key))

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(returncode, stdout, expected_count):
    if returncode != 37:
        raise ValueError(f"simulator exited with {returncode}, expected 37")
    if not stdout.endswith(MARKER):
        raise ValueError("simulator output missing KEYSKDONE! marker")
    body = stdout[: -len(MARKER)]
    expected_bytes = expected_count * RECORD_SIZE
    if len(body) != expected_bytes:
        raise ValueError(f"expected {expected_bytes} record bytes, got {len(body)}")
    return [body[i : i + RECORD_SIZE] for i in range(0, expected_bytes, RECORD_SIZE)]


HOST_DRIVER_C = r"""
#include "key_softkey.h"
#include <stdio.h>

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
        uint8_t v[28], rec[36];
        struct key_softkey_input in;
        struct key_softkey_result out;
        int k;
        if (fread(v, 1, 28, f) != 28) return 2;
        in.op = v[0];
        in.active_key_code = v[1];
        in.key_event_flags = v[2];
        in.flags_201a = v[3];
        in.radio_mode_flags = v[4];
        in.cw_edit_and_list_flags = v[5];
        in.flags_2026 = v[6];
        in.tuner_active_flags = v[7];
        in.panel_popup_screen_flags = v[8];
        in.panel_list_screen_flags = v[9];
        in.panel_special_mode_flags = v[10];
        in.flags_2054 = v[11];
        in.clarifier_flags = v[12];
        in.active_function_id = v[13];
        in.softkey_pressed_slot = v[14];
        in.vfo_memory_mode_flags = v[15];
        in.softkey_and_scope_flags = v[16];
        in.soft_key_a = v[17];
        in.soft_key_b = v[18];
        in.soft_key_c = v[19];
        in.func_grid_page_index = v[20];
        for (k = 0; k < 6; ++k) in.page_cursors[k] = v[21 + k];
        in.stub_cond_flags = v[27];
        key_softkey_step(&in, &out);
        rec[0] = out.ret_r0l;
        rec[1] = out.ret_r0h;
        rec[2] = out.key_event_flags;
        rec[3] = out.panel_popup_screen_flags;
        rec[4] = out.clarifier_flags;
        rec[5] = out.active_function_id;
        rec[6] = out.softkey_pressed_slot;
        rec[7] = out.vfo_memory_mode_flags;
        rec[8] = out.softkey_and_scope_flags;
        rec[9] = out.soft_key_a;
        rec[10] = out.soft_key_b;
        rec[11] = out.soft_key_c;
        rec[12] = out.last_arg_r0l;
        rec[13] = out.saved_regs_ok;
        rec[14] = out.call_count;
        rec[15] = 0;
        for (k = 0; k < 20; ++k) rec[16 + k] = out.calls[k];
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
            str(ROOT / "c/key_softkey.c"),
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
    elf = workdir / "key_softkey_diff.elf"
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
    with tempfile.TemporaryDirectory(prefix="ft891-key-softkey-") as tmp:
        wd = Path(tmp)
        host = run_host_oracle(vectors, wd)
        stock = run_stock_sim(sim_bin, main_bin, vectors, wd)
    for idx, (v, h, s) in enumerate(zip(vectors, host, stock, strict=True)):
        if h != s:
            raise AssertionError(
                f"mismatch at vector {idx} (op={v[0]} key={v[1]}):\n"
                f"  host : {h[:16].hex()} calls={list(h[16 : 16 + h[14]])}\n"
                f"  stock: {s[:16].hex()} calls={list(s[16 : 16 + s[14]])}"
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
        f"H8SX: key_softkey C vs stock MAIN 01-10: all {n} differential vectors matched bit-for-bit"
    )


if __name__ == "__main__":
    main()
