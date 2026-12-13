"""Offline boundary and rejection checks for DSP 02-05 startup interrupt state."""

import struct
import unittest

from tools.dsp_startup_interrupts_model import (
    check_startup_interrupts,
    startup_calls,
    startup_interrupt_trials,
    startup_window,
)


def pack(*words):
    return struct.pack(f"<{len(words)}I", *words)


class StartupInterruptTests(unittest.TestCase):
    def test_links_idle_label_and_both_csr_writes(self):
        calls = list(startup_calls())
        self.assertEqual(len(calls), 37)
        self.assertEqual(calls[0], (0x11817380, 0x11815004))
        self.assertEqual(
            calls[-3:],
            [
                (0x1180EB20, 0x11815164),
                (0x11804A84, 0x11815168),
                (0x1180EB20, 0x11815164),
            ],
        )
        for low, masked, enabled in ((0, 0, 1), (1, 0, 1), (2, 2, 3), (3, 2, 3)):
            with self.subTest(low=low):
                words = startup_window(0, low)
                controller = words.index(0x11815D84)
                # First 15020 labels idle cycles, not an early DINT. Second follows B3 return.
                self.assertEqual(words[controller - 2 : controller], [0x11815020, low])
                self.assertEqual(
                    words[controller + 5 : controller + 10],
                    [0x11815020, 5, 0x11815020, low, 2],
                )
                for target in (0x11814258, 0x11817200, 0x1180F9C0, 0x1180B840):
                    self.assertEqual(words[words.index(target) + 2], masked)
                self.assertIn(pack(1, 0x11815020, masked), pack(*words))
                self.assertIn(pack(1, 0x11815158, enabled), pack(*words))
                self.assertEqual(words[-7:-5], [0x1180EB20, enabled])

    def test_tsr_and_ier_are_not_csr(self):
        # Opposite low bits in CSR and TSR distinguish which one supplies TSR bit 1.
        for low, tsr in ((0, 0x50000002), (1, 0x50000000)):
            data = pack(*startup_window(0x5A5A5A5A, low))
            self.assertIn(pack(2, 0x11815020, 0x12340040 | low, tsr, 0x3FA), data)
            self.assertIn(pack(1, 0x11815020, 0x12340040, tsr, 0x3FA), data)
            self.assertIn(pack(1, 0x11815158, 0x12340041, tsr, 0x3FA), data)

    def test_callback_changes_reach_uart_and_current_csr_supplies_b0(self):
        for gie in (0, 1):
            current = 0x24000002 | gie
            data = pack(*startup_window(0, gie, callback=current))
            self.assertIn(pack(0x11817200, 0x118150D4, 0x11000003), data)
            self.assertIn(pack(0x11815154, current, current), data)
            self.assertIn(
                pack(0x11815158, current, 0x24000003, 1, 0x11815158, 0x24000003), data
            )

    def test_live_and_isolated_pll_counter_returns(self):
        trials = [words for _, words in startup_interrupt_trials()]
        self.assertEqual(len(trials), 11)
        self.assertEqual(
            [i for i, words in enumerate(trials) if 0x118142A0 in words], [0, 7, 10]
        )
        direct = pack(*trials[-1])
        for link, count, stores, reads in (
            (0x118142A0, 2, 4, 6),
            (0x118142EC, 300, 302, 602),
            (0x118143CC, 40, 42, 82),
            (0x118143DA, 300, 302, 602),
        ):
            self.assertIn(
                pack(
                    link,
                    count,
                    0x4002,
                    2,
                    link,
                    link,
                    0x11835D20,
                    stores,
                    reads,
                    0xFFFFFFFF,
                ),
                direct,
            )
        self.assertEqual(
            trials[-1][-12:-7], [0x11800000, 0x11800000, 0xFFFFFFFF, 0x11835D20, 2]
        )
        self.assertEqual(trials[-1][-7:], trials[-1][:7])
        self.assertEqual(trials[-1].count(0x01C1113C), 2)

    def test_rejects_false_attribution_restore_bad_links_and_incomplete_runs(self):
        good = bytearray().join(pack(*words) for _, words in startup_interrupt_trials())
        check_startup_interrupts(good)
        for signature, field, mask in (
            ((0x11815D84, 0x11815020), 1, 4),
            ((0x11815020, 0, 0x11815D84), 1, 1),  # Premature enable or disable.
            ((2, 0x11815020, 0, 0x50000000), 0, 3),  # TSR write attributed to CSR.
            ((1, 0x11815020, 0, 0x50000000), 2, 2),  # PGIE.
            ((0x11817200, 0x118150D4), 4, 0x40),  # Individual INT6 mask.
            ((0x1180F9C0, 0x11815128), 4, 2),  # NMIE.
            ((1, 0x11815158, 1), 2, 1),  # Restore clear entry rather than force on.
            ((0x11815154, 0x24000002, 0x24000002), 2, 2),
            ((0x118142EC, 300), 1, 1),
            ((0x118143CC, 0x118143CC, 0x11835D20, 42), 3, 1),
            ((0x11815040, 0x11815040, 0xFFFFFFFF, 0x11835D20, 2), 1, 4),
            ((0x11800000, 0x11800000, 0xFFFFFFFF, 0x11835D20, 2), 4, 1),
            ((0x01C1113C,), 0, 4),
        ):
            with self.subTest(signature=signature, field=field):
                bad = good.copy()
                bad[bad.index(pack(*signature)) + 4 * field] ^= mask
                with self.assertRaisesRegex(ValueError, "startup interrupt"):
                    check_startup_interrupts(bad)
        for bad in (good[:-1], good + b"\x00"):
            with self.assertRaisesRegex(ValueError, "startup interrupt"):
                check_startup_interrupts(bad)
