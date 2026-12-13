"""Negative controls for scope and RX IF startup, distinct from mode changes."""

import struct
import unittest

from tools.dsp_rx_reset_model import (
    FILTER,
    SCOPE,
    SHIFT,
    STORE,
    check_rx_resets,
    reset_events,
    reset_image,
    reset_trials,
)


class RxResetTests(unittest.TestCase):
    def test_mode_and_ten_widths_all_invalid(self):
        image = reset_image(False, 0xA5)
        self.assertEqual(len(image), 12 + 2016 + 388 + 20)
        self.assertEqual(image[:12], b"\xa5" * 12)
        self.assertEqual(image[12:34], b"\xe7\x03" * 11)
        self.assertEqual(image[34:2028], bytes(1994))
        self.assertEqual(image[2028:-20], b"\xa5" * 388)
        self.assertEqual(
            struct.unpack_from("<10H", image, len(image) - 20),
            (0x4D23, 0x4C31, 999, 0x4C31, 0, 0, 0x4D23, 0, 0x4D23, 0x4C31),
        )

    def test_scope_sample_is_inside_the_clear(self):
        image = reset_image(True, 0x5A)
        self.assertEqual(image[:40], b"Z" * 40)
        self.assertEqual(image[40:144], bytes(104))
        self.assertEqual(image[144:-20], b"Z" * 108)
        self.assertEqual(image[-20:], struct.pack("<I", 0x4C314D23) * 5)

    def test_store_sizes_and_cache_overlay(self):
        events = reset_events(False, 0)
        word = struct.pack("<IBI", STORE | FILTER, 4, 0)
        sentinel = struct.pack("<IBH", STORE | FILTER, 2, 999)
        self.assertLess(events.index(word), events.index(sentinel))
        self.assertIn(struct.pack("<IBH", STORE | SHIFT, 2, 999), events)
        self.assertIn(
            struct.pack("<IBB", STORE | (SCOPE + 103), 1, 0), reset_events(True, 0)
        )

    def test_final_image_alone_cannot_hide_a_bad_store(self):
        rows = list(reset_trials())
        # Redirect a same-value store on the second scope clear one byte
        # beyond its end. Keep the final image and record length unchanged.
        end = struct.pack("<IBB", STORE | (SCOPE + 103), 1, 0)
        rows[1] = rows[1].replace(end, struct.pack("<IBB", STORE | (SCOPE + 104), 1, 0))
        with self.assertRaisesRegex(ValueError, "unexpected RX reset record 1"):
            check_rx_resets(b"".join(rows))

    def test_wrong_extent_order_or_contents(self):
        rows = list(reset_trials())
        self.assertEqual(len(rows), 24)
        self.assertEqual(rows[::2], rows[1::2])
        data = bytearray().join(rows)
        check_rx_resets(data)
        scope = len(reset_events(True, 0)) + 40
        rx = 2 * len(rows[0]) + len(reset_events(False, 0)) + 12
        controls = [0, len(rows[0]), len(data) - 1]
        controls += [scope + i for i in (-1, 0, 2, 86, 103, 104)]
        controls += [rx + i for i in (-1, *range(23), 2015, 2016)]
        near = rx + 2016 + 388
        controls += [near + i for i in range(20)]
        for i in controls:
            with self.subTest(byte=i):
                bad = data.copy()
                bad[i] ^= 1
                with self.assertRaisesRegex(ValueError, "unexpected RX reset"):
                    check_rx_resets(bad)
        for bad in (data[:-1], data + b"x", data[len(rows[0]) :]):
            with self.assertRaises(ValueError):
                check_rx_resets(bad)
