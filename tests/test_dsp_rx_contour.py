"""Offline controls for the DSP 02-05 RX Contour packet checker."""

import struct
import unittest

from tools.dsp_audio_model import STACK, STORE
from tools.dsp_rx_contour_model import (
    COEFF,
    COMMAND,
    INIT_LINK,
    RETURN,
    SECTION,
    STATE,
    UPDATE,
    check_rx_contour,
    rx_contour_trials,
)
from tools.dsp_rx_demod_model import boundary

IMAGE = 88 + 14 + 36 + 208  # State, commands, stack and block, including guards.


def half(address, value):
    return struct.pack("<IBH", address, 2, value & 0xFFFF)


def clear(offset):
    return struct.pack("<IBQ", STORE | (STATE + offset), 8, 0)


class RxContourTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.records = list(rx_contour_trials())
        cls.report = b"".join(cls.records)

    def test_init_updates_first_then_repeats_both_history_clears(self):
        self.assertEqual(len(self.records), 108)
        self.assertEqual(self.report.count(struct.pack("<IB", COEFF, 0)), 46)
        self.assertEqual(self.report.count(struct.pack("<IB", SECTION, 0)), 20)
        for base in (0, 54):
            hit, repeat, off, off_again, enable, enabled = self.records[base : base + 6]
            self.assertEqual(hit, repeat)
            for record, level in (
                (hit, -2),
                (off, 4),
                (off_again, 4),
                (enable, -2),
                (enabled, -2),
            ):
                call = record.index(boundary(UPDATE, INIT_LINK, STACK - 8))
                back = record.index(boundary(INIT_LINK, INIT_LINK, STACK - 8))
                first_read = record.index(half(COMMAND + 2, level))
                self.assertLess(call, first_read)
                self.assertLess(first_read, back)
                self.assertTrue(record.startswith(clear(32) + clear(24), back + 13))
                self.assertEqual(record[-IMAGE + 32 : -IMAGE + 48], bytes(16))
                self.assertNotIn(0, record[-IMAGE + 48 : -IMAGE + 88])
            self.assertIn(clear(32) + half(STORE | (STATE + 22), 1) + clear(24), enable)
            self.assertEqual(enable.count(clear(32)), 2)
            self.assertEqual(enabled.count(clear(32)), 1)
            self.assertIn(boundary(COEFF, 0x11811E66, STACK - 16), enable)
            self.assertNotIn(struct.pack("<IB", COEFF, 0), enabled)

    def test_hit_compares_different_sides_first_but_reads_the_code_last(self):
        level, width = half(COMMAND + 2, -2), half(COMMAND + 4, 3)
        cached_level, cached_width = half(STATE + 2, -2), half(STATE + 4, 3)
        code = half(COMMAND, 0x8007) + half(STATE, 7)
        for base in (0, 54):
            self.assertIn(
                level + cached_level + width + cached_width + code,
                self.records[base + 6],
            )
            self.assertIn(
                cached_level
                + level
                + cached_width
                + width
                + code
                + half(STATE + 22, 1),
                self.records[base + 38],
            )

    def test_masked_code_miss_to_zero_vetoes_other_changes_but_hit_does_not(self):
        call = boundary(COEFF, 0x11811E66, STACK - 8)
        for start in (6, 60):
            updates = self.records[start : start + 32]
            alias, off, on, zero, width, level = updates[::2][:6]
            self.assertIn(half(COMMAND, 0x8007) + half(STATE, 7), alias)
            self.assertNotIn(half(STORE | STATE, 7), alias)
            self.assertNotIn(call, off)
            self.assertIn(half(STORE | STATE, 0) + half(STORE | (STATE + 22), 0), off)
            self.assertEqual(struct.unpack_from("<HhH", off, 8 - IMAGE), (0, 4, 0))
            self.assertEqual(struct.unpack_from("<ff", off, 20 - IMAGE), (4, 0.5))
            # Neither a hit nor a change to zero writes the previous code float or history.
            for begin, end in ((16, 20), (32, 48)):
                self.assertEqual(
                    off[begin - IMAGE : end - IMAGE], alias[begin - IMAGE : end - IMAGE]
                )
            self.assertIn(call, on)
            self.assertNotIn(call, zero)
            for record in (width, level):
                self.assertIn(call, record)
                self.assertNotIn(half(STATE + 22, 0), record)
            for i, repeated in enumerate(updates[1::2]):
                self.assertEqual(call in repeated, i in (13, 14))
            for i, value in ((13, 0x8000), (14, 0xFFFF)):
                repeated = updates[2 * i + 1]
                self.assertEqual(repeated.count(half(COMMAND + 4, value)), 2)
                self.assertIn(half(STORE | (STATE + 4), value), repeated)
                self.assertEqual(
                    struct.unpack_from("<f", repeated, 24 - IMAGE)[0], value
                )

    def test_runner_gate_and_exact_stop_or_return(self):
        for start, block in ((38, STACK - 512), (92, STACK - 768)):
            stop = boundary(
                SECTION,
                0x11811FDC,
                STACK - 16,
                block,
                STATE + 40,
                STATE + 60,
                STATE + 24,
                block,
                48,
            )
            for i, record in enumerate(self.records[start : start + 16]):
                gate = 0 if i in (1, 3, 4, 5, 6, 10) else 0x8000 if i == 11 else 1
                end = record[:-IMAGE]
                self.assertIn(half(STATE + 22, gate), end)
                self.assertTrue(
                    end.endswith(stop if gate else boundary(RETURN, RETURN, STACK))
                )
                self.assertEqual(clear(24) + clear(32) in end, i in (2, 15))
                self.assertEqual(
                    boundary(COEFF, 0x11811FA4, STACK - 16) in end,
                    i in (2, 4, 5, 7, 8, 9, 12, 13, 14, 15),
                )

    def test_rejects_changed_controls_boundaries_guards_order_and_length(self):
        data = self.report
        check_rx_contour(data)
        for event in (
            half(COMMAND, 0x8007),
            half(COMMAND + 2, -2),
            half(COMMAND + 4, 3),
            half(STORE | (STATE + 22), 1),
            clear(24),
            boundary(COEFF, 0x11811E66, STACK - 16),
            boundary(SECTION, 0x11811FDC, STACK - 16),
        ):
            bad = bytearray(data)
            bad[bad.index(event) + len(event) - 1] ^= 1
            with self.assertRaisesRegex(ValueError, "RX Contour record"):
                check_rx_contour(bad)
        for index in (0, 7, 15, 32, 48, 87, 88, 100, 113, 137, 138, IMAGE - 1):
            bad = bytearray(data)
            bad[index - IMAGE] ^= 1
            with self.assertRaisesRegex(ValueError, "record 107"):
                check_rx_contour(bad)
        for bad in (
            data.replace(clear(32) + clear(24), clear(24) + clear(32), 1),
            b"".join(reversed(self.records)),
            data[:-1],
            data + b"\0",
        ):
            with self.assertRaises(ValueError):
                check_rx_contour(bad)
