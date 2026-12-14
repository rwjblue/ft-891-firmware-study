"""Offline controls for the DSP 02-05 TX SSB sample call and its private report."""

import json
import math
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STORE, f32
from tools.dsp_gain_math_model import value
from tools.dsp_rx_demod_model import boundary
from tools.dsp_tx_ssb_model import (
    CACHE,
    COS_PHASE,
    DC_X,
    DC_Y,
    DEN,
    FIRST,
    HIGH,
    HISTORY,
    LOW,
    NUM,
    OUTPUT,
    SECOND,
    SHIFT,
    SIN_PHASE,
    STEP,
    check_tx_ssb,
    tx_ssb_blocks,
)

# Nine synthetic unit delays expose the mixed samples and pending histories.
TABLES = {NUM: struct.pack("<3f", 0, 1, 0) * 9, DEN: bytes(72)}
PREFIX = TABLES[NUM] + TABLES[DEN]


def word(addr, x):
    return struct.pack("<IBf", addr, 4, x)


def half(addr, x):
    return struct.pack("<IBh", addr, 2, x)


def image(block, addr, size):
    for base, offset, length in (
        (FIRST, 8, 384),
        (CACHE, 416, 24),
        (DC_X, 452, 16),
        (HISTORY, 484, 72),
    ):
        if base <= addr and addr + size <= base + length:
            start = len(block) - 580 + offset + addr - base
            return block[start : start + size]
    raise ValueError("outside guarded TX SSB windows")


class TxSsbTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.blocks = tuple(tx_ssb_blocks(TABLES))
        cls.report = PREFIX + b"".join(cls.blocks)

    def test_opposite_signs_change_only_the_sine_term_before_nine_delays(self):
        rows = json.loads((Path(__file__).parent / "dsp/nco-math.json").read_text())
        # Independent quarter-turn controls, not calls to the NCO model.
        _, _, sine, _, cosine = next(
            row for row in rows if value(int(row[0], 16)) == f32(math.pi / 2)
        )
        sin, cos = value(int(sine, 16)), value(int(cosine, 16))
        x, y = f32(-30 / 83), f32(-30 / 97)
        for index, sign in ((0, 1), (3, -1)):
            block = self.blocks[index]
            self.assertTrue(
                block.startswith(
                    boundary(0x118123E0, 0x11815C7A, 0x11835D08, FIRST, SECOND, OUTPUT)
                )
            )
            mix = f32(f32(f32(x * cos) + sign * f32(y * sin)) * f32(0.281))
            pos = 0
            for event in (
                word(FIRST, x),
                word(DC_X + 4, x),
                word(SECOND, y),
                word(DC_Y + 4, y),
                word(STORE | COS_PHASE, math.pi / 2),
                word(STORE | SIN_PHASE, math.pi / 2),
                word(STORE | LOW, mix),
            ):
                pos = block.index(event, pos) + len(event)
            self.assertEqual(
                image(block, OUTPUT, 40), bytes(36) + struct.pack("<f", mix)
            )

    def test_sample_refresh_does_not_apply_the_setup_fallback_or_reset_phase(self):
        cold, hit, explicit = self.blocks[:3]
        self.assertIn(half(CACHE, -150) + half(SHIFT, 0), cold)
        self.assertIn(
            half(SHIFT, 0)
            + half(STORE | CACHE, 0)
            + word(STORE | (CACHE + 4), 0)
            + word(STORE | STEP, math.pi / 2),
            cold,
        )
        self.assertIn(half(CACHE, 0) + half(SHIFT, 0), hit)
        self.assertNotIn(half(STORE | CACHE, 0), hit)
        self.assertIn(
            half(STORE | CACHE, -150) + word(STORE | (CACHE + 4), -1500), explicit
        )
        seeded, changed, repeat, zero = self.blocks[6:]
        self.assertTrue(
            seeded.startswith(
                boundary(0x118123E0, 0x11815C7A, 0x11835D08, OUTPUT, FIRST, SECOND)
            )
        )
        self.assertIn(word(STEP, 0.25), seeded)
        self.assertIn(word(STORE | COS_PHASE, 0.875), seeded)
        self.assertIn(word(STORE | SIN_PHASE, 1.375), seeded)
        self.assertIn(half(CACHE, 186) + half(SHIFT, -70), changed)
        self.assertIn(half(STORE | CACHE, -70), changed)
        self.assertNotIn(half(STORE | CACHE, -70), repeat)
        self.assertIn(half(STORE | CACHE, 0), zero)
        for prev, cur in ((seeded, changed), (changed, repeat), (repeat, zero)):
            for addr in (COS_PHASE, SIN_PHASE):
                at = cur.index(struct.pack("<IB", addr, 4)) + 5
                self.assertEqual(cur[at : at + 4], image(prev, addr, 4))
            for addr in (DC_X, DC_Y):
                state = image(prev, addr, 8)
                self.assertIn(
                    b"".join(
                        struct.pack("<IBB", addr + i, 1, v) for i, v in enumerate(state)
                    ),
                    cur,
                )

    def test_nine_separate_histories_then_an_in_place_clamp(self):
        seeded, changed, silent = self.blocks[6:9]
        pos = 0
        for i in range(9):
            src, dst = (HIGH, LOW) if i % 2 else (LOW, HIGH)
            args = struct.pack(
                "<6I",
                src,
                NUM + 12 * i,
                DEN + 8 * i,
                HISTORY + 8 * i,
                SECOND if i == 8 else dst,
                32,
            )
            pos = seeded.index(args, pos) + len(args)
        # The synthetic final delay starts with 127/128, then adds section eight's first output.
        raw = (127 / 128, -1.25 + 15 / 1024)
        pos = seeded.index(
            word(STORE | SECOND, raw[0]) + word(STORE | (SECOND + 4), raw[1]), pos
        )
        pos = seeded.index(word(SECOND, raw[0]) + word(SECOND + 4, raw[1]), pos)
        for i, sample in enumerate((0.99, -0.99)):
            pos = seeded.index(word(STORE | (SECOND + 4 * i), sample), pos)
        self.assertEqual(image(seeded, SECOND, 8), struct.pack("<2f", 0.99, -0.99))
        pending = struct.unpack("<18I", image(changed, HISTORY, 72))[::2]
        self.assertEqual(len(set(pending)), 9)
        self.assertEqual(image(silent, SECOND, 36), struct.pack("<9I", *pending[::-1]))

    def test_only_decoded_tables_can_predict_the_report(self):
        check_tx_ssb(self.report, TABLES)
        other = {**TABLES, DEN: struct.pack("<f", 0.125) + bytes(68)}
        blocks = b"".join(tx_ssb_blocks(other))
        with self.assertRaisesRegex(ValueError, "TX SSB coefficients"):
            check_tx_ssb(other[NUM] + other[DEN] + blocks, TABLES)
        with self.assertRaisesRegex(ValueError, "TX SSB block 0"):
            check_tx_ssb(PREFIX + blocks, TABLES)
        for addr, data in TABLES.items():
            with self.assertRaisesRegex(ValueError, "TX SSB coefficients"):
                check_tx_ssb(self.report, {**TABLES, addr: data[:-4]})

    def test_rejects_changes_to_routing_calls_state_guard_and_extent(self):
        for addr, width, delta in (
            (0x118123E0, 0, 17),
            (SHIFT, 2, 6),
            (0x11811A70, 0, 17),
            (0x118148B0, 0, 5),
            (0x118147E0, 0, 13),
            (0x118124E0, 0, 13),
            (STORE | LOW, 4, 5),
            (0x11811AA8, 0, 25),
            (DEN, 1, 5),
            (STORE | (HISTORY + 68), 4, 5),
            (STORE | OUTPUT, 4, 5),
            (0x11815C7A, 0, 9),
        ):
            with self.subTest(addr=addr):
                bad = bytearray(self.report)
                at = self.blocks[0].index(struct.pack("<IB", addr, width))
                bad[len(PREFIX) + at + delta] ^= 1
                with self.assertRaisesRegex(ValueError, "TX SSB block 0"):
                    check_tx_ssb(bad, TABLES)
        damaged = bytearray(self.report)
        damaged[-1] ^= 1
        for bad in (
            damaged,
            self.report[:-1],
            self.report + b"\0",
            PREFIX + b"".join(reversed(self.blocks)),
        ):
            with self.assertRaises(ValueError):
                check_tx_ssb(bad, TABLES)
