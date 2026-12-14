"""Offline controls for the DSP 02-05 FM AF and CTCSS tap windows."""

import json
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STORE
from tools.dsp_cascade_model import biquad
from tools.dsp_rx_fm_af_model import (
    AF_SP,
    CACHE,
    CASES,
    COPY,
    CURSOR,
    DETECT,
    GATE,
    PHASE,
    RING,
    SHARED,
    TAP_SP,
    TONE,
    WORK,
    cascade,
    check_rx_fm_af,
    collect,
    fm_af_window,
)
from tools.dsp_rx_ssb_model import section as ssb_section

VECTORS = json.loads(
    (Path(__file__).parent / "dsp/fm-af.json").read_text(encoding="utf-8")
)


def tables():
    # Synthetic tap gain -1; common AF gain 3/2. No stock coefficients.
    return {
        0x1182E4F0: b"".join(struct.pack("<3f", x, 0, 0) for x in (1, 2, -1, 0.5)),
        0x1182E520: bytes(32),
        0x11832720: struct.pack("<3f", 0.5, 0, 0),
        0x11832730: bytes(8),
        0x11832740: struct.pack("<3f", 3, 0, 0),
        0x11832750: bytes(8),
        0x11832760: struct.pack("<3f", 1.25, 0, 0),
        0x11832770: bytes(8),
        SHARED: struct.pack("<9f", *VECTORS["shared"]),
        0x118327A8: struct.pack("<6f", *range(6)),
    }


def word(address, sample):
    return struct.pack("<IBf", address, 4, sample)


def half(address, value):
    return struct.pack("<IBH", address, 2, value)


def section(link, src, bp, ap, history, dst):
    return struct.pack(
        "<IB8I", 0x11811AA8, 0, link, AF_SP, src, bp, ap, history, dst, 48
    )


def snapshot(window):
    return window[-(208 + 80 + 4160 + 8208 + 24) :]


class RxFmAfTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.blocks = [fm_af_window(i, tables()) for i in range(len(CASES))]

    def test_48_sample_contract_does_not_shorten_ssb(self):
        for n in (47, 48, 49):
            values = tuple(range(n))
            if n == 48:
                out, saved = biquad(values, (0, 0, 1), (0, 0), (9, -2))
                self.assertEqual(out, (9, -2, *range(46)))
                self.assertEqual(saved, (46, 47))
            else:
                with self.assertRaises(ValueError):
                    biquad(values, (1, 0, 0), (0, 0), (0, 0))
                with self.assertRaisesRegex(ValueError, "48 FM AF"):
                    cascade(bytearray(), values, [0] * 8, {})
            with self.assertRaisesRegex(ValueError, "384 SSB"):
                ssb_section(
                    bytearray(),
                    0,
                    values,
                    (0, 0),
                    {0x11833268: bytes(48), 0x11833298: bytes(32)},
                )

    def test_tap_sees_original_impulse_before_shared_and_divergent_stages(self):
        off, on = self.blocks[:2]
        for window, route in ((off, "tone0"), (on, "tone3")):
            at = window.index(word(STORE | (RING + 41 * 4), -1))
            # AF reads the original impulse, not the filtered tap or its decimation.
            at = window.index(word(WORK, 1), at)
            at = window.index(word(STORE | (AF_SP + 8), 0.5), at)
            at = window.index(word(STORE | (AF_SP + 200), 1.5), at)
            self.assertLess(at, window.rindex(struct.pack("<IB", TONE, 2)))
            self.assertEqual(
                snapshot(window)[8:20], struct.pack("<3f", *VECTORS[route])
            )
        # Off still refreshes the cache and disables the gate, even from 50.
        self.assertIn(
            half(CACHE, 50) + half(STORE | CACHE, 50) + half(STORE | GATE, 0), off
        )
        self.assertIn(half(STORE | CACHE, 2) + half(STORE | GATE, 1), on)

    def test_aliases_distinct_histories_and_late_second_store(self):
        off, on = self.blocks[:2]
        low, high = AF_SP + 8, AF_SP + 200
        first = section(0x118105C4, high, 0x11832760, 0x11832770, 0x118326A0, low)
        last = section(0x11810650, low, 0x11832760, 0x11832770, 0x118326A8, WORK)
        self.assertLess(off.index(first), off.index(last))
        at = 0
        for link, src, b, a, hp, dst in (
            (0x11810610, high, 0, 0, 0x118326B8, low),
            (0x11810630, low, 12, 8, 0x118326C0, high),
            (0x11810650, high, 24, 16, 0x118326C8, WORK),
        ):
            at = on.index(section(link, src, SHARED + b, SHARED + a, hp, dst), at)
            resume = struct.pack("<IBI", link, 0, AF_SP)
            at = on.index(resume + struct.pack("<IB", STORE | (hp + 4), 4), at)
        changed = tables()
        changed[0x118327A8] = bytes(24)
        self.assertEqual(fm_af_window(1, changed), on)
        changed[SHARED] = bytes(36)
        self.assertNotEqual(snapshot(fm_af_window(1, changed)), snapshot(on))
        for addr in tables():
            with self.assertRaisesRegex(ValueError, "FM AF coefficients"):
                fm_af_window(1, {**tables(), addr: tables()[addr][:-1]})

    def test_collect_appends_selected_indices_and_stores_phase_without_gate_read(self):
        for phase, end, indices in VECTORS["decimation"]:
            count = len(indices)
            ring = [-1] * 1024
            events = bytearray()
            self.assertEqual(
                collect(events, range(48), ring, phase, 1013, 1),
                (end, 1013 + count, False),
            )
            self.assertEqual(ring[1013 : 1013 + count], indices)
            self.assertEqual(ring[1023], -1)
            self.assertTrue(events.endswith(half(STORE | PHASE, end)))
            self.assertNotIn(half(GATE, 1), events)

    def test_wrapping_before_the_last_sample_rotates_copy_then_checks_gate(self):
        ring = [i + 100 for i in range(1024)]
        events = bytearray()
        self.assertEqual(collect(events, range(48), ring, 0, 1015, 1), (3, 1, True))
        self.assertEqual(ring[-1], 40)
        self.assertEqual(ring[0], 45)
        self.assertIn(
            half(STORE | CURSOR, 1)
            + word(STORE | RING, 45)
            + half(STORE | PHASE, 3)
            + word(RING + 4, 101)
            + word(RING + 8, 102)
            + struct.pack("<IBfI", STORE | COPY, 8, 101, 0),
            events,
        )
        self.assertTrue(
            events.endswith(
                struct.pack("<IBfI", STORE | (COPY + 8184), 8, 45, 0)
                + half(GATE, 1)
                + struct.pack(
                    "<IB3If4I",
                    DETECT,
                    0,
                    0x11810194,
                    TAP_SP,
                    COPY + 8192,
                    45,
                    0,
                    RING,
                    CURSOR,
                    0,
                )
            )
        )

    def test_cache_hit_preserves_gate_not_mode_or_slot_dependent(self):
        off, bypass, stop, mode5, slot, short, miss = self.blocks[2:9]
        self.assertEqual(bypass, mode5)
        self.assertEqual(bypass, slot)
        self.assertIn(half(GATE, 0), off)
        self.assertIn(half(GATE, 0), bypass)
        self.assertNotIn(half(STORE | GATE, 1), stop)
        self.assertIn(half(STORE | GATE, 1), miss)
        self.assertNotIn(half(GATE, 1), short)
        # Only the supplied gate differs in the tap state, ring, copy and guards.
        self.assertEqual(snapshot(bypass)[288:328], snapshot(stop)[288:328])
        self.assertEqual(snapshot(bypass)[328:330], b"\x00\x00")
        self.assertEqual(snapshot(stop)[328:330], b"\x01\x00")
        self.assertEqual(snapshot(bypass)[330:], snapshot(stop)[330:])
        self.assertNotEqual(snapshot(bypass)[:208], snapshot(stop)[:208])
        initial = tuple((-1) ** i * (i + 1) / 2048 for i in range(8, 24))
        for window, unchanged in (
            (off, range(8, 16)),
            (bypass, range(4, 10)),
            (stop, range(16)),
        ):
            state = struct.unpack_from("<16f", snapshot(window), 216)
            self.assertEqual(
                [i for i in range(16) if state[i] == initial[i]], list(unchanged)
            )
        data = b"".join(self.blocks)
        self.assertEqual(data.count(struct.pack("<IB", 0x11811AA8, 0)), 87)
        self.assertEqual(data.count(struct.pack("<IB", DETECT, 0)), 2)
        for i, window in enumerate(self.blocks):
            at = len(window) - len(snapshot(window))
            if i in (4, 8):
                self.assertEqual(
                    window[at - 37 : at - 32], struct.pack("<IB", DETECT, 0)
                )
            else:
                self.assertEqual(
                    window[at - 57 : at - 52], struct.pack("<IB", 0x11800000, 0)
                )

    def test_rejects_changed_order_pointers_samples_history_copy_handoff_or_guards(
        self,
    ):
        data = bytearray().join(self.blocks)
        check_rx_fm_af(data, tables())
        marker = data.index(
            section(0x11810610, AF_SP + 200, SHARED, SHARED, 0x118326B8, AF_SP + 8)
        )
        detect = data.index(struct.pack("<IB", DETECT, 0))
        for offset in (
            marker + 5,
            marker + 21,
            marker + 25,
            marker + 33,
            data.index(word(STORE | WORK, VECTORS["tone0"][0])) + 5,
            data.index(struct.pack("<IB", STORE | 0x118326CC, 4)) + 5,
            data.index(struct.pack("<IB", STORE | COPY, 8)) + 12,
            detect + 13,
            detect + 17,
            detect + 29,
            -1,
            -25,
        ):
            data[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "FM AF block"):
                check_rx_fm_af(data, tables())
            data[offset] ^= 1
        a, b = half(CURSOR, 41), half(PHASE, 0)
        for invalid in (data.replace(a + b, b + a, 1), data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_rx_fm_af(invalid, tables())
