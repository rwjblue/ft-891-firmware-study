"""Cross-check EDMA setup and reject damaged DSP INT5 prefix records."""

import struct
import unittest

from tools.dsp_dma_model import check_dma, dma_trial


def events(record):
    return list(struct.iter_unpack("<II", record[1:]))


class DmaTests(unittest.TestCase):
    def test_setup_and_slots(self):
        setup, first, *rest = dma_trial(0)
        log = list(struct.iter_unpack("<II", setup))
        self.assertEqual(len(log), 72)
        self.assertEqual(log[1], (0x81C00348, 1))
        self.assertEqual(log[37], (0x81C00348, 3))
        self.assertEqual(log[47], (0x81C04020, 1 << 12))
        copies = log[12:36] + log[48:]
        for i, slot in enumerate((0, 40, 41, 1, 42, 43)):
            words = copies[i * 8 : i * 8 + 8]
            self.assertEqual(
                [a for a, _ in words],
                [0x81C04000 + 32 * slot + j for j in range(0, 32, 4)],
            )
            opt, src, size, dst, stride, link, _, frames = [v for _, v in words]
            self.assertEqual(size & 65535, 4)
            self.assertEqual((size >> 16) * frames, 64)
            self.assertEqual(link, [40, 41, 40, 42, 43, 42][i] * 32)
            self.assertEqual(opt >> 20, int(slot in (40, 41)))
            self.assertEqual(opt >> 12 & 63, 0)
            if i < 3:
                self.assertEqual((src, stride), (0x01D02000, 4 << 16))
                self.assertEqual(dst, 0x118262A0 if slot == 41 else 0x118260A0)
            else:
                self.assertEqual((dst, stride), (0x01D02000, 4))
                self.assertEqual(src, 0x11825DA0 if slot == 43 else 0x11825CA0)
        self.assertEqual(events(first)[5], (0x91835D54, 0x11825DA0))
        self.assertEqual(events(first)[-1], (0x91835D58, 0x118262A0))
        self.assertEqual(len(rest), 362)

    def test_gate_pointer_boundaries_and_heartbeat(self):
        for seed in (0, 0xA5A5A5A5):
            records = list(dma_trial(seed))[2:]
            for rec in records[:2]:
                self.assertEqual([a for a, _ in events(rec)], [0x81E26018, 0x01C02268])
            for i, rec in enumerate(records[2:]):
                log = events(rec)
                self.assertEqual(log[2], (0x81C02270, 1))
                self.assertEqual(
                    log[5][1], 0x11825DA0 if i // 30 % 6 < 3 else 0x11825CA0
                )
                self.assertEqual(
                    log[-1][1], 0x118262A0 if i // 5 % 6 < 3 else 0x118260A0
                )
                if i % 5 in (2, 3):
                    self.assertEqual(
                        log[7:10],
                        [
                            (0x91835E58, seed ^ 4),
                            (0x91835D7C, 0),
                            (0x81E26094 if seed else 0x81E26090, 1 << 26),
                        ],
                    )
                else:
                    self.assertEqual(log[7], (0x91835D7C, {0: 1, 1: 100, 4: 0}[i % 5]))
                    self.assertEqual(len(log), 10)

    def test_reject_bad_setup_pointers_timing_and_length(self):
        records = list(dma_trial(0)) + list(dma_trial(0xA5A5A5A5))
        good = bytearray().join(records)
        check_dma(good)
        for index, pos in (
            (0, 5),
            (0, 25 * 8 + 4),
            (0, 69 * 8 + 4),
            (1, 45),
            (3, 9),
            (6, 77),
            (727, -1),
        ):
            bad = good.copy()
            bad[sum(map(len, records[:index])) + pos % len(records[index])] ^= 1
            with self.assertRaisesRegex(ValueError, "EDMA"):
                check_dma(bad)
        for bad in (
            good[:-1],
            good + b"\0",
            records[1] + records[0] + b"".join(records[2:]),
        ):
            with self.assertRaisesRegex(ValueError, "EDMA"):
                check_dma(bad)
