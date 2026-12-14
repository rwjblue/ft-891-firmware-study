"""Offline controls for DSP 02-05 tangent, with synthetic tables only."""

import math
import struct
import unittest

from tools.dsp_audio_model import STACK, STORE, f32
from tools.dsp_gain_math_model import value
from tools.dsp_meter_model import bits
from tools.dsp_rts_rounding_model import MODFF, RETURN, TRUNC_LINK, TRUNCF
from tools.dsp_rts_tangent_model import (
    CLAMPED,
    DENOMINATOR,
    DIVF,
    EVEN,
    MAGNITUDES,
    NUMERATOR,
    ODD,
    REDUCED,
    RESUME,
    TABLE,
    TAIL,
    check_rts_tangent,
    rts_tangent,
    tangent_trials,
)
from tools.dsp_rx_demod_model import boundary

# Match the tangent series through degree seven. Use reciprocal estimates at
# interval midpoints rather than the private divider's seed bytes.
COEFFICIENTS = tuple(map(f32, (-2 / 21, 1 / 105, -3 / 7)))
INPUTS = struct.pack("<3f", *COEFFICIENTS) + bytes(
    4096 // (17 + 2 * i) for i in range(8)
)
TABLES = {NUMERATOR: INPUTS[:4], DENOMINATOR: INPUTS[4:12], TABLE: INPUTS[12:]}


def tag(address, width=0):
    return struct.pack("<IB", address, width)


class RtsTangentTests(unittest.TestCase):
    def test_biased_fold_clamp_and_signed_reciprocal(self):
        quarter = f32(math.pi / 4)
        self.assertEqual(len(set(MAGNITUDES)), 40)
        for sign in (1, -1):
            self.assertEqual(rts_tangent(sign * 0.0, COEFFICIENTS).result, 0)
            below = rts_tangent(sign * value(bits(quarter) - 1), COEFFICIENTS)
            self.assertLess(abs(below.turns), 0.5)
            self.assertEqual((below.fold, below.raw), (sign, -sign * quarter))
            self.assertEqual(
                rts_tangent(sign * value(bits(quarter) - 2), COEFFICIENTS).fold, 0
            )
            for k, fold, excess in (
                (35, 18, -4),
                (65, 33, -3),
                (127, 63, 9),
                (233, 116, 2),
            ):
                x = sign * f32(k * math.pi / 4)
                t = rts_tangent(x, COEFFICIENTS)
                self.assertEqual(t.fold, sign * fold)
                self.assertEqual(t.raw, f32(x - sign * fold * math.pi / 2))
                self.assertEqual(t.raw - t.residue, sign * excess * 2**-24)
                self.assertEqual(abs(t.residue), quarter)
                self.assertEqual(t.ratio, bits(value(t.dividend) / value(t.divisor)))
                self.assertEqual(t.result, bits((-1) ** fold * value(t.ratio)))
        for x in (math.inf, -math.inf, math.nan, 2**-149, 0.1, 10.0, 2**24):
            with self.assertRaisesRegex(ValueError, "outside finite"):
                rts_tangent(x, COEFFICIENTS)

    def test_signed_split_and_tail_with_two_restores_still_to_go(self):
        trials = list(tangent_trials(INPUTS))
        self.assertEqual(len(trials), 160)
        indices = set()
        for i, (x, row) in enumerate(trials):
            seed = 0x5A5A5A5A if i >= 80 else 0
            sp = STACK - (256 if seed else 0)
            frame = sp - 48
            word = bits(x)
            self.assertEqual(struct.unpack_from("<I", row, 13)[0], word)
            self.assertIn(boundary(TRUNCF, RESUME, frame, word), row)
            self.assertIn(boundary(MODFF, TRUNC_LINK, frame - 8, word, sp - 52), row)
            self.assertIn(boundary(RESUME, RESUME, frame, bits(math.trunc(x))), row)
            reads = [j for j in range(8) if tag(TABLE + j, 1) in row]
            divisor = struct.unpack_from("<I", row, row.index(tag(DIVF)) + 17)[0]
            self.assertEqual(reads, [(divisor >> 20) & 7] if x else [])
            indices.update(reads)
            result = struct.unpack_from("<I", row, len(row) - 24)[0]
            tail = boundary(TAIL, RETURN, sp - 8, result, seed ^ 1, word)
            tail += tag(sp - 8, 8) + struct.pack("<2I", seed ^ 9, seed ^ 10)
            tail += tag(sp, 4) + struct.pack("<I", seed ^ 2)
            self.assertTrue(
                row[:-20].endswith(tail + boundary(RETURN, RETURN, sp, result))
            )
        self.assertEqual(indices, set(range(8)))
        self.assertEqual(sum(tag(EVEN) in row for _, row in trials), 84)
        self.assertEqual(sum(tag(ODD) in row for _, row in trials), 76)

    def test_reject_bad_tables_including_a_self_consistent_non_tangent(self):
        for address, data in TABLES.items():
            for malformed in (b"", data[:-1], data + b"\0"):
                with self.assertRaisesRegex(ValueError, "malformed"):
                    check_rts_tangent(INPUTS, {**TABLES, address: malformed})
        flat = bytes(12) + INPUTS[12:]
        report = flat + b"".join(row for _, row in tangent_trials(flat))
        with self.assertRaisesRegex(ValueError, "decoded tables"):
            check_rts_tangent(report, TABLES)
        with self.assertRaisesRegex(ValueError, "reference bound"):
            check_rts_tangent(
                report, {**TABLES, NUMERATOR: bytes(4), DENOMINATOR: bytes(8)}
            )

    def test_reject_changed_links_coefficients_division_tail_and_guards(self):
        rows = [row for _, row in tangent_trials(INPUTS)]
        report = bytearray(INPUTS) + b"".join(rows)
        check_rts_tangent(report, TABLES)
        start = report.index(rows[9])  # -1.25, odd fold
        row = rows[9]
        for field, offset in (
            (tag(TRUNCF), 17),
            (tag(MODFF), 5),
            (tag(STORE | (STACK - 52), 4), 5),
            (tag(DENOMINATOR, 8), 4),
            (tag(NUMERATOR, 4), 5),
            (tag(REDUCED), 17),
            (tag(REDUCED), 21),
            (tag(CLAMPED), 17),
            (tag(DIVF), 5),
            (tag(DIVF), 13),
            (tag(DIVF), 17),
            (tag(TABLE + 2, 1), 5),
            (tag(STORE | (STACK - 120), 4), 5),
            (tag(ODD), 13),
            (tag(TAIL), 5),
            (tag(TAIL), 9),
            (tag(TAIL), 16),
            (tag(TAIL), 21),
        ):
            pos = start + row.index(field) + offset
            report[pos] ^= 0x80
            with self.assertRaisesRegex(ValueError, "trial 9 mismatch"):
                check_rts_tangent(report, TABLES)
            report[pos] ^= 0x80
        for pos in (-24, -20, -16, -8):
            report[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "trial 159 mismatch"):
                check_rts_tangent(report, TABLES)
            report[pos] ^= 1
        swapped = INPUTS + rows[1] + rows[0] + b"".join(rows[2:])
        for bad in (swapped, report[:-1], report + b"\0"):
            with self.assertRaisesRegex(ValueError, "RTS tangent"):
                check_rts_tangent(bad, TABLES)
