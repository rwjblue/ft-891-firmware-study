"""Offline DSP 02-05 SSB controls. All four tables here are synthetic."""

import struct
import unittest

from tools.dsp_audio_model import STORE, f32
from tools.dsp_cascade_model import biquad
from tools.dsp_meter_model import bits
from tools.dsp_rx_ssb_model import check_rx_ssb, quadrature, scale, section, ssb_window


def tables():
    return {
        0x118331A8: struct.pack("<4f", 1, -2, 0, 3),
        0x118331B8: struct.pack("<4f", -4, 0, 5, 6),
        0x11833268: b"".join(struct.pack("<3f", k, 0, 0) for k in (2, 3, -1, 0.25)),
        0x11833298: bytes(32),
    }


def store(address, value):
    return struct.pack("<IBf", STORE | address, 4, value)


def final(block):
    # Three guarded arrays, the phase field and the guarded stack.
    return ssb_window(0, block, tables())[-(4624 + 112 + 96 + 12 + 4680) :]


class RxSsbTests(unittest.TestCase):
    def test_last_scaled_pair_commits_between_call_delay_and_sample_entry(self):
        events = bytearray()
        samples = (0.5, -1) * 192
        scale(events, samples, 0)
        gain = f32(1.93)

        def transfer(base, data):
            return b"".join(
                struct.pack("<IBB", base + i, 1, b) for i, b in enumerate(data)
            )

        written = struct.pack("<2f", gain / 2, -gain)
        self.assertTrue(
            events.startswith(
                transfer(0x11826AA0, struct.pack("<2f", 0.5, -1) * 6)
                + transfer(0x91826AA0, written)
            )
        )
        self.assertTrue(
            events.endswith(
                struct.pack("<IBII", 0x118136B0, 0, 0x118136B0, 0x11835CD8)
                + transfer(0x91827098, written)
                + struct.pack(
                    "<IB4If",
                    0x11815784,
                    0,
                    0x118136B0,
                    0x11835CD8,
                    0x11826AA0,
                    0x118270A0,
                    gain,
                )
            )
        )

    def test_both_products_use_the_same_word_after_advancing_phase(self):
        samples = (1, -2, 3, -4) * 96
        for phase, first, second in (
            (0, (-2, 0, 9, -4), (0, -10, 18, 16)),
            (1, (0, -6, 3, 8), (5, -12, -12, 0)),
            (2, (3, -2, -6, 0), (6, 8, 0, -20)),
            (3, (1, 4, 0, -12), (-4, 0, 15, -24)),
        ):
            events = bytearray()
            direct, product = quadrature(events, samples, phase, tables())
            self.assertEqual((direct, product), (first * 96, second * 96))
            self.assertTrue(
                events.startswith(struct.pack("<IBH", 0x11835EDC, 2, phase))
            )
            self.assertTrue(events.endswith(struct.pack("<IBH", 0x91835EDC, 2, phase)))
            for i in (0, 1, 383):
                read = struct.pack("<IBf", 0x11826AA0 + 4 * i, 4, samples[i])
                self.assertEqual(events.count(read), 2)
        for p, n in ((-1, 384), (4, 384), (0, 383), (3, 385)):
            with self.assertRaises(ValueError):
                quadrature(bytearray(), (0,) * n, p, tables())

    def test_opposite_impulses_and_only_the_second_product_is_filtered(self):
        window = ssb_window(0, 12, tables())
        image = final(12)
        gain = f32(1.93)
        self.assertEqual(struct.unpack_from("<2f", image, 8 + 352 * 4), (gain, -gain))
        self.assertEqual(
            struct.unpack_from("<fI", image, 1544 + 352 * 4), (-2 * gain, 1 << 31)
        )
        product = f32(-5 * gain)
        first = product * 2
        second = f32(first * 3)
        third = -second
        output = third / 4
        self.assertEqual(struct.unpack_from("<2f", image, 3080 + 352 * 4), (0, output))
        # Stage 2 overwrites stage 0. The ordered stores still distinguish both.
        offset = 353 * 4
        start = 0
        for base, value in (
            (0x118356A0, product),
            (0x11834AA0, first),
            (0x118350A0, second),
            (0x11834AA0, third),
            (0x118276A0, output),
        ):
            start = window.index(store(base + offset, value), start) + 9
        for i, value in enumerate((third, second, product)):
            self.assertEqual(
                struct.unpack_from("<f", image, -4680 + 8 + i * 1536 + offset)[0], value
            )

    def test_init_polarity_does_not_flip_sign_but_cw_changes_gain(self):
        ssb, other, cw, reverse = (final(i) for i in (0, 8, 9, 10))
        self.assertEqual(ssb, other)
        self.assertEqual(cw, reverse)
        self.assertNotEqual(ssb[1544:4616], cw[1544:4616])
        for image, gain in ((ssb, 1.93), (cw, 2.05)):
            self.assertEqual(
                struct.unpack_from("<f", image, 8)[0], f32(f32(-243 / 263) * f32(gain))
            )

    def test_active_history_changes_the_cascade_not_the_direct_product(self):
        for phase in range(4):
            cleared, warm = final(phase), final(phase + 4)
            self.assertEqual(cleared[:3080], warm[:3080])
            self.assertNotEqual(cleared[3080:4616], warm[3080:4616])
            self.assertEqual(cleared[4632 + 32 : 4632 + 60], bytes(28))
            self.assertEqual(
                struct.unpack_from("<8f", warm, 4632 + 32),
                tuple((-1) ** i * (9 + i) / 1024 for i in range(8)),
            )
        base, changed = final(0), final(11)
        tail = 4632 + 60
        self.assertEqual(
            base[:tail] + base[tail + 4 :], changed[:tail] + changed[tail + 4 :]
        )
        self.assertEqual(struct.unpack_from("<f", base, tail)[0], -1 / 64)
        self.assertEqual(struct.unpack_from("<f", changed, tail)[0], 0.375)

    def test_section_does_not_restart_every_32_and_tail_order_is_distinct(self):
        coeff = tables()
        eps = 2**-24
        x = (0,) * 31 + (1, 1) + (0,) * 351
        b, a = (1, eps, 0), (1, 0)
        coeff[0x11833268] = struct.pack("<3f", *b) * 4
        coeff[0x11833298] = struct.pack("<2f", *a) * 4
        full, _ = section(bytearray(), 0, x, (0, 0), coeff)
        _, state = biquad(x[:32], b, a, (0, 0))
        split, _ = biquad(x[32:64], b, a, state)
        self.assertEqual((full[32], split[0]), (0, eps))
        for n in (383, 385):
            with self.assertRaises(ValueError):
                biquad((0,) * n, b, a, state)
        eps = 2**-25
        y, state = biquad((0,) * 381 + (1, 2, 1), (0, 1, 0), (1, eps), (0, 0))
        self.assertEqual((y[-2:], state), ((1, 1), (-eps, -eps)))

    def test_all_four_record_extents_are_required(self):
        for address, data in tables().items():
            for bad in (None, data[:-4], data + bytes(4)):
                damaged = tables()
                del damaged[address]
                if bad is not None:
                    damaged[address] = bad
                with self.assertRaisesRegex(ValueError, hex(address)):
                    ssb_window(0, 0, damaged)

    def test_reject_wrong_links_widths_intermediate_history_guards_and_lengths(self):
        coeff = tables()
        data = bytearray()
        for seed in (0, 0x5A5A5A5A):
            group = b"".join(ssb_window(seed, block, coeff) for block in range(13))
            data.extend(group * 2)
        check_rx_ssb(data, coeff)
        first = struct.pack(
            "<IB8I",
            0x11811AA8,
            0,
            0x11815850,
            0x11834A98,
            0x118356A0,
            0x11833268,
            0x11833298,
            0x11833168,
            0x11834AA0,
            384,
        )
        call = data.index(first)
        resume = struct.pack("<IBI", 0x11815850, 0, 0x11834A98)
        pending = data.index(resume + store(0x1183316C, 0), call)
        for offset in (
            0,
            data.index(struct.pack("<IBI", 0x11815784, 0, 0x118136B0)) + 21,
            data.index(struct.pack("<IBH", 0x11835EDC, 2, 0)) + 4,
            data.index(struct.pack("<IBI", 0x118331AC, 4, bits(-2))) + 5,
            data.index(struct.pack("<IBH", 0x91835EDC, 2, 0)) + 5,
            call + 5,
            call + 13,
            call + 25,
            call + 33,
            data.index(struct.pack("<IB", 0x91834AA0, 4), call) + 5,
            pending + len(resume) + 5,
            len(group),
            len(data) - 1,
        ):
            data[offset] ^= 1
            with self.assertRaises(ValueError):
                check_rx_ssb(data, coeff)
            data[offset] ^= 1
        late = data.copy()
        late[pending : pending + 18] = (
            late[pending + 9 : pending + 18] + late[pending : pending + 9]
        )
        with_slot_read = (
            data[:call] + struct.pack("<IBB", 0x118320B1, 1, 0) + data[call:]
        )
        for damaged in (late, with_slot_read, data[:-1], data + b"\0"):
            with self.assertRaises(ValueError):
                check_rx_ssb(damaged, coeff)
