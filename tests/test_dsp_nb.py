"""Synthetic controls and corruption checks for the DSP 02-05 NB setup oracle."""

import json
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STORE
from tools.dsp_nb_model import (
    BIQUAD,
    CONFIG,
    HISTORY,
    LEVEL,
    NEAR,
    STATE,
    NbState,
    check_nb,
    nb_trials,
)

# Distinguish every table entry, even when stock entries coincide.
IMAGE = bytes(range(256)) * 512
# First snapshot region spans 0x118303d0..0x11830f6f. The next begins
# eight bytes before the 544-byte history.
STATE_WINDOW = 0x30F70 - 0x303D0
HISTORY_OFFSET = STATE_WINDOW + 8


def half(address, value):
    return struct.pack("<IBH", address, 2, value)


def factor(index):
    start = 0x1EAD8 + 4 * index
    return IMAGE[start : start + 4]


class NbTests(unittest.TestCase):
    def test_history_writes_all_68_pairs_and_five_words_without_loads(self):
        state = NbState(0, IMAGE)
        expected = bytearray(state.image())
        self.assertNotIn(0, expected)
        expected[HISTORY_OFFSET : HISTORY_OFFSET + 544] = bytes(544)
        expected[-28:-8] = bytes(20)
        record = state.history()
        self.assertEqual(state.image(), expected)
        self.assertEqual(state.history(), record)
        events = record[: -len(expected)]
        self.assertEqual(len(events), 68 * 13 + 5 * 9 + 2)
        for base, size, count in ((HISTORY, 8, 68), (NEAR, 4, 5)):
            for p in range(base, base + size * count, size):
                store = struct.pack("<IB", STORE | p, size) + bytes(size)
                self.assertEqual(events.count(store), 1)
        tail = b"\0" + struct.pack("<IBQ", STORE | (HISTORY + 512), 8, 0)
        tail += b"\0" + struct.pack("<IBQ", STORE | (HISTORY + 536), 8, 0)
        tail += struct.pack("<IBI", STORE | (NEAR + 8), 4, 0)
        self.assertTrue(events.endswith(tail))

    def test_init_holes_coefficients_and_overwritten_default(self):
        state = NbState(0x5A5A5A5A, IMAGE)
        before = state.image()
        record = state.initialize()
        self.assertEqual(state.initialize(), record)
        expected = bytearray(before)
        expected[8:2872] = bytes(2864)
        for address, n in (
            (0x303DA, 2),
            (0x303E2, 2),
            (0x30B6E, 2),
            (0x30B72, 2),
            (0x30D36, 2),
            (0x30D3C, 4),
            (0x30F02, 6),
        ):
            i = address - 0x303D0
            expected[i : i + n] = before[i : i + n]
        struct.pack_into("<HH", expected, 12, 1, 5)
        expected[16:18] = IMAGE[0x1EB52:0x1EB54]
        expected[20:24] = struct.pack("<f", 1.1)
        expected[24:28] = IMAGE[0x1EB3C:0x1EB40]
        expected[0x970:0x974] = IMAGE[0x1EB2C:0x1EB30]
        expected[0xB2E:0xB30] = IMAGE[0x1EB4A:0x1EB4C]
        expected[0xB58:0xB98] = bytes(64)
        self.assertEqual(state.image(), expected)
        target = struct.pack("<IB", STORE | (STATE + 12), 4)
        self.assertLess(
            record.index(target + factor(5)),
            record.index(target + struct.pack("<f", 1.1)),
        )

        # With both selectors at one, a simultaneous config/level miss
        # on independently dirty RAM has the same holes except for +2.
        dirty = NbState(0x5A5A5A5A, IMAGE)
        dirty.update(0x11, 5)
        struct.pack_into("<HH", expected, 8, 0x11, 1)
        expected[20:24] = factor(5)
        struct.pack_into("<HH", expected, STATE_WINDOW + 560 + 6, 0x11, 5)
        self.assertEqual(dirty.image(), expected)

    def test_table_selection_and_level_store_before_clipping(self):
        path = Path(__file__).parent / "dsp/nb-controls.json"
        for cfg, word, width, depth, level in json.loads(
            path.read_text(encoding="utf-8")
        ):
            with self.subTest(cfg=cfg, word=word):
                state = NbState(0, IMAGE)
                record = state.update(int(cfg, 16), int(word, 16))
                image = state.image()
                self.assertEqual(
                    struct.unpack_from("<4H", image, 8),
                    (int(cfg, 16), width, depth, level),
                )
                self.assertEqual(image[20:24], factor(level))
                for at, table, size, index in (
                    (16, 0x1EB50, 2, width),
                    (0xB2E, 0x1EB48, 2, width),
                    (0x970, 0x1EB28, 4, width),
                    (24, 0x1EB38, 4, depth),
                ):
                    start = table + index * size
                    self.assertEqual(image[at : at + size], IMAGE[start : start + size])
                low = int(word[-1], 16)
                stores = half(STORE | (STATE + 6), low)
                if low != level:
                    stores += half(STORE | (STATE + 6), level)
                self.assertIn(
                    stores + struct.pack("<IB", 0x1181EAD8 + 4 * level, 4), record
                )

    def test_config_only_level_only_and_no_op(self):
        state = NbState(0, IMAGE)
        state.initialize()
        state.update(0, 0x1005)
        self.assertEqual(state.image()[20:24], factor(5))
        state.update(0x12, 5)
        self.assertEqual(state.image()[20:24], struct.pack("<f", 1.1))
        hit = (
            half(CONFIG, 0x12) + half(STATE, 0x12) + half(STATE + 6, 5) + half(LEVEL, 5)
        )
        self.assertEqual(state.update(0x12, 5), hit + b"\0\0" + state.image())
        state.update(0x12, 0x1005)
        self.assertEqual(state.image()[20:24], factor(5))
        before = state.image()
        repeat = state.update(0x12, 0x1005)
        self.assertEqual(state.image(), before)
        self.assertEqual(repeat.count(half(LEVEL, 0x1005)), 2)
        self.assertNotIn(half(STORE | STATE, 0x12), repeat)
        state.update(0, 5)
        self.assertEqual(state.image()[10:STATE_WINDOW], before[10:STATE_WINDOW])
        for config in (0x7FFF, 0x8000, 0xFFFF):
            state.update(config, 5)
            repeat = state.update(config, 5)
            self.assertEqual(half(STORE | STATE, config) in repeat, config != 0x7FFF)

    def test_reject_access_direction_order_table_tail_holes_and_guard_changes(self):
        records = list(nb_trials(IMAGE))
        self.assertEqual(len(records), 114)
        data = b"".join(records)
        check_nb(data, IMAGE)
        image_length = len(NbState(0, IMAGE).image())
        for i, offset in (
            (0, 4),  # read width
            (0, -image_length + 10),  # preserved width selector
            (3, records[3].index(factor(5))),  # selected level data
            (5, records[5].index(struct.pack("<IB", STORE | (BIQUAD + 8), 8))),
            (48, 28),  # high-bit cache miss reread
            (54, 3),  # store rather than load
            (54, -image_length - 37),  # first idle boundary
            (55, -1),  # guard
            (113, -image_length + 0xB50),  # preserved biquad prefix
        ):
            with self.subTest(record=i, offset=offset):
                bad = bytearray(records[i])
                bad[offset] ^= 0x80
                with self.assertRaisesRegex(ValueError, f"NB setup record {i}$"):
                    check_nb(b"".join([*records[:i], bad, *records[i + 1 :]]), IMAGE)
        for bad in (data[9:16] + data[:9] + data[16:], data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_nb(bad, IMAGE)
