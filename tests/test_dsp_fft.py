"""Offline controls for the DSP 02-05 FFT access and binary32 oracle."""

import json
import math
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STACK, STORE, f32
from tools.dsp_fft_model import (
    BUFFER,
    TABLES,
    TEST_DATA,
    TEST_ROOTS,
    bitrev,
    check_fft,
    fft_trials,
    radix2,
    stock_roots,
    transform,
)

VECTOR = json.loads(
    (Path(__file__).parent / "dsp/fft.json").read_text(encoding="utf-8")
)
R = f32(math.sqrt(0.5))
ROOTS = [(1, 0), (0, 1), (R, R), (-R, R)]


def synthetic_tables():
    image = bytearray(0x20000)
    for n, table in TABLES.items():
        # An even/odd subdivision of the semicircle, not index bit strings.
        angles = [0]
        step = math.pi
        while len(angles) < n // 2:
            step /= 2
            angles += [x + step for x in angles]
        for i, x in enumerate(angles):
            struct.pack_into(
                "<2f", image, table - 0x11800000 + 8 * i, math.cos(x), math.sin(x)
            )
    return image


def byte_accesses(address, *values):
    return b"".join(
        struct.pack("<IBB", address + i, 1, b)
        for i, b in enumerate(struct.pack("<2f", *values))
    )


class FftTests(unittest.TestCase):
    def test_radix2_then_bitrev_matches_direct_dft_vector(self):
        natural = [struct.pack("<2f", *z) for z in VECTOR["bins"]]
        raw = radix2(bytearray(), TEST_DATA, VECTOR["samples"], TEST_ROOTS, ROOTS)
        self.assertEqual(raw, b"".join(natural[i] for i in VECTOR["rawOrder"]))
        self.assertEqual(bitrev(bytearray(), TEST_DATA, raw), b"".join(natural))
        self.assertEqual(transform(0, 8, ROOTS)[-72:-8], b"".join(natural))

    def test_the_upper_pair_is_weighted_before_both_stores(self):
        events = bytearray()
        raw = radix2(events, TEST_DATA, [(3, -7), (4, 6)], TEST_ROOTS, [(0.5, -1)])
        # (4 + 6i) * (0.5 + i) = -4 + 7i. Neither input nor difference is reweighted.
        self.assertEqual(raw, struct.pack("<4f", -1, 0, 7, -14))
        lo, hi = TEST_DATA, TEST_DATA + 8
        self.assertEqual(
            events,
            byte_accesses(TEST_ROOTS, 0.5, -1)
            + byte_accesses(hi, 4, 6)
            + byte_accesses(lo, 3, -7)
            + byte_accesses(STORE | hi, 7, -14)
            + byte_accesses(lo, 3, -7)
            + byte_accesses(STORE | lo, -1, 0),
        )
        no_swaps = bytearray()
        self.assertEqual(bitrev(no_swaps, TEST_DATA, raw), raw)
        self.assertFalse(no_swaps)

    def test_changing_only_twiddle_one_spares_dc_and_nyquist(self):
        changed = [ROOTS[0], (0, -0.5), *ROOTS[2:]]
        bins = list(struct.iter_unpack("<2f", transform(0, 8, changed)[-72:-8]))
        same = [i for i, pair in enumerate(bins) if list(pair) == VECTOR["bins"][i]]
        self.assertEqual(same, [0, 4])
        impulse = transform(0, 8, ROOTS, impulse=True)
        spectrum = list(struct.iter_unpack("<2f", impulse[-72:-8]))
        self.assertEqual(spectrum[::2], [(1, 0), (0, -1), (-1, 0), (0, 1)])

    def test_permutation_preserves_raw_words_and_skips_fixed_points(self):
        pairs = [struct.pack("<2I", 0x7FC00000 + i, 0x80000000 + i) for i in range(16)]
        events = bytearray()
        ordered = bitrev(events, BUFFER, b"".join(pairs))
        indices = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15]
        self.assertEqual(ordered, b"".join(pairs[i] for i in indices))
        addresses = [
            a for a, size, _ in struct.iter_unpack("<IBI", events) if size == 4
        ]
        self.assertEqual(len(addresses), 6 * 8)
        self.assertEqual(
            addresses[:8],
            [BUFFER + offset for offset in (12, 8, 64, 68)]
            + [STORE | (BUFFER + offset) for offset in (68, 64, 8, 12)],
        )
        touched = {((a & ~STORE) - BUFFER) // 8 for a in addresses}
        self.assertEqual(touched, set(range(16)) - {0, 6, 9, 15})

    def test_table_order_sign_extent_and_sample_count(self):
        image = synthetic_tables()
        for n, table in TABLES.items():
            self.assertEqual(len(stock_roots(image, n)), n // 2)
            start = table - 0x11800000
            with self.assertRaisesRegex(ValueError, "incomplete"):
                stock_roots(image[: start + 4 * n - 1], n)
            for bad in ((0, -1), (R, R), (math.nan, 1)):
                wrong = image.copy()
                struct.pack_into("<2f", wrong, start + 8, *bad)
                with self.assertRaisesRegex(ValueError, "twiddle at 1"):
                    stock_roots(wrong, n)
        for n in (0, 1, 6):
            with self.assertRaisesRegex(ValueError, "power of two"):
                radix2(bytearray(), BUFFER, [(0, 1)] * n, TEST_ROOTS, ROOTS[: n // 2])
            with self.assertRaisesRegex(ValueError, "power of two"):
                bitrev(bytearray(), BUFFER, bytes(8 * n))

    def test_rejects_changed_access_guard_or_length_even_if_final_bins_match(self):
        image = synthetic_tables()
        blocks = [block for _, block in fft_trials(image)]
        actual = b"".join(blocks)
        check_fft(actual, image)
        clear = blocks[0]
        self.assertEqual(clear[:13], struct.pack("<IBQ", STORE | BUFFER, 8, 0))
        self.assertEqual(clear[-8200:-8], bytes(8192))
        self.assertEqual(blocks[1][:9], struct.pack("<IBI", STORE | STACK, 4, 0))
        for at in (
            4,
            len(clear) - 1,
            len(clear) + 9,
            len(clear) + 9 + 48,
            len(actual) - 1,
        ):
            bad = bytearray(actual)
            bad[at] ^= 1
            with (
                self.subTest(offset=at),
                self.assertRaisesRegex(ValueError, "unexpected FFT"),
            ):
                check_fft(bad, image)
        for bad in (actual[:-1], actual + b"\0"):
            with self.assertRaisesRegex(ValueError, "FFT"):
                check_fft(bad, image)
