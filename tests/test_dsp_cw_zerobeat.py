"""Synthetic regressions for the isolated DSP 02-05 CW zero-beat oracle."""

import json
import struct
import unittest
from pathlib import Path

from tests.test_dsp_fft import synthetic_tables
from tools.dsp_audio_model import STACK, STORE, f32
from tools.dsp_cw_zerobeat_model import (
    AP,
    BP,
    BUFFER,
    BUSY,
    HISTORY,
    INPUT,
    PITCH,
    POWER,
    PTR,
    SEED,
    SP,
    STATE,
    STATUS,
    check_cw_zerobeat,
    cw_zerobeat_trials,
)

SNAPSHOT = 104 + 18 + 24 + 80 + 208 + 8208 + 16
SLOTS, FFT = 104 + 18 + 24 + 8, 104 + 18 + 24 + 80 + 208 + 8


def filters():
    # The first numerator cancels its denominator from zero history. The product
    # of the remaining sections is (1 + z^-1)(1 + z^-2) / 64.
    triples = (
        (1, 0.25, 0),
        (-0.5, -0.5, 0),
        (0.125, 0, 0.125),
        (2, 0, 0),
        (-0.5, 0, 0),
        (0.25, 0, 0),
    )
    return {
        BP: b"".join(struct.pack("<3f", *b) for b in triples),
        AP: struct.pack("<12f", 0.25, *([0] * 11)),
    }


def half(at, value):
    return struct.pack("<IBH", at, 2, value & 0xFFFF)


def word(at, value):
    return struct.pack("<IBI", at, 4, value)


class CwZeroBeatTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.image = synthetic_tables()
        cls.tables = filters()
        cls.blocks = dict(cw_zerobeat_trials(cls.image, cls.tables))

    def test_reset_stops_before_the_gap_and_keeps_pointers_status_and_guards(self):
        for seed in (0, SEED):
            block = self.blocks[f"reset {seed:#x}"]
            state = block[-SNAPSHOT:]
            self.assertIn(
                struct.pack(
                    "<IB5I", 0x11816780, 0, 0x1180E534, STACK - 8, STATE, 0, 36
                ),
                block,
            )
            self.assertIn(
                b"".join(
                    struct.pack("<IBQ", STORE | (HISTORY + i), 8, 0)
                    for i in range(0, 48, 8)
                ),
                block,
            )
            self.assertEqual(state[8:44], bytes(36))
            self.assertEqual(state[48:96], bytes(48))
            self.assertEqual(state[112:114], bytes(2))
            self.assertTrue(all(state[:8] + state[44:48] + state[96:112] + state[114:]))
            self.assertEqual(
                state[44:48], bytes(x ^ (seed & 255) for x in range(0xD4, 0xD8))
            )

    def test_partial_blocks_collect_every_third_sample_without_touching_status(self):
        cold = self.blocks["cursor 0"]
        hit = self.blocks["cursor 480"]
        self.assertIn(
            half(STATE, 0)
            + half(PITCH, 50)
            + half(STORE | BUSY, 1)
            + half(PITCH, 50)
            + half(STORE | STATE, 50),
            cold,
        )
        self.assertIn(half(STATE, 50) + half(PITCH, 50) + half(STORE | BUSY, 1), hit)
        for block, start, target in ((cold, 0, 500), (hit, 480, 600)):
            data = block[-SNAPSHOT:]
            self.assertEqual(struct.unpack_from("<f", data, 12)[0], target)
            self.assertEqual(struct.unpack_from("<II", data, 130), (INPUT, POWER))
            self.assertEqual(struct.unpack_from("<H", data, 24)[0], start + 16)
            self.assertIn(half(STATE + 16, start) + word(PTR, INPUT), block)
            self.assertIn(
                half(STORE | (STATE + 16), start + 16) + half(STORE | BUSY, 0), block
            )
            self.assertTrue(
                all(
                    data[SLOTS : SLOTS + 2]
                    + data[FFT : FFT + 4096]
                    + data[FFT + 6144 : FFT + 8192]
                )
            )
            self.assertNotIn(word(PTR + 4, POWER), block)
            for i in range(16):
                x = struct.unpack_from("<I", data, FFT + 4096 + 4 * (start + i))[0]
                self.assertIn(
                    word(SP + 200 + 12 * i, x)
                    + word(STORE | (INPUT + 4 * (start + i)), x),
                    block,
                )
        pos = len(cold) - SNAPSHOT + FFT + 4096
        self.assertEqual(
            struct.unpack_from("<16f", cold, pos), (1 / 64, 1 / 64) + (0,) * 14
        )
        self.assertNotEqual(hit[-SNAPSHOT:][48:96], bytes(48))

    def test_only_completed_collections_call_both_fft_passes(self):
        radix = struct.pack(
            "<IB5I", 0x11816200, 0, 0x1180E78E, SP, BUFFER, 0x1181E090, 512
        )
        reverse = struct.pack("<IB4I", 0x11816AC0, 0, 0x1180E798, SP, BUFFER, 512)
        for label, block in self.blocks.items():
            if label not in ("silence", "square prefix"):
                self.assertNotIn(radix, block)
                self.assertNotIn(reverse, block)
                continue
            self.assertLess(
                block.index(half(STORE | (STATE + 16), 0)), block.index(radix)
            )
            self.assertLess(block.index(radix), block.index(reverse))
            dests = (POWER, INPUT) if label == "silence" else (INPUT, POWER)
            self.assertEqual(
                struct.unpack_from("<II", block, len(block) - SNAPSHOT + 130), dests
            )
            self.assertLess(block.index(word(PTR, dests[0])), block.index(radix))
            self.assertLess(block.index(reverse), block.index(word(PTR + 4, dests[1])))
            self.assertEqual(
                struct.unpack_from("<H", block, len(block) - SNAPSHOT + 24)[0], 0
            )
        silent = self.blocks["silence"][-SNAPSHOT:]
        self.assertEqual(silent[FFT : FFT + 8192], bytes(8192))
        self.assertEqual(struct.unpack_from("<H", silent, 8)[0], 105)
        cached = self.blocks["square prefix"][-SNAPSHOT:]
        self.assertEqual(struct.unpack_from("<H", cached, 8)[0], 50)
        self.assertEqual(struct.unpack_from("<f", cached, 12)[0], 600)

    def test_bin_target_bias_rejection_and_signed_status(self):
        vectors = json.loads(
            (Path(__file__).parent / "dsp/cw-zerobeat.json").read_text(encoding="utf-8")
        )
        for name, peak, target, position, biased, rejected, status in vectors:
            with self.subTest(name=name):
                block = self.blocks[name]
                data = block[-SNAPSHOT:]
                self.assertEqual(struct.unpack_from("<H", data, 26)[0], peak)
                self.assertEqual(struct.unpack_from("<f", data, 12)[0], target)
                self.assertEqual(
                    struct.unpack_from("<ffH", data, 32), (position, biased, rejected)
                )
                self.assertEqual(struct.unpack_from("<h", data, 16)[0], status)
                self.assertEqual(struct.unpack_from("<h", data, SLOTS)[0], status)
                flag = half(STORE | (STATE + 32), rejected)
                offset = half(STORE | (STATE + 8), status)
                self.assertIn(
                    (offset + flag if rejected else flag + offset)
                    + half(STORE | STATUS, status)
                    + half(STORE | BUSY, 0),
                    block,
                )
        changed = self.blocks["changed target"][-SNAPSHOT:]
        self.assertEqual(changed[FFT:], self.blocks["bin 78"][-SNAPSHOT + FFT :])
        self.assertEqual(
            struct.unpack_from("<I", changed, FFT + 6144 + 78 * 4)[0],
            0x3D4CCCCE,
        )
        for label, count in (
            ("10 equal", 1),
            ("9 above", 10),
            ("10 above", 11),
            ("scaled above", 11),
        ):
            data = self.blocks[label][-SNAPSHOT:]
            powers = struct.unpack_from("<512f", data, FFT + 6144)
            threshold = f32(f32(0.707) * max(powers))
            self.assertEqual(sum(x > threshold for x in powers), count)
            if label == "10 equal":
                self.assertEqual(powers[-1], f32(0.707))

    def test_checker_rejects_bad_tables_access_order_guards_and_lengths(self):
        report = b"".join(self.blocks.values())
        check_cw_zerobeat(report, self.image, self.tables)
        for at in (BP, AP):
            for wrong in (b"", self.tables[at][:-1], self.tables[at] + b"\0"):
                with self.assertRaisesRegex(ValueError, "coefficients"):
                    check_cw_zerobeat(report, self.image, self.tables | {at: wrong})
        with self.assertRaisesRegex(ValueError, "incomplete"):
            check_cw_zerobeat(report, self.image[: 0x1E090 + 2047], self.tables)
        offset = report.index(half(STATE, 0) + half(PITCH, 50))
        bad = bytearray(report)
        bad[offset : offset + 14] = (
            report[offset + 7 : offset + 14] + report[offset : offset + 7]
        )
        with self.assertRaisesRegex(ValueError, "cursor 0"):
            check_cw_zerobeat(bad, self.image, self.tables)
        for i in (
            len(self.blocks["reset 0x0"]) - SNAPSHOT + 44,
            report.index(word(PTR, INPUT)) + 5,
            -1,
        ):
            bad = bytearray(report)
            bad[i] ^= 1
            with self.assertRaisesRegex(ValueError, "CW zero-beat"):
                check_cw_zerobeat(bad, self.image, self.tables)
        for malformed in (report[:-1], report + b"\0"):
            with self.assertRaisesRegex(ValueError, "CW zero-beat"):
                check_cw_zerobeat(malformed, self.image, self.tables)
