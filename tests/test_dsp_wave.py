"""Offline controls for CW curve selection and per-call state."""

import struct
import unittest

from ft891study.cw_envelope import change_samples, gain_samples, raised_cosine_table
from tools.check_dsp_execution import cw_cosine_table_bytes


class WaveTests(unittest.TestCase):
    def test_destination_and_exact_curve_matter(self):
        curve = list(raised_cosine_table())
        curve[0] = -0.0
        curve[1] = 1 / 4096
        payload = struct.pack("<99f", *curve)
        # Fill section 5 with an unrelated record and one curve, plus the terminator.
        first = struct.pack("<II", 13416, 0x11820000) + bytes(13416)

        def section(address):
            return (
                bytes(0x17400)
                + first
                + struct.pack("<II", 396, address)
                + payload
                + bytes(8)
            )

        decoded = section(0x11831AA0)
        self.assertEqual(cw_cosine_table_bytes(decoded), payload)
        table = struct.unpack("<99f", cw_cosine_table_bytes(decoded))
        self.assertEqual(table, tuple(curve))
        self.assertEqual(gain_samples(2, key_down=True, table=table)[1], 1 / 8192)
        self.assertNotEqual(gain_samples(2, key_down=True)[1], 1 / 8192)
        self.assertEqual(
            gain_samples(1, key_down=True, table=table), gain_samples(1, key_down=True)
        )
        with self.assertRaisesRegex(ValueError, "99 CW"):
            gain_samples(2, key_down=True, table=table[:-1])
        with self.assertRaisesRegex(ValueError, "Missing CW"):
            cw_cosine_table_bytes(section(0x11831C30))

    def test_changing_shape_keeps_the_old_substep_before_rollover(self):
        # The attack ends block one at index 8, substep 3. At N=2 the
        # first gain overshoots the adjacent table entry, then rolls over.
        table = raised_cosine_table()
        gains = change_samples(3, 2, key_down=True)
        self.assertEqual(gains[:32], gain_samples(3, key_down=True)[:32])
        self.assertAlmostEqual(
            gains[32], table[8] + 1.5 * (table[9] - table[8]), delta=1e-8
        )
        self.assertGreater(gains[32], table[9])
        self.assertEqual(gains[33], table[9])
        # Release goes from N=6, substep 4 to N=2. It counts down rather
        # than clipping or rescaling the saved substep to the new range.
        release = change_samples(4, 2, key_down=False)
        self.assertAlmostEqual(release[32], 2 * table[90] - table[89], delta=1e-7)
        self.assertEqual(release[34], table[90])

    def test_arithmetic_and_interpolated_positions_are_independent(self):
        for down in (True, False):
            for shape in range(1, 5):
                self.assertEqual(
                    change_samples(shape, shape, key_down=down),
                    gain_samples(shape, key_down=down)[:64],
                )
            self.assertEqual(
                change_samples(4, 1, key_down=down)[32:],
                gain_samples(1, key_down=down)[:32],
            )
        # Shape 1 still seeds release substep 2, not shape 4's 6.
        table = raised_cosine_table()
        self.assertAlmostEqual(
            change_samples(1, 4, key_down=False)[32],
            table[94] + (table[95] - table[94]) / 3,
            delta=1e-7,
        )
        with self.assertRaisesRegex(ValueError, "shape"):
            change_samples(2, 999, key_down=True)
