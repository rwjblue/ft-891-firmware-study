"""Synthetic four-sample passband checks without a firmware image."""

import struct
import unittest

from tools.dsp_cascade_model import biquad4, cascade_blocks, check_cascades
from tools.dsp_filter_model import FILTERS


def identity_tables():
    tables = {}
    for bp, ap, n in FILTERS:
        tables[bp] = struct.pack("<3f", 1, 0, 0) * n
        tables[ap] = bytes(8 * n)
    return tables


class CascadeTests(unittest.TestCase):
    def test_impulse_and_live_history(self):
        blocks = cascade_blocks({})
        _, _, first = next(blocks)
        self.assertEqual(
            struct.unpack("<6f", first),
            (3 / 4, -11 / 32, 55 / 256, -99 / 2048, 319 / 16384, -99 / 32768),
        )
        _, _, second = next(blocks)
        # The next input starts at 3/16; the first state word survives the call.
        self.assertEqual(struct.unpack_from("<f", second)[0], 3 / 32 + 319 / 16384)

    def test_second_sample_adds_saved_word_before_previous_input(self):
        # Adding the small term to 1 first would round it away.
        eps = 2**-25
        y, _ = biquad4((1, 1, 0, 0), (1, eps, 0), (0, 0), (0, -1))
        self.assertEqual(y[1], eps)

    def test_feedback_subtraction_order_changes_at_the_tail(self):
        # 1 - eps rounds to 1 in binary32. (1 - 1) - eps does not.
        eps = 2**-25
        args = (1, eps), (0, 0)
        y, _ = biquad4((1, 2, 1, 0), (1, 0, 0), *args)
        self.assertEqual(y[:3], (1, 1, 0))
        y, saved = biquad4((0, 1, 2, 1), (0, 1, 0), *args)
        self.assertEqual(y, (0, 0, 1, 1))
        self.assertEqual(saved, (-eps, -eps))

    def test_all_section_counts_and_distinct_pointers(self):
        tables = identity_tables()
        # Only the last section of filter 6 scales the input.
        bp, ap, n = FILTERS[6]
        tables[bp] = tables[bp][:-12] + struct.pack("<3f", 0.5, 0, 0)
        records = list(cascade_blocks(tables))
        self.assertEqual(len(records), 32)
        for index, block, record in records[4:]:
            self.assertEqual(len(record), 16 + 8 * FILTERS[index][2])
            if block == 0:
                self.assertEqual(
                    struct.unpack_from("<4f", record),
                    (0.5 if index == 6 else 1, 0, 0, 0),
                )
        del tables[bp]
        with self.assertRaisesRegex(ValueError, "filter 6"):
            list(cascade_blocks(tables))
        tables[bp] = bytes(12 * n)
        tables[ap] += bytes(4)
        with self.assertRaisesRegex(ValueError, "filter 6"):
            list(cascade_blocks(tables))

    def test_reject_changed_sample_or_state_and_wrong_lengths(self):
        tables = identity_tables()
        one = b"".join(record for _, _, record in cascade_blocks(tables))
        self.assertEqual(len(one), 2240)
        expected = one * 2
        check_cascades(expected, tables)
        for offset in (0, 16, len(one), len(expected) - 1):
            damaged = bytearray(expected)
            damaged[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "unexpected TX cascade"):
                check_cascades(damaged, tables)
        for damaged in (one, expected[:-1], expected + b"X"):
            with self.assertRaises(ValueError):
                check_cascades(damaged, tables)
