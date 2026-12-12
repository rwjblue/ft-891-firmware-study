"""Offline checks for DSP 02-05 stream startup and event ordering."""

import struct
import unittest

from tools.dsp_stream_model import check_stream, stream_trial


def events(seed=0, busy=False):
    return list(struct.iter_unpack("<II", stream_trial(seed, busy)))


class StreamTests(unittest.TestCase):
    def test_format_serializers_and_routes(self):
        for seed in (0, 0x5A5A5A5A):
            log = events(seed)
            self.assertEqual(len(log), 343)
            writes = {a & 0x7FFFFFFF: v for a, v in log if a >> 31}
            self.assertEqual(writes[0x01800104], 0x5A5A085A if seed else 0x800)
            self.assertEqual(writes[0x01800108], 0x5A5A5A3D if seed else 61)
            for off in (0x64, 0xA4):
                self.assertEqual(writes[0x01D00000 + off], 0xFFFFFF)
                self.assertEqual(writes[0x01D00008 + off], 0x111)
            self.assertEqual(writes[0x01D00068], 0xD7F2)
            self.assertEqual(writes[0x01D000A8], 0x80F6)
            self.assertEqual(writes[0x01D00180], 2)
            self.assertEqual(writes[0x01D00184], 1)
            self.assertEqual(writes[0x01D01018], 0x10101)
            self.assertEqual(writes[0x01D01010], 0x10101)

    def test_two_waits_bracket_event_enables_and_serializer_release(self):
        for busy in (False, True):
            log = events(busy=busy)
            self.assertEqual(len(log), 348 if busy else 343)
            self.assertEqual(
                [v for a, v in log if a == 0x81D00044],
                [0x200, 0x202, 0x602, 0x606, 0xE06, 0x1E06, 0x1E0E, 0x1E1E],
            )
            statuses = [i for i, (a, _) in enumerate(log) if a == 0x01D000C0]
            self.assertEqual(
                [bool(log[i][1] & 32) for i in statuses],
                [True, True, False, True, True, True, False]
                if busy
                else [False, False],
            )
            events_set = [
                (a, v) for a, v in log if a in (0x81C02230, 0x81C02240, 0x81C02260)
            ]
            self.assertEqual(
                events_set,
                [
                    (0x81C02260, 1),
                    (0x81C02260, 3),
                    (0x81C02240, 1),
                    (0x81C02240, 2),
                    (0x81C02230, 1),
                    (0x81C02230, 3),
                ],
            )
            self.assertEqual(log[statuses[2 if busy else 0] + 1], (0x81C02240, 1))
            self.assertEqual(log[statuses[-1] + 1], (0x01D00044, 0x606))

    def test_reject_missing_poll_bad_format_or_incomplete_startup(self):
        good = bytearray().join(
            stream_trial(seed, busy)
            for seed in (0, 0x5A5A5A5A)
            for busy in (False, True)
        )
        check_stream(good)
        for index in (0, 174, 184, 253, 258, 260, 310, 319, 343 + 311, 691 + 248, -1):
            bad = good.copy()
            bad[index * 8 + 4] ^= 1
            with self.assertRaisesRegex(ValueError, "startup"):
                check_stream(bad)
        for bad in (good[:-1], good + b"\0", good[: 653 * 8] + good[654 * 8 :]):
            with self.assertRaisesRegex(ValueError, "startup"):
                check_stream(bad)
