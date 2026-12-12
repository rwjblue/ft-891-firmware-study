"""Offline controls for CW curve selection and per-call state."""

import struct
import unittest

from ft891study.cw_envelope import gain_samples, raised_cosine_table
from tools.dsp_wave_model import check_waves, cosine_table, wave_blocks


class WaveTests(unittest.TestCase):
    def test_destination_and_exact_curve_matter(self):
        curve = list(raised_cosine_table())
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

        table = cosine_table(section(0x11831AA0))
        self.assertEqual(table, tuple(curve))
        self.assertEqual(gain_samples(2, key_down=True, table=table)[1], 1 / 8192)
        self.assertNotEqual(gain_samples(2, key_down=True)[1], 1 / 8192)
        self.assertEqual(
            gain_samples(1, key_down=True, table=table), gain_samples(1, key_down=True)
        )
        with self.assertRaisesRegex(ValueError, "99 CW"):
            gain_samples(2, key_down=True, table=table[:-1])
        with self.assertRaisesRegex(ValueError, "Missing CW"):
            cosine_table(section(0x11831C30))

    def test_active_clears_in_final_ramp_block_then_passes_or_zeros(self):
        for shape, count in enumerate((14, 6, 12, 18), start=1):
            for down in (True, False):
                blocks = [
                    struct.unpack("<32fH", b)
                    for b in wave_blocks(
                        raised_cosine_table(), shape, down, varied=True
                    )
                ]
                self.assertEqual([b[-1] for b in blocks], [1] * (count - 1) + [0, 0])
                if down:
                    self.assertEqual(
                        blocks[-1][:-1],
                        tuple((1 + (11 * count + i) % 31) / 32 for i in range(32)),
                    )
                else:
                    self.assertEqual(blocks[-1][:-1], (0.0,) * 32)

    def test_reject_sample_flag_curve_and_length_errors(self):
        table = raised_cosine_table()
        good = bytearray().join(
            block
            for varied in (False, True)
            for shape in range(1, 5)
            for down in (True, False)
            for block in wave_blocks(table, shape, down, varied=varied)
        )
        self.assertEqual(len(good), 216 * 130)
        check_waves(good, table)
        for offset in (0, 128, 14 * 130, 108 * 130, -1):
            bad = good.copy()
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "CW ramp"):
                check_waves(bad, table)
        for bad in (good[:-1], good + b"\x00"):
            with self.assertRaisesRegex(ValueError, "CW ramp"):
                check_waves(bad, table)
        with self.assertRaisesRegex(ValueError, "shape=2"):
            check_waves(good, (0.0, 0.0) + table[2:])
