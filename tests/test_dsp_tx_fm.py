"""Offline order, routing and carry controls for the DSP 02-05 TX FM sample loop."""

import struct
import unittest

from tools.dsp_audio_model import STORE
from tools.dsp_meter_model import bits
from tools.dsp_nco_model import COSINE, QUARTER
from tools.dsp_rx_demod_model import boundary
from tools.dsp_tx_fm_model import (
    CACHE,
    DEV,
    FIRST,
    GAIN,
    INCREMENT,
    LOCAL,
    OUTPUT,
    PHASE,
    SECOND,
    STEP_LINK,
    check_tx_fm,
    tx_fm_blocks,
)

IMAGE = 460  # Guarded X/Y/Z, command, state and stack guards.
STEP = boundary(COSINE.step, STEP_LINK, LOCAL, PHASE)
MATH = boundary(COSINE.math, COSINE.link, LOCAL - 8)


def word(address, value):
    return struct.pack("<IBI", address, 4, value)


def half(address, value):
    return struct.pack("<IBh", address, 2, value)


class TxFmTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.blocks = [*tx_fm_blocks(0), *tx_fm_blocks(0x5A5A5A5A)]
        cls.data = b"".join(cls.blocks)

    def test_signed_halfword_cache_and_phase_carry_even_on_change(self):
        self.assertEqual(len(self.blocks), 8)
        for i, dev in enumerate((0, 220, 220, 0, 220, 476, 476, -1024)):
            block = self.blocks[i]
            if i % 4 == 0:
                cached, phase = dev, bits(0.625 if i else 0)
            reads = half(CACHE, cached) + half(DEV, dev)
            image = block[-IMAGE:]
            cache, gain, increment, last = struct.unpack_from("<h2xfII", image, 424)
            self.assertEqual(cache, dev)
            if dev == cached:
                self.assertIn(reads + word(INCREMENT, increment), block)
                self.assertNotIn(half(STORE | CACHE, dev), block)
            else:
                self.assertIn(
                    reads
                    + half(DEV, dev)
                    + half(STORE | CACHE, dev)
                    + word(STORE | GAIN, bits(gain))
                    + word(STORE | INCREMENT, increment),
                    block,
                )
            self.assertEqual(block.count(word(INCREMENT, increment)), 33)
            self.assertNotIn(struct.pack("<IB", GAIN, 4), block)
            first_step = block.index(STEP)
            self.assertEqual(
                block.index(word(PHASE, phase)), first_step + len(STEP) + 4 + 9
            )
            cached, phase = dev, last
        # Exact rounded command scales for 220, then a deliberately inconsistent hit.
        self.assertEqual(
            struct.unpack_from("<ff", self.blocks[1], 428 - IMAGE),
            (3312941 / 2**9, 14210267 / 2**25),
        )
        self.assertEqual(
            struct.unpack_from("<ff", self.blocks[4], 428 - IMAGE), (-7.5, 0.25)
        )
        self.assertEqual(
            struct.unpack_from("<f", self.blocks[5], 428 - IMAGE)[0], 14000
        )
        self.assertEqual(
            struct.unpack_from("<f", self.blocks[7], 428 - IMAGE)[0], -15420235 / 2**9
        )

    def test_routing_return_then_store_before_next_input_and_rejected_steps(self):
        self.assertEqual(self.data.count(STEP), 256)
        self.assertEqual(self.data.count(MATH), 249)
        for i, block in enumerate(self.blocks):
            src, dst, a6 = (FIRST, OUTPUT, OUTPUT) if i < 4 else (OUTPUT, FIRST, SECOND)
            self.assertTrue(
                block.startswith(
                    boundary(0x118120CC, 0x11815C48, 0x11835D08, src, dst, a6)
                )
            )
            image = block[-IMAGE:]
            inputs = 8 if i < 4 else 264
            outputs = 264 if i < 4 else 8
            inc = struct.unpack_from("<I", image, 432)[0]
            at = block.index(word(INCREMENT, inc)) + 9
            for j in range(32):
                x = 0 if i % 4 == 2 else bits(((17 * j + 3) % 67 - 33) / 37)
                self.assertEqual(struct.unpack_from("<I", image, inputs + 4 * j)[0], x)
                prefix = word(src + 4 * j, x) + word(INCREMENT, inc) + STEP
                self.assertTrue(block.startswith(prefix, at))
                step = struct.unpack_from("<f", block, at + len(prefix))[0]
                if i in (0, 2, 3, 6):
                    self.assertEqual(step, QUARTER)
                out = struct.unpack_from("<I", image, outputs + 4 * j)[0]
                store = word(STORE | (dst + 4 * j), out)
                end = block.index(store, at)
                call = block[at + len(prefix) + 4 : end]
                if i == 7 and j in range(7, 32, 4):
                    self.assertLess(step, 0)
                    self.assertEqual(out, 0)
                    self.assertEqual(
                        call,
                        word(STORE | LOCAL, STEP_LINK)
                        + word(LOCAL, STEP_LINK)
                        + boundary(STEP_LINK, STEP_LINK, LOCAL, 0),
                    )
                else:
                    self.assertIn(MATH, call)
                    self.assertTrue(
                        call[-17:].startswith(boundary(STEP_LINK, STEP_LINK, LOCAL))
                    )
                at = end + len(store)
            self.assertTrue(
                block.startswith(boundary(0x11817360, 0x1181226C, LOCAL, STEP_LINK), at)
            )

    def test_rejects_routing_refresh_calls_carry_guards_order_and_length(self):
        check_tx_fm(self.data)
        data = self.data
        store = data.index(struct.pack("<IB", STORE | OUTPUT, 4))
        for offset in (
            13,
            17,
            21,
            data.index(half(DEV, 220)) + 6,
            data.index(half(STORE | CACHE, 220)),
            data.index(word(PHASE, 0)) + 5,
            data.index(STEP) + 5,
            data.index(STEP) + 17,
            data.index(MATH) + 13,
            store + 5,
            -IMAGE + 136,
            -IMAGE + 426,
            -IMAGE + 436,
            -1,
        ):
            bad = bytearray(data)
            bad[offset] ^= 1
            with (
                self.subTest(offset=offset),
                self.assertRaisesRegex(ValueError, "TX FM block"),
            ):
                check_tx_fm(bad)
        reordered = (
            data[:store]
            + data[store + 9 : store + 18]
            + data[store : store + 9]
            + data[store + 18 :]
        )
        for bad in (
            reordered,
            b"".join(reversed(self.blocks)),
            data[:-1],
            data + b"\0",
        ):
            with self.assertRaises(ValueError):
                check_tx_fm(bad)
