"""Stock MAIN 01-10 virtual DVS 0x47 playback and async 0xC7 reply verification.

Exercises stock MAIN 01-10's dsp_rx_dispatch (0x0203DE) -> dsp_rx_dvs_reply_handler
(0x02046C) end-to-end with PANEL 01-01 in RadioSim. Does not validate physical NOR
audio or on-radio hardware behavior.

Run from the study root: python -m sim.tests.verify_dvs_playback DECODED_DIR
"""

from __future__ import annotations

import argparse
import unittest
from pathlib import Path

from ft891study.radiosim import RadioSim
from ft891study.stock import read_decoded

DVS_ACK_FLAGS = 0xFF2041
TX_RX_SEQ_STATE = 0xFF23FC
DVS_SEL_CH = 0xFF242F


class DvsPlaybackVerification(unittest.TestCase):
    main: bytes
    panel: bytes
    _booted_sim: RadioSim
    _snap_ch1: bytes

    @classmethod
    def setUpClass(cls) -> None:
        cls._booted_sim = RadioSim(cls.main, cls.panel)
        sim = cls._booted_sim
        sim.boot_to_operating()
        sim.step_ms(200)
        # USB, Speech Processor ON (fires 0xA5 TX polls alongside 0xA1/0xA2),
        # and Menu 05-11 Voice Recording ON so REC SETTING exposes PB + CH1..CH5.
        self_setup = sim.cat("FA014200000;MD02;PR01;EX05111;")
        if self_setup != "":
            raise RuntimeError(f"Unexpected setup CAT reply: {self_setup!r}")
        # Navigate 4 [F] taps to REC SETTING, toggle PB (Transmit on playback) ON,
        # then highlight CH1 (2 detents past PB).
        for _ in range(4):
            sim.key_tap("f", hold_ms=80, settle_ms=100)
        sim.turn_multi(1, step_ms=40)
        sim.key_tap("multi", hold_ms=80, settle_ms=100)
        sim.turn_multi(2, step_ms=40)
        cls._snap_ch1 = sim.snapshot()

    @classmethod
    def tearDownClass(cls) -> None:
        cls._booted_sim.close()

    def setUp(self) -> None:
        self.sim = self._booted_sim
        self.sim.restore(self._snap_ch1)
        self.sim.set_dvs_playback(5476, empty_mask=0x1C, channel_durations_ms={1: 3881})

    def test_default_slots_and_record_cycle(self) -> None:
        # Default CH1 is populated (5476 ms): tapping MULTI plays CH1 on TX.
        self.sim.key_tap("multi", hold_ms=50, settle_ms=30)
        self.sim.step_ms(200)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0xA0)
        self.assertEqual(self.sim.read_main_ram(TX_RX_SEQ_STATE), 3)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX2;")
        self.assertEqual(self.sim.dvs_state().mode_name, "PLAYING")
        # Stop playback cleanly.
        self.sim.cat("PB00;", wait_ms=100)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX0;")

        # Record a 350 ms clip onto empty CH3 via CAT LM03; -> PTT -> LM00;.
        self.assertTrue(bool(self.sim.dvs_state().empty_mask & (1 << 2)))
        self.sim.cat("LM03;", wait_ms=150)
        self.sim.set_ptt(mic=True)
        self.sim.step_ms(350)
        self.assertEqual(self.sim.dvs_state().mode_name, "RECORDING")
        self.assertEqual(self.sim.dvs_state().active_ch, 2)
        self.sim.cat("LM00;", wait_ms=100)
        self.sim.set_ptt(mic=False)
        self.sim.step_ms(100)

        rec_state = self.sim.dvs_state()
        self.assertFalse(bool(rec_state.empty_mask & (1 << 2)))
        self.assertGreaterEqual(rec_state.duration_ms[2], 300)
        self.assertLessEqual(rec_state.duration_ms[2], 500)

        # Play back newly recorded CH3 via CAT PB03; and verify TX -> RX EOF recovery.
        self.sim.cat("PB03;", wait_ms=100)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX2;")
        self.sim.step_ms(rec_state.duration_ms[2] + 150)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX0;")
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0x00)

    def test_eof_tx_to_rx_recovery_across_poll_phases(self) -> None:
        # Sweep 120..216 ms in 4 ms steps to cross every 30 ms (0xA1/0xA5)
        # and 50 ms (0xA2) DSP poll phase without colliding with poll replies.
        for dur in range(120, 220, 4):
            with self.subTest(duration_ms=dur):
                self.sim.restore(self._snap_ch1)
                self.sim.set_dvs_playback(dur)
                self.sim.key_tap("multi", hold_ms=50, settle_ms=30)
                self.assertEqual(self.sim.read_main_ram(DVS_SEL_CH), 0)
                self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0xA0)
                self.assertEqual(self.sim.read_main_ram(TX_RX_SEQ_STATE), 3)
                self.assertEqual(self.sim.cat("TX;", wait_ms=10), "TX2;")
                self.assertTrue(self.sim.dsp_summary().tx_active)

                self.sim.step_ms(dur + 120)
                self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0x00)
                self.assertEqual(self.sim.read_main_ram(TX_RX_SEQ_STATE), 0)
                self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX0;")
                self.assertFalse(self.sim.dsp_summary().tx_active)

    def test_empty_slot_notification_aborts_playback(self) -> None:
        self.sim.set_dvs_playback(2000, empty_mask=1 << 0)
        self.sim.key_tap("multi", hold_ms=50, settle_ms=120)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0x00)
        self.assertEqual(self.sim.read_main_ram(TX_RX_SEQ_STATE), 0)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX0;")
        self.assertFalse(self.sim.dsp_summary().tx_active)

    def test_early_stop_cancels_pending_eof(self) -> None:
        self.sim.set_dvs_playback(400)
        self.sim.key_tap("multi", hold_ms=50, settle_ms=30)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0xA0)
        self.assertEqual(self.sim.cat("TX;", wait_ms=10), "TX2;")

        # CAT PB00; stops DVS playback and queues 0x47 stop.
        self.sim.cat("PB00;", wait_ms=100)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0x00)
        self.assertEqual(self.sim.read_main_ram(TX_RX_SEQ_STATE), 0)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX0;")

        # Re-trigger immediately: a stale EOF from the cancelled cycle must not cut
        # the fresh 400 ms playback short at ~220 ms.
        self.sim.key_tap("multi", hold_ms=50, settle_ms=30)
        self.assertEqual(self.sim.cat("TX;", wait_ms=10), "TX2;")
        self.sim.step_ms(220)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0xA0)
        self.assertEqual(self.sim.cat("TX;", wait_ms=10), "TX2;")
        self.sim.step_ms(260)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0x00)
        self.assertEqual(self.sim.read_main_ram(TX_RX_SEQ_STATE), 0)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX0;")

    def test_snapshot_restore_preserves_mid_playback_countdown(self) -> None:
        self.sim.set_dvs_playback(300)
        self.sim.key_tap("multi", hold_ms=50, settle_ms=30)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0xA0)
        mid_snap = self.sim.snapshot()

        self.sim.step_ms(320)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0x00)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX0;")

        self.sim.restore(mid_snap)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0xA0)
        self.assertEqual(self.sim.read_main_ram(TX_RX_SEQ_STATE), 3)
        self.sim.step_ms(320)
        self.assertEqual(self.sim.read_main_ram(DVS_ACK_FLAGS), 0x00)
        self.assertEqual(self.sim.read_main_ram(TX_RX_SEQ_STATE), 0)
        self.assertEqual(self.sim.cat("TX;", wait_ms=20), "TX0;")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    folder = parser.parse_args().decoded
    DvsPlaybackVerification.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    DvsPlaybackVerification.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
