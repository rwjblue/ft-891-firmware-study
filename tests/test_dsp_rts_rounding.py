"""Offline checks for DSP 02-05 splitter, rounding and truncation records."""

import json
import struct
import unittest
from collections import Counter
from pathlib import Path

from tools.dsp_audio_model import STACK, STORE
from tools.dsp_rts_rounding_model import (
    MODFF,
    RETURN,
    ROUNDF,
    TRUNCF,
    check_rts_rounding,
    rounding_pair,
    rounding_trials,
    rounding_words,
)
from tools.dsp_rx_demod_model import boundary


def access(address, word):
    return struct.pack("<IBI", address, 4, word)


class RtsRoundingTests(unittest.TestCase):
    def test_every_shared_vector_runs_at_each_entry_with_both_seeds(self):
        path = Path(__file__).parent / "dsp/rts-rounding.json"
        rows = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(len(rows), 60)
        expected = Counter()
        for row in rows:
            word, fraction, whole, nearest = (int(x, 16) for x in row)
            self.assertEqual(rounding_words(word), (fraction, whole, nearest), row)
            for entry in (MODFF, ROUNDF, TRUNCF):
                expected[entry, word] = 2
        self.assertEqual(Counter((e, w) for e, w, _ in rounding_trials()), expected)
        for word in (0x7F800000, 0xFF800000, 0x7FC00001):
            with self.assertRaisesRegex(ValueError, "nonfinite"):
                rounding_words(word)

    def test_wrapper_carries_the_previous_store_not_the_previous_rounding(self):
        # +2.5 then -2.5. On the second call the slot still holds +2, not +3.
        for entry, link, depth, answer in (
            (ROUNDF, 0x11816E92, 24, 0xC0400000),
            (TRUNCF, 0x118173CC, 8, 0xC0000000),
        ):
            (_, first), (word, second) = rounding_pair(entry, 0, 0x40200000)
            sp = STACK - depth
            slot = sp + 4
            self.assertIn(access(STORE | slot, 0x40000000), first)
            self.assertIn(
                boundary(MODFF, link, sp, word, slot, 0x40000000)
                + access(STORE | slot, 0xC0000000)
                + boundary(link, link, sp, 0xBF000000)
                + access(slot, 0xC0000000),
                second,
            )
            self.assertEqual(second[-77:-60], boundary(RETURN, RETURN, STACK, answer))

    def test_rejects_missing_repeated_store_wrong_links_access_order_and_guards(self):
        data = bytearray().join(record for _, _, record in rounding_trials())
        check_rts_rounding(data)
        slot = STACK - 32
        negative_zero = boundary(MODFF, RETURN, STACK, 0x80000000, slot, 0)
        store = access(STORE | slot, 0)
        at = data.index(negative_zero + store) + len(negative_zero)
        sp, link = STACK - 24, 0x11816E92
        call = boundary(MODFF, link, sp, 0xC0200000, sp + 4, 0x40000000)
        start = data.index(call)
        write = start + len(call)
        fraction = write + len(store)
        read = data.index(access(sp + 4, 0xC0000000), fraction)
        result = data.index(boundary(RETURN, RETURN, STACK, 0xC0400000), read)
        for pos in (
            at + 4,  # width
            at + len(store) + 16,  # lost -0 sign in the direct return
            start + 5,  # link
            start + 9,  # stack pointer
            start + 13,  # A4
            start + 17,  # B4
            start + 21,  # carried destination
            write + 3,  # direction tag
            write + 5,  # integer store
            fraction + 13,
            read + 5,
            result + 13,
            result + 17,  # low guard
            -16,  # high guard on the second seed
            -8,  # errno
        ):
            data[pos] ^= 0x80
            with self.assertRaisesRegex(ValueError, "RTS rounding entry"):
                check_rts_rounding(data)
            data[pos] ^= 0x80
        swapped = data.copy()
        swapped[write : write + 9], swapped[read : read + 9] = (
            data[read : read + 9],
            data[write : write + 9],
        )
        for bad in (swapped, data[:at] + data[at + 9 :], data[:-1], data + b"\0"):
            with self.assertRaisesRegex(ValueError, "RTS rounding"):
                check_rts_rounding(bad)
