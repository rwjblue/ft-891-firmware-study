"""Offline counterexamples for DSP 02-05 RX demodulator initialization."""

import struct
import unittest

from tools.dsp_rx_demod_model import (
    check_rx_demod_setup,
    demod_image,
    setup_events,
    setup_windows,
)


def store(addr, size, value=0):
    return struct.pack("<IB", addr | 0x80000000, size) + value.to_bytes(size, "little")


def stop(pc, link, *args):
    return struct.pack(f"<IBII{len(args)}I", pc, 0, link, 0x11835CD8, *args)


class RxDemodTests(unittest.TestCase):
    def test_poisoned_histories_guards_and_inactive_modes(self):
        for seed in (0, 0x5A5A5A5A):
            before = demod_image(seed)
            self.assertNotIn(0, before)
            fm, ssb, am, fields, delay, phase = struct.unpack(
                "<288s112s40s36s16s16s", before
            )
            self.assertEqual(
                demod_image(seed, 5),
                fm
                + ssb
                + am[:8]
                + bytes(24)
                + am[32:]
                + fields
                + delay[:6]
                + bytes(2)
                + delay[8:]
                + phase,
            )
            self.assertEqual(
                demod_image(seed, 0),
                fm + ssb[:8] + bytes(60) + ssb[68:] + am + fields + delay + phase,
            )
            for narrow in (0, 1, 2, 0x100, 0x8000, 0xFFFF):
                gain = 0x4099999A if narrow else 0x4019999A
                self.assertEqual(
                    demod_image(seed, 6, narrow),
                    fm[:8]
                    + bytes(208)
                    + fm[216:]
                    + ssb
                    + am
                    + fields[:8]
                    + bytes(2)
                    + fields[10:12]
                    + struct.pack("<4I", 0x3F800000, 0, gain, 0)
                    + fields[28:]
                    + delay
                    + phase,
                )

    def test_am_return_precedes_pending_stores_not_sample_entry(self):
        first = store(0x118333C8, 8)
        tail = store(0x118333B8, 8) + store(0x11835E6E, 2) + store(0x118333C0, 8)
        resume = stop(0x118135F0, 0x118135F0)
        sample = stop(0x1181562C, 0x118135F8, 0x11826AA0, 0x118270A0)
        linked = dict(setup_windows(0))["mode=5 narrow=0x0"]
        self.assertIn(first + resume + tail + sample, linked)
        self.assertTrue(linked.endswith(struct.pack("<HH", 5, 0x8001)))
        self.assertEqual(
            setup_events(5, 0, 0x118135F0, 0x11835CD8, isolated=True),
            first + tail + resume,
        )

    def test_fm_selector_and_last_history_doublewords(self):
        windows = dict(setup_windows(0))
        for narrow in (0, 1, 2, 0x100, 0x8000, 0xFFFF):
            selector = struct.pack("<IBH", 0x11832092, 2, narrow)
            gain = store(0x11835E2C, 4, 0x4099999A if narrow else 0x4019999A)
            tail = b"".join(
                store(0x11832600 + offset, 8)
                for offset in (144, 152, 160, 184, 168, 192, 176, 200)
            )
            self.assertIn(
                selector
                + gain
                + tail
                + stop(0x118135AC, 0x118135AC)
                + stop(0x11810270, 0x118135B4, 0x11826AA0, 0x118270A0),
                windows[f"mode=6 narrow={narrow:#x}"],
            )

    def test_ssb_caller_polarities_and_full_width_inputs_same_stores(self):
        windows = dict(setup_windows(0))
        clears = b"".join(store(0x11833168 + offset, 8) for offset in range(0, 56, 8))
        clears += store(0x118331A0, 4)
        for mode, arg, link in (
            (0, 1, 0x11813636),
            (1, 0, 0x1181352E),
            (2, 0, 0x11813676),
            (7, 1, 0x1181356E),
            (10, 0, 0x118134EE),
        ):
            self.assertIn(
                stop(0x11815760, link, arg, 0x118270A0) + clears + stop(link, link),
                windows[f"mode={mode} narrow=0x0"],
            )
        for arg in (0, 1, 2, 0x100, 0x8000, 0x10000, 0x80000000, 0xFFFFFFFF):
            direct = windows[f"isolated init=0x11815760 A4={arg:#x}"]
            self.assertIn(struct.pack("<I", arg) + clears, direct)
            self.assertTrue(direct.endswith(demod_image(0, 0)))

    def test_rejects_wrong_access_state_link_guard_or_missing_pair(self):
        groups = []
        for seed in (0, 0x5A5A5A5A):
            cases = dict(setup_windows(seed))
            self.assertEqual(len(cases), 26)
            groups.append(b"".join(cases.values()))
        data = groups[0] * 2 + groups[1] * 2
        check_rx_demod_setup(data)
        q, dc = store(0x11835E28, 4), store(0x11835E30, 4)
        index = store(0x11835E20, 2)
        selector = struct.pack("<IBH", 0x11832092, 2, 0x100)
        ssb = store(0x118331A0, 4)
        link = stop(0x118135F0, 0x118135F0)
        ssb_start = store(0x11833168, 8)
        for before, after in (
            (q + dc, dc + q),
            (index, store(0x11835E20, 4)),
            (selector, struct.pack("<IBB", 0x11832092, 1, 0)),
            (store(0x11835E2C, 4, 0x4099999A), store(0x11835E2C, 4, 0x4019999A)),
            (store(0x118326C8, 8), b""),
            (struct.pack("<I", 0x10000) + ssb_start, bytes(4) + ssb_start),
            (ssb, store(0x118331A0, 8)),
            (ssb, ssb + store(0x11835EDC, 2)),
            (link, stop(0x118135F0, 0x118135F8)),
            (link, link + store(0x11835ECA, 2)),
            (index, index + struct.pack("<IBB", 0x118320B0, 1, 0x32)),
            (index, index + struct.pack("<IBB", 0x118320B1, 1, 0)),
            (index, index + store(0x118320AF, 2)),
        ):
            self.assertIn(before, data)
            with self.assertRaises(ValueError):
                check_rx_demod_setup(data.replace(before, after, 1))
        # Corrupt only final RAM, leaving an otherwise perfect access sequence.
        for mode, offset in (
            (6, 216),  # FM coefficient guard
            (6, 450),  # halfword following the FM delay index
            (0, 356),  # last SSB history word
            (0, 496),  # SSB phase
            (5, 432),  # guard after AM history
        ):
            image = demod_image(0, mode)
            self.assertIn(image, data)
            bad = image[:offset] + b"\0" + image[offset + 1 :]
            with self.assertRaises(ValueError):
                check_rx_demod_setup(data.replace(image, bad, 1))
        for bad in (data[:-1], data + b"\0", data[len(groups[0]) :]):
            with self.assertRaises(ValueError):
                check_rx_demod_setup(bad)
