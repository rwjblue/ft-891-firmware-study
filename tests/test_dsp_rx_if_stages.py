"""Synthetic controls for the DSP 02-05 RX IF stage loader and SSB builder."""

import struct
import unittest

from tools.dsp_rx_if_stages_model import (
    StageTrial,
    check_rx_if_stages,
    stage_image,
    stage_trials,
)

STATE, STORE = 0x1182DB8C, 1 << 31


def floats(first, count):
    return struct.pack(f"<{count}f", *range(first, first + count))


TABLES = {
    0x1182D090: floats(100, 21),
    0x1182D0E8: floats(200, 21),
    0x1182D218: floats(-30, 21),
    0x1182D270: floats(40, 21),
    0x1182D448: floats(300, 14),
    0x1182D608: floats(400, 14),
    0x1182DA30: floats(500, 9),
    0x1182DA90: floats(600, 9),
}


class RxIfStageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.image = stage_image(TABLES)
        cls.rows = list(stage_trials(TABLES))
        cls.report = b"".join(cls.rows)

    def test_direct_loader_misses_are_independent_even_at_one_section(self):
        for layout, counts in enumerate(((7, 7), (7, 7), (1, 12), (12, 1))):
            for mask in range(4):
                trial = StageTrial(self.image, 0)
                before = trial.snapshot()
                after = trial.direct(layout, mask)[-len(before) :]
                for bank, count in enumerate(counts):
                    start = 4 + (36, 1024)[bank]
                    source = (
                        (0x1182DA30, 0x1182DA90)[layout]
                        if layout < 2
                        else (0x1182D448, 0x1182D608)[bank]
                    )
                    self.assertEqual(
                        after[start + 8 : start + 12], struct.pack("<I", source)
                    )
                    at = start + 16
                    expected = bytearray(before[at : at + 148])
                    if not mask & (1 << bank):
                        data = TABLES[source]
                        expected[:12] = data[:12]
                        for i in range(1, count):
                            middle = struct.unpack_from("<f", data, 8 + i * 4)[0]
                            struct.pack_into("<3f", expected, 12 * i, 1, middle, 1)
                    self.assertEqual(after[at : at + 148], expected)
                self.assertEqual(after[2024:], before[2024:])

    def test_two_direct_hits_only_read_four_pointers_in_order(self):
        trial = StageTrial(self.image, 0)
        row = trial.direct(0, 3)
        reads = [
            struct.pack("<IBI", STATE + i, 4, 0x1182DA30) for i in (44, 40, 1032, 1028)
        ]
        self.assertEqual(row[25 : -len(trial.snapshot())], b"".join(reads) + b"\0\0")
        # Preserve all values and the final image, but swap the two first-bank reads.
        bad = self.report.replace(reads[0] + reads[1], reads[1] + reads[0], 1)
        with self.assertRaisesRegex(ValueError, "RX IF stage trial"):
            check_rx_if_stages(bad, TABLES)

    def test_argument_and_cache_diverge_signed_shift_and_swapped_offset_pointer(self):
        trial = StageTrial(self.image, 0x5A5A5A5A)
        before = trial.snapshot()
        row = trial.build(0, 3, 19, 1, -7, 1)
        after = row[-len(before) :]
        self.assertEqual(
            after[:36], struct.pack("<4sHH", before[:4], 0, 19) + before[8:36]
        )
        for bank, numerator, denominator in (
            (36, 0x1182D448, 0x1182D480),
            (1024, 0x1182D608, 0x1182D640),
        ):
            self.assertEqual(
                struct.unpack_from("<H2xIII", after, 4 + bank),
                (12, numerator, numerator, denominator),
            )
        self.assertEqual(after[56:200], before[56:200])
        self.assertEqual(after[1044:1056], TABLES[0x1182D608][:12])
        self.assertEqual(struct.unpack_from("<3f", after, 1176), (1, 413, 1))
        self.assertEqual(struct.unpack_from("<f", after, 1016), (103,))
        self.assertEqual(struct.unpack_from("<2f", after, 2004), (219, 219))
        self.assertEqual(struct.unpack_from("<I", after, 1020), (0x3BDCE669,))
        self.assertEqual(struct.unpack_from("<I", after, 2012), (0x3C2B92A7,))
        # Reference 219 - offset (-11) + ten times -7 = 160.
        link = struct.pack(
            "<IBIIIfI",
            0x11802320,
            0,
            0x11802620,
            0x11835D20,
            STATE + 4096,
            160,
            0x1183208E,
        )
        self.assertIn(link, trial.events)
        wrong_link = self.report.replace(link, link[:5] + bytes(4) + link[9:], 1)
        with self.assertRaisesRegex(ValueError, "RX IF stage trial"):
            check_rx_if_stages(wrong_link, TABLES)
        self.assertEqual(
            struct.unpack_from("<IIh2xf", after, len(after) - 24),
            (0x1182D0E8, 0x1182D218, -7, -70),
        )
        self.assertEqual(after[-8:], before[-8:])
        for start in (4 + 628, 4 + 1616, 2024 + 4):
            self.assertEqual(after[start : start + 384], bytes(384))
            self.assertEqual(after[start - 4 : start], before[start - 4 : start])
        self.assertTrue(
            trial.events.endswith(
                b"\0\0" + struct.pack("<IBI", STORE | (STATE + 4096 + 1020), 4, 0)
            )
        )

    def test_missing_and_malformed_tables(self):
        for addr in TABLES:
            for data in (None, TABLES[addr][:-1], TABLES[addr] + b"x"):
                tables = TABLES.copy()
                if data is None:
                    del tables[addr]
                else:
                    tables[addr] = data
                with self.assertRaisesRegex(ValueError, "RX IF stage table"):
                    stage_image(tables)

    def test_only_complete_ordered_records_match(self):
        self.assertEqual(len(self.rows), 148)
        check_rx_if_stages(self.report, TABLES)
        size = len(StageTrial(self.image, 0).snapshot())
        store = struct.pack("<IBf", STORE | (STATE + 52), 4, 500)
        for pos in (
            0,
            self.rows[0].index(store) + 4,
            self.rows[0].index(store) + 5,
            len(self.rows[0]) - size,
            len(self.report) - 1,
        ):
            bad = bytearray(self.report)
            bad[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "RX IF stage trial"):
                check_rx_if_stages(bad, TABLES)
        swapped = self.rows[1] + self.rows[0] + b"".join(self.rows[2:])
        for bad in (swapped, self.report[:-1], self.report + b"x"):
            with self.assertRaisesRegex(ValueError, "RX IF stage"):
                check_rx_if_stages(bad, TABLES)
