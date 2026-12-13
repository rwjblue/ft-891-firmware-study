"""Offline controls for the DSP 02-05 AM envelope and fast square root."""

import math
import struct
import unittest
from collections import Counter

from tools.dsp_audio_model import STORE, f32
from tools.dsp_meter_model import bits
from tools.dsp_rx_am_model import (
    am_windows,
    check_rx_am,
    fast_root,
    isolated_restore,
    power,
    samples,
)


def edge(pc, link, sp=0x11835CA0):
    return struct.pack("<IBII", pc, 0, link, sp)


def store(address, value):
    return struct.pack("<IBf", STORE | address, 4, value)


class RxAmTests(unittest.TestCase):
    def test_power_uses_middle_sample_and_half_difference_not_adjacent_iq(self):
        for a in (-1, 0, 1):
            self.assertEqual(power((a, 0, 0, 0)), 0)
            self.assertEqual(power((a, 0.5, -0.25, 0.5)), 0.0625)
            self.assertEqual(power((a, -0.5, 0.25, 0.5)), 0.3125)
            self.assertEqual(power((a, 0.5, -0.25, -0.5)), 0.3125)

    def test_root_error_against_rounded_sqrt_not_a_tolerance(self):
        # Read every modeled operand/result pair, including the first wrap of each block.
        entry = edge(0x11816D60, 0x118156CC)
        resume = edge(0x118156CC, 0x118156CC)
        errors = Counter()
        inputs = set()
        for window in am_windows(0):
            groups = window.split(entry)[1:]
            self.assertEqual(len(groups), 96)
            for group in groups:
                x = struct.unpack_from("<f", group)[0]
                inputs.add(x)
                self.assertEqual(group[4:17], resume)
                y = struct.unpack_from("<I", group, 17)[0]
                errors[y - bits(math.sqrt(x))] += 1
        self.assertEqual(len(inputs), 254)
        self.assertEqual(errors, {-1: 45, 0: 374, 1: 56, 2: 5})
        for x in (0, 0.25, 1):
            self.assertEqual(bits(fast_root(x)), bits(math.sqrt(x)))
        for x in (-1, 2**-126, 4, math.inf, math.nan):
            with self.assertRaises(ValueError):
                fast_root(x)

    def test_impulse_dc_tail_and_zero_stuffing(self):
        silence, impulse, *_ = am_windows(0)
        self.assertIn(bytes(1536) + bytes(1536), silence)
        gain = f32(148.4)
        second = f32(gain * (f32(0.999) - 1))
        for i, x in enumerate((gain, 0, 0, 0, second, 0, 0, 0)):
            self.assertIn(store(0x118270A0 + 4 * i, x), impulse)
        self.assertIn(struct.pack("<8f", gain, 0, 0, 0, second, 0, 0, 0), impulse)

    def test_add_feedback_before_subtraction_is_observable(self):
        # The first two groups of the changing reset case distinguish the order.
        reset = tuple(am_windows(0))[2]
        first, second = (
            struct.unpack_from("<f", group)[0]
            for group in reset.split(edge(0x11811A70, 0x118156D4))[1:3]
        )
        feedback = f32(f32(0.999) * first)
        y = f32(f32(second + feedback) - first)
        self.assertNotEqual(y, f32(f32(second - first) + feedback))
        self.assertIn(edge(0x118156D4, 0x118156D4) + struct.pack("<f", y), reset)
        self.assertIn(store(0x118270B0, f32(y * f32(148.4))), reset)

    def test_wrap_consumes_supplied_then_carried_samples(self):
        _, _, reset, seeded, follow = am_windows(0)
        root = edge(0x11816D60, 0x118156CC)
        for window, old, new in (
            (reset, samples(2)[1:3], samples(2)[3]),
            (seeded, (0.5, -0.75), samples(3)[0]),
            (follow, samples(3)[-2:], samples(4)[0]),
        ):
            a, b = old
            expected = f32(f32(b * b) + f32(f32((a - new) / 2) ** 2))
            self.assertEqual(
                struct.unpack_from("<f", window, window.index(root) + len(root))[0],
                expected,
            )
        # Final guarded RAM in block 3 is supplied unchanged except for the next input.
        self.assertEqual(seeded[-3204:-3148], follow[:56])
        self.assertEqual(seeded[-1612:], follow[1592:3204])

    def test_guarded_restore_and_pending_pair_order(self):
        pop = isolated_restore(0)
        regs = [0x32320000 + i for i in range(13)]
        regs[1] = 0x118135F8
        self.assertEqual(struct.unpack_from("<13I", pop, len(pop) - 60), tuple(regs))
        self.assertIn(struct.pack("<IB13I", 0x118135F8, 0, *regs), pop)
        save = next(am_windows(0))
        resume = edge(0x11815630, 0x11815630)
        self.assertIn(
            struct.pack("<IBII", 0x91835CB8, 8, 0x61610004, 0x61610005)
            + resume
            + struct.pack("<IBII", 0x91835CB0, 8, 0x61610002, 0x61610003)
            + struct.pack("<IBII", 0x91835CA8, 8, 0x61610000, 0x118135F8),
            save,
        )

    def test_rejects_bad_link_access_operand_guard_or_missing_follow_on(self):
        data = bytearray()
        for seed in (0, 0x5A5A5A5A):
            data.extend(isolated_restore(seed))
            windows = b"".join(am_windows(seed))
            data.extend(windows * 2)
        check_rx_am(data)
        for pos in (
            5,  # Independent pop register poison
            data.index(edge(0x11817380, 0x11815630, 0x11835CD8)) + 5,
            data.index(struct.pack("<IBH", 0x11835E6E, 2, 3)) + 4,
            data.index(edge(0x118156CC, 0x118156CC) + struct.pack("<f", 1)) + 13,
            data.index(edge(0x11811A70, 0x118156D4)) + 17,
            data.index(store(0x118270A0, 148.4)) + 5,
            len(data) - 1,
        ):
            data[pos] ^= 1
            with self.assertRaises(ValueError):
                check_rx_am(data)
            data[pos] ^= 1
        for malformed in (data[: -len(windows)], data + b"\0"):
            with self.assertRaises(ValueError):
                check_rx_am(malformed)
