"""Synthetic controls for DSP 02-05 CW, RTTY and DATA RX IF selection."""

import struct
import unittest

from tools.dsp_rx_if_cw_data_model import (
    CwDataTrial,
    check_rx_if_cw_data,
    cw_data_image,
    cw_data_trials,
)

STATE = 0x1182DB8C


def floats(start, count):
    return struct.pack(f"<{count}f", *range(start, start + count))


TABLES = {
    0x1182D140: floats(100, 17),
    0x1182D188: floats(400, 17),
    0x1182D1D0: floats(200, 17),
    0x1182D2C8: floats(10, 21),
    0x1182D320: floats(500, 26),
    0x1182D4E0: floats(600, 26),
    0x1182D448: floats(700, 14),
    0x1182D608: floats(800, 14),
}


class RxIfCwDataTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.image = cw_data_image(TABLES)
        cls.rows = list(cw_data_trials(TABLES))
        cls.report = b"".join(cls.rows)

    def test_slot_read_and_write_are_separate(self):
        for mode, other, command in (
            (2, 7, 0x11832074),
            (3, 8, 0x11832076),
            (4, 9, 0x11832078),
        ):
            for active, slot in ((mode, other), (other, mode)):
                trial = CwDataTrial(self.image, 0)
                trial.select(active, slot, 17, 16, -7)
                self.assertEqual(
                    trial.events.count(struct.pack("<IBH", command, 2, 17)), 2
                )
                self.assertIn(
                    struct.pack("<IBH", STATE + 2 + 2 * slot, 2, 16), trial.events
                )
                self.assertIn(
                    struct.pack("<IBH", 0x9182DB8E + 2 * active, 2, 16), trial.events
                )
                self.assertNotIn(
                    struct.pack("<IBH", 0x9182DB8E + 2 * slot, 2, 16), trial.events
                )
                self.assertEqual(struct.unpack_from("<f", trial.snapshot(), 28), (116,))

    def test_high_byte_only_miss_passes_raw_word_before_limiting(self):
        for mode in (2, 3, 4, 7, 8, 9):
            trial = CwDataTrial(self.image, 0)
            trial.select(mode, mode, 256, 0, 0)
            self.assertIn(
                struct.pack("<IB4I", 0x118028A0, 0, 0x118038D4, 0x11835D20, STATE, 256),
                trial.events,
            )
            after = trial.snapshot()
            self.assertEqual(struct.unpack_from("<H", after, 6 + 2 * mode), (16,))
            self.assertEqual(after[-8:-4], struct.pack("<HH", 16, 1))

    def test_hits_and_bypass_do_not_rebuild_for_a_shift_change(self):
        for mode in (2, 3, 4, 7, 8, 9):
            for gate, cached in ((1, 999), (0, 10)):
                trial = CwDataTrial(self.image, 0)
                before = trial.snapshot()
                trial.select(mode, mode, 10, cached, 12, gate=gate)
                self.assertEqual(trial.snapshot()[28:2416], before[28:2416])
                self.assertEqual(trial.snapshot()[-28:], before[-28:])
                self.assertEqual(len(trial.events), 17 + (0 if gate else 14))

    def test_prototype_boundary_and_independent_previous_pointers(self):
        for width, count, b, a in (
            (9, 24, (0x1182D320, 0x1182D4E0), (0x1182D388, 0x1182D548)),
            (10, 12, (0x1182D448, 0x1182D608), (0x1182D480, 0x1182D640)),
        ):
            for mask in range(4):
                trial = CwDataTrial(self.image, 0x5A5A5A5A)
                before = trial.snapshot()
                trial.select(7, 7, width, 999, -7, mask=mask)
                after = trial.snapshot()
                for bank, start in enumerate((40, 1028)):
                    self.assertEqual(
                        struct.unpack_from("<H2xIII", after, start),
                        (count, b[bank], b[bank], a[bank]),
                    )
                    at = start + 16
                    expanded = bytearray(before[at : at + 292])
                    if not mask & (1 << bank):
                        data = TABLES[b[bank]]
                        expanded[:12] = data[:12]
                        for i in range(1, count):
                            middle = struct.unpack_from("<f", data, 8 + 4 * i)[0]
                            struct.pack_into("<3f", expanded, 12 * i, 1, middle, 1)
                    self.assertEqual(after[at : at + 292], expanded)
                for start in (632, 1620, 2028):
                    self.assertEqual(after[start : start + 384], bytes(384))
                    self.assertEqual(
                        after[start - 4 : start], before[start - 4 : start]
                    )
                for offset in (36, 1024, 2016):
                    self.assertEqual(after[offset : offset + 4], bytes(4))
                self.assertEqual(after[-8:-4], struct.pack("<HH", width, 1))
                self.assertEqual(after[-4:], before[-4:])

    def test_distinct_rows_and_signed_shift_change_only_the_last_step(self):
        for shift, last_step in (
            (-32768, 0xC1AB8063),
            (-7, 0x3B8E1572),
            (1, 0x3C1CD40C),
            (32767, 0x41ABA392),
        ):
            trial = CwDataTrial(self.image, 0)
            trial.select(7, 7, 9, 999, shift, mask=3)
            after = trial.snapshot()
            self.assertEqual(struct.unpack_from("<fI", after, 28), (200.5, 0x3C570092))
            self.assertEqual(
                struct.unpack_from("<fI", after, 1016), (800.75, 0x3D56AAC9)
            )
            # The two references stay put. Only the step uses 105.25 + 31 + 10 × shift.
            self.assertEqual(
                struct.unpack_from("<ffI", after, 2004), (105.25, 105.25, last_step)
            )
            self.assertEqual(
                struct.unpack_from("<IIh2xf", after, len(after) - 24),
                (0x1182D1D0, 0x1182D2C8, shift, shift * 10),
            )

    def test_missing_or_malformed_tables(self):
        for address, data in TABLES.items():
            for bad in (None, data[:-1], data + b"x"):
                tables = TABLES.copy()
                if bad is None:
                    del tables[address]
                else:
                    tables[address] = bad
                with self.assertRaisesRegex(ValueError, "RX IF CW"):
                    cw_data_image(tables)

    def test_complete_report_only(self):
        self.assertEqual(len(self.rows), 364)
        builder = struct.pack("<IBII", 0x118028A0, 0, 0x118038D4, 0x11835D20)
        stop = struct.pack("<IBIII", 0x118032D8, 0, 0x118039D8, 0x11835D20, 0x11830000)
        self.assertEqual(self.report.count(builder), 304)
        self.assertEqual(self.report.count(stop), 364)
        # Bypass goes straight to the sample boundary. A width hit reads
        # two halfwords (seven bytes per access) before that same stop.
        self.assertEqual(sum(row.startswith(stop) for row in self.rows), 12)
        self.assertEqual(sum(row.startswith(stop, 14) for row in self.rows), 48)
        check_rx_if_cw_data(self.report, TABLES)
        first, second = self.rows[:2]
        for pos in (
            0,
            8,
            first.index(builder) + 5,
            first.index(stop),
            len(first) - 28,
            len(first) - 1,
            len(self.report) - 1,
        ):
            bad = bytearray(self.report)
            bad[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "RX IF CW"):
                check_rx_if_cw_data(bad, TABLES)
        swapped = second + first + self.report[len(first) + len(second) :]
        # Swap the initial CW command and cache loads without changing the image.
        reordered = self.report[7:14] + self.report[:7] + self.report[14:]
        for bad in (reordered, swapped, self.report[:-1], self.report + b"x"):
            with self.assertRaisesRegex(ValueError, "RX IF CW"):
                check_rx_if_cw_data(bad, TABLES)
