"""Offline controls for INT5 DMA packing, staging and periodic notifications."""

import unittest

from tools.dsp_audio_model import STORE, SYNC
from tools.dsp_dma_model import TX
from tools.dsp_output_model import (
    BANK,
    INDEX,
    READY,
    RX_BASE,
    TX_BASE,
    check_audio_out,
    first_slot,
    handoff,
    notify,
    outputs,
    second_slot,
)


def records(data):
    pos = 0
    while pos < len(data):
        addr = int.from_bytes(data[pos : pos + 4], "little")
        size = data[pos + 4]
        pos += 5
        yield addr, int.from_bytes(data[pos : pos + size], "little")
        pos += size


class OutputTests(unittest.TestCase):
    def test_gain_and_truncation_on_second_word_only(self):
        events = bytearray()
        second_slot(events, TX[0], [-0.5, 0.5, -1.0, 1.0] * 8, 0.5)
        stores = [
            (addr - STORE - TX[0], word)
            for addr, word in records(events)
            if addr & STORE
        ]
        self.assertEqual(len(stores), 32)
        self.assertEqual(
            stores[:4],
            [
                (12, 2097151),
                (4, (-2097151) & 0xFFFFFFFF),
                (28, 4194303),
                (20, (-4194303) & 0xFFFFFFFF),
            ],
        )
        self.assertEqual(sorted(a for a, _ in stores), list(range(4, 256, 8)))

    def test_scope_gate_and_sign_extension(self):
        for scope in (0, 0x8000):
            for high in (0, 1):
                events = bytearray()
                first_slot(events, TX[1], TX_BASE[0], [-0.5] * 32, scope, high, -2)
                data = list(records(events))
                self.assertEqual((SYNC, high) in data, bool(scope))
                self.assertEqual((0x11835D6C, TX_BASE[0]) in data, not (scope and high))
                value = -512 if scope and high else -4194303
                for i in range(32):
                    self.assertIn((STORE | (TX[1] + 8 * i), value & 0xFFFFFFFF), data)

    def test_handoff_only_every_twelfth_block(self):
        index, bank = 0, 1
        for n in range(24):
            events = bytearray()
            index, bank = handoff(events, index, bank)
            self.assertEqual(index, (n + 1) % 12)
            data = list(records(events))
            if index:
                self.assertEqual(data, [(INDEX, index - 1), (STORE | INDEX, index)])
            else:
                self.assertEqual(bank, n // 12)
                self.assertEqual(data[1], (BANK, 1 - bank))
                self.assertEqual(
                    data[4:6],
                    [
                        (STORE | 0x11835D64, RX_BASE[bank]),
                        (STORE | 0x11835D70, TX_BASE[bank]),
                    ],
                )
                self.assertEqual(data[-1], (STORE | READY, 1))

    def test_threshold_disabled_and_wrapped_counters(self):
        for value, count, expected, publish in (
            (0, 100, 100, False),
            (7, 99, 100, False),
            (7, 100, 0, True),
            (7, 65535, 0, False),
        ):
            events = bytearray()
            self.assertEqual(notify(events, 2, 4, 6, value, count), expected)
            data = list(records(events))
            self.assertEqual((STORE | 6, value) in data, publish)
            if not value:
                self.assertEqual(data, [(2, 0)])

    def test_repeat_and_corrupt_records(self):
        live, dropped = list(outputs(False)), list(outputs(True))
        self.assertEqual(len(live), 108)
        self.assertEqual(
            [i for i, pair in enumerate(zip(live, dropped)) if pair[0] != pair[1]],
            [103, 104, 105],
        )
        self.assertEqual(live[103], live[0])
        self.assertEqual(live[103][24::6], bytes.fromhex("c7 21 c7 42"))
        self.assertEqual([live[i][20] for i in (101, 103, 105)], [0, 24, 0])
        self.assertEqual(dropped[103], bytes(21))
        self.assertEqual(dropped[105], bytes(21))
        data = bytearray().join(live + dropped) * 2
        check_audio_out(data)
        for i in (0, len(live[0]) + 44, sum(map(len, live[:104])) - 3, -1):
            damaged = data.copy()
            damaged[i] ^= 1
            with self.assertRaisesRegex(ValueError, "unexpected INT5 output"):
                check_audio_out(damaged)
        for damaged in (data[:-1], data + b"x"):
            with self.assertRaises(ValueError):
                check_audio_out(damaged)
