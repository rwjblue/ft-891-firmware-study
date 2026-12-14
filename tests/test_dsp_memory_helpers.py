"""Offline controls for the DSP 02-05 memory probe's Python report checker."""

import struct
import unittest

from tools.dsp_memory_helpers_model import (
    COPY_FLOAT_BLOCK,
    DST,
    MEMCPY,
    MEMSET,
    SRC,
    check_memory_helpers,
    memory_trial,
    memory_trials,
)


class MemoryHelpersTests(unittest.TestCase):
    def test_memset_prefix_low_byte_and_last_store_after_two_advances(self):
        trial = memory_trial(MEMSET, 0, DST + 1, 0x123456A5, 8)
        self.assertEqual(
            trial[16:-40],
            struct.pack("<IBB", 0x91820801, 1, 0xA5)
            + struct.pack("<IBH", 0x91820802, 2, 0xA5A5)
            + struct.pack("<IBI", 0x91820804, 4, 0xA5A5A5A5)
            + b"\xff\xff"
            + struct.pack("<IBB", 0x91820808, 1, 0xA5),
        )
        self.assertEqual(trial[-16:-8], b"\xa5" * 8)

    def test_float_copy_uses_complete_words_not_float_values_or_a_word_count(self):
        words = (0x80000000, 0x3F800001, 0x7FC12345, 1)
        expected = b"".join(
            struct.pack("<IBI", base + 4 * i, 4, word)
            for base in (SRC, DST | 0x80000000)
            for i, word in enumerate(words)
        )
        end = 16 + len(expected) + 2
        start = end + 16 + 8  # Return registers and leading guard.
        for n in (16, 17, 18, 19):
            trial = memory_trial(COPY_FLOAT_BLOCK, 0, DST, SRC, n)
            self.assertEqual(trial[16:end], expected + b"\xff\xff")
            self.assertEqual(trial[start : start + 16], struct.pack("<4I", *words))
            self.assertEqual(trial[start + 16 : start + n], b"XYZ"[: n - 16])

    def test_memory_reports_reject_early_store_wrong_return_or_guard_and_bad_size(self):
        trials = list(memory_trials())
        self.assertEqual(len(trials), 202)
        good = b"".join(trials)
        self.assertEqual(len(good), 52638)
        check_memory_helpers(good)
        record = memory_trial(MEMCPY, 0, DST, SRC, 16)
        start = good.index(record)
        idle = start + 16 + 16 * 6
        second = idle + 1 + 8 * 6
        result = second + 1 + 8 * 6
        self.assertEqual(good[idle], 0xFF)
        self.assertEqual(good[second], 0xFF)
        early = good[:idle] + good[idle + 1 : second] + b"\xff" + good[second:]
        with self.assertRaisesRegex(ValueError, "memory trial"):
            check_memory_helpers(early)
        for offset in (start + 16, idle + 5, result, result + 12, result + 16, -1):
            bad = bytearray(good)
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "memory trial"):
                check_memory_helpers(bad)
        for bad in (good[:-1], good + b"\0", good[len(trials[0]) :]):
            with self.assertRaisesRegex(ValueError, "DSP memory"):
                check_memory_helpers(bad)
