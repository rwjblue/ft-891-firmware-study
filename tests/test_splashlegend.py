"""Synthetic controls: plausible pixels alone do not validate this source link."""

import unittest
from dataclasses import replace

from ft891study import splashlegend as legend
from ft891study.splashsim import Event


class LegendTests(unittest.TestCase):
    def test_message_cases_reach_every_length_nibble_and_hold_branch(self):
        rows = list(legend.cases())
        self.assertTrue(all(len(name) == 10 for name, *_ in rows))
        self.assertEqual({len(n.rstrip(b" \0")) for n, *_ in rows}, set(range(11)))
        for digits in (
            [a for _, a, _, _ in rows],
            [v >> 4 for _, _, v, _ in rows],
            [v & 15 for _, _, v, _ in rows],
        ):
            self.assertEqual(set(digits), set(range(16)))
        self.assertEqual(
            {(m & 128, m & 15) for _, _, _, m in rows},
            {(h, n) for h in (0, 128) for n in range(16)},
        )
        self.assertEqual(rows[-3][1:], rows[-2][1:])
        self.assertEqual(rows[-2][0], rows[-1][0])

    def test_equal_pixels_cannot_hide_a_different_context_or_write(self):
        frame = bytes(960)
        e = Event(2, (0,) * 8, 128, 255, (0x91, 0x69), frame)
        seq = [e, replace(e, kind=3), replace(e, kind=5)]
        ram = [bytes(legend.RAM_SIZE)] * 3
        legend.verify_message(seq, ram, seq, ram, frame, frame, 0)
        for altered, memory, reason in (
            ([*seq[:2], replace(seq[2], ccr=129)], ram, "differs"),
            (seq, [*ram[:2], ram[-1][:-1] + b"x"], "differs"),
        ):
            with self.assertRaisesRegex(ValueError, reason):
                legend.verify_message(seq, ram, altered, memory, frame, frame, 0)
        with self.assertRaisesRegex(ValueError, "countdown"):
            legend.verify_message(seq, ram, seq, ram, frame, frame, 128)
        with self.assertRaisesRegex(ValueError, "truncated"):
            legend.verify_message(seq, [b""] * 3, seq, [b""] * 3, frame, frame, 0)
