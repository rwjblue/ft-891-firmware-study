"""Offline controls for the DSP 02-05 TX FM pre-emphasis and CTCSS calls."""

import hashlib
import json
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STORE
from tools.dsp_rx_demod_model import boundary
from tools.dsp_tx_fm_subtone_model import (
    COMMAND,
    HISTORY,
    INNER,
    LOCAL,
    NUM,
    PHASE,
    STATE,
    STEP,
    STEP_LINK,
    TX_FLOATS,
    VALUES,
    check_tx_fm_subtone,
    tx_fm_blocks,
    tx_fm_tables,
)

# Feedback followed by a unit delay. These are not stock coefficients or selectors.
TABLES = {
    NUM: struct.pack("<3f", 0.5, 0.25, -0.125),
    NUM + 16: struct.pack("<2f", -0.5, 0.25),
    NUM + 32: struct.pack("<3f", 0, 1, 0),
    NUM + 48: bytes(8),
}
RAMP = struct.pack("<50f", *(7 * i + 0.125 for i in range(1, 51)))
IMAGE = bytes(0x1E894) + RAMP
PREFIX = b"".join(TABLES.values()) + RAMP


def word(address, bits):
    return struct.pack("<IBI", address, 4, bits)


def half(address, value):
    return struct.pack("<IBH", address, 2, value)


def snapshot(block):
    # Main and copy, oscillator state, two history pairs, with the guards omitted.
    return struct.unpack_from("<8x16s16s24x12s16x16s24x", block, -132)


class TxFmSubtoneTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.blocks = list(tx_fm_blocks(PREFIX))
        cls.report = PREFIX + b"".join(cls.blocks)

    def test_seeded_phase_first_section_two_mixer_stores_and_delayed_output(self):
        rows = json.loads(
            (Path(__file__).parent / "dsp/tx-fm-subtone.json").read_text()
        )
        self.assertEqual(len(rows), 4)
        for trial, address in ((5, TX_FLOATS), (61, TX_FLOATS + 16)):
            block = self.blocks[trial]
            main, copy, _, history = snapshot(block)
            self.assertTrue(
                block.startswith(boundary(0x11812058, 0x1180BA60, 0x11835BA0, address))
            )
            at = block.index(boundary(0x11816014, 0x11812094, LOCAL, address))
            for i, row in enumerate(rows):
                phase, first, total, mixed, output = (int(v, 16) for v in row)
                at = block.index(
                    boundary(0x118148B0, STEP_LINK, INNER, PHASE, 0x3FC90FDB), at
                )
                at = block.index(word(STORE | PHASE, phase), at)
                sample = address + 4 * i
                at = block.index(
                    word(sample, first)
                    + word(STORE | sample, total)
                    + word(STORE | sample, mixed),
                    at,
                )
                self.assertEqual(
                    struct.unpack_from("<I", main if trial == 5 else copy, 4 * i)[0],
                    output,
                )
            self.assertEqual(history[8:12], struct.pack("<I", mixed))
            at = block.index(
                boundary(
                    0x11811AA8,
                    0x118120C0,
                    LOCAL,
                    address,
                    NUM + 32,
                    NUM + 48,
                    HISTORY + 8,
                    address,
                    4,
                ),
                at,
            )
            # The last history word is not committed until the caller resumes.
            block.index(
                struct.pack("<IBI", 0x118120C0, 0, LOCAL)
                + word(STORE | (HISTORY + 12), 0),
                at,
            )
        self.assertEqual(snapshot(self.blocks[5])[0], snapshot(self.blocks[61])[1])
        self.assertNotEqual(snapshot(self.blocks[5])[0], snapshot(self.blocks[61])[0])

    def test_cache_miss_reloads_then_hit_obeys_gate_even_if_selector_disagrees(self):
        for selector in range(1, 51):
            block = self.blocks[selector + 8]
            changed = (
                half(COMMAND, selector)
                + half(STATE + 2, selector - 1)
                + half(COMMAND, selector)
                + half(STORE | (STATE + 2), selector)
            )
            source = struct.pack(
                "<IBf", VALUES + 4 * (selector - 1), 4, 7 * selector + 0.125
            )
            block.index(changed + source + word(STORE | PHASE, 0))
        for index, command, gate in ((5, 3, 1), (59, 3, 0), (60, 0, 1)):
            block = self.blocks[index]
            block.index(
                half(COMMAND, command) + half(STATE + 2, command) + half(STATE, gate)
            )
            self.assertEqual(block.count(half(COMMAND, command)), 1)
            self.assertEqual(block.count(struct.pack("<IB", STEP, 4)), 4 * gate)
        self.assertEqual(snapshot(self.blocks[5])[0], snapshot(self.blocks[60])[0])
        self.assertNotEqual(snapshot(self.blocks[5])[0], snapshot(self.blocks[59])[0])

    def test_silence_carries_phase_after_zero_and_drains_the_second_section(self):
        cold, active, held, disabled, off = map(snapshot, self.blocks[:5])
        self.assertEqual(cold[0], bytes(16))
        self.assertNotEqual(active[0], cold[0])
        self.assertEqual(held[0][:4], active[3][8:12])
        self.assertNotEqual(held[2][4:8], active[2][4:8])
        self.assertEqual(disabled[2], bytes(4) + held[2][4:])
        self.assertEqual(disabled[2], off[2])
        self.assertEqual(disabled[0], held[3][8:12] + bytes(12))
        self.assertNotEqual(disabled[0], off[0])
        self.assertEqual(off[0], bytes(16))

    def test_report_cannot_supply_its_own_tables(self):
        self.assertEqual(tx_fm_tables(IMAGE, TABLES), PREFIX)
        for at, data in TABLES.items():
            with self.assertRaisesRegex(ValueError, "coefficients"):
                check_tx_fm_subtone(self.report, IMAGE, {**TABLES, at: data[:-4]})
        with self.assertRaisesRegex(ValueError, "short TX FM"):
            check_tx_fm_subtone(self.report, IMAGE[:-1], TABLES)
        for offset in (0, 12, 20, 32, 40, 236):
            altered = bytearray(PREFIX)
            altered[offset] ^= 1
            blocks = b"".join(tx_fm_blocks(altered))
            with self.assertRaisesRegex(ValueError, "subtone tables"):
                check_tx_fm_subtone(altered + blocks, IMAGE, TABLES)
            # The last ramp value first participates at selector 50.
            if offset == 236:
                with self.assertRaisesRegex(ValueError, "subtone block 58"):
                    check_tx_fm_subtone(PREFIX + blocks, IMAGE, TABLES)

    def test_reject_changed_commands_stores_guards_order_and_length(self):
        self.assertEqual(len(self.blocks), 62)
        self.assertEqual(
            hashlib.sha256(self.report).hexdigest(),
            "fda5f23662442b47d360ba0471a21302136e00f5d7005f1d9696211522c9eccc",
        )
        check_tx_fm_subtone(self.report, IMAGE, TABLES)
        for offset in (
            len(PREFIX) + 13,
            self.report.index(half(STORE | (STATE + 2), 3)) + 5,
            self.report.index(word(STORE | PHASE, 0)) + 5,
            self.report.index(word(STORE | TX_FLOATS, 0x3E8570A4)) + 5,
            self.report.index(word(STORE | TX_FLOATS, 0x3E703127)) + 5,
            -132,
            -108,
            -82,
            -64,
            -40,
            -1,
        ):
            bad = bytearray(self.report)
            bad[offset] ^= 1
            with (
                self.subTest(offset=offset),
                self.assertRaisesRegex(ValueError, "subtone block"),
            ):
                check_tx_fm_subtone(bad, IMAGE, TABLES)
        swapped = [*self.blocks]
        swapped[1], swapped[2] = swapped[2], swapped[1]
        for bad in (PREFIX + b"".join(swapped), self.report[:-1], self.report + b"\0"):
            with self.assertRaises(ValueError):
                check_tx_fm_subtone(bad, IMAGE, TABLES)
