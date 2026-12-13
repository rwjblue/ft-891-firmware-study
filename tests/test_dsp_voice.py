"""Offline controls for the DVS state transitions and command/repeat trace."""

import struct
import unittest

from tools.dsp_audio_model import STORE
from tools.dsp_voice_model import (
    BUFFER,
    COMMAND,
    FIRST,
    STATE,
    TABLE,
    Recording,
    Voice,
    check_erase,
    check_recordings,
    check_voice,
    erase_step,
    erase_trials,
    recording_trials,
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

    def test_recording_group_and_marker(self):
        rec = Recording(2)
        group = []
        for i in range(4):
            block = [-32768, 0, 32767, i + 20]
            block[i] = -1
            group.extend(x & 0xFFFF if x != -1 else 0xFFFE for x in block)
            events, status = rec.append(block)
            self.assertIsNone(status)
            if i < 3:
                self.assertFalse(any(a >= STORE | FIRST for a, _, _ in ops(events)))
        base = 0x60280000
        self.assertEqual((rec.address, rec.groups, rec.samples), (base + 32, 1, []))
        self.assertEqual(
            [(a - STORE - base, w, v) for a, w, v in ops(events) if a >= STORE | base],
            [(0, 2, 0x25), (0, 2, 15)]
            + [(2 * i, 2, v) for i, v in enumerate(group)]
            + [(0, 2, 0x29)],
        )

    def test_flush_always_transfers_a_group(self):
        for blocks in range(5):
            rec = Recording(0)
            for _ in range(blocks):
                rec.append((-1, -2, 0, 1))
            dest = rec.address
            events = list(ops(rec.flush()))
            used = 4 * blocks % 16
            self.assertEqual(len(rec.samples), used)
            self.assertEqual(events[0], (STATE + 32, 2, used))
            self.assertEqual(
                events[1 : 17 - used],
                [(STORE | (BUFFER + 2 * i), 2, 0xFFFF) for i in range(used, 16)],
            )
            self.assertEqual(
                [v for a, _, v in events if a >= STORE | dest][2:-1],
                [0xFFFE, 0xFFFE, 0, 1] * (blocks % 4) + [0xFFFF] * (16 - used),
            )
            self.assertEqual(
                events[-2:],
                [(STORE | (STATE + 16), 2, 0), (STORE | (STATE + 12), 4, dest + 32)],
            )
            self.assertNotIn(STORE | (STATE + 36), [a for a, _, _ in events])

    def test_full_groups_trigger_the_stop(self):
        rec = Recording(4, 14998)
        for i in range(8):
            events, status = rec.append((0, 1, 2, 3))
            self.assertEqual(status, 0x14 if i == 7 else None)
        self.assertEqual(rec.groups, 15000)
        self.assertEqual(
            list(ops(events))[-3:],
            [
                (STATE + 8, 2, 4),
                (STORE | (STATE + 16), 2, 3),
                (STORE | 0x1183221C, 2, 5),
            ],
        )

    def test_recording_replies_and_record_boundaries(self):
        rows = list(recording_trials())
        # One start and flush per trial, plus explicit stops and four-sample blocks.
        self.assertEqual(len(rows), 2 * 4 * (24 + 9 + 52))
        self.assertEqual(rows[:340], rows[340:])
        for i, channel in enumerate((0, 2, 4, 15)):
            group = rows[i * 85 : (i + 1) * 85]
            self.assertEqual(group[1][-9::6], bytes([0xC7, 0x13]))
            self.assertEqual(group[-2][-9::6], bytes([0xC7, 0x10 | channel]))
            self.assertEqual(group[-1][-21:], bytes(21))
        data = bytearray().join(rows) * 2
        check_recordings(data)
        for pos in (len(rows[0]) + len(rows[1]) + 4, -27):
            bad = data.copy()
            bad[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "unexpected DVS recording"):
                check_recordings(bad)
        for bad in (data[:-1], data + b"x"):
            with self.assertRaises(ValueError):
                check_recordings(bad)

    def test_erase_request_and_wait(self):
        request = list(ops(erase_step(FIRST, 1, 7, 0, None)))
        self.assertEqual([width for _, width, _ in request], [4, 4] + [2] * 6 + [4])
        self.assertEqual(
            request[-2:],
            [(STORE | (FIRST + 0x10000), 2, 0x30), (STORE | (STATE + 24), 4, 1)],
        )
        for sample in (0, 0xFFFE):
            wait = list(ops(erase_step(FIRST, 1, 7, 0, sample)))
            self.assertEqual(
                wait,
                [
                    (STATE + 24, 4, 1),
                    (STATE + 12, 4, FIRST + 0x10000),
                    (FIRST + 0x10000, 2, sample),
                ],
            )

    def test_erase_inclusive_limit(self):
        for channel, limit, last in ((0, 7, 0x601F0000), (15, 39, 0x603F0000)):
            advance = list(ops(erase_step(FIRST, limit - 1, limit, channel, 0xFFFF)))
            self.assertEqual(
                advance[-3:],
                [
                    (STORE | (STATE + 20), 4, limit),
                    (STORE | (STATE + 12), 4, last),
                    (STORE | (STATE + 24), 4, 0),
                ],
            )
            done = list(ops(erase_step(FIRST, limit, limit, channel, 0xFFFF)))
            self.assertEqual(
                done[-4:],
                [
                    (STORE | (STATE + 16), 2, 0),
                    (STORE | STATE, 2, 0),
                    (STORE | 0x1183221E, 2, channel + 1),
                    (STORE | COMMAND, 2, 0),
                ],
            )

    def test_erase_notifications_and_record_boundaries(self):
        records = list(erase_trials())
        self.assertEqual(len(records), 2 * (640 + 32))
        self.assertEqual(records[:672], records[672:])
        offset = 0
        for raw in range(16):
            steps = 160 if raw == 15 else 32
            expected = 0x3F if raw == 15 else 0x30 + min(4, raw)
            self.assertTrue(
                all(r[-21:] == bytes(21) for r in records[offset : offset + steps])
            )
            self.assertEqual(records[offset + steps][-33:-13], bytes(20))
            self.assertEqual(records[offset + steps][-9::6], bytes([0xC7, expected]))
            self.assertEqual(records[offset + steps + 1], bytes(21))
            offset += steps + 2
        data = bytearray().join(records) * 2
        check_erase(data)
        for i in (len(records[0]) + 4, -24):
            bad = data.copy()
            bad[i] ^= 1
            with self.assertRaisesRegex(ValueError, "unexpected DVS erase"):
                check_erase(bad)
        for bad in (data[:-1], data + b"x"):
            with self.assertRaises(ValueError):
                check_erase(bad)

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
