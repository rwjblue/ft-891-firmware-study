"""Offline controls for the DSP 02-05 ePWM1 compare and output probes."""

import struct
import unittest

from tools.dsp_epwm_model import (
    AQ_A,
    CHOPPER,
    CMPA,
    CMPB,
    DEADBAND,
    TRIP,
    check_epwm,
    check_epwm_output,
    duty,
    epwm_output_trials,
    epwm_trials,
    helper,
    output_record,
    startup,
)


def result(record):
    return struct.unpack_from("<I6H", record, -16)


class EpwmTests(unittest.TestCase):
    def test_full_bit_is_channel_specific(self):
        for channel, full, other in ((CMPA, 0x100, 0x200), (CMPB, 0x200, 0x100)):
            blocked = helper(full, channel, 1, 3, 0)
            self.assertEqual(blocked[:-16], struct.pack("<IBH", 0x01F0200E, 2, full))
            self.assertEqual(
                result(blocked), (0, 0xA500, full, 0xA502, 0xA503, 0xA504, 0xA505)
            )
            allowed = helper(other, channel, 1, 3, 0)
            self.assertEqual(result(allowed)[0], 1)
            self.assertEqual(allowed[:7], allowed[7:14])  # Gate then a fresh read.
            self.assertEqual(len(allowed) - 16, 6 * 7)

    def test_force_skips_only_the_gate_and_masks_both_fields(self):
        forced = helper(0xFFFF, CMPB, 2, 12, 2)
        self.assertEqual(forced, helper(0xFFFF, CMPB, 0, 0, 0x10000))
        self.assertEqual(
            list(struct.iter_unpack("<IBH", forced[:-16])),
            [
                (0x01F0200E, 2, 0xFFFF),
                (0x81F0200E, 2, 0xFFBF),
                (0x01F0200E, 2, 0xFFBF),
                (0x81F0200E, 2, 0xFFB3),
                (0x81F02014, 2, 0x9ABC),
            ],
        )
        self.assertEqual(result(forced)[4:6], (0xA503, 0x9ABC))
        a = helper(0, CMPA, 3, 0xFFFE, 1)
        self.assertEqual(result(a)[2:6], (0x12, 0xA502, 0x9ABC, 0xA504))

    def test_startup_and_duty_are_not_interchangeable(self):
        self.assertEqual(result(startup(0))[2:6], (0x53, 0xA502, 0, 200))
        self.assertEqual(result(startup(0xFFFF))[2:6], (0xFFF3, 0xA502, 0, 200))
        self.assertEqual(
            result(duty(0xFFFF, 0x10000))[2:6], (0xFFF3, 0xA502, 0xA503, 0)
        )
        self.assertEqual(result(duty(0, 0xFFFF))[5], 0xFFFF)

    def test_agc_unsigned_limit_and_overlapping_slices(self):
        for supplied, middle, upper in (
            (63, 0, 0),
            (64, 1, 0),
            (255, 3, 0),
            (256, 4, 1),
            (0x3FFF, 0xFF, 0x3F),
            (0x4000, 0, 0x40),
            (0x9ABC, 0x6A, 0x9A),
            (0xFFFF, 255, 255),
            (0x10000, 255, 255),
            (0x80000000, 255, 255),
        ):
            record = duty(0, supplied, agc=True)
            self.assertEqual(
                list(struct.iter_unpack("<IBH", record[:28])),
                [
                    (0x91835D90, 2, upper),
                    (0x91835D8E, 2, middle),
                    (0x91832FD4, 2, middle),
                    (0x91832FD8, 2, upper),
                ],
            )
            self.assertEqual(struct.unpack_from("<I", record, 28)[0], upper)
            self.assertEqual(result(record)[5], upper)

    def test_reject_access_status_guard_and_caller_changes(self):
        records = list(epwm_trials())
        self.assertEqual(len(records), 1728)
        good = b"".join(records)
        check_epwm(good)
        for index, offset in (
            (0, 4),  # Halfword width
            (0, 7),  # Repeated control read
            (0, -16),  # Return status
            (0, -4),  # Opposite channel
            (192, 20),  # First startup link
            (193, 9 + 12),  # Wrapper load argument, before masking
            (-1, 21),  # Second seed, AGC mirror
            (-1, -1),  # Trailing guard
        ):
            with self.subTest(index=index, offset=offset):
                bad = records.copy()
                damaged = bytearray(bad[index])
                damaged[offset] ^= 1
                bad[index] = damaged
                with self.assertRaisesRegex(ValueError, "ePWM1"):
                    check_epwm(b"".join(bad))
        for bad in (good[:-1], good + b"\0"):
            with self.assertRaisesRegex(ValueError, "ePWM1"):
                check_epwm(bad)


class EpwmOutputTests(unittest.TestCase):
    def test_action_fields_replace_a_but_only_mask_the_force_action(self):
        record = output_record(0xFFFF, AQ_A, 1, 2, 3, 4, 5, 6, 0x10002)
        self.assertEqual(
            list(struct.iter_unpack("<IBH", record[:-44])),
            [
                (0x81F02016, 2, 0x939),
                (0x01F0201A, 2, 0xFFFF),
                (0x81F0201A, 2, 0xFFFE),
            ],
        )
        self.assertEqual(
            struct.unpack_from("<4H", record, -44), (0xA514, 0x939, 0xA518, 0xFFFE)
        )

    def test_mode_chopper_and_trip_masks(self):
        for target, arg, address, expected in (
            (DEADBAND, (4,), 0x01F0201E, 0xFFFC),
            (DEADBAND, (0x10001,), 0x01F0201E, 0xFFFD),
            (CHOPPER, (), 0x01F0203C, 0xFFFE),
            (TRIP, (0,), 0x01F02024, 0xFEFF),
            (TRIP, (1,), 0x01F02024, 0xFFFE),
        ):
            record = output_record(0xFFFF, target, *arg)
            self.assertEqual(
                list(struct.iter_unpack("<IBH", record[:-44])),
                [(address, 2, 0xFFFF), (address | 1 << 31, 2, expected)],
            )
        for selector in (2, 0x10000, 0x10001, -1):
            # Do not truncate the selector or touch TZSEL for invalid values.
            record = output_record(0xFFFF, TRIP, selector)
            self.assertEqual(len(record), 44)
            self.assertEqual(struct.unpack_from("<H", record, 16)[0], 0xFFFF)

    def test_output_startup_selects_both_up_events_on_a_and_rereads_trip(self):
        record = output_record(0xFFFF)
        self.assertEqual(struct.unpack_from("<IBH", record, 40), (0x81F02016, 2, 0x120))
        self.assertEqual(
            struct.unpack_from("<4H", record, -44), (0xA514, 0x120, 0xA518, 0xFFFC)
        )
        self.assertEqual(
            list(struct.iter_unpack("<IBH", record[133:147] + record[163:177])),
            [
                (0x01F02024, 2, 0xFFFF),
                (0x81F02024, 2, 0xFEFF),
                (0x01F02024, 2, 0xFEFF),
                (0x81F02024, 2, 0xFEFE),
            ],
        )
        self.assertEqual(
            record[177:-44], struct.pack("<3I", 0x118138C8, 0x11814FD8, 0x01F02000)
        )

    def test_reject_output_access_argument_return_and_guard_changes(self):
        records = list(epwm_output_trials())
        self.assertEqual(len(records), 360)
        good = b"".join(records)
        check_epwm_output(good)
        for index, offset in (
            (0, 4),  # Store width
            (0, 7),  # Force read
            (30, 7),  # Dead-band store
            (37, 12),  # Chopper value
            (44, 4),  # Action helper link
            (44, 28),  # B up action argument
            (-1, 168),  # Second trip read
            (-1, 177),  # No-op entry
            (-1, -40),  # Untouched AQCTLB
            (-1, -1),  # Far guard
        ):
            with self.subTest(index=index, offset=offset):
                bad = records.copy()
                bad[index] = bytearray(bad[index])
                bad[index][offset] ^= 1
                with self.assertRaisesRegex(ValueError, "ePWM1 output"):
                    check_epwm_output(b"".join(bad))
        for bad in (good[:-1], good + b"\0"):
            with self.assertRaisesRegex(ValueError, "ePWM1 output"):
                check_epwm_output(bad)
