"""Qualify stock 11-07 SSB BFO CAT writes in RadioSim, not on hardware.

Run from the study root: python -m sim.tests.verify_ssb_bfo_cat DECODED_DIR
"""

import argparse
import unittest
from pathlib import Path

from ft891study.panel_ui import menus
from ft891study.radiosim import RadioSim
from ft891study.stock import read_decoded

SSB_BFO_READ = "EX1107;"
SSB_BFO_FLAGS = 0xFF8D6C
SSB_BFO_FRAM = 0x01EC
SSB_BFO_MASK = 0x03


class SsbBfoCat(unittest.TestCase):
    main: bytes
    panel: bytes
    sim: RadioSim
    baseline: bytes

    @classmethod
    def setUpClass(cls):
        cls.sim = RadioSim(cls.main, cls.panel)
        cls.addClassCleanup(cls.sim.close)
        cls.sim.boot_to_operating()
        cls.sim.step_ms(500)
        if cls.sim.cat("AI;") != "AI0;":
            raise AssertionError("expected AI0; after boot")
        if cls.sim.cat("TX;") != "TX0;":
            raise AssertionError("expected TX0; after boot")
        cls.baseline = cls.sim.snapshot()

    def setUp(self):
        self.sim.restore(self.baseline)

    def boot_idle_rx(self):
        self.sim.boot_to_operating()
        self.sim.step_ms(500)
        self.assertEqual(self.sim.cat("AI;"), "AI0;")
        self.assertEqual(self.sim.cat("TX;"), "TX0;")

    def assert_bfo(self, value, flags):
        expected = (flags & ~SSB_BFO_MASK) | value
        self.assertEqual(self.sim.cat(SSB_BFO_READ), f"EX1107{value};")
        self.assertEqual(self.sim.read_main_ram(SSB_BFO_FLAGS), expected)
        self.assertEqual(self.sim.fram_bytes()[SSB_BFO_FRAM], expected)

    def test_stock_menu_key(self):
        row = menus(self.main)[0x62]
        self.assertEqual((row.number, row.label), ("11-07", "SSB BFO"))

    def test_set_read_restore_and_restart(self):
        initial = self.sim.cat(SSB_BFO_READ)
        self.assertEqual(initial, "EX11072;")
        original = int(initial[-2])
        flags = self.sim.read_main_ram(SSB_BFO_FLAGS)
        self.assert_bfo(original, flags)

        for value, mode in ((0, "USB"), (1, "LSB"), (original, "LSB")):
            with self.subTest(value=value):
                self.assertEqual(self.sim.cat(f"EX1107{value};", wait_ms=500), "")
                self.assert_bfo(value, flags)
                # AUTO selects LSB on the factory 7 MHz VFO. This is DSP
                # control traffic, not audio output from the physical DSP.
                self.assertEqual(self.sim.dsp_summary().rx_mode_name, mode)
                self.sim.power_cycle()
                self.boot_idle_rx()
                self.assert_bfo(value, flags)
                self.assertEqual(self.sim.dsp_summary().rx_mode_name, mode)

    def test_invalid_set_keeps_live_and_saved_value(self):
        # Use a non-default value to expose a silent reset or clamp to AUTO.
        flags = self.sim.read_main_ram(SSB_BFO_FLAGS)
        self.assertEqual(self.sim.cat("EX11070;", wait_ms=500), "")
        self.assert_bfo(0, flags)
        saved = self.sim.fram_bytes()
        for payload in (*"3456789A", "00"):
            with self.subTest(payload=payload):
                self.assertEqual(self.sim.cat(f"EX1107{payload};", wait_ms=500), "?;")
                self.assert_bfo(0, flags)
                self.assertTrue(self.sim.fram_bytes() == saved, "FRAM content changed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    folder = parser.parse_args().decoded
    SsbBfoCat.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    SsbBfoCat.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
