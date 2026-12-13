"""Offline controls for the DSP 02-05 UART0 startup probe."""

import struct
import unittest

from tools.dsp_uart_startup_model import (
    check_uart_startup,
    uart_setup,
    uart_startup_trials,
)


class UartStartupTests(unittest.TestCase):
    def test_global_call_does_not_force_gie_or_enable_int6(self):
        trials = list(uart_startup_trials())
        self.assertEqual(len(trials), 6)
        self.assertEqual(struct.unpack("<4I", trials[0][1]), (0x11802000, 2, 0, 0))
        self.assertEqual(
            struct.unpack("<4I", trials[3][1]), (0x11802000, 2, 0xDEAD0007, 0x20001111)
        )

    def test_psc_polls_and_nonzero_mux_fields(self):
        immediate = uart_setup(False)
        delayed = uart_setup(True)
        self.assertEqual(len(delayed) - len(immediate), 3 * 9)
        self.assertEqual(
            list(struct.iter_unpack("<IBI", delayed[24 : 24 + 9 * 9])),
            [
                (0x81C10A24, 4, 3),
                (0x81C10120, 4, 1),
                (0x01C10128, 4, 0x40000003),
                (0x01C10128, 4, 0x40000002),
                (0x01C10824, 4, 0x8302),
                (0x01C10824, 4, 0x8323),
                (0x01C10824, 4, 0x8303),
                (0x01C1412C, 4, 0xFFFFFFFF),
                (0x81C1412C, 4, 0xFF22FFFF),
            ],
        )
        self.assertIn(struct.pack("<IBI", 0x81800104, 4, 0x00260000), immediate)
        self.assertIn(struct.pack("<IBI", 0x81800104, 4, 0xC2A65619), delayed)

    def test_uart_aliases_and_cpu_enable_are_distinct(self):
        for delayed, ier, pending, csr, rbr in (
            (False, 0xD2, 0xB0, 0, 0x7F),
            (True, 0xA5D2, 0xCAFEFFBB, 0x20001111, 0x83),
        ):
            data = uart_setup(delayed)
            self.assertEqual(
                list(struct.iter_unpack("<IBB", data[-118:-100])),
                [(0x81C42004, 1, 1), (0x81C42000, 1, 0), (0x01C42000, 1, rbr)],
            )
            self.assertEqual(
                struct.unpack_from("<5I", data, -100),
                (0x11802000, ier, pending, csr, rbr),
            )
            self.assertEqual(data[-38:-32], bytes(6))  # No RBR byte enqueued.

    def test_rejects_changed_boundaries_traffic_and_incomplete_trials(self):
        good = bytearray().join(record for _, record in uart_startup_trials())
        check_uart_startup(good)
        for field, mask in (
            (12, 1),  # global GIE
            (16 + 4, 4),  # PSC return link
            (16 + 12, 1),  # module number
            (good.index(struct.pack("<IBI", 0x01C10824, 4, 0x8323)) + 5, 0x20),
            (good.index(struct.pack("<IBH", 0x81C42030, 2, 0x6001)) + 4, 3),
            (good.index(struct.pack("<IBI", 0x81800104, 4, 0xC2A65619)) + 7, 0x80),
            (good.index(struct.pack("<I", 0x11817218)) + 8, 0x40),  # pending at enable
            (-118, 4),  # UART IER address
            (-103, 0x80),  # RBR read vs THR store
            (-84, 0x83),  # A4 at return
            (-1, 1),  # last ring byte
        ):
            with self.subTest(field=field):
                bad = good.copy()
                bad[field] ^= mask
                with self.assertRaisesRegex(ValueError, "UART0 startup"):
                    check_uart_startup(bad)
        fcr = good.index(struct.pack("<IBB", 0x81C42008, 1, 7))
        swapped = good.copy()
        swapped[fcr : fcr + 12] = good[fcr + 6 : fcr + 12] + good[fcr : fcr + 6]
        for bad in (swapped, good[:-1], good + b"\x00"):
            with self.assertRaisesRegex(ValueError, "UART0 startup"):
                check_uart_startup(bad)
