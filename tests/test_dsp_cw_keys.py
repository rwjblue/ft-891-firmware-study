"""Offline checks for the isolated CW key-state comparison."""

import struct
import unittest

from tools.check_dsp_execution import check_edges


class DspCwKeyTests(unittest.TestCase):
    def test_each_field_in_each_register_trial_matters(self):
        edge = struct.Struct("<HHfHH")
        cases = [(0, 0, 0.0, 1, 1)] + [(94, n, 1.0, 1, 0) for n in (2, 4, 6)]
        result = b"".join(edge.pack(*case) for case in cases * 2)
        check_edges(result)
        for index in range(len(result)):
            changed = bytearray(result)
            changed[index] ^= 1
            with self.subTest(index=index), self.assertRaises(ValueError):
                check_edges(changed)
        for invalid in (result[:-1], result + b"\0"):
            with self.assertRaises(ValueError):
                check_edges(invalid)
