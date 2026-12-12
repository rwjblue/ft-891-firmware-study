"""Synthetic TX reset access checks. No private coefficients or images."""

import math
import struct
import unittest

from tools.dsp_audio_model import STORE, f32
from tools.dsp_mod_model import (
    SHIFT,
    baseband_reset,
    check_mod_resets,
    cw_init,
    mod_reset,
    mod_trials,
    phase_increment,
    ssb_init,
)


def records(data):
    pos = 0
    while pos < len(data):
        addr, size = struct.unpack_from("<IB", data, pos)
        pos += 5
        yield addr, data[pos : pos + size]
        pos += size


def stores(data):
    return {addr ^ STORE: value for addr, value in records(data) if addr & STORE}


class ModResetTests(unittest.TestCase):
    def test_baseband_extent_and_gaps(self):
        events = list(records(baseband_reset()))
        self.assertEqual(len(events), 71)
        buffers = events[:64]
        self.assertEqual(
            sorted(buffers),
            [(STORE | addr, bytes(8)) for addr in range(0x11832230, 0x11832430, 8)],
        )
        self.assertEqual(
            [addr ^ STORE for addr, _ in events[64:]],
            [
                0x11835D48,
                0x11835D40,
                0x11835D30,
                0x11835D50,
                0x11835D2C,
                0x11835D2A,
                0x11835D28,
            ],
        )

    def test_zero_shift_is_special_only_for_ssb(self):
        zero, explicit = ssb_init(0, 0), ssb_init(-150, 0)
        self.assertEqual(stores(zero), stores(explicit))
        for data, reads in ((zero, 1), (explicit, 2), (cw_init(0), 1)):
            self.assertEqual(
                [addr for addr, _ in records(data) if not addr & STORE], [SHIFT] * reads
            )
        self.assertEqual(stores(zero)[0x11835DDC], struct.pack("<h", -150))
        self.assertEqual(stores(zero)[0x11835DE0], struct.pack("<f", -1500))
        self.assertEqual(stores(cw_init(0))[0x11835E80], bytes(2))
        self.assertEqual(stores(cw_init(0))[0x11835E88], struct.pack("<f", math.pi / 2))

    def test_opposite_offsets_and_rounding(self):
        for shift in (1, 70, 150, 2400, 32767):
            self.assertEqual(
                stores(ssb_init(-shift, 1))[0x11835DE4],
                stores(cw_init(shift))[0x11835E88],
            )
        self.assertEqual(phase_increment(-24000), 0)
        self.assertEqual(phase_increment(-700), float.fromhex("0x1.86652ep+0"))
        self.assertNotEqual(
            phase_increment(-700), f32(f32(23300 / 96000) * 2 * f32(math.pi))
        )

    def test_wrapper_and_side_argument(self):
        reset = stores(mod_reset(70))
        self.assertEqual(reset[0x11835ECC], struct.pack("<H", 1))
        for side in (0, 1, -1, 0x10000):
            state = stores(ssb_init(70, side))
            self.assertEqual(state[0x11835DF0], struct.pack("<f", 1 if side else -1))
            state[0x11835DF0] = struct.pack("<f", -1)
            self.assertEqual({addr: reset[addr] for addr in state}, state)

    def test_corrupt_reset_records(self):
        blocks = list(mod_trials())
        self.assertEqual(len(blocks), 92)
        data = b"".join(block for _, block in blocks) * 2
        check_mod_resets(data)
        for i in (0, 4, len(blocks[0][1]) + 5, len(data) // 2, len(data) - 1):
            damaged = bytearray(data)
            damaged[i] ^= 1
            with self.assertRaises(ValueError):
                check_mod_resets(damaged)
        for bad in (data[:-1], data + b"x"):
            with self.assertRaises(ValueError):
                check_mod_resets(bad)
