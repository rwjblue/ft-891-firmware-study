"""Offline controls for the GPIO-driven CS4270 startup probe."""

import struct
import unittest

from tools.dsp_codec_model import (
    CLEAR,
    CLOCK,
    DATA,
    DIR01,
    RESET,
    SELECT,
    SET,
    SPINS,
    TABLE,
    check_codec,
    codec_trial,
)


def unpack(raw):
    for offset, (tag, value) in enumerate(struct.iter_unpack("<II", raw)):
        yield offset * 8, tag & 0x7FFFFFFF, bool(tag >> 31), value


class CodecTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.trials = [codec_trial(seed) for seed in (0, 0x5A5A5A5A, 0xFFFFFFFF)]

    def test_decode_frames_at_clock_rises(self):
        # Independently sample the control port. One select interval per
        # register, no pad read and no shift of the high byte in the control.
        for index, raw in enumerate(self.trials):
            words, frames, times = [], [], []
            active = False
            data = value = count = ticks = writes = 0
            for _, address, write, v in unpack(raw):
                if address == SPINS:
                    ticks += write
                if address == DIR01:
                    self.assertEqual(v & (RESET | CLOCK | DATA | SELECT), 0)
                if TABLE <= address < TABLE + 32:
                    self.assertTrue(active)
                    self.assertFalse(write)
                    self.assertEqual(address, TABLE + 4 * (len(words) + 1))
                    words.append(v)
                if address not in (SET, CLEAR):
                    continue
                self.assertTrue(write)
                writes += 1
                if v == RESET:
                    self.assertEqual((writes, address, ticks), (1, SET, 0))
                elif v == SELECT:
                    self.assertEqual(active, address == SET)
                    active = not active
                    times.append(ticks)
                    if not active:
                        self.assertEqual(count, 24)
                        frames.append(value)
                        value = count = 0
                else:
                    self.assertTrue(active)
                    if v == DATA:
                        data = int(address == SET)
                    elif v == CLOCK and address == SET:
                        value = value * 2 + data
                        count += 1
            self.assertFalse(active)
            self.assertEqual((writes, ticks, len(frames)), (519, 19780, 7))
            self.assertEqual(times[::2], list(range(460, 19320, 2760)))
            self.assertEqual(times[1::2], list(range(2760, 19321, 2760)))
            self.assertEqual(frames, [word & 0xFFFFFF for word in words])
            if index == 2:
                self.assertTrue(all(word >> 24 for word in words))
            else:
                self.assertEqual([v >> 16 for v in frames], [0x4F << 1] * 7)
                self.assertEqual([(v >> 8) & 255 for v in frames], list(range(2, 9)))
                self.assertEqual(frames[1] & 255, (1 << 4) | (1 << 1))

    def test_reject_bad_direction_delay_table_and_edge_order(self):
        good = bytearray().join(self.trials)
        check_codec(good)
        for address, value in (
            (DIR01, None),
            (SPINS, 46),
            (TABLE + 8, None),
            (SET, CLOCK),
            (CLEAR, DATA),
            (SET, SELECT),
        ):
            off = next(
                i for i, a, _, v in unpack(good) if a == address and value in (None, v)
            )
            bad = good.copy()
            bad[off + 4] ^= 1
            with self.assertRaisesRegex(ValueError, "CS4270"):
                check_codec(bad)
        for bad in (good[:-1], good + b"\x00", good[::-1]):
            with self.assertRaisesRegex(ValueError, "CS4270"):
                check_codec(bad)
