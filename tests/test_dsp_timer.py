"""Offline checks for DSP Timer2, command link startup and EDMA recovery."""

import struct
import unittest

from tools.check_dsp_execution import check_timers, timer_trial


def split(record):
    end = 1 + record[0]
    state = struct.unpack_from("<5IH", record, end)
    return record[1:end], state, record[end + 22 :]


class TimerTests(unittest.TestCase):
    def test_tenth_tick_and_early_version_are_independent(self):
        normal = list(timer_trial(0, False))
        early = list(timer_trial(0, True))
        self.assertEqual(len(normal), 27)
        self.assertEqual(len(early), 27)
        for i in range(11):
            events, state, poll = split(normal[i])
            self.assertEqual(state, (0, 0, 0, 10 - i, 0, i == 10))
            self.assertEqual(poll[:3], bytes([1, 0, 12]) if i == 10 else bytes(3))
            alt_events, alt_state, alt_poll = split(early[i])
            self.assertEqual(alt_events, events)
            self.assertEqual(alt_state, (0, 0, 0, 10 - i, 0, i > 3))
            self.assertEqual(alt_poll[0], i >= 3)
        self.assertEqual(split(early[3])[2][6::6], bytes([5, 2]))
        self.assertEqual(split(early[4])[2][6::6], bytes([0x32, 0]))
        self.assertEqual(early[10:], normal[10:])
        self.assertEqual(split(normal[10])[2][6::6], bytes([0x32, 0]))
        self.assertTrue(
            split(normal[10])[0].endswith(struct.pack("<IH", 0x9183220C, 1))
        )

    def test_heartbeat_and_watchdog_order(self):
        steps = list(timer_trial(0, False))[11:]
        self.assertEqual(split(steps[0])[1], (0, 3, 5, 0, 1, 1))
        self.assertEqual(split(steps[1])[1], (0, 6, 10, 0, 0, 1))
        for case, step in enumerate(steps):
            events = list(struct.iter_unpack("<II", split(step)[0]))
            controls = [
                (address, v)
                for address, v in events
                if 0x81C02200 <= address < 0x81C02300
            ]
            expected = []
            for bit in (2, 1):
                if case & (bit << 2):
                    if case & bit:
                        expected.append((0x81C02270, bit))
                    expected.append((0x81C02240, bit))
            self.assertEqual(controls, expected)

    def test_reject_bad_timer_writes_ready_gate_and_recovery(self):
        records = [
            step
            for seed in (0, 0x5A5A5A5A)
            for early in (False, True)
            for step in timer_trial(seed, early)
        ]
        good = bytearray().join(records)
        check_timers(good)
        for index, offset in (
            (0, 5),  # Timer setup store
            (9, -3),  # Parser ready too early
            (10, 46),  # Final ready halfword
            (10, -3),  # Second THR byte
            (11, -6),  # Heartbeat
            (27 + 3, -9),  # Version response
            (54, 1),  # Nonzero seed
            (107, 45),  # Final GPIO write
        ):
            with self.subTest(index=index, offset=offset):
                bad = good.copy()
                position = sum(map(len, records[:index])) + offset % len(records[index])
                bad[position] ^= 1
                with self.assertRaisesRegex(ValueError, "INT4"):
                    check_timers(bad)
        for bad in (good[:-1], good + b"\x00"):
            with self.assertRaisesRegex(ValueError, "INT4"):
                check_timers(bad)
