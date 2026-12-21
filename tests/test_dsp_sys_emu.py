"""Offline unit tests for tools/check_dsp_sys_emu.py (no stock firmware)."""

from __future__ import annotations

import json
import struct
import tempfile
import unittest
from pathlib import Path

from tools.check_dsp_sys_emu import (
    L2_BASE,
    apply_patch_jsons,
    run_sys_emu,
    validate_completion_metrics,
    validate_stock_metrics,
)


def _passing_metrics() -> dict:
    return {
        "status": "ok",
        "reached_dsp_main": True,
        "simulated_ms": 14.2,
        "total_cycles": 5_234_688,
        "active_cycles": 5_234_688,
        "idle_cycles": 0,
        "megpd_sleep_cycles": 0,
        "int5_frames": 40,
        "audio_frames_published": 3,
        "audio_frames_consumed": 3,
        "audio_frame_overruns": 0,
        "spi1_transfers": 580,
        "spi1_rate_hz": 44_200.0,
        "int7_wakeups": 580,
        "wakeups": {"4": 7, "5": 40, "6": 8, "7": 580, "8": 0},
        "uart0_replies": [
            {"label": "version", "cmd": "f0", "reply": "0502", "latency_cycles": 90000},
            {
                "label": "rx_mode_usb",
                "cmd": "310100",
                "reply": "06",
                "latency_cycles": 80000,
            },
            {"label": "smeter", "cmd": "a1", "reply": "ff00", "latency_cycles": 110000},
        ],
        "tx_toggle_tested": True,
        "tx_active_observed": True,
        "rx_return_observed": True,
        "emifa_writes": 0,
        "emifa_sbl_faults": 0,
    }


class DspSysEmuValidationTests(unittest.TestCase):
    def test_accepts_healthy_stock_metrics(self) -> None:
        validate_stock_metrics(_passing_metrics(), tx_toggle=True)

    def test_rejects_emifa_writes(self) -> None:
        metrics = _passing_metrics()
        metrics["emifa_writes"] = 1
        with self.assertRaisesRegex(ValueError, "EMIFA CS2"):
            validate_stock_metrics(metrics)

    def test_rejects_audio_frame_overruns(self) -> None:
        metrics = _passing_metrics()
        metrics["audio_frame_overruns"] = 1
        with self.assertRaisesRegex(ValueError, "overruns"):
            validate_stock_metrics(metrics)

    def test_rejects_bad_uart_version_reply(self) -> None:
        metrics = _passing_metrics()
        metrics["uart0_replies"][0]["reply"] = "0000"
        with self.assertRaisesRegex(ValueError, "0xf0"):
            validate_stock_metrics(metrics)

    def test_rejects_insufficient_int5_frames(self) -> None:
        metrics = _passing_metrics()
        metrics["int5_frames"] = 12
        with self.assertRaisesRegex(ValueError, "INT5"):
            validate_stock_metrics(metrics)

    def test_rejects_missing_tx_toggle_observation(self) -> None:
        metrics = _passing_metrics()
        metrics["tx_active_observed"] = False
        with self.assertRaisesRegex(ValueError, "TX toggle"):
            validate_stock_metrics(metrics, tx_toggle=True)
        # Allowed when tx_toggle is disabled
        validate_stock_metrics(metrics, tx_toggle=False)

    def test_validate_completion_rejects_budget_exhaustion(self) -> None:
        metrics = _passing_metrics()
        validate_completion_metrics(metrics, min_int5=40)
        exhausted = {
            **metrics,
            "status": "budget_exhausted",
            "target_reached": False,
            "int5_frames": 0,
        }
        with self.assertRaisesRegex(ValueError, "budget_exhausted"):
            validate_completion_metrics(exhausted, min_int5=40)
        short = {**metrics, "int5_frames": 10}
        with self.assertRaisesRegex(ValueError, "INT5"):
            validate_completion_metrics(short, min_int5=40)


class DspSysEmuNativeBackendTests(unittest.TestCase):
    def test_apply_patch_jsons_dat_l2_and_expect_check(self) -> None:
        base = bytearray(256 * 1024)
        base[0x100:0x104] = bytes.fromhex("11223344")
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "overlay.patch.json"
            p.write_text(
                json.dumps(
                    {
                        "id": "unit-dat-l2",
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": hex(L2_BASE + 0x200), "hex": "aabbccdd"}
                                ],
                                "regions": [
                                    {
                                        "address": hex(L2_BASE + 0x100),
                                        "expect": "11223344",
                                        "hex": "55667788",
                                    }
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            patched, ids = apply_patch_jsons(bytes(base), [p])
            self.assertEqual(ids, ["unit-dat-l2"])
            self.assertEqual(patched[0x100:0x104], bytes.fromhex("55667788"))
            self.assertEqual(patched[0x200:0x204], bytes.fromhex("aabbccdd"))

            # Expect mismatch must fail closed
            base[0x100] = 0xFF
            with self.assertRaisesRegex(ValueError, "expect mismatch"):
                apply_patch_jsons(bytes(base), [p])

    def test_apply_patch_jsons_legacy_dat_lift(self) -> None:
        # Build a tiny synthetic TI boot table (.dat): 12-byte header + 1 section + 0 terminator
        raw_dat = bytearray(12)
        raw_dat += struct.pack("<II", 4, L2_BASE + 0x40) + bytes.fromhex("01020304")
        raw_dat += struct.pack("<I", 0)
        with tempfile.TemporaryDirectory() as tmp:
            dat_path = Path(tmp) / "fake.dat"
            dat_path.write_bytes(raw_dat)
            p = Path(tmp) / "legacy.patch.json"
            p.write_text(
                json.dumps(
                    {
                        "id": "unit-legacy-dat",
                        "targets": {
                            "dsp": {
                                "format": "dat",
                                "regions": [
                                    {
                                        "offset": 20,
                                        "expect": "01020304",
                                        "hex": "deadbeef",
                                    }
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            patched, ids = apply_patch_jsons(bytes(256 * 1024), [p], stock_dat=dat_path)
            self.assertEqual(ids, ["unit-legacy-dat"])
            self.assertEqual(patched[0x40:0x44], bytes.fromhex("deadbeef"))

    def test_apply_patch_jsons_order_independent_stacking_and_collision(self) -> None:
        # Build a synthetic .dat with a 16-byte stock section at L2_BASE+0x40.
        stock_sec = bytes.fromhex("0102030405060708090a0b0c0d0e0f10")
        raw_dat = bytearray(12)
        raw_dat += struct.pack("<II", len(stock_sec), L2_BASE + 0x40) + stock_sec
        raw_dat += struct.pack("<I", 0)

        base_l2 = bytearray(256 * 1024)
        base_l2[0x40 : 0x40 + len(stock_sec)] = stock_sec

        with tempfile.TemporaryDirectory() as tmp:
            dat_path = Path(tmp) / "stock.dat"
            dat_path.write_bytes(raw_dat)

            # Legacy dat patch edits bytes 0x40..0x44 and appends a new section at 0x100
            new_sec = struct.pack("<II", 4, L2_BASE + 0x100) + bytes.fromhex("cafebabe")
            p_legacy = Path(tmp) / "legacy.patch.json"
            p_legacy.write_text(
                json.dumps(
                    {
                        "id": "legacy-scope",
                        "targets": {
                            "dsp": {
                                "format": "dat",
                                "result_size": len(raw_dat) + len(new_sec),
                                "regions": [
                                    {
                                        "offset": 20,
                                        "expect": "01020304",
                                        "hex": "deadbeef",
                                    },
                                    {
                                        "offset": len(raw_dat) - 4,
                                        "hex": (new_sec + struct.pack("<I", 0)).hex(),
                                    },
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )

            # Modern dat-l2 patch edits disjoint bytes 0x48..0x4c + new section at 0x200
            p_l2 = Path(tmp) / "modern.patch.json"
            p_l2.write_text(
                json.dumps(
                    {
                        "id": "modern-idle",
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": hex(L2_BASE + 0x200), "hex": "11223344"}
                                ],
                                "regions": [
                                    {
                                        "offset": hex(L2_BASE + 0x48),
                                        "expect": "090a0b0c",
                                        "hex": "aabbccdd",
                                    }
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )

            fwd, fwd_ids = apply_patch_jsons(
                bytes(base_l2), [p_legacy, p_l2], stock_dat=dat_path
            )
            rev, rev_ids = apply_patch_jsons(
                bytes(base_l2), [p_l2, p_legacy], stock_dat=dat_path
            )
            self.assertEqual(fwd_ids, ["legacy-scope", "modern-idle"])
            self.assertEqual(rev_ids, ["modern-idle", "legacy-scope"])
            self.assertEqual(fwd, rev)
            self.assertEqual(fwd[0x40:0x44], bytes.fromhex("deadbeef"))
            self.assertEqual(fwd[0x48:0x4C], bytes.fromhex("aabbccdd"))
            self.assertEqual(fwd[0x100:0x104], bytes.fromhex("cafebabe"))
            self.assertEqual(fwd[0x200:0x204], bytes.fromhex("11223344"))

            # Overlapping edits at 0x40..0x44 must be rejected in BOTH orders
            p_collide = Path(tmp) / "collide.patch.json"
            p_collide.write_text(
                json.dumps(
                    {
                        "id": "colliding-l2",
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "regions": [
                                    {
                                        "offset": hex(L2_BASE + 0x40),
                                        "hex": "55667788",
                                    }
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "collision"):
                apply_patch_jsons(
                    bytes(base_l2), [p_legacy, p_collide], stock_dat=dat_path
                )
            with self.assertRaisesRegex(ValueError, "collision"):
                apply_patch_jsons(
                    bytes(base_l2), [p_collide, p_legacy], stock_dat=dat_path
                )

            # Overlapping dat-l2 sections must also be rejected
            p_sec_collide = Path(tmp) / "sec-collide.patch.json"
            p_sec_collide.write_text(
                json.dumps(
                    {
                        "id": "sec-collide",
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": hex(L2_BASE + 0x200), "hex": "99887766"}
                                ],
                            }
                        },
                    }
                ),
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "collision"):
                apply_patch_jsons(bytes(base_l2), [p_l2, p_sec_collide])

    def test_native_backend_runs_synthetic_l2_image(self) -> None:
        # Synthetic L2 image: 64 bytes of NOP 1 (0x00000000) -> completes cleanly at max_cycles
        l2 = bytes(4096)
        with tempfile.TemporaryDirectory() as tmp:
            img = Path(tmp) / "synthetic.bin"
            img.write_bytes(l2)
            for aot in (False, True):
                metrics = run_sys_emu(
                    img,
                    backend="native",
                    entry=hex(L2_BASE),
                    min_int5=0,
                    max_cycles=16,
                    tx_toggle=None,
                    verify_stock=False,
                    aot=aot,
                )
                self.assertEqual(metrics["status"], "ok")
                self.assertEqual(metrics["total_cycles"], 16)
                self.assertEqual(metrics["active_cycles"], 16)
                self.assertEqual(metrics["emifa_writes"], 0)


if __name__ == "__main__":
    unittest.main()
