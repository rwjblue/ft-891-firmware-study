"""Offline boundaries for the DSP 02-05 TX EQ probe, with a synthetic gain table."""

import struct
import unittest

from tools.dsp_cascade_model import biquad
from tools.dsp_tx_eq_model import (
    BLOCK,
    COMMAND,
    GAIN,
    RUN_LINKS,
    SECTION_LINKS,
    STATE,
    TxEq,
    check_tx_eq,
    eq_trials,
)

TABLES = {GAIN: struct.pack("<81f", *(1 + db / 64 for db in range(-40, 41)))}
ACTIVE = (1, -32, 0, 5, 0, 2, 17, 32, 3)


class TxEqTests(unittest.TestCase):
    def test_sentinel_reset_keeps_coefficients_and_padding(self):
        eq = TxEq(0, TABLES)
        for dirty in (False, True):
            if dirty:
                eq.block(ACTIVE, init=True)
                eq.block(ACTIVE)
                self.assertNotEqual(eq.ram[28:36], bytes(8))
            expected = eq.ram.copy()
            for base in (4, 76, 148):
                struct.pack_into("<3H", expected, base, 9999, 9999, 9999)
                struct.pack_into("<3fH", expected, base + 8, 9999, 9999, 9999, 0)
                expected[base + 24 : base + 40] = bytes(16)
            eq.block((9999,) * 9, init=True)
            self.assertEqual(eq.ram, expected)

    def test_gain_lookup_math_operands_and_in_place_history(self):
        eq = TxEq(0, TABLES)
        init = eq.block(ACTIVE, init=True)
        self.assertIn(struct.pack("<IBf", GAIN + 8 * 4, 4, 0.5), init)
        self.assertIn(struct.pack("<Iff", 0x11810FF0, 0.052359879, 0.5), init)
        self.assertIn(struct.pack("<Iff", 0x11811004, 0.625, 1.375), init)
        self.assertEqual(struct.unpack_from("<3fH", eq.ram, 12), (100, 0.5, 0.5, 1))
        history = [(0, 0)] * 3
        for _ in range(2):
            record = eq.block(ACTIVE)
            self.assertNotIn(struct.pack("<I", 0x11810FF0), record)
            block = (-0.75, -0.5, -0.25, 0.0)
            for band, change in enumerate((-0.1875, 0, 0.1875)):
                b = (1 + change, -0.625, 0.25 - change)
                block, history[band] = biquad(block, b, (-0.625, 0.25), history[band])
                self.assertEqual(
                    struct.unpack_from("<2f", eq.ram, 28 + 72 * band), history[band]
                )
            self.assertEqual(struct.unpack_from("<4f", eq.blocks, 4), block)
            self.assertEqual(
                struct.unpack_from("<4f", eq.blocks, 20), (0.25, 0.5, 0.75, 1)
            )

    def test_disabling_alone_preserves_history_and_cached_gate_controls_hits(self):
        eq = TxEq(0x5A5A5A5A, TABLES)
        eq.block(ACTIVE, init=True)
        eq.block(ACTIVE)
        before = eq.ram.copy()
        skip = (*ACTIVE[:3], 0, *ACTIVE[4:])
        record = eq.block(skip)
        self.assertEqual(eq.ram[84:96], before[84:96])
        self.assertEqual(eq.ram[96:98], bytes(2))
        self.assertEqual(eq.ram[100:148], before[100:148])
        self.assertNotIn(struct.pack("<I", 0x11810FF0), record)
        self.assertNotIn(struct.pack("<I", SECTION_LINKS[1]), record)
        record = eq.block(skip, gates=(0, 2, 0x8000))
        self.assertNotIn(struct.pack("<I", SECTION_LINKS[0]), record)
        positions = [
            record.index(struct.pack("<I", link))
            for link in (*RUN_LINKS, *SECTION_LINKS[1:])
        ]
        self.assertEqual(positions, sorted(positions))
        changed = eq.block((*skip[:4], -1, *skip[5:]), gates=(1, 0, 1))
        self.assertIn(struct.pack("<I", 0x11810FF0), changed)
        self.assertNotIn(struct.pack("<I", SECTION_LINKS[1]), changed)

    def test_high_frequency_and_width_miss_again_but_negative_level_hits(self):
        eq = TxEq(0, TABLES)
        words = (0x8000, -40, 1, 2, -1, 0x8000, 0xFFFF, 40, 0xFFFF)
        eq.block(words, init=True)
        repeat = eq.block(words)
        for i, word in enumerate(words):
            read = struct.pack("<IBH", COMMAND + 2 * i, 2, word & 0xFFFF)
            self.assertEqual(repeat.count(read), 2 if i in (0, 5, 6, 8) else 1)
        self.assertEqual(
            struct.unpack_from("<3f", eq.ram, 156), (6553500, 1.625, 65535)
        )
        for level in (-41, 41):
            with self.assertRaisesRegex(ValueError, "outside"):
                eq.block((1, level, 1) * 3, init=True)
        for tables in ({}, {GAIN: bytes(320)}, {GAIN: bytes(328)}):
            with self.assertRaisesRegex(ValueError, "gain table"):
                TxEq(0, tables)

    def test_rejects_wrong_address_width_order_operands_samples_and_guards(self):
        data = b"".join(eq_trials(TABLES))
        check_tx_eq(data, TABLES)
        for bad in (data[:-1], data + b"x"):
            with self.assertRaisesRegex(ValueError, "TX EQ"):
                check_tx_eq(bad, TABLES)
        # Swap two complete update call records without changing the final RAM.
        swapped = bytearray(data)
        first, second = (data.index(struct.pack("<I", link)) for link in RUN_LINKS[:2])
        swapped[first : first + 12] = data[second : second + 12]
        swapped[second : second + 12] = data[first : first + 12]
        with self.assertRaisesRegex(ValueError, "TX EQ"):
            check_tx_eq(swapped, TABLES)
        for needle, offset in (
            (struct.pack("<III", RUN_LINKS[1], STATE + 72, 0x5F), 4),
            (struct.pack("<IB", COMMAND, 2), 4),
            (struct.pack("<I", SECTION_LINKS[1]), 0),
            (struct.pack("<I", 0x11810FF0), 8),
            (struct.pack("<IB", BLOCK, 4), 5),
            (struct.pack("<I", (STATE - 4) ^ 0xA5A5A5A5), 0),
        ):
            bad = bytearray(data)
            bad[data.index(needle) + offset] ^= 1
            with self.assertRaisesRegex(ValueError, "TX EQ"):
                check_tx_eq(bad, TABLES)
