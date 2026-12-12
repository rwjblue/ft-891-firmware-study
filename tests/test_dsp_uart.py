"""Offline negative controls for the DSP 02-05 UART0 probe."""

import struct
import unittest

from tools.check_dsp_execution import check_replies, check_rings, reply_trial


class UartTests(unittest.TestCase):
    def test_reply_wrap_and_port_order(self):
        trial = reply_trial(30)
        # The first push transmits immediately. The next two span slots 31 and 0.
        self.assertEqual(trial[42:49], bytes([6, 4, 3, 0, 0x96, 4, 1]))
        busy = 49 + 45
        self.assertEqual(struct.unpack_from("<5H", trial, busy), (3, 31, 1, 2, 1))
        self.assertEqual(trial[busy + 10], 0xE2)
        self.assertEqual(trial[busy + 41], 0x31)
        self.assertEqual(trial[busy : busy + 43], trial[busy + 43 : busy + 86])
        self.assertEqual(trial[-5:], bytes([4, 0, 0xE2, 4, 1]))

    def test_reject_missing_transient_enable_or_wrong_ring_byte(self):
        trials = bytearray().join(reply_trial(i) for i in range(32)) * 2
        check_replies(trials)
        for offset in (44, -6):
            bad = trials.copy()
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "UART0"):
                check_replies(bad)
        for bad in (trials[:-1], trials + b"\x00"):
            with self.assertRaisesRegex(ValueError, "UART0"):
                check_replies(bad)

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
