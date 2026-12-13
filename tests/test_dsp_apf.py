"""Offline checks for DSP 02-05 CW APF reset and control windows."""

import struct
import unittest

from tools.dsp_apf_model import (
    BLOCK,
    COMMAND,
    CONTROL,
    FILTER,
    INIT,
    PROCESS,
    RUN,
    UPDATE,
    Apf,
    apf_trials,
    check_apf,
)
from tools.dsp_audio_model import STACK, STORE


def halfword(address, value):
    return struct.pack("<IBH", address, 2, value)


class DspApfTests(unittest.TestCase):
    def test_reset_repeats_the_clear_but_preserves_unwritten_control_fields(self):
        state = Apf(0)
        before = state.control.copy()
        first = state.window(INIT, 0)
        self.assertEqual(first, state.window(INIT, 0))
        self.assertEqual(state.control[6:112], before[6:112])
        self.assertEqual(state.control[114:], before[114:])
        self.assertEqual(state.control[:6], before[:4] + bytes(2))
        self.assertEqual(state.control[112:114], bytes(2))
        # Independent final image: three descriptors share each long line.
        bank = bytearray(2848)
        for offset, delay, table, taps in (
            (40, 0x1182C514, 0x1182B5A0, 291),
            (56, 0x1182C514, 0x1182BD28, 189),
            (72, 0x1182C514, 0x1182C1B8, 101),
            (1252, 0x1182C9D0, 0x1182B110, 291),
            (1268, 0x1182C9D0, 0x1182BA30, 189),
            (1284, 0x1182C9D0, 0x1182C020, 101),
            (2464, 0x1182CE6C, 0x1182C350, 91),
        ):
            struct.pack_into("<IIII", bank, offset, delay, table, taps, 0)
            self.assertNotIn(struct.pack("<IB", table, 4), state.events)
        guard = b"\x5a" * 4
        self.assertEqual(state.filter, guard + bank + guard)
        self.assertEqual(
            state.events.count(struct.pack("<IBI", STORE | 0x1182C514, 4, 0)), 3
        )
        self.assertIn(halfword(STORE | (FILTER + 2846), 0), state.events)

    def test_cache_miss_and_hit_are_not_the_same_as_enable_and_disable(self):
        state = Apf(0x5A5A5A5A)
        state.window(INIT, 0xFFFF)
        self.assertEqual(state.events.count(halfword(COMMAND, 0xFFFF)), 1)
        self.assertEqual(state.control[4:6], b"\xff\xff")
        state.window(UPDATE, 0xFFF)
        self.assertEqual(struct.unpack_from("<f", state.control, 8)[0], 40950)
        self.assertEqual(state.control[48:112], bytes(64))
        self.assertEqual(state.control[112:116], b"\1\0\0\0")
        enabled = state.control.copy()
        state.window(UPDATE, 0xFFF)
        self.assertEqual(state.events.count(halfword(COMMAND, 0xFFF)), 1)
        self.assertEqual(state.control, enabled)
        for _ in range(2):
            state.window(UPDATE, 0x1000)
            self.assertEqual(state.events.count(halfword(COMMAND, 0x1000)), 2)
            self.assertIn(
                halfword(STORE | CONTROL, 0x1000) + halfword(STORE | CONTROL, 0),
                state.events,
            )
            self.assertEqual(state.control[4:6], bytes(2))
            self.assertEqual(state.control[6:], enabled[6:])
        state.window(PROCESS, 0)
        self.assertNotIn(halfword(CONTROL + 108, 1), state.events)

    def test_process_gate_and_separate_runner_cache(self):
        state = Apf(0)
        state.window(INIT, 0)
        section = struct.pack("<II", 0x11806744, BLOCK)
        state.window(PROCESS, 1, gate=0)
        self.assertNotIn(section, state.events)
        state.window(PROCESS, 1, gate=2)
        self.assertIn(section, state.events)
        state.window(RUN, 1)
        self.assertNotIn(section, state.events)
        self.assertIn(halfword(FILTER, 0), state.events)
        state.window(RUN, 2)
        self.assertIn(section, state.events)
        self.assertNotIn(halfword(FILTER, 0), state.events)
        self.assertTrue(state.events.endswith(struct.pack("<II", STACK - 56 - 248, 48)))
        before = state.filter.copy()
        state.window(RUN, 0x2FFF)
        self.assertIn(halfword(STORE | (FILTER + 2846), 2), state.events)
        self.assertTrue(
            state.events.endswith(struct.pack("<Iff", 0x11806A08, -37950, 12000))
        )
        self.assertEqual(state.filter, before)  # no carry from a stop inside the caller

    def test_rejects_wrong_access_order_call_inputs_results_guards_and_length(self):
        records = list(apf_trials())
        self.assertEqual(len(records), 64)
        data = b"".join(records)
        check_apf(data)
        self.assertEqual(data.count(struct.pack("<I", 0x118061E2)), 10)
        self.assertEqual(data.count(struct.pack("<I", 0x11806744)), 10)
        self.assertEqual(data.count(struct.pack("<I", 0x11806A08)), 8)
        div = data.index(struct.pack("<I", 0x11805D30))
        fir = data.index(struct.pack("<I", 0x11806202))
        gate = data.index(halfword(STORE | (CONTROL + 108), 0))
        for i in (
            gate,
            gate + 4,
            gate + 5,
            fir,
            fir + 8,
            fir + 12,
            fir + 16,
            div,
            div + 4,
            div + 8,
            div + 12,
            -2976,
            -2856,
            -1,
        ):
            bad = bytearray(data)
            bad[i] ^= 1
            with self.assertRaisesRegex(ValueError, "APF record"):
                check_apf(bad)
        reordered = bytearray(data)
        reordered[gate : gate + 14] = data[gate + 7 : gate + 14] + data[gate : gate + 7]
        for bad in (reordered, data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_apf(bad)
