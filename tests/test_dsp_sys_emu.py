"""Offline unit tests for tools/check_dsp_sys_emu.py (no stock firmware)."""

from __future__ import annotations

import unittest

from tools.check_dsp_sys_emu import (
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


if __name__ == "__main__":
    unittest.main()
