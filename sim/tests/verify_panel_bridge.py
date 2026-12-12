"""Stock-backed cpu evidence for MAIN 01-10, not a boot-ROM or erase test.

Run from the study root: python -m sim.tests.verify_panel_bridge DECODED_DIR
"""

import argparse
import ctypes
import hashlib
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from ft891study.radiosim import SIM_CORE_DIR, SIM_CORE_SOURCES, RadioSim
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


def packet(data: bytes) -> bytes:
    return data + bytes([-sum(data) & 255])


def synthetic_map() -> bytes:
    body = bytearray([14])
    start = 0
    for size in [4096] * 8 + [32768] + [65536] * 5:
        body.extend(start.to_bytes(4, "big"))
        start += size
        body.extend((start - 1).to_bytes(4, "big"))
    return packet(b"\x36" + len(body).to_bytes(2, "big") + body)


def timing_driver(folder: Path) -> ctypes.CDLL:
    library = folder / "bridge.so"
    subprocess.run(
        [
            os.environ.get("CC", "cc"),
            "-std=c99",
            "-O2",
            "-Wall",
            "-Wextra",
            "-Werror",
            "-fPIC",
            "-shared",
            f"-I{SIM_CORE_DIR}",
            *(str(SIM_CORE_DIR / src) for src in SIM_CORE_SOURCES),
            str(Path(__file__).with_name("panel_bridge_timing.c")),
            "-o",
            str(library),
        ],
        check=True,
    )
    lib = ctypes.CDLL(str(library))
    lib.bridge_boot.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_size_t]
    number = ctypes.c_uint
    lib.bridge_burst.argtypes = [
        ctypes.c_char_p,
        number,
        number,
        number,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.POINTER(number),
        ctypes.POINTER(number),
    ]
    return lib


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

    candidate: bytes | None = None

    def test_reply_timing(self):
        erase_map = synthetic_map()
        device = packet(bytes([0x30, 15, 1, 13]) + b"4C03R5F61653R")
        program = packet(b"\x50" + bytes(4) + bytes(range(128)))
        self.assertEqual((len(erase_map), len(device), len(program)), (117, 18, 134))
        # One slot per 1/16 bit. The manual locates the TDR transfer at
        # stop time, not a measured sub-bit phase. Sweep 0..2 bits early.
        limits = {160: (32, 33, 34), 168: (65, 67, 69), 174: (262, 270, 278)}
        peer = silent_peer()
        with tempfile.TemporaryDirectory() as tmp:
            lib = timing_driver(Path(tmp))
            for name, image in (("stock", self.main), ("rebuild", self.candidate)):
                if image is None:
                    continue
                self.assertEqual(len(image), 0x60000)
                self.assertEqual(lib.bridge_boot(image, peer, len(peer)), 0)

                def check(frame, spacing, lead, *, outbound=False, faster_tx=False):
                    with self.subTest(
                        image=name,
                        length=len(frame),
                        spacing=spacing,
                        lead=lead,
                        outbound=outbound,
                        faster_tx=faster_tx,
                    ):
                        overrun, error = ctypes.c_uint(), ctypes.c_uint()
                        sent = lib.bridge_burst(
                            frame,
                            len(frame),
                            spacing,
                            lead,
                            outbound,
                            faster_tx,
                            overrun,
                            error,
                        )
                        # In this fixture only, the byte after the forwarded
                        # prefix remains in RDR when the next arrival overruns.
                        limit = (
                            len(frame)
                            if faster_tx or spacing == 176
                            else limits[spacing][lead // 16]
                        )
                        if len(frame) > limit:
                            self.assertEqual(
                                (sent, overrun.value, error.value),
                                (limit, limit + 2, 1),
                            )
                        else:
                            self.assertEqual(
                                (sent, overrun.value, error.value), (len(frame), 0, 0)
                            )

                for lead in (0, 16, 32):
                    check(program, 176, lead, outbound=True)
                    check(program, 160, lead, outbound=True)
                    check(device, 160, lead)
                    check(erase_map[:32], 160, lead)
                    for size in (12, 16, 24, 128, 1024):
                        body = (bytes(range(256)) * 4)[:size]
                        reply = packet(b"\x52" + size.to_bytes(4, "big") + body)
                        self.assertEqual(len(reply), size + 6)
                        check(reply, 160, lead)
                        if size == 1024:
                            for spacing in (168, 174, 176):
                                check(reply, spacing, lead)
                            check(reply, 160, lead, faster_tx=True)
                    for spacing in (160, 168, 174, 176):
                        check(erase_map, spacing, lead)
                    check(erase_map, 160, lead, faster_tx=True)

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
    parser.add_argument(
        "--candidate", type=Path, help="optional exact #190 follow-up MAIN rebuild"
    )
    args = parser.parse_args()
    folder = args.decoded
    if args.candidate:
        image = args.candidate.read_bytes()
        if (
            hashlib.sha256(image).hexdigest()
            != "c6c66ad1516b13a9b504e0d85d30119ba56be286199a485317e0a5217970c7f5"
        ):
            parser.error("not the expected MAIN rebuild")
        PanelBridge.candidate = image
    PanelBridge.main = read_decoded(folder / "AH065_M_V0110.bin", "MAIN")
    PanelBridge.panel = read_decoded(folder / "AH065_P_V0101.bin", "PANEL")
    unittest.main(argv=[__file__])
