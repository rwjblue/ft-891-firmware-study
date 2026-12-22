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
PORT_D = 0xFFFF5C
PORT_D_DIRECTION = 0xFFFB8C
PORT_M = 0xFFEE51
SYNTH_CHANGE_FLAGS = 0xFF2014
BAND_CHANGE_PULSE_TIMER = 0xFF23D3
AM_SELECT = 0x10
FM_SELECT = 0x20
ATT_IPO_MASK = 0xC0


class ModeSelection(unittest.TestCase):
    main: bytes
    panel: bytes
    sim: RadioSim
    baseline: bytes

    @classmethod
    def setUpClass(cls):
        cls.sim = RadioSim(cls.main, cls.panel)
        cls.addClassCleanup(cls.sim.close)
        cls.sim.boot_to_operating()
        cls.sim.step_ms(200)
        if not cls.sim.dsp_summary().link_ready:
            raise AssertionError("DSP link not ready after boot")
        cls.baseline = cls.sim.snapshot()

    def setUp(self):
        self.sim.restore(self.baseline)
        self.assertTrue(self.sim.dsp_summary().link_ready)

    def set_menu(self, menu, value):
        self.assertEqual(self.sim.cat(f"EX{menu}{value};", wait_ms=200), "")
        self.assertEqual(self.sim.cat(f"EX{menu};"), f"EX{menu}{value};")

    def commands_since(self, start):
        count = self.sim.dsp_summary().cmd_count - start
        log = self.sim.dsp_log()
        self.assertGreaterEqual(count, 0)
        self.assertLessEqual(count, len(log), "DSP command history lost")
        return log[len(log) - count :]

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
        commands = self.commands_since(before.cmd_count)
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

    def check_mode_pins(self, md):
        # Compare register shadows, not external pin levels or the mock's
        # interpretation of DSP code 5. MD04/B are FM; MD05/D are AM.
        mask = AM_SELECT | FM_SELECT
        expected = {"4": FM_SELECT, "B": FM_SELECT, "5": AM_SELECT, "D": AM_SELECT}
        self.assertEqual(self.sim.main_io_shadow(PORT_D_DIRECTION) & mask, mask)
        self.assertEqual(self.sim.main_io_shadow(PORT_D) & mask, expected.get(md, 0))

    def test_passband_menu_and_mic_ptt(self):
        def commands(start):
            return [
                (c.op, c.arg)
                for c in self.commands_since(start)
                if c.op in (0x10, 0x51, 0x52, 0x55)
            ]

        self.assertEqual(self.sim.cat("EX1109;"), "EX11093;")
        for value in (0, 1, 2, 3, 4, 4, 1):
            before = self.sim.dsp_summary().cmd_count
            self.set_menu("1109", value)
            self.assertEqual(commands(before), [(0x55, value)])
        # Leave 1 selected to distinguish rejection from clipping to 4.
        for value in range(5, 10):
            before = self.sim.dsp_summary().cmd_count
            self.assertEqual(self.sim.cat(f"EX1109{value};", wait_ms=180), "?;")
            self.assertEqual(self.sim.cat("EX1109;"), "EX11091;")
            self.assertEqual(commands(before), [])
        self.set_menu("1109", 4)

        # The default BFO can translate two different CAT modes to the same
        # DSP mode. Look for a new 0x51 only when the TX cache changes.
        for md, expected_mode, selector in (
            ("2", 1, 4),
            ("1", 1, 4),
            ("3", 7, 3),
            ("7", 7, 3),
            ("5", 5, 2),
            ("4", 5, None),
            ("B", 5, None),
            ("D", 5, 2),
            ("C", 9, 3),
            ("6", 8, 3),
            ("9", 8, 3),
            ("1", 1, 4),
        ):
            with self.subTest(md=md):
                before = self.sim.dsp_summary().cmd_count
                self.assertEqual(self.sim.cat(f"MD0{md};", wait_ms=200), "")
                self.assertEqual(self.sim.cat("MD0;"), f"MD0{md};")
                self.assertEqual(commands(before), [])
                self.check_mode_pins(md)
                before = self.sim.dsp_summary()
                expected = []
                if before.tx_mode != expected_mode:
                    expected.append((0x51, expected_mode))
                if selector is not None:
                    expected.append((0x55, selector))
                self.sim.set_ptt(mic=True)
                self.sim.step_ms(230)
                self.assertEqual(commands(before.cmd_count), [*expected, (0x10, 1)])
                self.assertEqual(self.sim.dsp_summary().tx_mode, expected_mode)
                self.check_mode_pins(md)
                before = self.sim.dsp_summary().cmd_count
                self.sim.set_ptt()
                self.sim.step_ms(230)
                self.assertEqual(commands(before), [(0x10, 0)])
                self.check_mode_pins(md)

    def test_am_fm_share_mode_code_not_width_command(self):
        for md, mode, width_op in (
            ("4", 5, 0x38),  # FM
            ("5", 4, 0x37),  # AM
            ("B", 5, 0x38),  # FM narrow
            ("D", 4, 0x37),  # AM narrow
        ):
            with self.subTest(md=md):
                commands = self.check_mode(md, mode, mode)
                self.check_mode_pins(md)
                dsp = self.sim.dsp_summary()
                self.assertEqual(dsp.rx_mode, 5)
                modes = [c.arg for c in commands if c.op == 0x31]
                self.assertEqual(modes, [5] if md == "4" else [])
                widths = [(c.op, c.arg) for c in commands if c.op in (0x37, 0x38)]
                self.assertEqual(widths, [(width_op, dsp.width_code[width_op - 0x32])])

    def test_att_ipo_port_d_truth_table(self):
        # Stock MAIN 01-10 maps the four (ATT, IPO) states onto three (PD6, PD7)
        # outputs and never emits (0, 0). Both single-button states share 0xc0.
        self.assertEqual(
            self.sim.main_io_shadow(PORT_D_DIRECTION) & ATT_IPO_MASK, ATT_IPO_MASK
        )
        cases = (
            ("RA00;", "PA01;", 0x80, 1),  # ATT OFF, IPO OFF (AMP ON) -> (0, 1)
            ("RA00;", "PA00;", 0xC0, 3),  # ATT OFF, IPO ON (AMP OFF) -> (1, 1)
            ("RA01;", "PA01;", 0xC0, 3),  # ATT ON,  IPO OFF (AMP ON) -> (1, 1)
            ("RA01;", "PA00;", 0x40, 2),  # ATT ON,  IPO ON (AMP OFF) -> (1, 0)
        )
        for ra_cmd, pa_cmd, expected_pd, expected_cache in cases:
            with self.subTest(ra=ra_cmd, pa=pa_cmd):
                self.assertEqual(self.sim.cat(ra_cmd, wait_ms=120), "")
                self.assertEqual(self.sim.cat(pa_cmd, wait_ms=120), "")
                self.assertEqual(self.sim.cat("RA0;"), ra_cmd)
                self.assertEqual(self.sim.cat("PA0;"), pa_cmd)
                self.assertEqual(
                    self.sim.main_io_shadow(PORT_D) & ATT_IPO_MASK, expected_pd
                )
                self.assertEqual(
                    self.sim.read_main_ram(SYNTH_CHANGE_FLAGS) & 0x03, expected_cache
                )

        # Direct IPO-only <-> ATT-only transitions via VFO A/B swap (SV;) at the
        # same frequency and mode keep (PD6, PD7) = (1, 1) across the swap,
        # producing no Port D change and no PM2 blanking pulse.
        for cmd in ("FA014200000;", "MD02;", "RA00;", "PA00;", "SV;"):
            self.assertEqual(self.sim.cat(cmd, wait_ms=150), "")
        for cmd in ("FA014200000;", "MD02;", "RA01;", "PA01;"):
            self.assertEqual(self.sim.cat(cmd, wait_ms=150), "")
        self.sim.step_ms(50)
        self.assertEqual(self.sim.main_io_shadow(PORT_D) & ATT_IPO_MASK, 0xC0)
        self.assertEqual(self.sim.read_main_ram(BAND_CHANGE_PULSE_TIMER), 0)
        self.assertEqual(self.sim.main_io_shadow(PORT_M) & 0x04, 0)

        def swap_and_check_pulse():
            self.assertEqual(self.sim.cat("SV;", wait_ms=5), "")
            saw_pulse = False
            for _ in range(30):
                self.sim.step_ms(1)
                if (
                    self.sim.read_main_ram(BAND_CHANGE_PULSE_TIMER) != 0
                    or (self.sim.main_io_shadow(PORT_M) & 0x04) != 0
                ):
                    saw_pulse = True
            return saw_pulse

        # ATT-only -> IPO-only -> ATT-only: neither direct swap fires PM2.
        self.assertFalse(
            swap_and_check_pulse(), "ATT-only -> IPO-only should not fire PM2 in stock"
        )
        self.assertEqual(self.sim.cat("RA0;"), "RA00;")
        self.assertEqual(self.sim.cat("PA0;"), "PA00;")
        self.assertEqual(self.sim.main_io_shadow(PORT_D) & ATT_IPO_MASK, 0xC0)

        self.assertFalse(
            swap_and_check_pulse(), "IPO-only -> ATT-only should not fire PM2 in stock"
        )
        self.assertEqual(self.sim.cat("RA0;"), "RA01;")
        self.assertEqual(self.sim.cat("PA0;"), "PA01;")
        self.assertEqual(self.sim.main_io_shadow(PORT_D) & ATT_IPO_MASK, 0xC0)

        # Control check: swapping between normal RX (0x80) and IPO-only (0xc0)
        # DOES fire PM2 / band_change_pulse_timer.
        for cmd in ("RA00;", "PA01;"):
            self.assertEqual(self.sim.cat(cmd, wait_ms=150), "")
        self.sim.step_ms(50)
        self.assertEqual(self.sim.main_io_shadow(PORT_D) & ATT_IPO_MASK, 0x80)
        self.assertTrue(
            swap_and_check_pulse(), "normal RX -> IPO-only should fire PM2 in stock"
        )
        self.assertEqual(self.sim.main_io_shadow(PORT_D) & ATT_IPO_MASK, 0xC0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    folder = parser.parse_args().decoded
    ModeSelection.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    ModeSelection.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
