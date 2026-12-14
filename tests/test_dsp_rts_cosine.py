"""DSP 02-05 cosine report checks with a synthetic odd polynomial."""

import math
import struct
import unittest
from collections import Counter

from tools.dsp_audio_model import STACK, STORE
from tools.dsp_meter_model import bits
from tools.dsp_rts_cosine_model import (
    REDUCED,
    RESUME,
    TABLE,
    check_rts_cosine,
    cosine_trials,
    rts_cosine,
)
from tools.dsp_rts_rounding_model import MODFF, TRUNC_LINK, TRUNCF
from tools.dsp_rx_demod_model import boundary

# Degree-11 Taylor correction reduced modulo (z - 1)^2 (z - 2)^2, z = r².
D = math.factorial(11)
TABLE_BYTES = struct.pack(
    "<4f", 1 / 362880 - 6 / D, -1 / 5040 + 13 / D, 1 / 120 - 12 / D, -1 / 6 + 4 / D
)
TABLES = {TABLE: TABLE_BYTES}


def access(address, word):
    return struct.pack("<IBI", address, 4, word)


class RtsCosineTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.trials = list(cosine_trials(TABLE_BYTES))
        cls.data = TABLE_BYTES + b"".join(record for _, record in cls.trials)

    def test_sign_pairs_and_helper_counts_on_both_stacks(self):
        check_rts_cosine(self.data, TABLES)
        self.assertEqual(len(self.trials), 128)
        self.assertEqual(
            Counter(len(row) for _, row in self.trials), {284: 4, 379: 40, 499: 84}
        )
        for i, (angle, record) in enumerate(self.trials):
            self.assertEqual(
                struct.unpack_from("<I", record, 9)[0], STACK - (256 if i >= 64 else 0)
            )
            self.assertEqual(record[13:17], struct.pack("<f", angle))
            # Only the sign of the original argument differs in each pair.
            partner = self.trials[i ^ 1][1]
            self.assertEqual(record[17:], partner[17:])
            self.assertEqual(record[16] ^ partner[16], 0x80)
        for x in (math.inf, -math.inf, math.nan, 0.1, 2**-149, 8192.0):
            with self.assertRaisesRegex(ValueError, "finite RTS cosine"):
                rts_cosine(x, struct.unpack("<4f", TABLE_BYTES))

    def test_negative_input_splits_the_magnitude_and_resumes_with_the_whole_part(self):
        angle, record = self.trials[19]
        self.assertEqual(angle, -5.5)
        sp, slot = STACK - 64, STACK - 68
        at = record.index(boundary(TRUNCF, RESUME, sp, bits(5.5)))
        self.assertEqual(struct.unpack_from("<I", record, at + 21)[0], 2)
        self.assertIn(
            access(STORE | sp, RESUME)
            + boundary(MODFF, TRUNC_LINK, sp - 8, bits(5.5), slot, slot)
            + access(STORE | slot, bits(5))
            + boundary(TRUNC_LINK, TRUNC_LINK, sp - 8, bits(0.5))
            + access(slot, bits(5))
            + access(sp, RESUME)
            + boundary(RESUME, RESUME, sp, bits(5))
            + boundary(REDUCED, RESUME, sp),
            record[at:],
        )

    def test_rejects_substituted_coefficients_even_with_consistent_accesses(self):
        for tables in ({}, {TABLE: TABLE_BYTES[:-1]}, {TABLE: bytes(16)}):
            with self.assertRaisesRegex(ValueError, "coefficients"):
                check_rts_cosine(self.data, tables)
        # A linear return with a matching zero table still isn't cosine.
        linear = bytes(16) + b"".join(row for _, row in cosine_trials(bytes(16)))
        with self.assertRaisesRegex(ValueError, "reference bound"):
            check_rts_cosine(linear, {TABLE: bytes(16)})
        with self.assertRaisesRegex(ValueError, "malformed"):
            check_rts_cosine(b"", {})

    def test_rejects_wrong_links_folds_access_order_return_guards_and_lengths(self):
        data = bytearray(self.data)
        call = data.index(boundary(TRUNCF, RESUME, STACK - 64, bits(5.5)))
        slot = STACK - 68
        write = data.index(access(STORE | slot, bits(5)), call)
        read = data.index(access(slot, bits(5)), write)
        reduction = data.index(boundary(REDUCED, RESUME, STACK - 64), read)
        for pos in (
            call + 5,
            call + 9,
            call + 13,
            call + 17,
            call + 21,
            write - 8,
            write + 5,
            read + 5,
            reduction + 21,
            reduction + 25,
            reduction + 34,
            -96,
            -92,
            -16,
            -8,
        ):
            data[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "RTS cosine trial"):
                check_rts_cosine(data, TABLES)
            data[pos] ^= 1
        swapped = data.copy()
        swapped[write : write + 9], swapped[read : read + 9] = (
            data[read : read + 9],
            data[write : write + 9],
        )
        for bad in (swapped, data[:write] + data[write + 9 :], data[:-1], data + b"\0"):
            with self.assertRaisesRegex(ValueError, "RTS cosine"):
                check_rts_cosine(bad, TABLES)
