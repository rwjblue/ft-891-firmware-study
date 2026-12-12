"""Negative controls for the optional stock McASP0 and INT8 probe."""

import struct
import unittest

from tools.dsp_mcasp_model import COUNT, check_mcasp, mcasp_trial, status_pairs


def events(record):
    return list(struct.iter_unpack("<II", record[1 : 1 + record[0]]))


class McaspTests(unittest.TestCase):
    def test_pinmux_and_reset_order(self):
        for seed in (0, 0x5A5A5A5A):
            init = events(next(mcasp_trial(seed)))
            self.assertEqual(len(init), 18)
            self.assertEqual(
                init[0::4][:3], [(0x81E27A1C, 3), (0x81C10A00, 3), (0x81C10A04, 3)]
            )
            self.assertEqual(init[-5][1], 0x08181810 if not seed else 0x5818181A)
            self.assertEqual(init[-3][1], 0x11004000 if not seed else 0x115A4A5A)
            self.assertEqual(init[-2:], [(0x81D00060, 0), (0x81D000A0, 0)])

    def test_no_data_increment_unchanged_store_and_skip(self):
        steps = list(mcasp_trial(0))[1:]
        self.assertEqual(len(set(status_pairs())), 256)
        self.assertEqual(len(steps), 256)
        for index, record in enumerate(steps):
            log = events(record)
            self.assertEqual(log[-1], (0x81800044, 1 << 29))
            count, rx, tx = struct.unpack_from("<III", record, len(record) - 12)
            self.assertEqual(log[0], (0x01D00080, rx))
            self.assertEqual(log[2], (0x01D000C0, tx))
            self.assertEqual(count, min(index, 63))
            if rx & 32:
                self.assertEqual(len(log), 6)
            else:
                old = count if tx & 32 else (count - 1) & 0xFFFFFFFF
                self.assertEqual(log[5:7], [(COUNT, old), (COUNT | 1 << 31, count)])

    def test_reject_order_counter_status_and_event_corruption(self):
        steps = list(mcasp_trial(0)) + list(mcasp_trial(0x5A5A5A5A))
        good = bytearray().join(steps)
        check_mcasp(good)
        for index, pos in ((0, 5), (1, 53), (65, 49), (129, 13), (513, 45)):
            bad = good.copy()
            bad[sum(map(len, steps[:index])) + pos] ^= 1
            with self.assertRaisesRegex(ValueError, "INT8"):
                check_mcasp(bad)
        for bad in (good[:-1], good + b"\0", steps[1] + steps[0] + b"".join(steps[2:])):
            with self.assertRaisesRegex(ValueError, "INT8"):
                check_mcasp(bad)
