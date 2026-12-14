"""Offline checks of the CTCSS access oracle with synthetic FFT and lookup tables."""

import json
import struct
import unittest
from pathlib import Path

from tests.test_dsp_fft import synthetic_tables
from tools.dsp_audio_model import STACK, STORE
from tools.dsp_ctcss_model import (
    BINS,
    BUFFER,
    CACHE,
    GATE,
    INDEX,
    POWER,
    RING,
    STATUS,
    TAP_HIST,
    check_ctcss,
    ctcss_trials,
    detector,
    tone_bins,
)

SNAPSHOT = 4168 + 72 + 8216


def half(address, value):
    return struct.pack("<IBH", address, 2, value)


def result(block):
    snapshot = block[-SNAPSHOT:]
    index = struct.unpack_from("<H", snapshot, 40)[0]
    status = struct.unpack_from("<H", snapshot, 4168 + 2)[0]
    return index, status


class CtcssTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.image = synthetic_tables()
        # Synthetic consecutive lookups except for the last endpoint.
        struct.pack_into("<50H", cls.image, BINS - 0x11800000, *range(29, 78), 108)
        cls.blocks = dict(ctcss_trials(cls.image))

    def test_reset_preserves_previous_detection_and_defers_cache_and_gate(self):
        block = self.blocks["reset 0x0"]
        addresses = [
            address
            for address, width, value in struct.iter_unpack("<IBQ", block[: 516 * 13])
            if width == 8 and value == 0
        ]
        self.assertEqual(
            addresses,
            [STORE | (RING + 8 * i) for i in range(512)]
            + [STORE | (TAP_HIST + 8 * i) for i in range(4)],
        )
        self.assertIn(
            b"\0" + half(STORE | CACHE, 8) + half(STORE | GATE, 0) + b"\0", block
        )
        state = block[-SNAPSHOT:]
        self.assertEqual(state[8:40], bytes(32))
        self.assertEqual(state[42:50], struct.pack("<4H", 0, 0, 8, 0))
        self.assertTrue(all(state[50:64]))
        self.assertEqual(state[64:4160], bytes(4096))
        self.assertEqual(result(block), (0xE1E0, 0xD3D2))

    def test_linked_fft_and_silence_clear_before_the_buffer(self):
        for label in ("silence", "square wave"):
            block = self.blocks[label]
            first = struct.pack(
                "<IB5I", 0x11816200, 0, 0x1180FCCA, STACK - 16, BUFFER, 0x1181D090, 1024
            )
            second = struct.pack(
                "<IB4I", 0x11816AC0, 0, 0x1180FCD4, STACK - 16, BUFFER, 1024
            )
            self.assertLess(block.index(first), block.index(second))
            self.assertLess(block.index(second), block.index(half(BINS, 29)))
        silent = self.blocks["silence"]
        self.assertEqual(result(silent), (50, 0))
        self.assertTrue(all(silent[-8216:-8208]))
        self.assertEqual(silent[-8208:-8], bytes(8200))
        self.assertIn(
            b"".join(
                struct.pack("<IBI", STORE | address, 4, 0)
                for address in (BUFFER - 8, POWER, BUFFER - 4)
            ),
            silent,
        )
        wave = self.blocks["square wave"]
        self.assertTrue(all(wave[-8216:-8200]))
        self.assertEqual(result(wave), (3, 1))

    def test_power_words_and_status_paths_match_shared_vectors(self):
        path = Path(__file__).parent / "dsp/ctcss.json"
        for label, candidate, other, peak, rival, accepted in json.loads(
            path.read_text(encoding="utf-8")
        ):
            with self.subTest(label=label):
                block = self.blocks[label]
                center = 108 if "floor" in label else 32
                competitor = 119 if label in ("tone four", "ratio below") else 2
                for k, pair in ((center, candidate), (competitor, other)):
                    self.assertIn(struct.pack("<IBff", BUFFER + 8 * k, 8, *pair), block)
                self.assertEqual(
                    struct.unpack_from("<II", block, len(block) - SNAPSHOT + 52),
                    (int(peak, 16), int(rival, 16)),
                )
                index = 49 if label == "at floor" else 3
                self.assertEqual(result(block), (index, 1) if accepted else (50, 0))
                if not accepted:
                    self.assertIn(
                        half(STORE | INDEX, 50) + half(STORE | STATUS, 0), block
                    )
        self.assertEqual(result(self.blocks["tie"]), (0, 1))

    def test_only_a_matching_cache_and_nonzero_gate_set_status_after_clear(self):
        base = self.blocks["tone four"]
        self.assertEqual(self.blocks["tone zero"][:-SNAPSHOT], base[:-SNAPSHOT])
        self.assertIn(
            half(STORE | INDEX, 3)
            + half(CACHE, 3)
            + half(GATE, 1)
            + half(STORE | STATUS, 0)
            + half(STORE | STATUS, 1),
            base,
        )
        self.assertEqual(result(self.blocks["cache mismatch"]), (3, 0))
        self.assertEqual(result(self.blocks["gate clear"]), (3, 0))
        self.assertEqual(result(self.blocks["gate high byte"]), (3, 1))
        # Larger pairs just outside the scan survive; both winning neighbors are gone.
        fft = base[-8200:-8]
        self.assertEqual(struct.unpack_from("<ff", fft, 8), (9, 0))
        self.assertEqual(struct.unpack_from("<ff", fft, 120 * 8), (0, 9))
        self.assertEqual(fft[31 * 8 : 34 * 8], bytes(24))

    def test_table_position_not_bin_number_controls_the_cache_match(self):
        spectrum = bytearray(8192)
        struct.pack_into("<ff", spectrum, 8 * 32, 1, -2)
        moved = self.image.copy()
        # Drop bin 30 and add bin 78: bin 32 moves from position 3 to 2.
        struct.pack_into("<48H", moved, BINS - 0x11800000 + 2, *range(31, 79))
        for image, expected in ((self.image, (3, 1)), (moved, (2, 0))):
            trial = detector(bytearray(), 0, tone_bins(image), spectrum, 3, 1, 4)
            self.assertEqual(result(trial), expected)

    def test_table_must_be_complete_increasing_and_bounded(self):
        start = BINS - 0x11800000
        with self.assertRaisesRegex(ValueError, "incomplete"):
            tone_bins(self.image[: start + 99])
        for index, value in ((0, 28), (1, 29), (2, 35), (49, 120)):
            bad = self.image.copy()
            struct.pack_into("<H", bad, start + 2 * index, value)
            with self.assertRaisesRegex(ValueError, "range or order"):
                tone_bins(bad)

    def test_checker_rejects_changed_access_order_guards_and_lengths(self):
        report = b"".join(self.blocks.values())
        check_ctcss(report, self.image)
        first = report.index(half(BINS, 29))
        writes = half(STORE | STATUS, 0) + half(STORE | STATUS, 1)
        for start, width in ((first, 7), (report.index(writes), 7)):
            bad = bytearray(report)
            bad[start : start + 2 * width] = (
                report[start + width : start + 2 * width]
                + report[start : start + width]
            )
            with self.assertRaisesRegex(ValueError, "CTCSS"):
                check_ctcss(bad, self.image)
        bad = bytearray(report)
        bad[len(self.blocks["reset 0x0"]) - 1] ^= 1
        for data in (bad, report[:-1], report + b"\0"):
            with self.assertRaisesRegex(ValueError, "CTCSS"):
                check_ctcss(data, self.image)
