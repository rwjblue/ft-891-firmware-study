"""Offline checks for the INT5 staging helper used by the TX input model."""

import struct
import unittest
from itertools import product

from tools.dsp_audio_model import input_block


def events(record):
    result = []
    offset = 0
    while offset < len(record):
        address, size = struct.unpack_from("<IB", record, offset)
        offset += 5
        value = int.from_bytes(record[offset : offset + size], "little")
        result.append((address, size, value))
        offset += size
    return result


class InputTests(unittest.TestCase):
    def test_input_block_reloads_mute_on_held_low_but_attacks_only_once(self):
        run = []
        previous, mute, count = 1, 0, 99
        for i, gpio in enumerate([0, 0xFFFFFDFF] + [512] * 16):
            record, previous, mute, count = input_block(
                gpio, previous, mute, count, 4, i % 12, i % 2, tx=i % 2
            )
            run.append(events(record))

        def writes(addr):
            return [(i, v) for i, log in enumerate(run) for a, _, v in log if a == addr]

        self.assertEqual(writes(0x91831A9C), [(0, 1), (2, 0)])
        self.assertEqual(writes(0x91831A80), [(0, 0), (2, 94)])
        self.assertEqual(writes(0x91831A92), [(0, 0), (2, 4)])
        self.assertEqual(writes(0x91825C90), [(0, 0)])
        self.assertEqual(writes(0x91835D78)[:3], [(0, 100), (1, 0), (2, 1)])
        for i, log in enumerate(run):
            counts = [v for a, _, v in log if a == 0x91825C9E]
            if i < 2:
                self.assertEqual(counts, list(range(480, 447, -1)))
            elif i < 16:
                self.assertEqual(counts[-1], (15 - i) * 32)
            else:
                self.assertFalse(counts)
            reads = [a for a, _, _ in log if 0x118260A0 <= a < 0x118264A0]
            self.assertEqual(len(reads), 0 if i < 16 else 32)

    def test_input_block_offsets_stride_and_both_clip_limits(self):
        for bank, slot, mute in product((0, 1), (0, 11), (0, 1, 31, 32, 33, 65535)):
            record, *_ = input_block(512, 1, mute, 0, 4, slot, bank, tx=bank)
            log = events(record)
            out = 0x118264A0 + 1536 * bank + 128 * slot
            self.assertIn((0x91835D60, 4, out), log)
            self.assertIn((0x91835D6C, 4, out + 0x1800), log)
            words = [(a, n) for a, n, v in log if 0x118260A0 <= a < 0x118264A0]
            self.assertEqual(
                words, [(0x118260A0 + 512 * bank + 8 * i, 4) for i in range(mute, 32)]
            )
            samples = [v for a, n, v in log if 0x918264A0 <= a < 0x918270A0]
            self.assertEqual(len(samples), 32)
            self.assertEqual(samples[:mute], [0] * min(mute, 32))
            if not mute:
                self.assertEqual((samples[0], samples[-1]), (0xBF7D70A4, 0x3F7D70A4))
