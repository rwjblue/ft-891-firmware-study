"""Offline boundary and corruption checks for the DSP 02-05 RX AGC probe."""

import struct
import unittest

from tools.dsp_agc_model import ADC, AGC, ATTEN, AgcState, agc_trials, check_agc
from tools.dsp_audio_model import STORE


class AgcTests(unittest.TestCase):
    def test_init_clears_only_136_bytes_before_setting_defaults(self):
        state = AgcState(0x5A5A5A5A)
        before = state.image()
        record = state.initialize()
        block = bytearray(136)
        for offset in (0, 4, 12, 80, 94):
            struct.pack_into("<H", block, offset, 999)
        for offset, value in ((56, 1), (72, 127), (84, 1 / 60), (100, 1)):
            struct.pack_into("<f", block, offset, value)
        self.assertEqual(state.image(), before[:4] + block + before[140:])
        clear = b"".join(
            struct.pack("<IBQ", STORE | address, 8, 0)
            for address in range(AGC, AGC + 128, 8)
        ) + b"".join(
            struct.pack("<IBB", STORE | address, 1, 0)
            for address in range(AGC + 128, AGC + 136)
        )
        self.assertEqual(record[18 : 18 + len(clear)], clear)
        self.assertEqual(state.initialize(), record)

    def test_in_use_reset_preserves_pwm_halves_and_adc_ready(self):
        state = AgcState(0)
        expected = bytearray(state.image())
        self.assertNotIn(0, expected)
        for offset in (4 + 28, 4 + 40, 144 + 16 + 4):
            struct.pack_into("<I", expected, offset, 0)
        struct.pack_into("<H", expected, 6, 20)
        stores = b"".join(
            struct.pack("<IBI", STORE | address, 4, 0)
            for address in (ADC, AGC + 28, AGC + 40)
        ) + struct.pack("<IBH", STORE | (AGC + 2), 2, 20)
        self.assertEqual(state.reset(), stores + expected)
        self.assertEqual(state.reset(), stores + expected)

    def test_only_changed_controls_reread_and_replace_their_cache(self):
        state = AgcState(0)
        state.initialize()
        original = state.image()
        hit = state.update((999, 999, 999))
        self.assertEqual(state.image(), original)
        enable = state.update((1, 999, 999))
        self.assertEqual(len(enable) - len(hit), 14)  # Reread and one halfword store.
        self.assertEqual(state.image()[6:], original[6:])
        atten = state.update((1, 254, 999))
        self.assertIn(struct.pack("<IBH", STORE | ATTEN, 2, 254), atten)
        self.assertIn(struct.pack("<If", 0x11807AD4, -0.025), atten)
        band = state.update((1, 254, 256))
        self.assertNotIn(struct.pack("<I", STORE | ATTEN), band)
        self.assertIn(struct.pack("<If", 0x11807B2C, -0.025), band)
        self.assertEqual(state.image()[12:16], struct.pack("<f", 2))
        self.assertEqual(state.image()[20:24], struct.pack("<f", 0.04))
        self.assertEqual(len(state.update((1, 254, 256))), len(hit))

    def test_high_bit_repeats_miss_but_power_uses_unsigned_words(self):
        state = AgcState(0)
        state.initialize()
        for word, signed in ((0x7FFF, 32767), (0x8000, -32768), (0xFFFF, -1)):
            words = (word,) * 3
            state.update(words)
            record = state.update(words)
            self.assertEqual(record[-196:-172], struct.pack("<Ii", word, signed) * 3)
            self.assertEqual(struct.pack("<I", 0x11807AD4) in record, signed < 0)
            if signed < 0:
                for link, sign in ((0x11807AD4, 1), (0x11807B2C, -1)):
                    offset = record.index(struct.pack("<I", link)) + 4
                    argument = struct.unpack_from("<f", record, offset)[0]
                    self.assertAlmostEqual(argument, sign * (word - 255) / 40, places=4)

    def test_rejects_reordering_width_operand_and_guard_corruption(self):
        records = list(agc_trials())
        self.assertEqual(len(records), 48)
        data = b"".join(records)
        check_agc(data)
        with self.assertRaises(ValueError):
            check_agc(data[9:18] + data[:9] + data[18:])
        for index, at in (
            (1, 4),
            (3, 18),
            (6, records[6].index(struct.pack("<I", 0x11807AD4)) + 4),
            (19, -196),
            (23, -1),
            (47, -172),
        ):
            altered = bytearray(records[index])
            altered[at] ^= 1
            with self.assertRaisesRegex(ValueError, f"AGC state record {index}$"):
                check_agc(b"".join([*records[:index], altered, *records[index + 1 :]]))
        for bad in (data[:-1], data + b"\x00"):
            with self.assertRaises(ValueError):
                check_agc(bad)
