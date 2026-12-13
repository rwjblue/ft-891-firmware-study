import struct
import unittest

from tools.dsp_audio_model import STORE
from tools.dsp_notch_model import (
    AF,
    DNF,
    IF,
    INDEX,
    check_notches,
    notch_trials,
    reset,
    update,
)


def events(record):
    pos = 0
    while pos < len(record):
        address, width = struct.unpack_from("<IB", record, pos)
        pos += 5
        yield address, width, int.from_bytes(record[pos : pos + width], "little")
        pos += width


class NotchTests(unittest.TestCase):
    def test_auto_notch_is_not_just_a_clear(self):
        record = reset(0, DNF)
        image = record[-0x1C78 - 28 :]
        guard = b"\xa5" * 4
        self.assertEqual(image[:4], guard)
        self.assertEqual(
            image[4:-24], bytes(0x1C30) + struct.pack("<f", 1.0) + bytes(68)
        )
        self.assertEqual(image[-24:], guard * 2 + bytes(8) + guard * 2)
        writes = list(events(record[: -len(image)]))
        self.assertIn((STORE | (DNF + 0xE14), 4, 0), writes)
        self.assertIn((STORE | (DNF + 0x1C30), 4, 0x3F800000), writes)
        self.assertIn((STORE | (DNF + 0x1C70), 8, 0), writes)

    def test_manual_bank_width_and_sentinels(self):
        af = reset(0, AF)
        bank = struct.pack("<H", 999) + bytes(114)
        self.assertEqual(af[-256:-24], bank * 2)
        for record in (af, reset(0, IF, notch=0)):
            self.assertEqual(
                record[-16:], bytes(2) + b"\xa5" * 2 + bytes(8) + b"\xa5" * 4
            )

    def test_if_reset_with_update_returning_immediately(self):
        for word, links in (
            (0, []),
            (0x8000, []),
            (2, [0x1180B762]),
            (0x7FFF, [0x1180B762]),
            (0x8001, [0x1180B762, 0x1180B808]),
            (0xFFFF, [0x1180B762, 0x1180B808]),
        ):
            record = reset(0, IF, 9, word, -17)
            trace = list(events(record[:-492]))
            self.assertEqual([a for a, n, _ in trace if not n], links)
            expected = struct.pack("<hH4xH", -17, word, 9) if links else bytes(10)
            self.assertEqual(record[-488:-24], expected + bytes(454))
            if not links:
                self.assertEqual(trace.count((STORE | (IF + 2), 2, 0)), 2)

    def test_update_selects_opposite_bank_and_limits_only_the_register(self):
        for bank in (0, 1):
            for mode in range(10):
                record = update(bank, mode, 0x1141, -17)
                dest = IF + 232 * (1 - bank)
                trace = list(events(record[:-16]))
                self.assertIn((STORE | INDEX, 2, 1 - bank), trace)
                self.assertIn((STORE | (dest + 4), 4, 0x4548A000), trace)  # 3210
                self.assertIn((STORE | (dest + 32), 2, 1), trace)
                signed = -3200.0 if mode in (0, 3, 4, 7) else 3200.0
                self.assertEqual(
                    struct.unpack("<fffI", record[-16:]), (signed, -170.0, 1.0, dest)
                )

    def test_update_q_read_and_negative_zero(self):
        record = update(0, 0, 0, 23)
        self.assertIn((INDEX + 16, 4, 0x40000000), events(record[:-16]))
        self.assertEqual(record[-16:-4], struct.pack("<Iff", 0x80000000, 230.0, 2.0))
        self.assertNotIn(
            (INDEX + 16, 4, 0x40000000), events(update(0, 0, 0x1000, 23)[:-16])
        )

    def test_boundaries(self):
        rows = list(notch_trials())
        self.assertEqual(len(rows), 1320)
        self.assertEqual(rows[0], rows[1])
        data = b"".join(rows)
        check_notches(data)
        for pos in (0, len(rows[0]), -12):
            bad = bytearray(data)
            bad[pos] ^= 1
            with self.assertRaisesRegex(ValueError, "unexpected notch"):
                check_notches(bad)
        with self.assertRaisesRegex(ValueError, "unexpected notch"):
            check_notches(data[:-1])
        with self.assertRaisesRegex(ValueError, "extra notch"):
            check_notches(data + b"!")
