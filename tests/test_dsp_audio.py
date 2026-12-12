"""Offline checks on INT5 key edges, mute and IF sample selection."""

import struct
import unittest

from tools.dsp_audio_model import (
    check_input,
    check_switch,
    input_trial,
    switch_block,
    switch_trial,
)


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


class SwitchTests(unittest.TestCase):
    def test_recheck_and_previous_gate_a_separate_saved_mode(self):
        def trace(gpio, previous, saved, recheck):
            return events(switch_block(0, gpio, previous, saved, recheck)[0])

        # A held TX level with no recheck skips the stale mode, but still mutes.
        held = trace(0, 1, 0, 0)
        self.assertNotIn((0x11825C78, 2, 0), held)
        self.assertIn((0x91825C9E, 2, 480), held)
        self.assertFalse(any(n == 0 for _, n, _ in held))
        # Any nonzero recheck forces the comparison, not necessarily a reset.
        changed = trace(0, 1, 0, 65535)
        self.assertIn((0x91825C7E, 2, 0), changed)
        self.assertIn((0x91825C78, 2, 1), changed)
        self.assertIn((0x91825C8C, 4, 0), changed)
        self.assertIn((0x91825C90, 2, 1), changed)
        self.assertEqual(
            [a for a, n, _ in changed if not n],
            [
                0x11813164,
                0x11811958,
                0x1181190C,
                0x1181180C,
                0x118111C4,
                0x1180A044,
                0x1180C100,
                0x11815B80,
                0x1180B840,
            ],
        )
        match = trace(0, 2, 2, 0)
        self.assertIn((0x11825C78, 2, 2), match)
        self.assertFalse(any(n == 0 for _, n, _ in match))
        rx = trace(1 << 28, 1, 2, 0)
        self.assertIn((0x91825C94, 4, 0), rx)
        self.assertEqual(
            [a for a, n, _ in rx if not n],
            [0x11811958, 0x1181190C, 0x1181180C, 0x118061A4, 0x11813450, 0x1180B840],
        )
        self.assertFalse(any(a == 0x91825C9E for a, _, _ in rx))

    def test_tx_mutes_without_a_key_edge(self):
        controls = list(switch_trial(0))
        self.assertEqual(len(controls), 126)
        for i, record in enumerate(controls[108:]):
            log = events(record)
            self.assertEqual(log[-1], (0x11825C86, 2, int(i < 2)))
            self.assertEqual(
                [v for a, _, v in log if a == 0x11825C9E],
                [max(0, 480 - 32 * max(0, i - 1))],
            )
            self.assertEqual(sum(n == 0 for _, n, _ in log), {0: 9, 2: 6}.get(i, 0))
            self.assertFalse(any(a == 0x91831A9C for a, _, _ in log))
            self.assertEqual(
                sum(0x118260A0 <= a < 0x118264A0 for a, _, _ in log),
                32 if i >= 16 else 0,
            )

    def test_reject_switch_target_width_mute_and_length_errors(self):
        data = b"".join(switch_trial(0)) + b"".join(switch_trial(0x5A5A5A5A))
        check_switch(data)
        for word in (
            struct.pack("<IB", 0x11813164, 0),
            struct.pack("<IB", 0x91825C94, 4),
            struct.pack("<IBH", 0x91825C9E, 2, 480),
        ):
            bad = bytearray(data)
            bad[bad.rindex(word) + len(word) - 1] ^= 1
            with self.assertRaisesRegex(ValueError, "INT5 switch"):
                check_switch(bad)
        for bad in (data[:-1], data + b"\0"):
            with self.assertRaisesRegex(ValueError, "INT5 switch"):
                check_switch(bad)
