"""Stock MAIN 01-10 / PANEL 01-01 CAT requests vs. DSP control commands, not audio.

Run from the study root: python -m sim.tests.verify_mode_selection DECODED_DIR
"""

import argparse
import unittest
from pathlib import Path

from ft891study.radiosim import RadioSim
from ft891study.stock import read_decoded

OPERATING_MODE = 0xFF2070
DSP_LAST_RX_MODE = 0xFF2D3B
DSP_MODE_CODE_TABLE = 0x1FEA6


class ModeSelection(unittest.TestCase):
    main: bytes
    panel: bytes

    def setUp(self):
        self.sim = self.enterContext(RadioSim(self.main, self.panel))
        self.sim.boot_to_operating()
        self.sim.step_ms(200)
        self.assertTrue(self.sim.dsp_summary().link_ready)

    def set_menu(self, menu, value):
        self.assertEqual(self.sim.cat(f"EX{menu}{value};", wait_ms=200), "")
        self.assertEqual(self.sim.cat(f"EX{menu};"), f"EX{menu}{value};")

    def check_mode(self, md, requested, effective):
        before = self.sim.dsp_summary()
        self.assertEqual(self.sim.cat(f"MD0{md};", wait_ms=200), "")
        self.assertEqual(self.sim.cat("MD0;"), f"MD0{md};")
        self.assertEqual(self.sim.read_main_ram(OPERATING_MODE) & 0x0F, requested)
        # Predict the table index from the BFO rules, not the mock's mode label.
        code = self.main[DSP_MODE_CODE_TABLE + effective]
        self.assertEqual(self.sim.read_main_ram(DSP_LAST_RX_MODE), code)
        dsp = self.sim.dsp_summary()
        self.assertEqual(dsp.rx_mode, code)
        # The cache and summary are bytes; verify all 16 bits on the wire.
        count = dsp.cmd_count - before.cmd_count
        log = self.sim.dsp_log()
        self.assertGreaterEqual(count, 0)
        self.assertLessEqual(count, len(log), "DSP command history lost")
        commands = log[len(log) - count :]
        modes = [c.arg for c in commands if c.op == 0x31]
        if before.rx_mode != code:
            self.assertTrue(modes, "missing RX mode change")
        self.assertEqual(modes, [code] * len(modes))
        return commands

    def test_auto_bfo_boundaries(self):
        self.assertEqual(self.sim.cat("EX1107;"), "EX11072;")  # SSB AUTO
        for hz in (
            4_999_999,
            5_000_000,
            5_499_999,
            5_500_000,
            7_000_000,
            9_999_999,
            10_000_000,
        ):
            with self.subTest(ssb_hz=hz):
                self.assertEqual(self.sim.cat(f"FA{hz:09d};", wait_ms=200), "")
                usb = 5_000_000 <= hz < 5_500_000 or hz >= 10_000_000
                self.check_mode("1", 0, int(usb))
                self.check_mode("2", 1, int(usb))
                self.assertEqual(self.sim.cat("FA;"), f"FA{hz:09d};")
                self.assertEqual(
                    self.sim.dsp_summary().rx_mode_name, "USB" if usb else "LSB"
                )

        self.set_menu("0707", 2)  # CW AUTO has no 5 MHz exception.
        # Switch before tuning so the CW offset cannot move a boundary case.
        self.assertEqual(self.sim.cat("MD03;", wait_ms=200), "")
        for hz in (5_000_000, 9_999_999, 10_000_000):
            with self.subTest(cw_hz=hz):
                self.assertEqual(self.sim.cat(f"FA{hz:09d};", wait_ms=200), "")
                effective = 2 if hz >= 10_000_000 else 3
                self.check_mode("3", 2, effective)
                self.check_mode("7", 3, effective)
                self.assertEqual(self.sim.cat("FA;"), f"FA{hz:09d};")

    def test_fixed_bfo_and_rtty_rx_polarity(self):
        # Both requests in each pair resolve to the menu-selected MAIN ID.
        for menu, usb_md, usb_id, lsb_md, lsb_id in (
            ("1107", "2", 1, "1", 0),  # SSB
            ("0707", "3", 2, "7", 3),  # CW
            ("0812", "C", 9, "8", 8),  # DATA
            ("1011", "9", 7, "6", 6),  # RTTY
        ):
            for value, effective in enumerate((usb_id, lsb_id)):
                with self.subTest(menu=menu, value=value):
                    self.set_menu(menu, value)
                    self.check_mode(usb_md, usb_id, effective)
                    self.check_mode(lsb_md, lsb_id, effective)

        self.set_menu("1011", 1)  # Fix RTTY BFO to LSB.
        self.set_menu("1007", 1)  # TX polarity does not reverse RX.
        self.check_mode("9", 7, 6)
        self.set_menu("1006", 1)  # RX polarity swaps the selected ID.
        self.check_mode("6", 6, 7)
        self.check_mode("9", 7, 7)

    def test_am_fm_share_mode_code_not_width_command(self):
        for md, mode, width_op in (
            ("4", 5, 0x38),  # FM
            ("5", 4, 0x37),  # AM
            ("B", 5, 0x38),  # FM narrow
            ("D", 4, 0x37),  # AM narrow
        ):
            with self.subTest(md=md):
                commands = self.check_mode(md, mode, mode)
                dsp = self.sim.dsp_summary()
                self.assertEqual(dsp.rx_mode, 5)
                modes = [c.arg for c in commands if c.op == 0x31]
                self.assertEqual(modes, [5] if md == "4" else [])
                widths = [(c.op, c.arg) for c in commands if c.op in (0x37, 0x38)]
                self.assertEqual(widths, [(width_op, dsp.width_code[width_op - 0x32])])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    folder = parser.parse_args().decoded
    ModeSelection.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    ModeSelection.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
