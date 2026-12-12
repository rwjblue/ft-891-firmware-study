"""Offline checks on INT5 key edges, mute and IF sample selection."""

import struct
import unittest

from tools.dsp_audio_model import check_input, input_trial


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
    def test_held_low_reloads_mute_but_only_one_attack(self):
        run = [events(r) for r in list(input_trial())[:18]]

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

    def test_block_offsets_stride_and_both_clip_limits(self):
        controls = list(input_trial())[18:]
        self.assertEqual(len(controls), 144)
        for index, block in enumerate(controls):
            bank, slot = divmod(index // 6, 12)
            mute = (0, 1, 31, 32, 33, 65535)[index % 6]
            log = events(block)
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

    def test_reject_width_edge_gate_and_data_corruption(self):
        blocks = list(input_trial()) * 2
        good = bytearray().join(blocks)
        check_input(good)
        for index, pos in (
            (0, 4),
            (1, 11),
            (2, 34),
            (15, -29),
            (16, 109),
            (162, 5),
            (323, -1),
        ):
            bad = good.copy()
            bad[sum(map(len, blocks[:index])) + pos % len(blocks[index])] ^= 1
            with self.assertRaisesRegex(ValueError, "INT5 input"):
                check_input(bad)
        for bad in (
            good[:-1],
            good + b"\0",
            blocks[1] + blocks[0] + b"".join(blocks[2:]),
        ):
            with self.assertRaisesRegex(ValueError, "INT5 input"):
                check_input(bad)
