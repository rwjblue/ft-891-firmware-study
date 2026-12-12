"""Offline negative controls for the DSP 02-05 UART0 probe."""

import struct
import unittest

from tools.check_dsp_execution import (
    check_commands,
    check_interrupts,
    check_receive,
    check_replies,
    check_rings,
    command_trial,
    interrupt_trial,
    reply_trial,
)


class UartTests(unittest.TestCase):
    def test_interrupt_causes_wrap_and_queued_exchange(self):
        steps = list(interrupt_trial(True))
        self.assertEqual(len(steps), 266)
        # First event clears event 38. Odd IIR stops; status reads differ.
        self.assertEqual(steps[1][84:], bytes([64, 64, 0, 0, 0, 0x88, 1]))
        self.assertEqual(steps[0][91], 0x98)  # MSR
        self.assertEqual(steps[6][91], 0x94)  # LSR
        self.assertEqual(steps[0xC4][91], 0x80)  # RBR
        self.assertEqual(steps[0xCC][91], 0x80)
        self.assertEqual(steps[2][91:], bytes([0x88, 1]))  # No TX data, no LSR.
        self.assertEqual(struct.unpack_from("<3H", steps[255], 42), (0, 0, 32))
        self.assertEqual(struct.unpack_from("<3HB", steps[256], 42), (0, 1, 33, 0x22))
        self.assertEqual(steps[256][49:80], steps[255][49:80])
        self.assertEqual(steps[257][79:80] + steps[257][48:52], b"\xf0\x52\x32\x00\xd2")
        self.assertEqual(steps[260][80:83], b"\x0d\xd0\xff")
        self.assertEqual(steps[261][80:83], b"\x32\x00\x52")
        self.assertEqual(steps[262][:80], steps[263][:80])  # Blocked drain.
        self.assertEqual(struct.unpack_from("<5H", steps[264]), (3, 1, 4, 3, 1))
        self.assertEqual(struct.unpack_from("<5H", steps[265]), (1, 4, 4, 0, 0))
        self.assertEqual(steps[265][-8:], bytes([0, 0, 4, 1, 0x88, 2, 0x88, 1]))

    def test_interrupt_rejects_wrong_cause_data_store_and_order(self):
        steps = list(interrupt_trial(False)) + list(interrupt_trial(True))
        good = bytearray().join(steps)
        check_interrupts(good)
        for step, field in (
            (0, 80),  # initializer default
            (1, 85),  # event clear mask
            (6, 91),  # wrong status port
            (256, 46),  # count after full ring
            (257, 79),  # first received byte at slot 31
            (261, 82),  # missing store even though value already matches
            (264, 94),  # first THR byte
            (266 + 260, 81),  # changed default must survive until high byte
            (266 + 265, 84),  # out-of-order peripheral access
        ):
            with self.subTest(step=step, field=field):
                bad = good.copy()
                bad[sum(map(len, steps[:step])) + field] ^= 1
                with self.assertRaisesRegex(ValueError, "UART0 INT6"):
                    check_interrupts(bad)
        for bad in (good[:-1], good + b"\x00"):
            with self.assertRaisesRegex(ValueError, "UART0 INT6"):
                check_interrupts(bad)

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
