"""Offline unit tests for ft891study.scriptsim (declarative .sim.toml runner).

Uses synthetic H8SX dual-MCU images (zero Yaesu firmware required).
"""

from __future__ import annotations

import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from ft891study.radiosim import DspCmd, RadioSim  # noqa: E402
from ft891study.scriptsim import load_script, main, run_script  # noqa: E402
from tests.test_radiosim import (  # noqa: E402
    _build_synthetic_dsp_dat,
    _build_synthetic_dsp_uart_words,
    _build_synthetic_pair,
)


class ScriptSimTests(unittest.TestCase):
    def test_synthetic_end_to_end_script_actions_and_assertions(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        script = {
            "name": "synthetic full coverage",
            "step": [
                {"action": "boot", "timeout_ms": 200, "poll_ms": 10},
                {"action": "assert_dsp", "link_ready": True, "tx_active": False},
                {"action": "assert_leds", "rx": True, "tx": False, "raw": 0x80},
                {
                    "action": "assert_main_ram",
                    "addr": 0xFF2449,
                    "equals": 138,
                    "min": 130,
                    "max": 145,
                },
                {"action": "assert_fram", "addr": 0x0008, "equals": 0xA5},
                {
                    "action": "assert_lcd_region",
                    "rect": [0, 0, 1, 8],
                    "equals_pixels": 4,
                },
                {"action": "snapshot_lcd", "name": "boot_lcd"},
                {"action": "assert_lcd_unchanged", "against": "boot_lcd"},
                {"action": "save_fram", "name": "initial_fram"},
                {"action": "assert_cat", "cmd": "A;", "equals": "B<"},
                {"action": "cat", "cmd": "X"},
                {"action": "key_down", "key": "F"},
                {"action": "step_ms", "ms": 5},
                {"action": "assert_panel_ram", "addr": 0xFF2101, "equals": 0xFD},
                {"action": "key_up", "key": "F"},
                {"action": "step_ms", "ms": 5},
                {"action": "assert_panel_ram", "addr": 0xFF2101, "equals": 0xFF},
                {"action": "key_tap", "key": "A", "hold_ms": 10, "settle_ms": 10},
                {"action": "key_hold", "key": "B", "hold_ms": 20, "settle_ms": 10},
                {
                    "action": "key_chord",
                    "held_key": "F",
                    "second_key": "CLAR",
                    "pre_hold_ms": 10,
                    "chord_ms": 10,
                    "settle_ms": 10,
                },
                {"action": "turn_main_dial", "steps": 6, "step_ms": 5},
                {"action": "assert_panel_ram", "addr": 0xFF2102, "equals": 6},
                {"action": "turn_multi", "detents": 2, "step_ms": 5},
                {"action": "assert_panel_ram", "addr": 0xFF2103, "equals": 0xF8},
                {"action": "set_meters", "smeter": 0x55, "vdd_adc": 0x90},
                {"action": "set_ptt", "mic": True},
                {"action": "set_ptt", "mic": False},
                {"action": "set_cw_key", "dot": True, "dash": False, "tx_req": False},
                {"action": "set_cw_key", "dot": False, "dash": False, "tx_req": False},
                {"action": "turn_enc3", "steps": 2, "step_ms": 5},
                {"action": "set_af_pot", "value": 0x90},
                {"action": "set_fc50", "attached": True, "wait_ms": 10},
                {
                    "action": "set_fc50_load",
                    "antenna_swr10": 32,
                    "matched_swr10": 11,
                    "tune_ms": 200,
                },
                {
                    "action": "assert_fc50",
                    "attached": True,
                    "wait_active": False,
                    "matched": False,
                    "max_swr10": 32,
                },
                {"action": "set_fc50", "attached": False},
                {"action": "assert_fc50", "attached": False},
                {
                    "action": "set_atas",
                    "attached": True,
                    "pos_um": 290000,
                    "min_swr10": 12,
                    "coast_ms": 45,
                    "overcurrent": False,
                },
                {
                    "action": "assert_atas",
                    "attached": True,
                    "motor_dir": 0,
                    "max_swr10": 12,
                    "overcurrent": False,
                },
                {"action": "set_atas", "attached": False},
                {"action": "assert_atas", "attached": False},
                {"action": "set_wdt_timeout", "main_ms": 0, "panel_ms": 0},
                {
                    "action": "assert_wdt",
                    "main_enabled": False,
                    "panel_enabled": False,
                    "main_overflows": 0,
                    "panel_overflows": 0,
                },
                {"action": "load_fram", "name": "initial_fram"},
                {"action": "power_cycle"},
                {"action": "boot", "timeout_ms": 200, "poll_ms": 10},
                {
                    "action": "assert_main_ram",
                    "addr": 0xFF2449,
                    "mask": 0xFF,
                    "not_equals": 0,
                },
            ],
        }

        with RadioSim(main_img, panel_img) as sim:
            res = run_script(sim, script)
        self.assertTrue(res.passed, res.error)
        self.assertEqual(res.steps_run, len(script["step"]))
        self.assertIsNone(res.error)

    def test_assertion_failure_reports_clear_error(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        script = {
            "name": "expected fail",
            "step": [
                {"action": "boot", "timeout_ms": 200, "poll_ms": 10},
                {
                    "label": "check wrong VDD",
                    "action": "assert_main_ram",
                    "addr": 0xFF2449,
                    "equals": 99,
                },
            ],
        }
        with RadioSim(main_img, panel_img) as sim:
            res = run_script(sim, script)
        self.assertFalse(res.passed)
        self.assertEqual(res.steps_run, 1)
        assert res.error is not None
        self.assertIn("check wrong VDD", res.error)
        self.assertIn("expected 0x63", res.error)

    def test_cat_silent_setter_is_an_exact_predicate(self) -> None:
        sim = Mock(spec=RadioSim)
        sim.status.return_value.sim_ms = 0
        step = {"action": "assert_cat", "cmd": "SH0112;", "equals": ""}
        sim.cat.return_value = ""
        self.assertTrue(run_script(sim, {"step": [step]}).passed)
        sim.cat.return_value = "?;"
        self.assertFalse(run_script(sim, {"step": [step]}).passed)
        sim.cat.return_value = ""
        for bad in ({"equals": False}, {"startswith": ""}, {"contains": ""}):
            self.assertIn("string", run_script(sim, {"step": [step | bad]}).error)

    def test_dsp_command_windows(self) -> None:
        mark = {"action": "snapshot_dsp", "name": "before"}
        check = {
            "action": "assert_dsp_commands",
            "since": "before",
            "ops": [0x31, 0x34],
            "equals": [[0x34, 513], [0x31, 7]],
        }
        width = DspCmd(0x34, 1, 2, 513)
        mode = DspCmd(0x31, 7, 0, 7)
        other = DspCmd(0x39, 1, 0, 1)

        def compare(log, count, **changes):
            sim = Mock(spec=RadioSim)
            sim.status.return_value.sim_ms = 0
            sim.dsp_summary.side_effect = [
                Mock(cmd_count=100, rx_rebuild_count=2),
                Mock(cmd_count=100 + count, rx_rebuild_count=3),
            ]
            sim.dsp_log.return_value = log
            return run_script(sim, {"step": [mark, check | changes]})

        self.assertTrue(compare([mode, width, other, mode], 3, rx_rebuilds=1).passed)
        self.assertIn("rebuilds", compare([width, mode], 2, rx_rebuilds=0).error)
        self.assertTrue(compare([width, mode], 0, equals=[]).passed)
        self.assertTrue(compare([width, other], 1, equals=[]).passed)
        self.assertTrue(
            compare([width] * 63 + [mode], 64, ops=[0x31], equals=[[0x31, 7]]).passed
        )
        for commands in ([mode, width], [width, width, mode], [mode], [width]):
            self.assertIn("got", compare(commands, len(commands)).error)
        for delta in (-1, 65):
            self.assertIn("incomplete", compare([other] * 64, delta, equals=[]).error)
        for ops in ([], [True], [-1], [128], "31"):
            self.assertIn("7-bit", compare([], 0, ops=ops).error)
        for bad in (None, [1], [[0x31]], [[0x30, 0]], [[0x31, False]], [[0x31, 65536]]):
            self.assertIn("pairs", compare([], 0, equals=bad).error)
        with RadioSim() as sim:
            script = {"step": [mark, {"action": "power_cycle"}, check | {"equals": []}]}
            self.assertIn("unknown DSP snapshot", run_script(sim, script).error)

    def test_boot_timeout_fails_when_readiness_not_reached(self) -> None:
        import struct

        # Minimal synthetic images that sleep at reset without initializing DSP or LCD
        idle_rom = bytearray(b"\xff" * 0x1000)
        struct.pack_into(">I", idle_rom, 0, 0x000400)
        idle_rom[0x0400:0x0406] = bytes([0x01, 0x80, 0x5A, 0x00, 0x04, 0x00])
        script = {
            "name": "boot timeout",
            "step": [{"action": "boot", "timeout_ms": 20, "poll_ms": 5}],
        }
        with RadioSim(bytes(idle_rom), bytes(idle_rom)) as sim:
            res = run_script(sim, script)
        self.assertFalse(res.passed)
        assert res.error is not None
        self.assertIn("timed out", res.error)

        bad_poll = {
            "name": "bad poll",
            "step": [{"action": "boot", "timeout_ms": 20, "poll_ms": 0}],
        }
        with RadioSim(bytes(idle_rom), bytes(idle_rom)) as sim:
            res2 = run_script(sim, bad_poll)
        self.assertFalse(res2.passed)
        assert res2.error is not None
        self.assertIn("poll_ms must be > 0", res2.error)

    def test_cli_json_output_and_example_scripts_parse(self) -> None:
        # Ensure checked-in example scripts parse cleanly
        for p in sorted((REPO_ROOT / "sim" / "script" / "examples").glob("*.sim.toml")):
            parsed = load_script(p)
            self.assertGreater(len(parsed["step"]), 0)

        main_img, panel_img = _build_synthetic_pair()
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            mp = td / "main.bin"
            pp = td / "panel.bin"
            sp = td / "tiny.sim.toml"
            mp.write_bytes(main_img)
            pp.write_bytes(panel_img)
            sp.write_text(
                'name = "cli smoke"\n'
                '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n'
                '[[step]]\naction = "assert_cat"\ncmd = "A;"\nstartswith = "B"\n',
                encoding="utf-8",
            )
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = main(
                    [
                        "--main",
                        str(mp),
                        "--panel",
                        str(pp),
                        "--script",
                        str(sp),
                        "--json",
                    ]
                )
            self.assertEqual(rc, 0)
            payload = json.loads(buf.getvalue())
            self.assertTrue(payload["passed"])
            self.assertEqual(payload["scripts"][0]["name"], "cli smoke")

    def test_multi_script_reuses_cold_boot_snapshot_safely(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            mp = td / "main.bin"
            pp = td / "panel.bin"
            mp.write_bytes(main_img)
            pp.write_bytes(panel_img)

            # Script 1: read-only snapshot_dsp before boot, then mutate FC-50, then power_cycle + real reboot
            s1 = td / "s1.sim.toml"
            s1.write_text(
                'name = "first"\n'
                '[[step]]\naction = "snapshot_dsp"\nname = "cold"\n'
                '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n'
                '[[step]]\naction = "set_fc50"\nattached = true\nwait_ms = 5\n'
                '[[step]]\naction = "power_cycle"\n'
                '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n',
                encoding="utf-8",
            )
            # Script 2: cold boot with same params -> should reuse cached snapshot and not see s1's FC-50
            s2 = td / "s2.sim.toml"
            s2.write_text(
                'name = "second"\n'
                '[[step]]\naction = "snapshot_dsp"\nname = "cold"\n'
                '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n'
                '[[step]]\naction = "assert_fc50"\nattached = false\n'
                '[[step]]\naction = "assert_cat"\ncmd = "A;"\nstartswith = "B"\n',
                encoding="utf-8",
            )
            # Script 3: mutating action before boot -> must not reuse cached cold boot
            s3 = td / "s3.sim.toml"
            s3.write_text(
                'name = "pre_boot_mutated"\n'
                '[[step]]\naction = "set_fc50"\nattached = true\n'
                '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n'
                '[[step]]\naction = "assert_fc50"\nattached = true\n',
                encoding="utf-8",
            )

            boot_calls = 0
            real_boot = RadioSim.boot_to_operating

            def counted_boot(self_sim, *args, **kwargs):
                nonlocal boot_calls
                boot_calls += 1
                return real_boot(self_sim, *args, **kwargs)

            buf = io.StringIO()
            with (
                patch.object(RadioSim, "boot_to_operating", counted_boot),
                redirect_stdout(buf),
            ):
                rc = main(
                    [
                        "--main",
                        str(mp),
                        "--panel",
                        str(pp),
                        "--script",
                        str(s1),
                        "--script",
                        str(s2),
                        "--script",
                        str(s3),
                        "--json",
                    ]
                )
            self.assertEqual(rc, 0)
            payload = json.loads(buf.getvalue())
            self.assertTrue(payload["passed"], payload)
            # 3 real boots: s1 cold boot + s1 post-power_cycle boot + s3 pre-boot-mutated boot.
            # s2 reuses the cached cold boot snapshot instead of calling boot_to_operating().
            self.assertEqual(boot_calls, 3)

    def test_cli_tri_mcu_dsp_and_assert_dsp_rt(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        dsp_dat = _build_synthetic_dsp_dat(_build_synthetic_dsp_uart_words())
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            mp = td / "main.bin"
            pp = td / "panel.bin"
            dp = td / "dsp.dat"
            sp = td / "tri.sim.toml"
            mp.write_bytes(main_img)
            pp.write_bytes(panel_img)
            dp.write_bytes(dsp_dat)
            sp.write_text(
                'name = "tri-mcu synthetic"\n'
                '[[step]]\naction = "boot"\ntimeout_ms = 200\npoll_ms = 10\n'
                '[[step]]\naction = "assert_dsp"\nlink_ready = true\n'
                '[[step]]\naction = "assert_dsp_rt"\n'
                "attached = true\n"
                "uart_rx_min = 1\n"
                "uart_tx_min = 2\n"
                "emifa_writes_max = 0\n"
                "audio_overruns_max = 0\n",
                encoding="utf-8",
            )
            buf = io.StringIO()
            with redirect_stdout(buf):
                rc = main(
                    [
                        "--main",
                        str(mp),
                        "--panel",
                        str(pp),
                        "--dsp",
                        str(dp),
                        "--no-aot",
                        "--script",
                        str(sp),
                        "--json",
                    ]
                )
            self.assertEqual(rc, 0)
            payload = json.loads(buf.getvalue())
            self.assertTrue(payload["passed"], payload)
            dsp_rt = payload["scripts"][0]["dsp_rt"]
            self.assertTrue(dsp_rt["attached"])
            self.assertEqual(dsp_rt["emifa_writes"], 0)
            self.assertGreaterEqual(dsp_rt["uart_rx_count"], 1)
            self.assertGreaterEqual(dsp_rt["uart_tx_count"], 2)

    def test_cli_tri_mcu_multi_script_isolates_external_inputs_and_fram(self) -> None:
        main_img, panel_img = _build_synthetic_pair()
        dsp_dat = _build_synthetic_dsp_dat(_build_synthetic_dsp_uart_words())
        with tempfile.TemporaryDirectory() as tmp:
            td = Path(tmp)
            mp = td / "main.bin"
            pp = td / "panel.bin"
            dp = td / "dsp.dat"
            s1 = td / "first.sim.toml"
            s2 = td / "second.sim.toml"
            mp.write_bytes(main_img)
            pp.write_bytes(panel_img)
            dp.write_bytes(dsp_dat)
            # Script 1 asserts PTT; script 2 must start from a clean cold baseline.
            s1.write_text(
                'name = "tri-mcu script 1"\n'
                '[[step]]\naction = "step_ms"\nms = 2\n'
                '[[step]]\naction = "set_ptt"\nmic = true\n'
                '[[step]]\naction = "assert_dsp_rt"\nattached = true\n'
                "uart_rx_min = 1\n",
                encoding="utf-8",
            )
            s2.write_text(
                'name = "tri-mcu script 2"\n'
                '[[step]]\naction = "assert_dsp_rt"\nattached = true\n'
                "uart_rx_min = 0\n"
                '[[step]]\naction = "assert_fram"\naddr = 0x0010\nequals = 0xff\n'
                '[[step]]\naction = "step_ms"\nms = 2\n'
                '[[step]]\naction = "assert_dsp_rt"\nattached = true\n'
                "uart_rx_min = 1\n"
                "uart_tx_min = 2\n",
                encoding="utf-8",
            )
            seen_sim_ids: list[int] = []
            seen_start_cycles: list[int] = []
            seen_fram_byte: list[int] = []
            orig_run_script = run_script

            def spy_run_script(sim: RadioSim, script: dict, **kwargs):
                seen_sim_ids.append(id(sim))
                seen_start_cycles.append(sim.dsp_rt_status().total_cycles)
                seen_fram_byte.append(sim.fram_bytes()[0x0010])
                res = orig_run_script(sim, script, **kwargs)
                # Mutate FRAM at end of script 1; script 2 must still see pristine 0xFF.
                if len(seen_sim_ids) == 1:
                    dirty = bytearray(sim.fram_bytes())
                    dirty[0x0010] = 0x42
                    sim.load_fram(bytes(dirty))
                return res

            buf = io.StringIO()
            with (
                patch("ft891study.scriptsim.run_script", spy_run_script),
                redirect_stdout(buf),
            ):
                rc = main(
                    [
                        "--main",
                        str(mp),
                        "--panel",
                        str(pp),
                        "--dsp",
                        str(dp),
                        "--no-aot",
                        "--script",
                        str(s1),
                        "--script",
                        str(s2),
                        "--json",
                    ]
                )
            self.assertEqual(rc, 0, buf.getvalue())
            payload = json.loads(buf.getvalue())
            self.assertTrue(payload["passed"], payload)
            self.assertEqual(len(set(seen_sim_ids)), 2)
            self.assertEqual(seen_start_cycles, [0, 0])
            self.assertEqual(seen_fram_byte, [0xFF, 0xFF])


if __name__ == "__main__":
    unittest.main()
