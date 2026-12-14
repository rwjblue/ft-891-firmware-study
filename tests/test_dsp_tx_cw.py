"""Offline access, linkage and state controls for the DSP 02-05 CW sample loop."""

import json
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STORE
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_mod_model import SHIFT
from tools.dsp_nco_model import COSINE
from tools.dsp_rx_demod_model import boundary
from tools.dsp_tx_cw_model import (
    BUFFERS,
    CACHE,
    INCREMENT,
    PHASE,
    SETUP,
    SETUP_LINK,
    SHIFTS,
    SP,
    STEP_LINK,
    check_tx_cw,
    cw_blocks,
)

VECTORS = json.loads(
    (Path(__file__).parent / "dsp/tx-cw.json").read_text(encoding="utf-8")
)
IMAGE = 512  # command, state, stack, three guarded 32-word buffers


def output(image, bank):
    start = 104 + bank * 136 + 4
    return image[start : start + 128]


def word(address, value):
    return struct.pack("<IBI", address, 4, value)


class TxCwTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.blocks = []
        for seed in (0, 0x5A5A5A5A):
            cls.blocks.extend(cw_blocks(seed))
            cls.blocks.extend(cw_blocks(seed, rejected=True))
        cls.data = b"".join(cls.blocks)

    def test_cache_hit_uses_supplied_state_and_miss_checks_both_bytes(self):
        first, miss, continued = self.blocks[:3]
        setup = boundary(SETUP, SETUP_LINK, SP)
        self.assertNotIn(setup, first)
        self.assertIn(
            word(INCREMENT, bits(0.25))
            + boundary(COSINE.step, STEP_LINK, SP, PHASE, bits(0.25)),
            first,
        )
        self.assertIn(boundary(COSINE.math, COSINE.link, SP - 8, bits(1.25)), first)
        self.assertEqual(first[12:24], first[-IMAGE + 12 : -IMAGE + 24])
        reads = struct.pack("<IBhIBh", SHIFT, 2, -70, CACHE, 2, 186)
        self.assertIn(
            reads + setup + struct.pack("<IBh", SHIFT, 2, -70) + word(STORE | PHASE, 0),
            miss,
        )
        step, phase = (int(x, 16) for x in VECTORS["blocks"][0][1:])
        self.assertIn(
            boundary(SETUP_LINK, SETUP_LINK, SP)
            + word(STORE | INCREMENT, step)
            + word(INCREMENT, step),
            miss,
        )
        self.assertNotIn(setup, continued)
        self.assertIn(
            word(PHASE, phase) + word(STORE | PHASE, bits(value(phase) + value(step))),
            continued,
        )

    def test_phase_vectors_and_only_the_supplied_output_changes(self):
        self.assertEqual(len(self.blocks), 24)
        self.assertEqual(SHIFTS[1:], tuple(row[0] for row in VECTORS["blocks"]))
        for seed_index in range(2):
            start = seed_index * 12
            sequence = self.blocks[start : start + 11]
            for i, block in enumerate(sequence):
                before, after = block[:IMAGE], block[-IMAGE:]
                if i:
                    self.assertEqual(sequence[i - 1][-IMAGE + 8 :], before[8:])
                    shift, step, phase = VECTORS["blocks"][i - 1]
                    self.assertEqual(struct.unpack_from("<h", after, 12)[0], shift)
                    self.assertEqual(
                        struct.unpack_from("<fII", after, 16),
                        (10 * shift, int(step, 16), int(phase, 16)),
                    )
                dest = (seed_index + i) % 3
                for bank in range(3):
                    if bank != dest:
                        self.assertEqual(output(before, bank), output(after, bank))
                samples = output(after, dest)
                if SHIFTS[i] == 0:
                    self.assertEqual(
                        struct.unpack_from("<4I", samples),
                        tuple(int(x, 16) for x in VECTORS["axes"]),
                    )
                if SHIFTS[i] in (2400, -7200):
                    self.assertEqual(samples, struct.pack("<f", 0.03) * 32)
                stores = [
                    word(STORE | (BUFFERS[dest] + n * 4), x)
                    for n, (x,) in enumerate(struct.iter_unpack("<I", samples))
                ]
                positions = [block.index(store) for store in stores]
                self.assertEqual(positions, sorted(positions))

    def test_rejected_steps_still_write_32_outputs_without_phase_or_math(self):
        self.assertEqual(self.data.count(boundary(SETUP, SETUP_LINK, SP)), 18)
        self.assertEqual(
            self.data.count(boundary(COSINE.step, STEP_LINK, SP, PHASE)), 768
        )
        self.assertEqual(
            self.data.count(boundary(COSINE.math, COSINE.link, SP - 8)), 576
        )
        for seed_index in range(2):
            for i in (7, 10, 11):
                block = self.blocks[seed_index * 12 + i]
                loop = block[block.index(struct.pack("<IB", INCREMENT, 4)) : -IMAGE]
                self.assertEqual(loop.count(boundary(STEP_LINK, STEP_LINK, SP, 0)), 32)
                self.assertNotIn(struct.pack("<IB", PHASE, 4), loop)
                self.assertNotIn(struct.pack("<IB", STORE | PHASE, 4), loop)
                self.assertNotIn(boundary(COSINE.math, COSINE.link, SP - 8), loop)
                self.assertEqual(
                    output(block[-IMAGE:], (seed_index + i) % 3), bytes(128)
                )
                if i == 11:
                    self.assertEqual(block[8:32], block[-IMAGE + 8 : -IMAGE + 32])

    def test_rejects_wrong_order_routing_math_state_guards_and_length(self):
        check_tx_cw(self.data)
        setup = self.data.index(boundary(SETUP, SETUP_LINK, SP))
        step = self.data.index(boundary(COSINE.step, STEP_LINK, SP, PHASE))
        math = self.data.index(boundary(COSINE.math, COSINE.link, SP - 8))
        store = self.data.index(struct.pack("<IB", STORE | BUFFERS[0], 4))
        for offset in (
            setup,
            setup - 2,
            step,
            step + 5,
            step + 13,
            step + 17,
            math,
            math + 13,
            store,
            store + 4,
            store + 5,
            -IMAGE + 14,
            -IMAGE + 24,
            -IMAGE + 32,
            -1,
        ):
            bad = bytearray(self.data)
            bad[offset] ^= 1
            with (
                self.subTest(offset=offset),
                self.assertRaisesRegex(ValueError, "CW carrier mismatch"),
            ):
                check_tx_cw(bad)
        # Move the first output store past the next increment load without changing either.
        bad = (
            self.data[:store]
            + self.data[store + 9 : store + 18]
            + self.data[store : store + 9]
            + self.data[store + 18 :]
        )
        for damaged in (bad, self.data[:-1], self.data + b"\0"):
            with self.assertRaises(ValueError):
                check_tx_cw(damaged)
