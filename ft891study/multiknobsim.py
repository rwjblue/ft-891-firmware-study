"""Differentially verify c/multi_knob.c against stock MAIN 01-10 in H8SX sim."""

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

FIXTURE = ROOT / "tests/h8/multi_knob"
MARKER = b"MKNOB-DONE\n"
INPUT_SIZE = 34
RECORD_SIZE = 48


def _vec(**kw):
    """Build one 34-byte input vector (33 RAM bytes + 1 pred_flags byte)."""
    timer = kw.get("softkey_focus_timer", 0)
    cursors = kw.get("func_grid_page_cursors", (0, 0, 0, 0, 0, 0))
    return bytes(
        (
            kw.get("wait_display_flags", 0),
            kw.get("band_step_flags", 0),
            kw.get("vfo_temp_and_tx_flags", 0),
            kw.get("quick_dial_rounding_flags", 0),
            kw.get("radio_mode_flags", 0),
            kw.get("cw_edit_and_list_flags", 0),
            kw.get("tuner_active_flags", 0),
            kw.get("panel_popup_screen_flags", 0),
            kw.get("panel_list_screen_flags", 0),
            kw.get("panel_refresh_req_flags", 0),
            kw.get("clarifier_flags", 0),
            kw.get("cat_multi_knob_steps", 0),
            kw.get("multi_knob_prev_raw", 0),
            kw.get("panel_enc2_raw", 1),
            kw.get("softkey_temp_func_id", 0),
            kw.get("softkey_focused_func_id", 0),
            (timer >> 8) & 0xFF,
            timer & 0xFF,
            kw.get("panel_meter_agc_popup_type", 0),
            kw.get("panel_toast_feature_id", 0),
            kw.get("vfo_memory_mode_flags", 0),
            kw.get("proc_eq_and_split_flags", 0),
            kw.get("softkey_and_scope_flags", 0),
            kw.get("soft_key_a", 0),
            kw.get("soft_key_b", 0),
            kw.get("soft_key_c", 0),
            kw.get("func_grid_page_index", 0),
            *cursors,
            kw.get("pred_flags", 0),
        )
    )


def build_vectors():
    """Generate a comprehensive differential suite covering all MULTI knob paths."""
    vectors = []

    # 1. Encoder delta & wraparound (no-op, CW, CCW, wrap, -128) + toast id == 7
    for prev, cur, toast_id in product(
        (0x00, 0x01, 0x7F, 0xFF),
        (0x00, 0x01, 0x80, 0xFE, 0xFF),
        (0, 7),
    ):
        vectors.append(
            _vec(
                multi_knob_prev_raw=prev,
                panel_enc2_raw=cur,
                cat_multi_knob_steps=9,
                panel_toast_feature_id=toast_id,
                soft_key_a=10,
            )
        )

    # 2. Screen-mode priority tree (all combinations of radio_mode, cw_edit,
    #    panel_list, vfo_temp_and_tx flags)
    for rm, cw, pl, vt in product(
        (0x00, 0x01, 0x08, 0x0C, 0x80, 0xC0, 0x89),
        (0x00, 0x80),
        (0x00, 0x10, 0x80, 0x90),
        (0x00, 0x40),
    ):
        vectors.append(
            _vec(
                radio_mode_flags=rm,
                cw_edit_and_list_flags=cw,
                panel_list_screen_flags=pl,
                vfo_temp_and_tx_flags=vt,
                soft_key_a=10,
            )
        )

    # 3. Exhaustive 45-way adjust switch + out-of-range (0..50, 0xff) across
    #    [A]/[B]/[C], temp_func_id, and tuner_active guard
    for func_id in (*range(51), 0xFF):
        for slot in (0, 1, 2):
            vectors.append(
                _vec(
                    softkey_and_scope_flags=slot,
                    soft_key_a=func_id if slot == 0 else 0,
                    soft_key_b=func_id if slot == 1 else 0,
                    soft_key_c=func_id if slot == 2 else 0,
                )
            )
        # Temp adjustable focus override (cw_edit_and_list_flags bit 1)
        vectors.append(
            _vec(
                cw_edit_and_list_flags=0x02,
                softkey_temp_func_id=func_id,
                soft_key_a=0,
            )
        )
        # Tuner active + F-LIST focused func_id (only 0x2c allowed!)
        vectors.append(
            _vec(
                tuner_active_flags=0x02,
                panel_popup_screen_flags=0x80,
                softkey_focus_timer=50,
                softkey_focused_func_id=func_id,
            )
        )

    # 4. Focused slot 3 (CLAR) and popup LUTs (0x00bec6 & 0x00bede) + popup inhibit
    vectors.append(_vec(softkey_and_scope_flags=3))
    for pop_type in (0, 1):
        vectors.append(
            _vec(panel_popup_screen_flags=0x10, panel_meter_agc_popup_type=pop_type)
        )
    for feat_id in range(8):
        vectors.append(
            _vec(panel_popup_screen_flags=0x08, panel_toast_feature_id=feat_id)
        )
    for inhibit_mask in (0x20, 0x40, 0x60):
        vectors.append(_vec(panel_popup_screen_flags=inhibit_mask, soft_key_a=10))

    # 5. F-LIST page cursor wrap (pages 0..6, CW & CCW, boundary cursors)
    for page, enc, cur_val in product(
        range(7),
        (1, 0xFF),
        (0, 1, 4, 5, 7, 9, 11, 15),
    ):
        cursors = tuple(cur_val for _ in range(6))
        vectors.append(
            _vec(
                panel_enc2_raw=enc,
                panel_popup_screen_flags=0x80,
                softkey_focus_timer=0,
                func_grid_page_index=page,
                func_grid_page_cursors=cursors,
            )
        )

    # 6. Tuner active on operating screen (bit 7 of softkey_and_scope_flags, wait bit 7, CW/CCW)
    for ssf, wait_f, enc in product((0x00, 0x80), (0x00, 0x80), (1, 0xFF)):
        vectors.append(
            _vec(
                tuner_active_flags=0x02,
                softkey_and_scope_flags=ssf,
                wait_display_flags=wait_f,
                panel_enc2_raw=enc,
            )
        )

    # 7. Quick Dial / Memory / CLAR path (softkey_and_scope_flags = 0x80, timer = 0)
    for pred, clar, wait_f, enc in product(
        range(8),
        (0x00, 0x80),
        (0x00, 0x80),
        (1, 0xFF),
    ):
        vectors.append(
            _vec(
                softkey_and_scope_flags=0x80,
                clarifier_flags=clar,
                wait_display_flags=wait_f,
                panel_enc2_raw=enc,
                pred_flags=pred,
            )
        )

    # 8. VFO-B / opposite VFO / CLAR path (softkey_and_scope_flags = 0xc0, timer = 0)
    for split_f, clar, wait_f, qd_f, vmm, vt, pred in product(
        (0x00, 0x10),
        (0x00, 0x80),
        (0x00, 0x80),
        (0x00, 0x80),
        (0x00, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40),
        (0x00, 0x01),
        (0x00, 0x08),
    ):
        vectors.append(
            _vec(
                softkey_and_scope_flags=0xC0,
                proc_eq_and_split_flags=split_f,
                clarifier_flags=clar,
                wait_display_flags=wait_f,
                quick_dial_rounding_flags=qd_f,
                vfo_memory_mode_flags=vmm,
                vfo_temp_and_tx_flags=vt,
                pred_flags=pred,
            )
        )

    # 9. Non-zero softkey_focus_timer bypasses Quick Dial / VFO-B -> falls through to [A]/[B]/[C]
    for ssf in (0x80, 0x81, 0x82, 0x83, 0xC0):
        vectors.append(
            _vec(
                softkey_and_scope_flags=ssf,
                softkey_focus_timer=120,
                soft_key_a=10,
                soft_key_b=4,
                soft_key_c=30,
            )
        )

    return vectors


def pack_vectors(vectors):
    return struct.pack(">I", len(vectors)) + b"".join(vectors)


def parse_records(rc, stdout, expected_count):
    if rc != 37 or not stdout.endswith(MARKER):
        raise ValueError(
            f"multi_knob H8 sim failed (rc={rc}, marker={stdout.endswith(MARKER)})"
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
    exe = workdir / "multi_knob_oracle"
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
            str(ROOT / "c/multi_knob.c"),
            str(ROOT / "tests/multi_knob_test.c"),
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
        elf = t / "multi_knob.elf"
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
                    f"  stock H8SX: ram={got[:33].hex()} steps={got[33]} ev({got[34]})={list(got[35 : 35 + min(got[34], 13)])}\n"
                    f"  C model:    ram={want[:33].hex()} steps={want[33]} ev({want[34]})={list(want[35 : 35 + min(want[34], 13)])}"
                )

    print(
        f"H8SX multi_knob: {len(vectors)} differential vectors matched "
        f"(all 33 RAM bytes + observed steps + ordered callee/adjust trace bit-for-bit identical)"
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
        p.exit(1, f"multi-knob-sim: {e}\n")


if __name__ == "__main__":
    main()
