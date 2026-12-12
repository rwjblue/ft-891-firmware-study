"""Stock-backed cpu evidence for MAIN 01-10, not a boot-ROM or erase test.

Run from the study root: python -m sim.tests.verify_panel_bridge DECODED_DIR
"""

import argparse
import unittest
from pathlib import Path

from ft891study.radiosim import RadioSim
from ft891study.stock import read_decoded

BOOT_CHECK = 0x1366
BRIDGE = 0x26310
BRIDGE_FLAGS = 0xFF204C
PANEL_RX = 0xFF2100


def silent_peer() -> bytes:
    """Original synthetic PANEL: no ready frame, reply only to received bytes."""
    vector = (0x400).to_bytes(4, "big").ljust(0x400, b"\0")
    return vector + bytes.fromhex(
        "017d483000fffe92"  # enable PANEL SCI4 receive/transmit, no interrupts
        "6a2800fffe94 7368 47f6"  # wait for RDRF
        "6a2800fffe95 6aa800ff2100"  # save received byte at PANEL_RX
        "0a08 6aa800fffe93"  # send byte + 1, distinguish from local echo
        "017d480000fffe94 40d8"  # clear receive/transmit flags and poll again
    )


class PanelBridge(unittest.TestCase):
    main: bytes
    panel: bytes

    def test_silent_panel_timeout(self):
        with RadioSim(self.main, silent_peer()) as sim:
            waiting = []
            forwarding = None
            # Sample PCs rather than relying on a single instruction boundary:
            # both loops also call the scheduler and service interrupts.
            for ms in range(1, 7001):
                sim.step_ms(1)
                pc = sim.status().main_pc
                if BOOT_CHECK <= pc < 0x13A0:
                    waiting.append(ms)
                if BRIDGE <= pc < 0x26410:
                    forwarding = ms
                    break
            self.assertTrue(waiting)
            self.assertIsNotNone(forwarding)
            self.assertGreaterEqual(waiting[-1] - waiting[0], 4800)
            self.assertLessEqual(forwarding - waiting[0], 5200)
            self.assertEqual(sim.read_main_ram(BRIDGE_FLAGS) & 2, 2)
            self.assertEqual(sim.status().sci4_panel_tx_total, 0)
            self.assertEqual(sim.cat_read(), b"")

            for request in (0x45, 0x00, 0x9A, 0xFF):
                self.assertEqual(sim.cat_write(bytes([request])), 1)
                sim.step_ms(3)
                self.assertEqual(sim.read_panel_ram(PANEL_RX), request)
                self.assertEqual(sim.cat_read(), bytes([(request + 1) & 0xFF]))
            self.assertEqual(sim.status().sci5_tx_total, 4)
            self.assertEqual(sim.status().sci4_panel_tx_total, 4)

    def test_healthy_panel(self):
        with RadioSim(self.main, self.panel) as sim:
            sim.step_ms(2000)
            self.assertGreater(sim.status().sci4_panel_tx_total, 0)
            sim.step_ms(5000)
            self.assertFalse(sim.read_main_ram(BRIDGE_FLAGS) & 2)
            self.assertGreater(sim.status().lcd_write_count, 0)
            self.assertTrue(sim.dsp_summary().link_ready)
            self.assertEqual(sim.cat("ID;"), "ID0650;")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("decoded", type=Path)
    folder = parser.parse_args().decoded
    PanelBridge.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    PanelBridge.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
