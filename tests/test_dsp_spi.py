"""Offline controls for the optional stock SPI1 / INT7 probe."""

import struct
import unittest

from tools.dsp_spi_model import STATE, check_spi, spi_trial


def unpack(data):
    end = 1 + data[0]
    return data[1:end], STATE.unpack_from(data, end), data[end + STATE.size :]


class SpiTests(unittest.TestCase):
    def test_setup_and_vector_gating(self):
        steps = list(spi_trial(0))
        self.assertEqual(len(steps), 295)
        events, state, poll = unpack(steps[0])
        self.assertEqual(state[:7], (0xABCDEF, 14, 0, 0, 0x3344, 0, 0))
        self.assertEqual(state[7:], tuple(range(100, 116)))
        self.assertEqual(poll[-9::6], bytes([0xFF, 0x34]))
        self.assertLess(
            events.index(struct.pack("<II", 0x81F0E00C, 0x100)),
            events.index(struct.pack("<II", 0x81F0E008, 0x100)),
        )
        for v, row in enumerate(steps[1:257]):
            events, after, poll = unpack(row)
            accepted = v in (0x24, 0x25)
            self.assertEqual(len(events), 54 if accepted else 24)
            self.assertEqual(after[0], 0x1000 + v if accepted else v >> 1)
            self.assertEqual(after[1:], state[1:])
            self.assertFalse(poll)
        self.assertEqual(unpack(steps[257])[1][0], 0x8012)

    def test_average_and_ready_are_not_the_same_as_phase(self):
        steps = list(spi_trial(0x5A5A5A5A))
        self.assertEqual(unpack(steps[273])[1][1:7], (14, 1, 10000, 0x3344, 0, 0))
        events, on, poll = unpack(steps[274])
        self.assertIn(struct.pack("<II", 0x81E26090, 1 << 25), events)
        self.assertEqual(on[1:7], (15, 3, 0, 0x3344, 2157.75, 1))
        self.assertEqual(on[5], sum(on[7:]) / 16)
        self.assertEqual(poll[-9::6], bytes([0x9A, 0xAB]))
        events, off, poll = unpack(steps[291])
        self.assertIn(struct.pack("<II", 0x81E26094, 1 << 25), events)
        self.assertEqual(off[1:7], (0, 1, 0, 0x3344, 4433.75, 1))
        self.assertNotEqual(off[5], sum(off[7:]) / 16)
        self.assertEqual(poll[-9::6], bytes([0x9A, 0xAB]))
        _, scope, poll = unpack(steps[293])
        self.assertEqual(scope[0], 0x89ABCDEF)
        self.assertEqual(scope[1:6], unpack(steps[292])[1][1:6])
        self.assertEqual(scope[6], 0)
        self.assertEqual(poll[-9::6], bytes([0xFF, 0xAB]))
        self.assertEqual(unpack(steps[294])[1][8], 0x20000492)

    def test_seeded_boundaries_match_continuous_stream(self):
        short = list(spi_trial(0))
        full = list(spi_trial(0, full=True))
        self.assertEqual(len(full), 20263)
        self.assertEqual(full[:258], short[:258])
        self.assertEqual(full[257 + 10000 : 257 + 10002], short[273:275])
        self.assertEqual(full[257 + 20001 :], short[290:])

    def test_reject_bad_traffic_ring_mean_flags_and_meter(self):
        records = list(spi_trial(0)) + list(spi_trial(0x5A5A5A5A))
        good = bytearray().join(records)
        check_spi(good)
        for step, pos in (
            (0, 5),  # PSC setup
            (37, 34),  # SPIBUF read
            (258, -8),  # Newly filled ring slot 14
            (274, 64),  # Phase change
            (274, 90),  # Ring read
            (290, -70),  # Float mean
            (291, -9),  # Reply after averaging stops
            (293, -107),  # Sample readiness
            (589, -3),  # Nonzero seed, last reply
        ):
            with self.subTest(step=step, pos=pos):
                bad = good.copy()
                bad[sum(map(len, records[:step])) + pos % len(records[step])] ^= 1
                with self.assertRaisesRegex(ValueError, "INT7"):
                    check_spi(bad)
        for bad in (good[:-1], good + b"\x00"):
            with self.assertRaisesRegex(ValueError, "INT7"):
                check_spi(bad)
