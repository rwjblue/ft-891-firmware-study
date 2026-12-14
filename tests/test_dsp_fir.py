"""Offline checks for the ordered DSP 02-05 FIR step records, with synthetic tables."""

import struct
import unittest

from tools.dsp_audio_model import STACK, STORE
from tools.dsp_fir_model import (
    AF_TABLE,
    DESC,
    LINE,
    LINK,
    MOD_TABLE,
    REMI,
    RETURN,
    SYNTHETIC,
    check_fir_steps,
    fir_steps,
    fir_trials,
    signed_remainder,
    vectors,
)
from tools.dsp_meter_model import bits
from tools.dsp_rx_demod_model import boundary


def tables():
    return {
        AF_TABLE: struct.pack("<36f", *range(1, 37)),
        MOD_TABLE: struct.pack("<91f", *range(1, 92)),
    }


def load(address, value):
    return struct.pack("<IBI", address, 4, value)


class FirTests(unittest.TestCase):
    def test_shared_controls_reach_the_return_boundary(self):
        controls = vectors()
        for case in controls["steps"]:
            for routine in ("step", "mod"):
                mod = routine == "mod"
                run = case[routine]
                records = fir_steps(
                    0,
                    mod,
                    case["index"],
                    case["delay"],
                    run["coefficients"],
                    case["samples"],
                )
                for record, value in zip(records, run["outputs"], strict=True):
                    with self.subTest(case=case["name"], routine=routine, value=value):
                        link = LINK if mod else RETURN
                        self.assertIn(
                            boundary(RETURN, link, STACK, bits(value)), record
                        )
        for a, b, result in controls["remainders"]:
            self.assertEqual(signed_remainder(a, b), result)

    def test_no_undefined_divisions_or_unmatched_lengths(self):
        for a, b in ((5, 0), (-(2**31), -1), (2**31, 3), (1, -(2**31) - 1)):
            with self.assertRaises(ValueError):
                signed_remainder(a, b)
        for key in (AF_TABLE, MOD_TABLE):
            for bad in (b"", tables()[key][:-4], tables()[key] + bytes(4)):
                with self.assertRaisesRegex(ValueError, "coefficient"):
                    list(fir_trials({**tables(), key: bad}))

    def test_stride_split_and_same_value_index_store(self):
        # Start at 3. After inserting the impulse, slot 4 is oldest, then
        # the stride-two walk wraps to 1 (not 0) and ends at the new 3.
        impulse = vectors()["steps"][0]
        plain, wrapped, *_ = fir_steps(
            0, False, 3, [0] * 5, impulse["step"]["coefficients"], impulse["samples"]
        )
        self.assertIn(
            load(SYNTHETIC, bits(2))
            + load(LINE + 16, 0)
            + load(DESC + 4, SYNTHETIC)
            + load(DESC, LINE)
            + load(SYNTHETIC + 4, bits(-3))
            + load(LINE + 4, 0)
            + load(SYNTHETIC + 8, bits(5))
            + load(LINE + 12, bits(1)),
            plain,
        )
        update = load(STORE | (DESC + 12), 4)
        self.assertEqual(plain.count(update), 1)
        self.assertIn(load(DESC + 12, 5) + load(STORE | (DESC + 12), 0), wrapped)
        linked = next(
            fir_steps(0, True, 3, [0] * 5, impulse["mod"]["coefficients"], [1])
        )
        self.assertEqual(linked.count(update), 2)
        self.assertIn(boundary(LINK, LINK, STACK, 4) + update, linked)
        self.assertIn(load(LINE + 16, 0) + load(SYNTHETIC, bits(2)), linked)

    def test_rejects_changed_links_access_order_result_state_or_length(self):
        data = bytearray().join(fir_trials(tables()))
        check_fir_steps(data, tables())
        called = data.index(boundary(REMI, LINK, STACK, 5, 5))
        resumed = data.index(boundary(LINK, LINK, STACK, 0), called)
        result = data.index(boundary(RETURN, LINK, STACK), resumed)
        first = load(LINE, 0)
        second = load(SYNTHETIC, bits(2))
        pair = data.index(first + second, resumed)
        wrong = data[:pair] + second + first + data[pair + len(first + second) :]
        with self.assertRaisesRegex(ValueError, "FIR trial"):
            check_fir_steps(wrong, tables())
        for offset in (
            called + 5,
            called + 13,
            called + 17,
            resumed + 13,
            resumed + 17,
            data.index(load(STORE | (LINE + 12), bits(1))) + 5,
            result + 9,
            result + 13,
            result + 17,
            -16,
            -1,
        ):
            data[offset] ^= 1
            with self.assertRaisesRegex(ValueError, "FIR trial"):
                check_fir_steps(data, tables())
            data[offset] ^= 1
        for wrong in (data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_fir_steps(wrong, tables())
