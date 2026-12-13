"""Offline boundaries and counterexamples for the DSP 02-05 frame handoff."""

import struct
import unittest

from tools.dsp_rx_frame_model import check_rx_frames, frame_task, frame_windows


def half(address, value):
    return struct.pack("<IBH", address, 2, value)


def boundary(pc, link, sp, *args):
    return struct.pack("<IBII", pc, 0, link, sp) + b"".join(
        struct.pack("<I", value) for value in args
    )


class RxFrameTests(unittest.TestCase):
    def test_no_work_restores_without_acknowledging(self):
        idle = frame_task(0, ready=0)
        self.assertIn(
            half(0x11825C9C, 0) + boundary(0x11817360, 0x11804CC4, 0x11835CE8), idle
        )
        self.assertNotIn(half(0x91825C9C, 0), idle)
        self.assertTrue(idle.endswith(struct.pack("<IBI", 0x11835D20, 4, 0x11835D28)))
        for ready in (1, 2, 0x8000):
            self.assertIn(
                half(0x11825C9C, ready)
                + struct.pack("<IBI", 0x81E26018, 4, 0x20000)
                + half(0x91825C9C, 0)
                + boundary(0x1180E08C, 0x11804AC4, 0x11835CE8),
                frame_task(0, ready=ready),
            )

    def test_scope_precedes_tx_and_filter_tail_precedes_demod(self):
        sp = 0x11835CE8
        scope = frame_task(0, scope=0x8000, tx=1)
        self.assertTrue(
            scope.endswith(
                half(0x118329D2, 0x8000)
                + boundary(0x11804AC4, 0x11804AC4, sp, 0x8000)
                + boundary(0x11804C88, 0x11804AC4, sp)
            )
        )
        self.assertNotIn(half(0x11825C86, 1), scope)
        self.assertTrue(
            frame_task(0, tx=1).endswith(boundary(0x1180AF30, 0x11804B58, sp))
        )
        self.assertTrue(
            frame_task(0, tx=1, key=1).endswith(boundary(0x11804BF4, 0x11804AC4, sp))
        )
        tail = half(0x11832A34, 1)
        ptr = struct.pack("<IBI", 0x11835D64, 4, 0x118264A0)
        self.assertTrue(
            frame_task(0, filter_tail=1).endswith(
                tail + ptr + tail + boundary(0x11804B20, 0x11804AC4, sp)
            )
        )
        for bank, source in enumerate((0x118264A0, 0x11826AA0)):
            self.assertIn(
                boundary(0x11813460, 0x11804B16, sp, source, 0x118270A0),
                frame_task(0, bank=bank),
            )

    def test_dirty_is_not_boolean_and_mode_is_not_a_byte(self):
        for mode, clean, init in (
            (5, 0x1181562C, 0x11815600),
            (6, 0x11810270, 0x118101A0),
            (0, 0x11813636, 0x11815760),
            (1, 0x1181352E, 0x11815760),
            (2, 0x11813676, 0x11815760),
            (7, 0x1181356E, 0x11815760),
            (0x105, 0x118134EE, 0x11815760),
        ):
            for last, dirty, expected in (
                (mode, 0, 0),
                (mode ^ 0x100, 0, 1),
                (mode, 2, 2),
                (mode ^ 1, 0x8000, 0x8001),
            ):
                with self.subTest(mode=mode, last=last, dirty=dirty):
                    data = frame_task(0, mode=mode, last=last, dirty=dirty)
                    self.assertIn(
                        half(0x1183206E, mode)
                        + half(0x11835EC8, last)
                        + half(0x11835ECA, dirty)
                        + half(0x91835EC8, mode)
                        + half(0x91835ECA, expected)
                        + struct.pack("<IB", init if expected else clean, 0),
                        data,
                    )

    def test_ssb_call_and_skipped_continuation_have_different_links(self):
        for mode, side in ((0, 1), (3, 1), (4, 1), (8, 0), (9, 0)):
            link = 0x11813636 if side else 0x1181352E
            clean = frame_task(0, mode=mode, last=mode)
            refresh = frame_task(0, mode=mode, last=mode, dirty=2)
            self.assertTrue(
                clean.endswith(
                    boundary(link, 0x11804B16, 0x11835CD8, 0x118264A0, 0x118270A0)
                )
            )
            self.assertTrue(
                refresh.endswith(
                    boundary(0x11815760, link, 0x11835CD8, side, 0x118270A0)
                )
            )

    def test_rejects_changed_width_order_link_slot_access_and_partial_pairs(self):
        groups = []
        for seed in (0, 0x5A5A5A5A):
            windows = dict(frame_windows(seed))
            self.assertEqual(len(windows), 65)
            self.assertEqual(
                windows["init"], half(0x91835ECA, 1) + half(0x91835EC8, 255)
            )
            groups.append(b"".join(windows.values()))
        data = groups[0] * 2 + groups[1] * 2
        check_rx_frames(data)
        ack = half(0x91825C9C, 0)
        changed = half(0x91835ECA, 0x8001)
        link = struct.pack("<I", 0x11804B16)
        for before, after in (
            (ack, ack[:4] + b"\x01" + ack[5:]),
            (ack, b""),
            (link, struct.pack("<I", 0x11804B10)),
            (changed, half(0x91835ECA, 1)),
            (windows["init"], half(0x91835EC8, 255) + half(0x91835ECA, 1)),
            (ack, ack + struct.pack("<IBB", 0x118320B0, 1, 0x32)),
            (ack, ack + struct.pack("<IBB", 0x118320B1, 1, 0)),
            (ack, ack + half(0x918320AF, 0)),
        ):
            self.assertIn(before, data)
            with self.assertRaises(ValueError):
                check_rx_frames(data.replace(before, after, 1))
        for bad in (data[:-1], data + b"\x00", data[len(groups[0]) :]):
            with self.assertRaises(ValueError):
                check_rx_frames(bad)
