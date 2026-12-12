"""Offline controls for the DSP S-meter and speech processor probes."""

import unittest

from tools.dsp_meter_model import RECORD, bits, check_meters, meter_trial


class MeterTests(unittest.TestCase):
    def test_scope_and_zero_leave_the_reply_slot_unchanged(self):
        scope, zero, missing, ready, *_ = map(RECORD.unpack, meter_trial(0x34))
        for step in (scope, zero):
            self.assertEqual(
                step[:6], (0x21, 0xFFFFFFFF, 0xFFFFFFFF, 0x7755, 255, 0x66AA)
            )
            self.assertEqual(step[-1][3::6], b"\x55\x77")
        self.assertEqual((scope[-3], zero[-3]), (0x20, 0))
        self.assertEqual(missing[1:3], ready[1:3])  # Same conversion, different gate.
        self.assertEqual(missing[3:6], (0x34FF, 255, 0x34FF))
        self.assertEqual(ready[3:6], (0x349A, 154, 0x349A))

    def test_receive_inversion_and_truncation(self):
        steps = list(map(RECORD.unpack, meter_trial(0xAB)))
        self.assertEqual(len(steps), 301)
        self.assertEqual(steps[4][1:3], (bits(10), bits(61.5)))
        self.assertEqual(steps[4][-1][3::6], b"\xc2\xab")
        self.assertEqual(steps[6][4], 0)  # Negative integer, not negative fraction.
        self.assertEqual(steps[8][4], 255)  # -0.75 truncates to zero.
        self.assertEqual([step[4] for step in steps[9:265]], list(reversed(range(256))))
        self.assertEqual(steps[265][4], 0)  # 256 does not wrap back to 255.

    def test_comp_fifth_poll_refreshes_then_holds(self):
        steps = list(map(RECORD.unpack, meter_trial(0x34)))[266:]
        self.assertEqual([step[7] for step in steps], [1, 2, 3, 4, 0] * 7)
        self.assertEqual([step[6] for step in steps[:10]], [3] * 4 + [12] * 5 + [0])
        self.assertEqual(steps[3][8:10], (0.25, 3.75))
        self.assertEqual(steps[4][8], 1.0)
        self.assertEqual([step[6] for step in steps[4::5]], [12, 0, 40, 40, 40, 20, 20])
        self.assertEqual(steps[14][1], bits(0.01))  # Zero clamped before log10.
        self.assertEqual(steps[14][-3], 0x0F)
        self.assertEqual(steps[15][-3], 0x0C)

    def test_reject_wrong_boundary_cache_touch_and_uart_bytes(self):
        good = bytearray().join(meter_trial(0x34)) + b"".join(meter_trial(0xAB))
        check_meters(good)
        for step, offset in (
            (0, 27),  # Scope store mask
            (3, 1),  # Log input
            (4, 5),  # Conversion input
            (7, 13),  # Cached word
            (270, 17),  # COMP counter reset
            (271, 23),  # Held float
            (301 + 265, 38),  # Second reply byte, second seed
        ):
            with self.subTest(step=step, offset=offset):
                bad = good.copy()
                bad[step * RECORD.size + offset] ^= 1
                with self.assertRaisesRegex(ValueError, "DSP meter"):
                    check_meters(bad)
        for bad in (good[:-1], good + b"\x00"):
            with self.assertRaisesRegex(ValueError, "DSP meter"):
                check_meters(bad)
