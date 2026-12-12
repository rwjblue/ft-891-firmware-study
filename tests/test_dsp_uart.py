"""Offline negative controls for the DSP 02-05 UART0 probe."""

import unittest

from tools.check_dsp_execution import check_rings


class UartTests(unittest.TestCase):
    def test_each_ring_byte_and_ier_matter_in_both_trials(self):
        record = bytearray(81)
        record[0] = record[80] = 1
        record[10:42] = record[48:80] = b"Z" * 32
        records = record * 2
        check_rings(records)
        for index in range(len(records)):
            with self.subTest(index=index):
                bad = records.copy()
                bad[index] ^= 1
                with self.assertRaisesRegex(ValueError, "UART0"):
                    check_rings(bad)
        for bad in (record, records + record):
            with self.assertRaisesRegex(ValueError, "UART0"):
                check_rings(bad)
