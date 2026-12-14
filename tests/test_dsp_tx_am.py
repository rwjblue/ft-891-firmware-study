"""Offline routing, continuation and rejection controls for the TX AM probe."""

import json
import struct
import unittest
from pathlib import Path

from tools.dsp_audio_model import STORE
from tools.dsp_rx_demod_model import boundary
from tools.dsp_tx_am_model import (
    DC,
    DC_LINK,
    DEN,
    FIRST,
    HIGH,
    HISTORY,
    LOCAL,
    LOW,
    NCO_LINK,
    NUM,
    OUTPUT,
    PHASE,
    check_tx_am,
    tx_am_blocks,
)

# Five synthetic unit delays make the mixed signal observable without stock data.
TABLES = {NUM: struct.pack("<3f", 0, 1, 0) * 5, DEN: bytes(40)}
PREFIX = TABLES[NUM] + TABLES[DEN]


def word(address, value):
    return struct.pack("<IBI", address, 4, value)


def snapshot(block):
    # Skip the guarded input and unused middle buffer, then each state guard.
    layout = struct.Struct("<264x128s8x 8x8s8x 4x4s4x 8x40s8x 16x")
    return layout.unpack_from(block, -layout.size)


class TxAmTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.blocks = tuple(tx_am_blocks(TABLES))

    def test_dc_then_updated_phase_then_product_reaches_fifth_section_output(self):
        rows = json.loads((Path(__file__).parent / "dsp/tx-am.json").read_text())
        block = self.blocks[1]
        self.assertTrue(
            block.startswith(
                boundary(0x11814980, 0x11815C60, 0x11835D08, FIRST, OUTPUT)
            )
        )
        at = 0
        for i, row in enumerate(rows):
            phase, dc, mixed = (int(item, 16) for item in row)
            at = block.index(boundary(DC_LINK, DC_LINK, LOCAL, dc), at)
            at = block.index(
                boundary(0x118148B0, NCO_LINK, LOCAL, PHASE, 0x3FC90FDB), at
            )
            at = block.index(word(STORE | PHASE, phase), at)
            at = block.index(word(STORE | (LOW + 4 * i), mixed), at)
        out, _, _, _ = snapshot(block)
        self.assertEqual(out[:20], bytes(20))
        self.assertEqual(
            struct.unpack_from("<8I", out, 20), tuple(int(row[2], 16) for row in rows)
        )
        # Z is an output even though the last section reloads its first two results.
        reload = b"".join(struct.pack("<IBB", OUTPUT + i, 1, 0) for i in range(8))
        stores = word(STORE | OUTPUT, 0) + word(STORE | (OUTPUT + 4), 0)
        self.assertEqual(block.index(reload), block.index(stores) + len(stores))

    def test_five_separate_histories_and_silent_follow_on(self):
        cold, _, seeded, follow = self.blocks
        _, dc, phase, history = snapshot(seeded)
        at = 0
        for i, link in enumerate(
            (0x11814A58, 0x11814A74, 0x11814A94, 0x11814AB8, 0x11814AE0)
        ):
            src, dst = (LOW, HIGH) if i % 2 == 0 else (HIGH, LOW)
            hp = 0x11831068 + 8 * i
            call = boundary(
                0x11811AA8,
                link,
                LOCAL,
                src,
                0x11832AF0 + 12 * i,
                0x11832B30 + 8 * i,
                hp,
                OUTPUT if i == 4 else dst,
                32,
            )
            at = seeded.index(call, at)
            # A zero second state may have either sign; check the actual saved bits.
            at = seeded.index(
                struct.pack("<IBIIB", link, 0, LOCAL, STORE | (hp + 4), 4)
                + history[8 * i + 4 : 8 * i + 8],
                at,
            )
        # On silence the five pending samples emerge in reverse section order.
        pending = struct.unpack("<10I", history)[::2]
        self.assertEqual(len(set(pending)), 5)
        out, _, final_phase, _ = snapshot(follow)
        self.assertEqual(phase, struct.pack("<f", 5 / 8 + 2**-18))
        self.assertEqual(final_phase, struct.pack("<f", 5 / 8 + 2**-17))
        self.assertEqual(struct.unpack_from("<5I", out), pending[::-1])
        self.assertNotEqual(snapshot(cold)[0], out)
        at = follow.index(struct.pack("<IB", PHASE, 4))
        self.assertEqual(follow[at + 5 : at + 9], phase)
        self.assertIn(
            b"".join(struct.pack("<IBB", DC + i, 1, v) for i, v in enumerate(dc)),
            follow,
        )

    def test_report_cannot_supply_its_own_coefficients(self):
        blocks = b"".join(self.blocks)
        other = {**TABLES, DEN: struct.pack("<f", 0.5) + bytes(36)}
        other_prefix = other[NUM] + other[DEN]
        for prefix in (b"", PREFIX[:-1], PREFIX[60:] + PREFIX[:60], other_prefix):
            with self.assertRaisesRegex(ValueError, "TX AM coefficients"):
                check_tx_am(prefix + blocks, TABLES)
        with self.assertRaisesRegex(ValueError, "TX AM block 0"):
            check_tx_am(PREFIX + b"".join(tx_am_blocks(other)), TABLES)
        with self.assertRaisesRegex(ValueError, "TX AM coefficients"):
            check_tx_am(other_prefix + b"".join(tx_am_blocks(other)), TABLES)

    def test_rejects_misrouting_changed_phase_history_guards_and_length(self):
        data = PREFIX + b"".join(self.blocks)
        check_tx_am(data, TABLES)
        for offset in (
            len(PREFIX) + 13,
            len(PREFIX) + 17,
            data.index(word(FIRST, 0)),
            data.index(word(PHASE, 0)) + 5,
            data.index(boundary(DC_LINK, DC_LINK, LOCAL, 0)) + 13,
            data.index(boundary(NCO_LINK, NCO_LINK, LOCAL)) + 13,
            data.index(word(STORE | (HISTORY + 4), 0)),
            -1,
        ):
            bad = bytearray(data)
            bad[offset] ^= 1
            with (
                self.subTest(offset=offset),
                self.assertRaisesRegex(ValueError, "TX AM block"),
            ):
                check_tx_am(bad, TABLES)
        for bad in (data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_tx_am(bad, TABLES)
        for address, table in TABLES.items():
            with self.assertRaisesRegex(ValueError, "TX AM coefficients"):
                check_tx_am(data, {**TABLES, address: table[:-4]})
