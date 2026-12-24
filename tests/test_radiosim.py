"""Focused smoke tests for legacy Python `ft891study.radiosim` and `sim/tui/ft891_tui.py`.

Full RadioSim/observer/scriptsim/patchsim test coverage lives in `tests/radiosim.test.ts`
and sibling TypeScript test suites. This file retains smoke coverage for the Python
compatibility bindings (`ft-891-patches` / `ft891_tui.py`) while `ft891study/radiosim.py`
remains in place. Uses only synthetic H8SX test images (zero Yaesu firmware required).
"""

from __future__ import annotations

import hashlib
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ft891study.radiosim import (  # noqa: E402
    FRAM_SIZE,
    LCD_FB_SIZE,
    Key,
    RadioSim,
    load_radio_images,
)
from sim.tui.ft891_tui import TuiController  # noqa: E402


def _build_synthetic_pair() -> tuple[bytes, bytes]:
    """Build minimal synthetic MAIN + PANEL flash images for offline CI testing."""
    main_rom = bytearray(b"\xff" * 0x1000)
    panel_rom = bytearray(b"\xff" * 0x1000)

    struct.pack_into(">I", main_rom, 0, 0x000400)
    struct.pack_into(">I", main_rom, 88 * 4, 0x000500)
    struct.pack_into(">I", panel_rom, 0, 0x000400)
    struct.pack_into(">I", panel_rom, 101 * 4, 0x000500)

    mcode = bytes(
        [
            0x7A,
            0x07,
            0x00,
            0xFF,
            0xBF,
            0x00,
            0x01,
            0x7D,
            0x48,
            0x20,
            0x00,
            0xFF,
            0xFF,
            0x32,
            0x01,
            0x7D,
            0x48,
            0x50,
            0x00,
            0xFF,
            0xFD,
            0x4B,
            0x01,
            0x7D,
            0x48,
            0x01,
            0x00,
            0xFF,
            0xFF,
            0xC4,
            0x01,
            0x7D,
            0x48,
            0x01,
            0x00,
            0xFF,
            0xFF,
            0xBC,
            0x01,
            0x7D,
            0x48,
            0x30,
            0x00,
            0xFF,
            0xFF,
            0x62,
            0x01,
            0x7D,
            0x48,
            0x30,
            0x00,
            0xFF,
            0xFE,
            0x92,
            0x01,
            0x7D,
            0x48,
            0xF0,
            0x00,
            0xFF,
            0xFF,
            0x63,
            0x01,
            0x7D,
            0x48,
            0x00,
            0x00,
            0xFF,
            0xFF,
            0x64,
            0x01,
            0x7D,
            0x48,
            0x8A,
            0x00,
            0xFF,
            0x24,
            0x49,
            0x01,
            0x7D,
            0x48,
            0x00,
            0x00,
            0xFF,
            0x23,
            0xFC,
            0x01,
            0x41,
            0x07,
            0x00,
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFE,
            0x94,
            0x73,
            0x68,
            0x47,
            0x1E,
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFE,
            0x95,
            0x01,
            0x7D,
            0x48,
            0x80,
            0x00,
            0xFF,
            0xFE,
            0x94,
            0x0A,
            0x08,
            0x6A,
            0xA8,
            0x00,
            0xFF,
            0xFE,
            0x93,
            0x01,
            0x7D,
            0x48,
            0x00,
            0x00,
            0xFF,
            0xFE,
            0x94,
            0x01,
            0x80,
            0x5A,
            0x00,
            0x04,
            0x5A,
        ]
    )
    misr = bytes([0x56, 0x70])
    main_rom[0x0400 : 0x0400 + len(mcode)] = mcode
    main_rom[0x0500 : 0x0500 + len(misr)] = misr

    pcode = bytes(
        [
            0x7A,
            0x07,
            0x00,
            0xFF,
            0xBF,
            0x00,
            0x01,
            0x7D,
            0x48,
            0x20,
            0x00,
            0xFF,
            0xFF,
            0x32,
            0x01,
            0x7D,
            0x48,
            0x03,
            0x00,
            0xFF,
            0xFD,
            0x4C,
            0x01,
            0x7D,
            0x48,
            0x01,
            0x00,
            0xFF,
            0xFF,
            0xF4,
            0x01,
            0x7D,
            0x48,
            0x08,
            0x00,
            0xFF,
            0xFF,
            0xBC,
            0x01,
            0x7D,
            0x48,
            0x55,
            0x00,
            0xFF,
            0x24,
            0xF6,
            0x01,
            0x7D,
            0x48,
            0x80,
            0x00,
            0xFF,
            0xFB,
            0xA6,
            0x01,
            0x41,
            0x07,
            0x00,
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFB,
            0xA3,
            0x6A,
            0xA8,
            0x00,
            0xFF,
            0x21,
            0x01,
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFF,
            0xD7,
            0x6A,
            0xA8,
            0x00,
            0xFF,
            0x21,
            0x02,
            0x6A,
            0x28,
            0x00,
            0xFF,
            0xFF,
            0xE7,
            0x6A,
            0xA8,
            0x00,
            0xFF,
            0x21,
            0x03,
            0x01,
            0x80,
            0x5A,
            0x00,
            0x04,
            0x3A,
        ]
    )
    panel_rom[0x0400 : 0x0400 + len(pcode)] = pcode
    panel_rom[0x0500 : 0x0500 + len(misr)] = misr
    return bytes(main_rom), bytes(panel_rom)


class RadioSimPythonSmokeTests(unittest.TestCase):
    def test_synthetic_dual_mcu_runtime_and_tui_controller(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        with RadioSim(main_img, panel_img) as sim:
            elapsed = sim.boot_to_operating(timeout_ms=200, poll_ms=10)
            self.assertLessEqual(elapsed, 50)

            st = sim.status()
            self.assertTrue(st.rx_led)
            self.assertFalse(st.tx_led)
            self.assertEqual(st.vdd_decivolts, 138)

            dsp = sim.dsp_summary()
            self.assertTrue(dsp.link_ready)
            self.assertEqual((dsp.version_major, dsp.version_minor), (2, 5))

            fb = sim.lcd_bytes()
            self.assertEqual(len(fb), LCD_FB_SIZE)
            self.assertEqual(fb[0], 0x55)
            self.assertEqual(sim.cat("A;", wait_ms=20), "B<")

            fram = bytearray(sim.fram_bytes())
            self.assertEqual(len(fram), FRAM_SIZE)
            fram[0x1234] = 0xAB
            sim.load_fram(bytes(fram))
            sim.power_cycle()
            self.assertEqual(sim.fram_bytes()[0x1234], 0xAB)
            sim.boot_to_operating(timeout_ms=200, poll_ms=10)

            ctrl = TuiController(sim=sim, label="SYNTH")
            ctrl.apply_meters()
            self.assertTrue(ctrl.handle_key("F"))
            sim.step_ms(5)
            self.assertIn(Key.F, ctrl.held_keys)
            self.assertEqual(sim.read_panel_ram(0xFF2101), 0xFD)
            self.assertTrue(ctrl.handle_key("F"))
            sim.step_ms(5)
            self.assertEqual(sim.read_panel_ram(0xFF2101), 0xFF)

            self.assertTrue(ctrl.handle_key("."))
            self.assertEqual(sim.read_panel_ram(0xFF2102), 4)
            self.assertTrue(ctrl.handle_key("="))
            self.assertEqual(sim.read_panel_ram(0xFF2103), 0xFC)

            self.assertTrue(ctrl.handle_key("]"))
            self.assertTrue(ctrl.handle_key(" "))
            self.assertTrue(ctrl.ptt_active)
            self.assertTrue(ctrl.handle_key("d"))
            self.assertTrue(ctrl.cw_dot_active)
            self.assertTrue(ctrl.handle_key("h"))
            self.assertTrue(ctrl.cw_dash_active)
            self.assertTrue(ctrl.handle_key("t"))
            self.assertTrue(ctrl.fc50_attached)
            self.assertTrue(sim.status().fc50_attached)
            self.assertTrue(ctrl.handle_key("+"))
            self.assertTrue(ctrl.handle_key("_"))
            self.assertTrue(ctrl.handle_key("0"))
            self.assertEqual(ctrl.meters.af_pot, 0x90)
            self.assertTrue(ctrl.handle_key("9"))
            self.assertEqual(ctrl.meters.af_pot, 0x80)
            self.assertEqual(len(ctrl.format_lcd_lines(180)), 24)
            self.assertEqual(len(ctrl.format_lcd_lines(80)), 12)
            dsp_lines = ctrl.format_dsp_lines()
            self.assertEqual(len(dsp_lines), 3)
            self.assertIn("FC50:ON", dsp_lines[1])
            self.assertIn("AGC:OFF ", dsp_lines[1])
            self.assertEqual(ctrl.send_cat("A"), "B<")
            self.assertTrue(ctrl.handle_key("Q"))
            self.assertTrue(ctrl.quit_requested)

    def test_load_radio_images_with_profile_path_and_patch_toml(self) -> None:
        main_img = bytearray(b"\xff" * 0x100)
        panel_img = bytearray(b"\xff" * 0x100)
        main_img[0x10] = 0x11
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            mp = td / "main.bin"
            pp = td / "panel.bin"
            mp.write_bytes(main_img)
            pp.write_bytes(panel_img)

            m_sha = hashlib.sha256(main_img).hexdigest()
            p_sha = hashlib.sha256(panel_img).hexdigest()
            prof = td / "profile.toml"
            prof.write_text(
                f'[[component]]\nboard = "MAIN"\nversion = "test"\n'
                f'name = "AH065_M_TEST.SFL"\n'
                f'decoded_bytes = {len(main_img)}\ndecoded_sha256 = "{m_sha}"\n\n'
                f'[[component]]\nboard = "PANEL"\nversion = "test"\n'
                f'name = "AH065_P_TEST.SFL"\n'
                f'decoded_bytes = {len(panel_img)}\ndecoded_sha256 = "{p_sha}"\n',
                encoding="utf-8",
            )
            patch_dir = td / "tiny-toml"
            patch_dir.mkdir()
            (patch_dir / "patch.toml").write_text(
                'name = "Tiny TOML"\n'
                'version = "1.0"\n'
                'note = "synthetic test patch"\n\n'
                "[target.main]\n"
                'release = "test"\n\n'
                "[[target.main.bytes]]\n"
                "address = 0x10\n"
                'hex = "22"\n',
                encoding="utf-8",
            )
            out_m, out_p, applied = load_radio_images(mp, pp, [patch_dir], profile=prof)
            self.assertEqual(applied, ["tiny-toml"])
            self.assertEqual(out_m[0x10], 0x22)
            self.assertEqual(out_p, bytes(panel_img))


class SimBackendSelectionTests(unittest.TestCase):
    def test_backend_validation_and_missing_rust_dir(self) -> None:
        from ft891study import elfsim, radiosim
        from tools import check_dsp_sys_emu

        with patch.dict(os.environ, {"FT891_SIM_BACKEND": "bogus"}):
            with self.assertRaises(ValueError):
                radiosim.build_shared_library()
            with self.assertRaises(ValueError):
                elfsim.build_elf_sim()
            with self.assertRaises(ValueError):
                check_dsp_sys_emu.ensure_native_runner()

        with tempfile.TemporaryDirectory() as empty_dir:
            with patch.dict(
                os.environ,
                {"FT891_SIM_BACKEND": "rust", "FT891_SIM_DIR": empty_dir},
            ):
                with self.assertRaises(FileNotFoundError):
                    radiosim.build_shared_library()
                with self.assertRaises(FileNotFoundError):
                    elfsim.build_elf_sim()
                with self.assertRaises(FileNotFoundError):
                    check_dsp_sys_emu.ensure_native_runner()

    def test_rust_loaders_resolve_cargo_json_artifacts_with_custom_target(self) -> None:
        from ft891study import elfsim, radiosim, simbuild
        from tools import check_dsp_sys_emu

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            sim_dir = root / "ft891-sim"
            sim_dir.mkdir()
            (sim_dir / "Cargo.toml").write_text("[workspace]\n", encoding="utf-8")
            custom_target = root / "custom-target"
            rel_dir = custom_target / "aarch64-apple-darwin" / "release"
            rel_dir.mkdir(parents=True)

            if sys.platform == "darwin":
                lib_name = "libft891sim.dylib"
            elif os.name == "nt":
                lib_name = "ft891sim.dll"
            else:
                lib_name = "libft891sim.so"
            exe_suffix = ".exe" if os.name == "nt" else ""
            expected_lib = (rel_dir / lib_name).resolve()
            expected_elf = (rel_dir / f"h8sx-elf-run{exe_suffix}").resolve()
            expected_dsp = (rel_dir / f"c674x-run{exe_suffix}").resolve()
            for p in (expected_lib, expected_elf, expected_dsp):
                p.write_bytes(b"stub")

            seen_cmds: list[list[str]] = []

            def fake_run(
                cmd: list[str], **kwargs: object
            ) -> subprocess.CompletedProcess[str]:
                del kwargs
                seen_cmds.append(list(cmd))
                if "ft891-sim-ffi" in cmd:
                    msg = {
                        "reason": "compiler-artifact",
                        "target": {"name": "ft891sim", "kind": ["cdylib", "rlib"]},
                        "filenames": [
                            str(expected_lib),
                            str(rel_dir / "libft891sim.rlib"),
                        ],
                        "executable": None,
                    }
                elif "h8sx-elf-run" in cmd:
                    msg = {
                        "reason": "compiler-artifact",
                        "target": {"name": "h8sx-elf-run", "kind": ["bin"]},
                        "filenames": [str(expected_elf)],
                        "executable": str(expected_elf),
                    }
                else:
                    msg = {
                        "reason": "compiler-artifact",
                        "target": {"name": "c674x-run", "kind": ["bin"]},
                        "filenames": [str(expected_dsp)],
                        "executable": str(expected_dsp),
                    }
                return subprocess.CompletedProcess(
                    cmd, 0, stdout=json.dumps(msg) + "\n", stderr=""
                )

            env = {
                "FT891_SIM_BACKEND": "rust",
                "FT891_SIM_DIR": str(sim_dir),
                "CARGO_TARGET_DIR": str(custom_target),
                "CARGO_BUILD_TARGET": "aarch64-apple-darwin",
                "CARGO": "cargo",
            }
            with (
                patch.dict(os.environ, env),
                patch.object(simbuild.subprocess, "run", side_effect=fake_run),
            ):
                self.assertEqual(radiosim.build_shared_library(), expected_lib)
                self.assertEqual(elfsim.build_elf_sim(), expected_elf)
                self.assertEqual(check_dsp_sys_emu.ensure_native_runner(), expected_dsp)

            self.assertEqual(len(seen_cmds), 3)
            for cmd in seen_cmds:
                self.assertIn("--message-format=json", cmd)
                self.assertIn("--target-dir", cmd)
                idx = cmd.index("--target-dir")
                self.assertEqual(cmd[idx + 1], str(custom_target.resolve()))


if __name__ == "__main__":
    unittest.main()
