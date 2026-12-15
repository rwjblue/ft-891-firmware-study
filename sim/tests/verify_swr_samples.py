"""Stock SWR display values vs synthetic detector inputs, not measured RF.

Run from the study root: python -m sim.tests.verify_swr_samples DECODED_DIR
"""

import argparse
import unittest
from pathlib import Path

from ft891study.radiosim import RadioSim
from ft891study.stock import read_decoded

PHDR = 0xFFFBA4
TX_STATE = 0xFF23FC
FWD_RAW = 0xFF243B  # REV_RAW follows
REV_CAL = 0xFF2E9E
SWR_METER = 0xFF893D
SWR_BAR = 0xFF2448


class SwrSamples(unittest.TestCase):
    main: bytes
    panel: bytes

    def test_zero_meter_does_not_establish_a_match(self):
        with RadioSim(self.main, self.panel) as sim:
            sim.boot_to_operating()
            sim.step_ms(200)
            self.assertEqual(sim.cat("FA014200000;MD02;"), "")
            self.assertEqual(sim.cat("FA;MD0;"), "FA014200000;MD02;")
            sim.set_ptt(mic=True)
            sim.step_ms(150)
            self.assertEqual(sim.read_main_ram(0xFF23AF), 2)  # TX power group
            # Erased simulated calibration is intentional, not a radio default.
            self.assertEqual(sim.read_main_ram(0xFF8C7B), 255)

            # Alternate each zero with a positive result so a stale display fails.
            # Forward, reflected, corrected byte, meter byte, bar byte.
            for forward, reflected, corrected, meter, bar in (
                (100, 10, 19, 52, 204),
                (100, 0, 0, 0, 0),
                (10, 8, 15, 255, 255),
                (9, 8, 15, 0, 0),  # weak forward, not a good match
                (100, 10, 19, 52, 204),
                (100, 129, 0, 0, 0),  # 129 * 255 // 128 = 256 before narrowing
                (255, 10, 19, 13, 51),  # full-scale forward can look plausible
                (100, 10, 19, 52, 204),
            ):
                with self.subTest(forward=forward, reflected=reflected):
                    sim.set_meters(fwd_power=forward, rev_power=reflected)
                    sim.step_ms(40)  # allow several meter ticks, not an RF settle time
                    self.assertEqual(sim.read_main_ram(TX_STATE), 3)
                    self.assertTrue(sim.main_io_shadow(PHDR) & 4)
                    self.assertEqual(
                        sim.read_main_ram_bytes(FWD_RAW, 2), bytes([forward, reflected])
                    )
                    self.assertEqual(sim.read_main_ram(REV_CAL), corrected)
                    # Read RAM before RM6: querying the meter can run the scaler.
                    self.assertEqual(sim.read_main_ram(SWR_METER), meter)
                    self.assertEqual(sim.read_main_ram(SWR_BAR), bar)
                    self.assertEqual(sim.cat("RM6;"), f"RM6{meter:03d};")

            sim.set_ptt()
            sim.step_ms(250)
            sim.set_meters(fwd_power=0, rev_power=0)
            sim.step_ms(250)
            self.assertEqual(sim.read_main_ram(TX_STATE), 0)
            self.assertFalse(sim.main_io_shadow(PHDR) & 4)
            self.assertEqual(sim.read_main_ram_bytes(FWD_RAW, 2), bytes([100, 10]))
            self.assertEqual(sim.read_main_ram(SWR_METER), 52)
            self.assertEqual(sim.cat("RM6;"), "RM6000;")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    folder = parser.parse_args().decoded
    SwrSamples.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    SwrSamples.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
