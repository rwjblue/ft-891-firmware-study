"""Offline negative controls for isolated DSP mode transitions."""

import itertools
import struct
import unittest

from tools.check_dsp_execution import check_modes


class RxCacheTests(unittest.TestCase):
    def test_only_incoming_width_invalidated(self):
        records = bytearray()
        for cw in (11, 4):
            for _, new in itertools.permutations(range(10), 2):
                widths = [0, 1, cw, 0, 1, 2, 0, cw, 2, 0]
                widths[new] = 999
                records.extend(struct.pack("<12H", new, *widths, cw))
        check_modes(records)
        # The last transition returns from 9 to 8. Corrupt the mode, the
        # incoming slot, an unrelated slot or the preserved command.
        for field in (0, 9, 10, 11):
            with self.subTest(field=field):
                bad = records.copy()
                bad[-24 + field * 2] ^= 1
                with self.assertRaisesRegex(ValueError, "9 -> 8"):
                    check_modes(bad)
        for bad in (records[:-24], records + bytes(24)):
            with self.assertRaisesRegex(ValueError, "incomplete"):
                check_modes(bad)
