"""Offline DSP 02-05 speech compression, history and divf controls."""

import math
import struct
import unittest

from tools.dsp_audio_model import STORE, f32
from tools.dsp_gain_math_model import root, value
from tools.dsp_meter_model import bits
from tools.dsp_tx_compression_model import (
    BLOCKS,
    DIV_LINK,
    QUIET,
    ROOT_LINK,
    Compression,
    check_tx_compression,
    compression_trials,
    divide,
)
from tools.dsp_tx_processor_model import MAIN_BLOCK, STATE


def outputs(record, copy=False):
    return struct.unpack_from("<4f", record, -36 + 16 * copy)


class TxCompressionTests(unittest.TestCase):
    def test_division_rounding_sign_and_bounds(self):
        for x, y in ((1, 0.125), (-7, -0.5), (0.5, 1), (3, -0.5)):
            self.assertEqual(divide(x, y), x / y)
        for x, y, delta in ((1, 1.1, 1), (1, 2.4, -1), (0.106, 0.75, 1)):
            host = bits(f32(x) / f32(y))
            self.assertEqual(bits(divide(x, y)), host + delta)
        for x, y in ((1, 0), (1, math.inf), (math.nan, 1), (0, 1)):
            with self.assertRaisesRegex(ValueError, "division"):
                divide(x, y)

    def test_threshold_neighbors_and_copy_reset(self):
        for edge in (-1, 0, 1):
            for copy in (False, True):
                state = Compression(0, copy, edge)
                result = state.window((0.125,) * 4)
                self.assertEqual(
                    struct.unpack_from("<f", state.ram, 4 + 20)[0], f32(0.6)
                )
                self.assertEqual(
                    result.count(struct.pack("<I", DIV_LINK)), 4 if edge < 0 else 0
                )
                if edge == 0:
                    expected = (1 / 32, 2 / 32, 3 / 32, 4 / 32) if copy else (0.25,) * 4
                    self.assertEqual(outputs(result, copy), expected)
                    self.assertEqual(
                        outputs(state.window((0.125,) * 4), copy), expected
                    )
                    # Copy restarts gain at zero; the held minimum is not cleared.
                    self.assertEqual(
                        struct.unpack_from("<f", state.ram, 4 + 28)[0],
                        0.125 if copy else 1,
                    )

    def test_impulse_reappears_six_samples_later(self):
        state = Compression(0, False)
        first = state.window((1, 0, 0, 0))
        self.assertEqual(outputs(first), QUIET)
        self.assertEqual(
            struct.unpack_from("<H7f", state.ram, 4 + 46), (4, 2, 0, 0, 0, 0, 0, 0)
        )
        level = f32(f32(2.4) * f32(math.sqrt(f32(4 / 7))))
        target = divide(0.106, level)
        step = f32(0.125 * f32(1 - target))
        # Equality takes the release path, even if the next gain overshoots target.
        self.assertEqual(
            struct.unpack_from("<5f", state.ram, 4 + 16),
            (step, level, f32(target + step), target, target),
        )
        self.assertEqual(outputs(state.window(QUIET)), (0, 0, 2 * target, 0))
        self.assertEqual(struct.unpack_from("<H7f", state.ram, 4 + 46), (1,) + (0,) * 7)
        self.assertEqual(outputs(Compression(0, False).window(QUIET)), QUIET)
        with self.assertRaisesRegex(ValueError, "four TX samples"):
            state.window((0,) * 5)

    def test_selected_block_wrap_and_guards(self):
        for copy in (False, True):
            seed = 0x5A5A5A5A
            state = Compression(seed, copy)
            other = MAIN_BLOCK if copy else MAIN_BLOCK + 16
            untouched = struct.pack(
                "<4I", *(a ^ seed for a in range(other, other + 16, 4))
            )
            before = state.ram.copy()
            for i, block in enumerate(BLOCKS, 1):
                result = state.window(block)
                self.assertEqual(
                    struct.unpack_from("<H", state.ram, 4 + 46)[0], (4 * i) % 7
                )
                self.assertEqual(state.ram[:20], before[:20])
                self.assertEqual(state.ram[-8:], before[-8:])
                self.assertEqual(result[-36:-20] if copy else result[-20:-4], untouched)
                for addr in range(other, other + 16, 4):
                    for flag in (0, STORE):
                        self.assertNotIn(
                            struct.pack("<IB", flag | addr, 4), state.events
                        )
        for word in (0x3F1DB6DC, 0x3B3B3EE7):
            self.assertEqual(root(word), (bits(math.sqrt(value(word))) - 1, None))

    def test_rejects_bad_links_operands_results_access_and_carry(self):
        records = list(compression_trials())
        self.assertEqual(len(records), 136)
        data = b"".join(records)
        check_tx_compression(data)
        sqrt = struct.pack("<I", ROOT_LINK)
        div = struct.pack("<I", DIV_LINK)
        self.assertEqual((data.count(sqrt), data.count(div)), (160, 84))
        history = data.index(struct.pack("<IB", STORE | (STATE + 48), 4))
        index = data.index(struct.pack("<IB", STORE | (STATE + 46), 2))
        for offset in (
            0,
            data.index(sqrt),
            data.index(sqrt) + 4,
            history,
            history + 4,
            index + 5,
            *(data.index(div) + i for i in (0, 4, 8, 12)),
            -128,
            -40,
            -20,
            -1,
        ):
            bad = bytearray(data)
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "TX compression record"):
                check_tx_compression(bad)
        for bad in (data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_tx_compression(bad)
