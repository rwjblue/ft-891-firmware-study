"""Offline boundaries for DSP 02-05 TX speech processor setup and dispatch."""

import struct
import unittest

from tools.dsp_audio_model import STORE
from tools.dsp_tx_processor_model import (
    COMPRESS,
    COPY,
    GAIN,
    INIT,
    LEVEL,
    MAIN,
    RESTORE,
    STATE,
    UPDATE,
    Processor,
    check_tx_processor,
    processor_trials,
)

TABLES = {GAIN: struct.pack("<101H", *range(17, 118))}


class TxProcessorTests(unittest.TestCase):
    def test_initializer_sentinel_and_partial_clear(self):
        state = Processor(0, TABLES)
        before = state.ram.copy()
        state.run(INIT, 999)
        expected = bytearray(76)
        struct.pack_into("<H", expected, 0, 999)
        expected[4:20] = before[8:24]
        struct.pack_into("<ff", expected, 24, 1, 1)
        struct.pack_into("<f", expected, 36, 0.106)
        self.assertEqual(state.ram, before[:4] + expected + before[-4:])
        state.run(INIT, 37)
        values = struct.pack("<4f", 2, 3, 4, 4)
        self.assertEqual(state.ram[8:24], values)
        state.run(INIT, 0)
        self.assertEqual(state.ram[8:24], values)
        self.assertEqual(state.ram[48:50], bytes(2))

    def test_raw_cache_and_clipped_index_are_distinct(self):
        state = Processor(0x5A5A5A5A, TABLES)
        for word, index in (
            (99, 99),
            (100, 100),
            (101, 100),
            (256, 100),
            (0x7FFF, 100),
            (0x8000, 0),
            (0x8001, 1),
            (0x8065, 100),
            (0xFFFF, 100),
        ):
            first = state.run(UPDATE, word)
            repeat = state.run(UPDATE, word)
            self.assertEqual(state.ram[4:8], struct.pack("<HH", word, index))
            read = struct.pack("<IBH", LEVEL, 2, word)
            self.assertEqual(first.count(read), 2)
            self.assertEqual(repeat.count(read), 2 if word & 0x8000 else 1)
            lookup = struct.pack("<IBH", GAIN + 2 * index, 2, 17 + index)
            self.assertEqual(lookup in first, bool(index))
            self.assertEqual(lookup in repeat, bool(index and word & 0x8000))
            self.assertEqual(state.ram[48:50], int(bool(index)).to_bytes(2, "little"))

    def test_supplied_results_and_actual_operands_are_different(self):
        state = Processor(0x5A5A5A5A, TABLES)
        record = state.run(UPDATE, 100)
        self.assertIn(struct.pack("<If", 0x11809EF4, 0.6), record)
        self.assertIn(struct.pack("<Iff", 0x11809F0C, 1, 8), record)
        self.assertIn(struct.pack("<Iff", 0x11809F50, 1, 234), record)
        self.assertEqual(state.ram[8:24], struct.pack("<4f", 8, 9, 10, 10))
        for table in ({}, {GAIN: bytes(200)}, {GAIN: bytes(204)}):
            with self.assertRaisesRegex(ValueError, "gain table"):
                Processor(0, table)

    def test_wrapper_registers_copy_clear_and_cached_gate(self):
        for entry, link, block, cached in (
            (MAIN, 0x1180A6D4, 0x11835CA8, STATE + 44),
            (COPY, 0x1180A540, 0x11835CB8, STATE),
        ):
            state = Processor(0, TABLES)
            state.run(INIT, 0)
            changed = state.run(entry, 1)
            hit = state.run(entry, 1)
            clear = struct.pack("<IBI", STORE | (STATE + 24), 4, 0)
            for record in (changed, hit):
                self.assertEqual(clear in record, entry == COPY)
            self.assertIn(
                struct.pack("<5I", COMPRESS, link, block, STATE + 36, STATE + 16),
                changed,
            )
            self.assertIn(struct.pack("<5I", COMPRESS, link, block, cached, 0), hit)
            self.assertIn(struct.pack("<I", RESTORE), state.run(entry, 1, gate=0))
            self.assertIn(struct.pack("<I", RESTORE), state.run(entry, 0))
            self.assertIn(struct.pack("<I", COMPRESS), state.run(entry, 0, gate=2))

    def test_rejects_order_width_math_target_buffer_and_guard_changes(self):
        records = list(processor_trials(TABLES))
        self.assertEqual(len(records), 186)
        data = b"".join(records)
        check_tx_processor(data, TABLES)
        for bad in (data[9:18] + data[:9] + data[18:], data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_tx_processor(bad, TABLES)
        for tag, delta in (
            (LEVEL, 4),
            (0x11809EF4, 4),
            (0x1180A654, 8),
            (0x1180A50A, 8),
            (COMPRESS, 0),
            (COMPRESS, 8),
            (RESTORE, 4),
        ):
            bad = bytearray(data)
            bad[bad.index(struct.pack("<I", tag)) + delta] ^= 1
            with self.assertRaisesRegex(ValueError, "TX processor record"):
                check_tx_processor(bad, TABLES)
        for offset in (-33, -1):
            bad = bytearray(data)
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "TX processor record 185$"):
                check_tx_processor(bad, TABLES)
