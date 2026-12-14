"""Synthetic footprints and negative controls for the DSP 02-05 boot AF reports."""

import json
import struct
import unittest
from collections import Counter
from pathlib import Path

from tools.dsp_af_cut_init_model import af_cut_init_trials, check_af_cut_init

# Independent window lengths, including both cut blocks and the unused stack slot.
AF = (
    (0x1182A898, 2064),
    (0x11831018, 1520),
    (0x11832220, 24),
    (0x11835E90, 48),
    (0x11835CD8, 80),
)
CUT = ((0x118330A0, 208), (0x11835D14, 20))
AF_IMAGE = -sum(size for _, size in AF)
CUT_IMAGE = -sum(size for _, size in CUT)
SP = 0x11835D20


def store(address, size=8, value=0):
    return struct.pack("<IB", address | 0x80000000, size) + value.to_bytes(
        size, "little"
    )


class AfCutInitTests(unittest.TestCase):
    def test_all_writes_and_repeated_bytes_match_the_mapped_spans(self):
        path = Path(__file__).parent / "dsp/af-cut-init.json"
        spans = json.loads(path.read_text(encoding="utf-8"))
        records = list(af_cut_init_trials())
        self.assertEqual(len(records), 12)
        self.assertEqual(records[::2], records[1::2])
        for i, record in enumerate(records[::2]):
            name = ("chain", "high", "low")[i % 3]
            windows = AF if name == "chain" else CUT
            seed = 0 if i < 3 else 0x5A
            ram = {
                a: 128 + ((a % 128) ^ seed)
                for start, length in windows
                for a in range(start, start + length)
            }
            written = Counter()
            pos = 0
            while pos < len(record) - len(ram):
                tag, width = struct.unpack_from("<IB", record, pos)
                pos += 5
                if not width:  # Call and continuation register words.
                    pos += 20 if tag == 0x11816780 else 8
                    continue
                address = tag & 0x7FFFFFFF
                for a in range(address, address + width):
                    self.assertIn(a, ram)
                    if tag >> 31:
                        ram[a] = record[pos]
                        if not SP - 64 <= a < SP + 4:
                            written[a] += 1
                    else:
                        self.assertTrue(SP - 64 <= a < SP + 4)
                        self.assertEqual(record[pos], ram[a])
                    pos += 1
            self.assertEqual(record[pos:], bytes(ram.values()))
            expected = Counter()
            for start, length, count in spans[name]:
                expected.update({int(start, 16) + j: count for j in range(length)})
            self.assertEqual(written, expected)

    def test_chain_repeats_prefix_before_delay_and_preserves_poison(self):
        record = next(af_cut_init_trials())
        first = store(0x11831020) + store(0x11831068)
        call = struct.pack("<IBII", 0x1181180C, 0, 0x11811A28, SP - 16)
        resume = struct.pack("<IBII", 0x11811A28, 0, 0x11811A28, SP - 16)
        self.assertEqual(record.count(first), 2)
        self.assertLess(record.index(store(0x118310F0)), record.index(first))
        self.assertLess(record.index(first), record.index(call))
        self.assertLess(record.index(call), record.rindex(first))
        self.assertLess(record.rindex(first), record.index(resume))
        self.assertIn(resume + store(0x1182A8A0), record)
        controls = b"".join(store(0x11835E98 + offset, 2) for offset in (0, 4, 6, 2))
        self.assertIn(store(0x1182B098) + controls, record)
        image = record[AF_IMAGE + AF[0][1] :]
        self.assertEqual(
            struct.unpack_from("<8I", image, 0x141C - 0x1018),
            (0x118311E0, 0x11831150, 71, 0, 0x11831300, 0x11831150, 71, 0),
        )
        for address, length in ((0x1150, 144), (0x12FC, 4), (0x143C, 4), (0x1560, 32)):
            pos = address - 0x1018
            self.assertTrue(all(image[pos : pos + length]))

    def test_cut_halfword_order_not_just_final_contents(self):
        records = list(af_cut_init_trials())
        for i, base, offsets in ((2, 0x11833108, (8, 0)), (4, 0x118330A8, (0, 8))):
            record = records[i]
            sentinels = [store(base + n, 2, 999) for n in offsets]
            self.assertIn(b"".join(sentinels), record)
            start = len(record) + CUT_IMAGE + base - CUT[0][0]
            self.assertEqual(
                struct.unpack_from("<48H", record, start),
                (999, 0, 0, 0, 999) + (0,) * 43,
            )
            bad = records.copy()
            bad[i] = record.replace(b"".join(sentinels), b"".join(reversed(sentinels)))
            with self.assertRaisesRegex(ValueError, f"AF/cut init record {i}$"):
                check_af_cut_init(b"".join(bad))

    def test_reject_changed_access_link_argument_padding_guard_or_length(self):
        records = list(af_cut_init_trials())
        good = b"".join(records)
        check_af_cut_init(good)
        for i, at in (
            (0, records[0].index(store(0x118310B0)) + 4),  # width
            (1, records[1].rindex(store(0x11831020)) + 3),  # second prefix clear
            (1, records[1].index(struct.pack("<I", 0x1181180C)) + 5),  # link
            (2, 18 + 13),
            (4, 18 + 21),  # memset destination and length
            (6, AF_IMAGE + 7),  # delay guard
            (6, AF_IMAGE + AF[0][1] + 0x12FC - 0x1018),  # FIR gap
            (7, -20),  # untouched stack word at SP - 12
            (7, -1),  # stack guard
            (8, CUT_IMAGE + 8),
            (10, CUT_IMAGE + 104),  # unselected cut block
            (9, CUT_IMAGE + 199),
            (11, CUT_IMAGE + 8),  # final byte and sentinel
        ):
            with self.subTest(record=i, offset=at):
                bad = bytearray(records[i])
                bad[at] ^= 0x80
                with self.assertRaisesRegex(ValueError, f"AF/cut init record {i}$"):
                    check_af_cut_init(b"".join([*records[:i], bad, *records[i + 1 :]]))
        records[2], records[4] = records[4], records[2]
        for bad in (
            b"".join(records),
            good[: -len(records[-1])],
            good[:-1],
            good + b"x",
        ):
            with self.assertRaises(ValueError):
                check_af_cut_init(bad)
