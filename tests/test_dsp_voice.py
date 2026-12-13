"""Offline controls for the DVS state transitions and command/repeat trace."""

import struct
import unittest

from tools.dsp_audio_model import STORE
from tools.dsp_voice_model import (
    COMMAND,
    FIRST,
    STATE,
    TABLE,
    Voice,
    check_voice,
    voice_trials,
)


def ops(events):
    pos = 0
    while pos < len(events):
        addr, size = struct.unpack_from("<IB", events, pos)
        pos += 5
        yield addr, size, int.from_bytes(events[pos : pos + size], "little")
        pos += size


class VoiceTests(unittest.TestCase):
    def test_init_is_not_a_block_clear(self):
        events = list(ops(Voice().events))
        self.assertEqual(events[:2], [(TABLE, 4, FIRST), (TABLE + 32, 4, 7)])
        written = {
            addr - (STORE | STATE) + i
            for addr, width, _ in events[2:]
            for i in range(width)
        }
        self.assertEqual(written, set(range(40)) - {2, 3, 18, 19})

    def test_channel_clamp_and_special_lookup(self):
        for channel, index, limit in [(4, 4, 7), (5, 4, 7), (14, 4, 7), (15, 15, 39)]:
            v = Voice()
            v.query()
            v.parse(0x3000 | channel << 8, 0)
            data = list(ops(v.events))
            self.assertIn(
                (TABLE + 4 * index, 4, FIRST if channel == 15 else 0x60380000), data
            )
            self.assertEqual(data[-1], (STORE | (STATE + 28), 4, limit))
            self.assertEqual(v.stage, 1)
            self.assertNotIn(FIRST, [a for a, _, _ in data])

    def test_level_writes_and_repeat_shortcut(self):
        for value, stores in [
            (99, [0x3F7D70A3]),
            (100, [0x3F800000]),
            (101, [0x3F8147AE, 0x3F800000]),
        ]:
            v = Voice()
            v.query()
            v.parse(0x2100 | value, 0x5252)
            self.assertEqual(
                [x for a, _, x in ops(v.events) if a == STORE | (STATE + 4)], stores
            )
        for word in (0x7F64, 0x8064):
            v = Voice()
            v.parse(word, 0)
            v.query()
            v.parse(word, 0)
            self.assertEqual(len(list(ops(v.events))) == 2, word == 0x7F64)

    def test_header_rejection_clears_both_words(self):
        for word, header in [(0x1100, 0x5252), (0x2164, 0xFFFF)]:
            v = Voice()
            self.assertEqual(v.parse(word, header), 0x41)
            self.assertEqual((v.stage, v.cached), (0, 0))
            self.assertEqual(
                list(ops(v.events))[-3:],
                [
                    (STORE | 0x11832220, 2, 2),
                    (STORE | STATE, 2, 0),
                    (STORE | COMMAND, 2, 0),
                ],
            )

    def test_stop_uses_new_channel_not_start_channel(self):
        for start, header, stage, active, end, status in [
            (0x1000, 0xFFFF, 2, 1, 3, 0x13),
            (0x2164, 0x5252, 4, 0, 0, 0x23),
        ]:
            v = Voice()
            self.assertIsNone(v.parse(start, header))
            self.assertEqual((v.stage, v.query()[-1]), (stage, active))
            self.assertEqual(v.parse(0x0300, header), status)
            self.assertEqual((v.stage, v.query()[-1]), (end, 0))

    def test_live_notifications_and_bad_records(self):
        rows = list(voice_trials())
        self.assertEqual(len(rows), 1536 + 2 * (26 + 101 + 2))
        for first in (1536, 1536 + 129):
            replies = [r[24::6] for r in rows[first + 1 : first + 26 : 2] if r[20]]
            self.assertEqual(
                replies,
                [bytes([0xC7, x]) for x in (0x10, 0x21, 0x41, 0x40, 0x13, 0x22)],
            )
            self.assertEqual(rows[first + 126][20], 0)
        self.assertEqual(rows[1536 + 128], bytes(21))
        self.assertEqual(rows[-1][24::6], bytes.fromhex("c7 22 c7 40"))
        data = bytearray().join(rows) * 2
        check_voice(data)
        for i in (0, len(rows[0]) - 1, -4):
            bad = data.copy()
            bad[i] ^= 1
            with self.assertRaisesRegex(ValueError, "unexpected DVS"):
                check_voice(bad)
        for bad in (data[:-1], data + b"x"):
            with self.assertRaises(ValueError):
                check_voice(bad)
