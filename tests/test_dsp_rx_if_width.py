"""Synthetic RX IF selectors, independent stage expectations and corrupt reports."""

import struct
import unittest
from collections import Counter

from tools.dsp_rx_if_width_model import (
    WidthTrial,
    check_rx_if_width,
    width_tables,
    width_trials,
)

STATE, STAGES = 0x1182DB8C, 0x1182E370
B = (0x1182D6A0, 0x1182D7C8, 0x1182D888, 0x1182D948)
A = (0x1182D708, 0x1182D810, 0x1182D8D0, 0x1182D990)
TABLES = {
    0x1182CFE0: struct.pack("<21f", *range(17107, 17128)),
    0x1182D038: struct.pack("<21f", *range(15211, 15232)),
    0x1182DA08: struct.pack("<4H", 24, 15, 15, 15),
    0x1182DA10: struct.pack("<4I", *B),
    0x1182DA20: struct.pack("<4I", *A),
    0x1182DB68: struct.pack("<3H", 7, 7, 9),
    0x1182DB70: struct.pack("<3I", 41, 42, 43),
    0x1182DB80: struct.pack("<3I", 51, 52, 53),
}
for i, addr in enumerate(B):
    size = 26 if i == 0 else 17
    TABLES[addr] = struct.pack(f"<{size}f", *(i * 100 + j + 2 for j in range(size)))


def store(address, value, size=4):
    return struct.pack("<IB", 0x80000000 | address, size) + value.to_bytes(
        size, "little"
    )


class RxIfWidthTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.image = width_tables(TABLES)
        cls.rows = list(width_trials(TABLES))
        cls.report = b"".join(cls.rows)

    def test_seeded_hits_still_write_the_slot_and_do_not_read_it(self):
        self.assertEqual(len(self.rows), 320)
        self.assertEqual(
            Counter(struct.unpack_from("<I", row, 2)[0] for row in self.rows),
            {0x11832072: 94, 0x11832070: 94, 0x1183207C: 56, 0x1183207A: 76},
        )
        for start, sweep, per_seed in (
            (0, 27, 47),
            (94, 27, 47),
            (188, 8, 28),
            (244, 10, 38),
        ):
            for seed in (0, 1):
                for slot in range(10):
                    pos = start + seed * per_seed + sweep + 2 * slot
                    hit, miss = self.rows[pos : pos + 2]
                    self.assertEqual(
                        (hit[:2], miss[:2]),
                        (struct.pack("<H", 1), struct.pack("<H", 999)),
                    )
                    self.assertEqual(hit[2:], miss[2:])
                    address = STATE + 4096 * seed + 2 * (slot + 1)
                    self.assertIn(store(address, 1, 2), hit)
                    self.assertNotIn(struct.pack("<IB", address, 2), hit)

    def test_sideband_center_rounding_offset_and_stopped_call(self):
        for command, center, step, offset, link in (
            (0x32, 17127, 0x3F8F7B9B, 0x1182D218, 0x11802790),
            (0x33, 15231, 0x3F7F32A8, 0x1182D270, 0x11802710),
        ):
            for raw in (20, 21, 256, 0x8000, 0xFFFF):
                trial = WidthTrial(self.image, 0)
                prior = trial.snapshot()
                trial.select(command, 7, raw)
                expected = bytearray(prior)
                struct.pack_into("<H", expected, 4, 7)
                struct.pack_into("<H", expected, 4 + 16, 20)
                struct.pack_into("<fI", expected, 4 + 24, center, step)
                struct.pack_into("<H", expected, 2020 + 392 + (command - 0x30) * 2, raw)
                struct.pack_into("<I", expected, -20, offset)
                struct.pack_into("<HH", expected, -8, 20, 1)
                self.assertEqual(trial.snapshot(), expected)
                boundary = struct.pack("<5I", 0x118024D0, link, 0x11835D20, STATE, 20)
                self.assertTrue(
                    trial.events.endswith(boundary + b"\0\0" + store(0x11835E06, 1, 2))
                )

    def test_fm_metadata_precedes_loader_and_three_history_clears(self):
        base = STATE + 4096
        for raw in (0, 1, 2, 256, 65535):
            trial = WidthTrial(self.image, 0x5A5A5A5A, base)
            before = trial.snapshot()
            trial.select(0x38, 0, raw)
            data = trial.snapshot()
            index = int(raw != 0)
            self.assertEqual(struct.unpack_from("<HH", data, -8), (index, 1))
            for bank in (4 + 0x24, 4 + 0x400):
                self.assertEqual(
                    struct.unpack_from("<H2xI4xI", data, bank),
                    (7, 41 + index, 51 + index),
                )
                self.assertEqual(
                    data[bank + 8 : bank + 12], before[bank + 8 : bank + 12]
                )
            link = struct.pack(
                "<6I", 0x11802320, 0x1180281A, 0x11835D20, base, base + 1024, 0x1182DB70
            )
            self.assertIn(
                store(base + 1036, 51 + index) + link + store(base + 628, 0, 1),
                trial.events,
            )
            for start in (4 + 0x274, 4 + 0x650, 2024 + 4):
                self.assertEqual(data[start : start + 384], bytes(384))
                self.assertNotEqual(data[start - 1], 0)
                self.assertNotEqual(data[start + 384], 0)
            self.assertTrue(trial.events.endswith(b"\0\0" + store(base + 1020, 0)))

    def test_independent_am_pointer_hits_skip_only_the_matching_expansion(self):
        for width, count in ((0, 24), (2, 15)):
            for mask in range(4):
                trial = WidthTrial(self.image, 0)
                before = trial.snapshot()
                trial.select(0x37, 5, width, matches=mask)
                data = trial.snapshot()
                for bit, bank in ((1, 40), (2, 1028)):
                    self.assertEqual(
                        struct.unpack_from("<H2x3I", data, bank),
                        (count, B[width], B[width], A[width]),
                    )
                    start = bank + 16
                    end = start + 12 * count
                    expected = TABLES[B[width]][:12] + b"".join(
                        struct.pack("<3f", 1, width * 100 + j + 4, 1)
                        for j in range(1, count)
                    )
                    self.assertEqual(
                        data[start:end], before[start:end] if mask & bit else expected
                    )
                    self.assertEqual(data[end : end + 4], before[end : end + 4])
                self.assertIn(store(STAGES, 0, 8), trial.events)
                self.assertNotIn(struct.pack("<I", 0x11802320), trial.events)

    def test_reject_bad_tables(self):
        for address in TABLES:
            with self.assertRaisesRegex(ValueError, "malformed"):
                width_tables({**TABLES, address: TABLES[address][:-1]})
        for address in (0x1182DA08, 0x1182DA10, 0x1182DB68):
            with self.assertRaisesRegex(ValueError, "bank layout"):
                width_tables({**TABLES, address: bytes(len(TABLES[address]))})

    def test_corrupt_commands_slots_arguments_expansions_guards_and_extent(self):
        check_rx_if_width(self.report, TABLES)
        rows = self.rows
        for case, marker in (
            (0, struct.pack("<I", 0x11832072)),
            (27, store(STATE + 2, 1, 2)),
            (94, struct.pack("<I", 0x11802790)),
            (188, struct.pack("<I", 0x1182DB70)),
            (244, store(STATE + 52, 0x40000000)),
        ):
            bad = rows[case].copy()
            bad[bad.rindex(marker)] ^= 1
            with self.assertRaisesRegex(ValueError, f"width trial {case}"):
                check_rx_if_width(
                    b"".join(rows[:case] + [bad] + rows[case + 1 :]), TABLES
                )
        for bad in (
            rows[1] + rows[0] + self.report[len(rows[0]) + len(rows[1]) :],
            self.report[:-1] + bytes([self.report[-1] ^ 1]),
            self.report[:-1],
            self.report + b"\0",
        ):
            with self.assertRaisesRegex(ValueError, "RX IF width"):
                check_rx_if_width(bad, TABLES)
