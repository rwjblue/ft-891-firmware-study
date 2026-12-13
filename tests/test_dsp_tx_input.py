"""Offline controls for the DSP 02-05 INT5 TX window."""

import struct
import unittest

from tools.dsp_audio_model import LIMIT, MUTE, SCALE, STORE, SYNC, f32
from tools.dsp_dma_model import RX
from tools.dsp_tx_input_model import (
    CURVE,
    FIRST,
    INPUT,
    OUTPUT,
    SECOND,
    bits,
    check_tx_inputs,
    fade_blocks,
    route,
    tx_inputs,
    unpack,
)


def records(data):
    pos = 0
    while pos < len(data):
        tag, width = struct.unpack_from("<IB", data, pos)
        pos += 5
        if width:
            yield tag, int.from_bytes(data[pos : pos + width], "little")
        else:
            yield tag, struct.unpack_from("<4I", data, pos)
        pos += width or 16


def values(block, addr):
    return [v for a, v in records(block) if a == addr]


# Deliberately not the stock curve. Reach unity at index 96.
RAMP = tuple(f32(min(1, i / 96)) for i in range(99))


class TxInputTests(unittest.TestCase):
    def test_pair_reads_and_sample_order(self):
        events = bytearray()
        x = unpack(events, 1)
        accesses = list(records(events))
        self.assertEqual(accesses[0], (STORE | 0x01E26094, 1 << 27))
        self.assertEqual([addr - RX[1] for addr, _ in accesses[1:5]], [12, 4, 28, 20])
        self.assertEqual(
            accesses[15:17],
            [(STORE | INPUT, bits(LIMIT)), (STORE | (INPUT + 4), bits(x[1]))],
        )
        self.assertEqual((len(x), x[-1], x[16]), (32, -LIMIT, f32(124 * SCALE)))

    def test_mute_and_second_slot_hold_are_separate(self):
        blocks = list(tx_inputs(RAMP))
        # RX control never reads the second word. Held TX unpacks it before clearing.
        for bank in (0, 1):
            start = 21 * bank
            live, held, rx = (blocks[start + i] for i in (0, 10, 20))
            self.assertEqual(values(rx, RX[bank] + 4), [])
            for b in (live, held):
                self.assertEqual(
                    values(b, RX[bank]), [] if bank else [-8388608 & 0xFFFFFFFF]
                )
                self.assertEqual(values(b, RX[bank] + 4), [8388607])
            self.assertEqual(values(live, STORE | INPUT), [bits(LIMIT)])
            self.assertEqual(values(held, STORE | INPUT), [bits(LIMIT), 0])
            self.assertEqual(values(held, SYNC + 4), [])
        # On the falling edge the first slot is muted but the fade advances.
        edge = list(fade_blocks(RAMP))[1]
        self.assertEqual(values(edge, STORE | MUTE)[-1], 448)
        self.assertEqual(values(edge, STORE | (SYNC + 8)), [0])
        self.assertEqual(values(edge, STORE | (SYNC + 10)), list(range(1, 33)))

    def test_use_saved_gain_before_loading_next_entry(self):
        blocks = list(fade_blocks(RAMP))
        for start in (0, 6):
            ramp = blocks[start : start + 6]
            self.assertEqual(
                [values(b, STORE | (SYNC + 4)) for b in ramp],
                [
                    [],
                    [bits(RAMP[31])],
                    [bits(RAMP[63])],
                    [bits(RAMP[95])],
                    [bits(1)],
                    [bits(1)],
                ],
            )
            self.assertEqual(values(ramp[1], STORE | (INPUT + 4))[-1], bits(-0.0))
            self.assertEqual(
                values(ramp[4], STORE | INPUT)[-1], bits(f32(LIMIT * RAMP[95]))
            )
            self.assertEqual(values(ramp[4], STORE | (SYNC + 10)), [97])
            self.assertEqual(len(values(ramp[4], STORE | (INPUT + 4))), 1)
            self.assertEqual(values(ramp[5], 0x11835EC4), [])
            self.assertEqual(values(ramp[5], CURVE + 97 * 4), [])

    def test_cw_bypasses_baseband_but_still_dispatches(self):
        for mode in range(10):
            events = bytearray()
            route(events, mode)
            calls = list(records(events))
            self.assertEqual(
                calls[-1], (0x11815B94, (FIRST, SECOND, OUTPUT, 0x118042DA))
            )
            if mode in (2, 3, 7, 8):
                self.assertEqual(len(calls), 34)
                self.assertEqual(calls[1:3], [(STORE | FIRST, 0), (STORE | SECOND, 0)])
            else:
                self.assertEqual(
                    calls[1:-1], [(0x1180B8B0, (INPUT, FIRST, SECOND, 0x118042A6))]
                )

    def test_reject_changed_samples_targets_and_trailing_bytes(self):
        blocks = list(tx_inputs(RAMP))
        self.assertEqual(len(blocks), 54)
        data = bytearray().join(blocks) * 2
        check_tx_inputs(data, RAMP)
        for offset in (0, len(blocks[0]) - 42, len(blocks[0]) - 21, len(data) // 2, -1):
            bad = data.copy()
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "unexpected INT5 TX block"):
                check_tx_inputs(bad, RAMP)
        for bad in (data[:-1], data + b"x"):
            with self.assertRaises(ValueError):
                check_tx_inputs(bad, RAMP)
