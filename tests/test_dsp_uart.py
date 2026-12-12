"""Offline negative controls for the DSP 02-05 UART0 probe."""

import struct
import unittest

from tools.check_dsp_execution import (
    check_commands,
    check_receive,
    check_replies,
    check_rings,
    command_trial,
    reply_trial,
)


class UartTests(unittest.TestCase):
    def test_parser_ack_is_not_a_write_and_version_is_not_slot_70(self):
        mask = bytearray(128)
        mask[0x52] = mask[0x70] = 1
        steps = list(command_trial(mask, False))
        self.assertEqual(len(steps), 790)
        self.assertEqual(steps[0x52][:4], bytes([0, 0x52, 0, 0]))  # Link still down.
        self.assertEqual(steps[0x52][260:262], bytes(2))
        self.assertEqual(steps[255][260:262], bytes([1, 0]))

        def frame(op):
            start = 256 + 4 * op
            return steps[start : start + 4]

        op, low, commit, readback = frame(0x52)
        self.assertEqual([row[0] for row in (op, low, commit, readback)], [1, 2, 0, 0])
        self.assertEqual(commit[:4], bytes([0, 0x52, 0x32, 0]))
        self.assertEqual(commit[282], 0x52)
        self.assertEqual(readback[288::6], bytes([0x32, 0]))
        disabled, poll = frame(0x49)[2:]
        self.assertEqual(disabled[282], 0xFF)
        self.assertEqual(poll[288::6], bytes([0x49, 0x8A]))
        for row in (commit, disabled):
            self.assertEqual(row[285:], bytes([4, 3, 0, 6, 4, 1]))
        self.assertEqual(frame(0x70)[3][288::6], bytes([5, 2]))
        self.assertEqual(steps[771][288::6], bytes([0x32, 0]))  # Forced off.
        self.assertEqual(steps[775][288::6], bytes([0x34, 0x12]))  # Forced on.

    def test_parser_rejects_bad_state_store_meter_and_notification(self):
        mask = bytes([0, 1]) * 64
        first = list(command_trial(mask, False))
        second = list(command_trial(mask, True))
        good = bytearray().join(first + second)
        check_commands(good, mask)
        for step, field in (
            (0, 0),  # premature transition
            (255, 260),  # link flag
            (258, 4),  # disabled slot value
            (258, 282),  # store even if value unchanged
            (258, 288),  # ACK
            (256 + 4 * 0x21 + 3, 283),  # meter call
            (777, 288),  # async notification
            (len(first) + 780, 262),  # second seed's DVS words
        ):
            with self.subTest(step=step, field=field):
                bad = good.copy()
                bad[sum(map(len, (first + second)[:step])) + field] ^= 1
                with self.assertRaisesRegex(ValueError, "UART0 task"):
                    check_commands(bad, mask)
        for bad in (good[:-1], good + b"\x00"):
            with self.assertRaisesRegex(ValueError, "UART0 task"):
                check_commands(bad, mask)

    def test_receive_distinguishes_full_empty_and_unsigned_bytes(self):
        records = bytearray()
        for start in range(32):
            block = bytes(range(256))[32 * (start % 8) :][:32]
            for i, value in enumerate(block[start:] + block[:start], 1):
                records.extend(
                    struct.pack("<i3H", value, (start + i) % 32, start, 32 - i)
                )
            records.extend(struct.pack("<i3H", -1, start, start, 0))
        records *= 2
        check_receive(records)
        # Slot 31 at start 7 holds 255. It must not sign-extend to the empty sentinel.
        last_byte = (7 * 33 + 24) * 10
        for offset in (last_byte + 1, last_byte + 4, last_byte + 6, last_byte + 8, -10):
            with self.subTest(offset=offset):
                bad = records.copy()
                bad[offset] ^= 1
                with self.assertRaisesRegex(ValueError, "UART0 pop"):
                    check_receive(bad)
        for bad in (records[:-10], records + bytes(10)):
            with self.assertRaisesRegex(ValueError, "incomplete"):
                check_receive(bad)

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
