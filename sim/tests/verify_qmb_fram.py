"""Stock MAIN 01-10 QMB recall cursor and deferred tuning persistence.

Run from the study root: python -m sim.tests.verify_qmb_fram DECODED_DIR
"""

import argparse
import unittest
from pathlib import Path

from ft891study.radiosim import RadioSim
from ft891study.stock import read_decoded

QMB_STATE = 0xFF8CE4
QMB_SAVED = slice(0x164, 0x166)
BROWSE = 0xFF8E36
DIRTY = 0xFF200D
VFO_A = 0xFF2114
# 40 m band record, bank 0, frequency at +0x4a.
FREQ_A = 0x089E + 3 * 0x5A + 0x4A
FREQ_B = 0x1654 + 3 * 0x5A + 0x4A


class QmbFram(unittest.TestCase):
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
        cls.baseline = cls.sim.snapshot()

    def setUp(self):
        self.sim.restore(self.baseline)

    def assert_cursor(self, active, packed):
        pair = bytes([active, packed])
        self.assertEqual(self.sim.read_main_ram_bytes(QMB_STATE, 2), pair)
        self.assertEqual(self.sim.fram_bytes()[QMB_SAVED], pair)

    def frequency(self):
        return int.from_bytes(self.sim.read_main_ram_bytes(VFO_A, 4), "big")

    def test_recall_saves_current_index_before_advancing(self):
        sim = self.sim
        for slot in range(1, 5):
            sim.turn_main_dial(1)
            sim.step_ms(200)
            self.assertEqual(sim.cat("QI;", wait_ms=1200), "")
            self.assert_cursor(0, slot << 4)
        for index, packed in enumerate((0x40, 0x31, 0x22, 0x13)):
            self.assertEqual(sim.cat("QR;", wait_ms=1200), "")
            self.assertEqual(self.frequency(), 7_000_040 - index * 10)
            self.assert_cursor(1, packed)
            self.assertEqual(sim.read_main_ram(BROWSE), (index + 1) % 4)
        sim.turn_main_dial(1)
        sim.step_ms(200)
        self.assert_cursor(0, 0x13)

    def test_tuning_rewrites_qmb_pair_but_defers_frequency(self):
        sim = self.sim
        self.assertEqual(sim.cat("FA007159000;", wait_ms=500), "")
        baseline = sim.fram_bytes()
        self.assertEqual(
            int.from_bytes(baseline[FREQ_A : FREQ_A + 4], "big"), 7_159_000
        )
        self.assertEqual(sim.read_main_ram(DIRTY) & 0xF0, 0)
        # Mark only the saved pair, not live RAM. A byte counter alone cannot
        # identify which addresses were rewritten if the values did not change.
        marked = bytearray(baseline)
        marked[QMB_SAVED] = b"\x01\x31"
        sim.load_fram(marked)
        for steps in (1, -1, 4):
            writes = sim.status().fram_write_count
            sim.turn_main_dial(steps)
            sim.step_ms(500)
            self.assertEqual(sim.status().fram_write_count - writes, 2 * abs(steps))
            self.assertEqual(sim.fram_bytes(), baseline)
            self.assertEqual(sim.read_main_ram(DIRTY) & 0xF0, 0x40)
        self.assertEqual(self.frequency(), 7_159_040)
        sim.step_ms(1000)
        self.assertEqual(sim.fram_bytes(), baseline)
        sim.key_tap("AB")
        sim.step_ms(500)
        self.assertEqual(
            int.from_bytes(sim.fram_bytes()[FREQ_B : FREQ_B + 4], "big"), 7_159_040
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    folder = parser.parse_args().decoded
    QmbFram.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    QmbFram.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
