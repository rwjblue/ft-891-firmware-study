"""Synthetic checks of the CW gain prediction, not a firmware execution test."""

import math
import struct
import unittest

from ft891study.cw_envelope import gain_samples, linear_table, raised_cosine_table


def f32(value):
    return struct.unpack("<f", struct.pack("<f", value))[0]


class CwEnvelopeTests(unittest.TestCase):
    def test_analytical_tables_and_guards(self):
        cosine, linear = raised_cosine_table(), linear_table()
        for table in (cosine, linear):
            self.assertEqual(len(table), 99)
            self.assertEqual(table[0], 0.0)
            self.assertEqual(table[96:], (1.0, 1.0, 1.0))
            self.assertTrue(all(a < b for a, b in zip(table[:96], table[1:97])))
        for i in range(97):
            self.assertEqual(cosine[i], f32(math.sin(math.pi * i / 192) ** 2))
            self.assertEqual(linear[i], f32(i / 96))

    def test_first_endpoint_and_complete_blocks(self):
        # Predicted one-based endpoint positions for a fresh edge of each shape.
        for shape, blocks, attack, release in (
            (1, 14, 434, 433),
            (2, 6, 190, 188),
            (3, 12, 378, 374),
            (4, 18, 566, 560),
        ):
            for down, endpoint in ((True, attack), (False, release)):
                with self.subTest(shape=shape, key_down=down):
                    gains = gain_samples(shape, key_down=down)
                    self.assertEqual(len(gains), blocks * 32)
                    self.assertEqual(gains.index(float(down)) + 1, endpoint)
                    self.assertTrue(all(x == float(down) for x in gains[endpoint:]))
                    self.assertTrue(all(x == f32(x) for x in gains))
                    ramp = gains[: endpoint - 1]
                    self.assertEqual(list(ramp), sorted(ramp, reverse=not down))
                    if shape != 1:
                        self.assertEqual(
                            gains[0], 0.0 if down else raised_cosine_table()[95]
                        )
                        self.assertTrue(all(0 <= x <= 1 for x in gains))

    def test_rollover_at_block_end_reloads_old_substep(self):
        table = raised_cosine_table()
        # First rollover coincident with a call boundary, and the lower table
        # index for the following sample. N=6 also crosses a non-rollover at 32.
        for shape, offset, attack, release, fraction in (
            (2, 32, 16, 78, 1 / 2),
            (3, 32, 8, 86, 3 / 4),
            (4, 96, 16, 78, 5 / 6),
            (4, 32, 5, 89, 2 / 6),
        ):
            for down, i, t in (
                (True, attack, fraction),
                (False, release, 1 - fraction),
            ):
                with self.subTest(shape=shape, offset=offset, key_down=down):
                    expected = (1 - t) * table[i] + t * table[i + 1]
                    actual = gain_samples(shape, key_down=down)[offset]
                    self.assertAlmostEqual(actual, expected, delta=1e-7)

    def test_interpolation_rounds_the_slope_before_scaling(self):
        first = raised_cosine_table()[1]
        slope = f32(first * f32(1 / 6))
        sample = gain_samples(4, key_down=True)[5]
        self.assertEqual(sample, f32(5 * slope))
        self.assertNotEqual(sample, f32(5 * first / 6))

    def test_shape_one_rounds_each_gain_but_not_the_step(self):
        attack = gain_samples(1, key_down=True)
        release = gain_samples(1, key_down=False)
        for gains, seed, step, count in (
            (attack, 0.0, 1 / 432, 433),
            (release, 1.0, -1 / 432, 432),
        ):
            for prev, gain in zip((seed,) + gains, gains[:count]):
                self.assertEqual(gain, f32(prev + step))
        self.assertLess(attack[431], 1.0)
        self.assertGreater(attack[432], 1.0)
        self.assertGreater(release[431], 0.0)
        self.assertLess(release[431], 1 / 432)

    def test_rejects_non_wire_shapes_and_ambiguous_direction(self):
        for shape in (0, 5, 999, True, 2.0, "1"):
            with self.assertRaises(ValueError):
                gain_samples(shape, key_down=True)
        with self.assertRaises(ValueError):
            gain_samples(1, key_down=1)
