"""Offline checks on INT5 input, TX/RX switching and filter resets."""

import struct
import unittest

from tools.dsp_audio_model import (
    check_input,
    check_switch,
    input_trial,
    switch_block,
    switch_trial,
)
from tools.dsp_filter_model import (
    Passband,
    af_resets,
    check_filters,
    check_runs,
    filter_trial,
    run_trial,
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


class FilterResetTests(unittest.TestCase):
    def test_mode_cache_sentinels_and_filter_selection(self):
        calls = dict(filter_trial(0))
        self.assertEqual(len(calls), 141)
        for mode in range(10):
            for selector in (*range(9), 255, 256, 32767, 32768, 65535):
                log = events(calls[mode, selector])
                reads = [(a, n, v) for a, n, v in log if a < 0x80000000]
                self.assertEqual(
                    reads[:2], [(0x118320AE, 2, mode), (0x118320B6, 2, selector)]
                )
                self.assertEqual(len(reads), 5)
                index = selector if selector <= 6 else 3
                sections = (8, 8, 9, 9, 11, 4, 4)[index]
                self.assertEqual(reads[3], (0x11831A70 + index * 2, 2, sections))
                # B has three coefficients per section, A has two. Allow
                # the alignment word between B and A for odd stage counts.
                self.assertEqual(reads[4][2] - reads[2][2], (12 * sections + 7) & ~7)
                cache = bytearray(32)
                for a, n, v in log:
                    if 0x91831560 <= a < 0x91831580:
                        at = a - 0x91831560
                        cache[at : at + n] = v.to_bytes(n, "little")
                widths = [999] * 10
                widths[mode] = index
                self.assertEqual(
                    struct.unpack("<12HII", cache),
                    (mode, *widths, sections, reads[2][2], reads[4][2]),
                )

    def test_resets_clear_both_sides_of_cache_not_cache_itself(self):
        log = events(af_resets(0))
        written = {byte for a, n, _ in log if a >> 31 for byte in range(a, a + n)}
        self.assertTrue(written.issuperset(range(0x9182A8A0, 0x9182B0A0)))
        self.assertTrue(written.issuperset(range(0x91831020, 0x91831150)))
        self.assertTrue(written.issuperset(range(0x91831440, 0x91831560)))
        self.assertTrue(written.isdisjoint(range(0x91831560, 0x91831580)))
        self.assertEqual(
            [(a, n, v) for a, n, v in log if 0x91831580 <= a < 0x91831600],
            [(0x91831580 + i, 1, 0) for i in range(128)],
        )
        for line in (0x918311E0, 0x91831300):
            self.assertEqual(log.count((line + 280, 4, 0)), 2)
        for desc in (0x9183141C, 0x9183142C):
            self.assertIn((desc + 8, 4, 71), log)
        for pad in (0x918312FC, 0x9183143C):
            self.assertNotIn(pad, written)

    def test_reject_wrong_width_value_order_and_length(self):
        records = [data for seed in (0, 0x5A5A5A5A) for _, data in filter_trial(seed)]
        good = bytearray().join(records)
        check_filters(good)
        for index, pos in ((0, 4), (6, -1), (133, 5), (274, -1), (281, -4)):
            bad = good.copy()
            bad[sum(map(len, records[:index])) + pos % len(records[index])] ^= 1
            with self.assertRaisesRegex(ValueError, "filter"):
                check_filters(bad)
        for bad in (
            good[:-1],
            good + b"\0",
            records[1] + records[0] + b"".join(records[2:]),
        ):
            with self.assertRaisesRegex(ValueError, "filter"):
                check_filters(bad)


class PassbandRunTests(unittest.TestCase):
    def test_all_mode_pairs_and_apply_arguments(self):
        buf = 0x11827CA0
        tag = struct.pack("<IB", 0x11813200, 0)
        for old in range(10):
            for mode in range(10):
                state = Passband(old, buf)
                record = state.call(mode, 1)
                before, call, after = record.partition(tag)
                log = events(before)
                self.assertEqual(log[3], (0x11831562 + 2 * old, 2, 4))
                cleared = [a for a, n, _ in log if 0x91831580 <= a < 0x91831600]
                self.assertEqual(len(cleared), 0 if mode == old else 128)
                self.assertEqual(state.mode, mode)
                self.assertEqual(bool(call), mode != 6)
                configurable = mode in (0, 1, 5)
                self.assertEqual(any(a == 0x118320B6 for a, _, _ in log), configurable)
                if mode == 6:
                    self.assertEqual(state.active, 4)
                    continue
                count, b, a, history, source, dest = struct.unpack_from("<6I", after)
                self.assertEqual((history, source, dest), (0x11831580, buf, buf))
                expected = (
                    (8, 0x118316A0, 0x11831700)
                    if configurable
                    else (4, 0x118319E0, 0x11831A10)
                )
                self.assertEqual((count, b, a), expected)
                self.assertEqual(events(after[24:]), [(0x11835D20, 4, 0x11800000)])

    def test_raw_selector_cache_and_signed_comparison(self):
        state = Passband(1, 0x118282A0)
        for selector in (7, 32767, 32768, 65535):
            state.call(1, selector)
            self.assertEqual(state.widths[1], selector)
            self.assertEqual(state.active, 3)
            again = state.call(1, selector)
            write = struct.pack("<IBH", 0x91831564, 2, selector)
            self.assertEqual(write in again, selector >= 32768)

    def test_mode_change_compares_with_sentinel_not_the_incoming_slot(self):
        state = Passband(0, 0x11827CA0)
        state.call(2, 4)
        self.assertEqual(state.active, 6)
        state.call(0, 999)
        self.assertEqual((state.widths[0], state.active), (4, 6))
        state.call(0, 999)
        self.assertEqual((state.widths[0], state.active), (999, 3))

    def test_reject_missing_call_wrong_argument_and_trailing_data(self):
        good = bytearray().join(r for seed in (0, 0x5A5A5A5A) for r in run_trial(seed))
        check_runs(good)
        tag = struct.pack("<IB", 0x11813200, 0)
        start = good.index(tag)
        for pos in (start + 4, start + 5, start + 25, good.rindex(tag) + 21, -1):
            bad = good.copy()
            bad[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "passband run"):
                check_runs(bad)
        for bad in (good[:-1], good + b"\0", good[:start] + good[start + 29 :]):
            with self.assertRaisesRegex(ValueError, "passband run"):
                check_runs(bad)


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
