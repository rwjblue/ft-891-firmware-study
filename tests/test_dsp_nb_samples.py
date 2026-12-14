"""Synthetic memory and corruption controls for the DSP 02-05 NB runner."""

import hashlib
import json
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STORE
from tools.dsp_nb_samples_model import (
    NbSamples,
    check_nb_samples,
    nb_sample_tables,
    nb_sample_trials,
)

# A unit impulse becomes 1, -1/2, then silence. No feedback or stock payloads.
TABLES = {0x11830F08: struct.pack("<3f", 1, -0.5, 0), 0x11830F18: bytes(8)}
IMAGE = bytearray(0x20000)
for index, factor in ((5, 4), (7, 10**0.3), (10, 1)):
    struct.pack_into("<f", IMAGE, 0x1EAD8 + 4 * index, factor)
struct.pack_into("<3f", IMAGE, 0x1EB28, 1 / 6, 1 / 16, 1 / 48)
struct.pack_into("<3f", IMAGE, 0x1EB38, 1, 1 / 4, 1 / 8)
struct.pack_into("<3H", IMAGE, 0x1EB48, 10, 24, 110)
struct.pack_into("<3H", IMAGE, 0x1EB50, 6, 16, 48)


def half(address, value):
    return struct.pack("<IBH", address, 2, value)


def word(address, value):
    return struct.pack("<IBf", address, 4, value)


def output(record):
    # Guarded block, stack and mode windows at the end of a runner record.
    return struct.unpack_from("<32f", record, -320)


class NbSampleTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.records = list(nb_sample_trials(IMAGE, TABLES))
        cls.prefix = nb_sample_tables(IMAGE, TABLES)
        cls.report = cls.prefix + b"".join(cls.records)

    def test_bypass_preserves_input_and_live_state_even_after_an_impulse(self):
        off, quiet, pulse, tail, disabled, rebuilt = self.records[:6]
        for record in (off, disabled):
            self.assertEqual(output(record), (0,) * 26 + (1,) + (0,) * 5)
            self.assertIn(struct.pack("<IBI", 0x11808308, 0, 0x11808870), record)
            self.assertNotIn(struct.pack("<IB", 0x11811AA8, 0), record)
        section = struct.pack(
            "<IB8I",
            0x11811AA8,
            0,
            0x118088AA,
            0x11835C88,
            0x118264A0,
            0x11830F08,
            0x11830F18,
            0x11830F28,
            0x11835C90,
            32,
        )
        self.assertIn(section, quiet)  # Config 1, without bit 12.
        for record in (quiet, pulse, rebuilt):
            self.assertEqual(output(record), (0,) * 32)
        self.assertEqual(struct.unpack_from("<2f", pulse, -168 + 26 * 4), (1, -0.5))
        self.assertEqual(output(tail), (0,) * 4 + (0.25, -0.125) + (0,) * 26)
        # Exclude the updated config and command slots from this comparison.
        state = -(0xBA0 + 560 + 16 + 36 + 328) + 8
        self.assertEqual(
            tail[state + 2 : state + 2960], disabled[state + 2 : state + 2960]
        )

    def test_reconfigure_clears_biquad_carry_but_not_previous_short_power(self):
        for config, first in ((1, -0.5), (0x1001, 0)):
            trial = NbSamples(0, IMAGE, TABLES)
            pulse = trial.block(1, 0x1005, 0, 31)
            self.assertIn(word(STORE | 0x11830F28, -0.5), pulse)
            quiet = trial.block(config, 5, 0, -1)
            self.assertIn(word(0x11835C90, first), quiet)
            self.assertIn(word(0x11830D3C, 1 / 6) + half(0x11830B70, 0), quiet)
            if config != 1:
                self.assertIn(half(STORE | 0x11830B70, 1), quiet)
                self.assertNotIn(half(STORE | 0x11830B70, 2), quiet)

    def test_delayed_route_mode_and_two_depths_after_reference_rollover(self):
        low, high, replay, am, non_am, deeper, wider, longest = self.records[7:23:2]
        roll = (
            half(0x11830B70, 480)
            + word(0x11830B74, 15)
            + word(STORE | 0x11830B78, 1 / 32)
            + word(STORE | 0x11830B74, 0)
            + half(STORE | 0x11830B70, 0)
        )
        self.assertIn(roll, high)
        self.assertNotIn(half(0x1183206E, 0), low)
        self.assertEqual(output(low)[16:18], (1, -0.5))
        self.assertEqual(output(high)[16:18], (1 / 4, -1 / 8))
        self.assertEqual(output(deeper)[16:18], (1 / 8, -1 / 16))
        self.assertEqual(output(non_am), output(high))
        self.assertIn(half(0x1183206E, 0x105), non_am)
        # Seven adjacent detections cover 12 outputs with the six-sample hold.
        self.assertEqual(high.count(half(0x1183206E, 0)), 12)
        self.assertNotIn(half(0x1183206E, 0), replay)
        self.assertEqual(output(replay), output(am))
        self.assertEqual(output(am)[6:18], tuple(i / 512 for i in range(462, 474)))
        self.assertEqual(output(wider)[30:], (1 / 4, -1 / 8))
        self.assertEqual(output(longest)[:3], (-110 / 128, -1 / 128, -2 / 128))

    def test_replay_wrap_and_outstanding_hold_with_new_mode_on_next_block(self):
        pulse, next_block = self.records[23:25]
        self.assertIn(
            half(STORE | 0x11830B6E, 480)
            + half(0x11830B6E, 480)
            + half(STORE | 0x11830B6E, 0),
            pulse,
        )
        self.assertIn(
            half(0x11830F00, 4) + half(0x118303DC, 1) + half(0x1183206E, 0), next_block
        )
        self.assertEqual(next_block.count(half(0x1183206E, 0)), 4)
        self.assertEqual(output(next_block)[2:4], (1 / 4, -1 / 8))

    def test_first_sample_decisions_match_independent_binary32_controls(self):
        path = Path(__file__).parent / "dsp/nb-samples.json"
        rows = json.loads(path.read_text(encoding="utf-8"))
        for record, row in zip(self.records[26::2], rows, strict=True):
            x, previous, reference, count, accepted, trigger = row
            start = record.index(word(0x11835C90, x))
            end = record.index(struct.pack("<IB", STORE | 0x118264A0, 4), start)
            events = record[start:end]
            self.assertIn(struct.pack("<IBI", 0x11830D3C, 4, int(previous, 16)), events)
            self.assertEqual(half(0x11830B70, count) in events, accepted)
            published = accepted and count == 480
            mean = 0x3D000000 if published else int(reference, 16)
            self.assertIn(struct.pack("<IBI", 0x11830B78, 4, mean), events)
            self.assertEqual(half(STORE | 0x11830F00, 6) in events, trigger)
            self.assertEqual(output(record)[0], -1 / 8 if trigger else -1 / 2)

    def test_private_prefix_and_isolated_update_digests_are_checked_in_order(self):
        self.assertEqual(len(self.prefix), 68)
        self.assertEqual(sum(len(r) == 32 for r in self.records), 15)
        update = NbSamples(0x5A5A5A5A, IMAGE, TABLES).update(0x1001, 0x1005)
        self.assertEqual(len(update), 20731)
        self.assertEqual(self.records[6], hashlib.sha256(update).digest())
        for offset in (0, 12, 20, 32, 44, 56, 67):
            bad = bytearray(self.report)
            bad[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "NB sample tables"):
                check_nb_samples(bad, IMAGE, TABLES)
        for replacement in (b"", self.records[8], hashlib.sha256(update[:-1]).digest()):
            bad = self.prefix + b"".join(
                self.records[:6] + [replacement] + self.records[7:]
            )
            with self.assertRaisesRegex(ValueError, "NB sample record 6$"):
                check_nb_samples(bad, IMAGE, TABLES)

    def test_missing_coefficients_and_corrupt_access_boundary_or_snapshot(self):
        for addr, payload in TABLES.items():
            with self.assertRaisesRegex(ValueError, "NB coefficients"):
                NbSamples(0, IMAGE, {**TABLES, addr: payload[:-1]})
        self.assertEqual(len(self.records), 37)
        data = self.report
        check_nb_samples(data, IMAGE, TABLES)
        pulse = self.records[2]
        resume = struct.pack("<IBI", 0x118088AA, 0, 0x11835C88)
        for offset in (
            pulse.index(resume) + len(resume) + 3,  # Pending history store.
            pulse.index(struct.pack("<IB", 0x11808500, 0)) + 13,  # Source argument.
            pulse.index(word(0x11835C90 + 26 * 4, 1)) + 4,  # Load size.
            -328,
            -320,
            -168,
            -1,  # Block guard, output, stack and mode guard.
        ):
            bad = bytearray(data)
            start = len(self.prefix) + len(self.records[0]) + len(self.records[1])
            bad[start + offset % len(pulse)] ^= 1
            with self.assertRaisesRegex(ValueError, "NB sample record 2$"):
                check_nb_samples(bad, IMAGE, TABLES)
        for bad in (data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_nb_samples(bad, IMAGE, TABLES)
