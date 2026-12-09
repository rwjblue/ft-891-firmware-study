"""The frame protocol uses synthetic data here. Never print a private framebuffer."""

import os
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import splashsim as sim


class SplashTests(unittest.TestCase):
    def test_inventory_counts_unique_identified_stock_code(self):
        with (sim.ROOT / "data/reconstruction.toml").open("rb") as stream:
            inventory = tomllib.load(stream)["subsystem"]
        (entry,) = [s for s in inventory if s["name"] == "startup display"]
        board = next(
            c for c in sim.stock.profile()["component"] if c["board"] == "PANEL"
        )
        self.assertEqual(entry["decoded_sha256"], board["decoded_sha256"])
        unique = set()
        for routine in entry["routines"]:
            ranges = routine["ranges"]
            self.assertTrue(
                all(0 <= a < b <= board["decoded_bytes"] for a, b in ranges)
            )
            covered = {offset for a, b in ranges for offset in range(a, b)}
            self.assertEqual(len(covered), routine["stock_bytes"])
            unique.update(covered)
        self.assertEqual(len(unique), entry["stock_executable_bytes_studied"])

    def test_pages_and_lower_glyph_row(self):
        art = bytes([0x01, 0x80]) * 92
        baseline = sim.expected(art, False)
        self.assertEqual(baseline.count(0x01), 92)
        self.assertEqual(baseline[354], 0x80)
        self.assertEqual(baseline[605], 0x01)
        custom = sim.expected(art, True)
        self.assertEqual(custom[:640], baseline[:640])
        self.assertEqual(custom[865], 1)  # bottom-left of N at pixel (65,40)
        self.assertEqual(custom[864], 0)
        self.assertEqual(custom[870], 0)  # first gutter
        with self.assertRaises(ValueError):
            sim.expected(art[:-1], True)

    def test_event_parser_rejects_false_success_and_truncation(self):
        for rc, payload in (
            (0, sim.MARKER),
            (37, b""),
            (37, b"x" + sim.MARKER),
            (37, bytes(998) * 3 + sim.MARKER),
        ):
            with self.subTest(rc=rc, size=len(payload)), self.assertRaises(ValueError):
                sim.events(rc, payload)

    def test_clean_state_does_not_mask_a_wrong_glyph(self):
        art = bytes(184)
        start = bytes([0x85]) * 960
        frame = bytearray(sim.expected(art, True))
        frame[865] ^= 1

        def wrongly_drawn(*args):
            return [
                sim.Event(sim.WATCH, (), 0, 255, sim.GUARDS, start),
                sim.Event(sim.END, (*sim.SEEDED, 0), 0, 254, sim.GUARDS, bytes(frame)),
            ]

        with self.assertRaisesRegex(ValueError, "pixel specification"):
            sim.check_model(wrongly_drawn, start, 255, art, True)

    def test_sprite_control_cannot_accept_an_inert_vertical_shift(self):
        art = bytes(184)

        class InertShift:
            def run(self, case, seed, state, art):
                # Positive frames are right, but the zero-shift request is ignored.
                frame = sim.expected(art, case != "sprite_logo")
                return [
                    sim.Event(sim.WATCH, (), 0, state, sim.GUARDS, seed),
                    sim.Event(sim.END, (), 0, state & 0xFE, sim.GUARDS, frame),
                ]

        with self.assertRaisesRegex(ValueError, "did not draw at row 32"):
            sim.check_native_sprite(InertShift(), art)

    def test_stock_ordinary_boundary_does_not_self_certify(self):
        base = sim.expected(bytes(184), False)
        lettered = sim.expected(bytes(184), True)
        for guards, reason in (
            ((0, 0), "neighboring bytes"),
            ((0x91, 0), "callsign pixels"),
        ):
            e = sim.Event(sim.FLUSH, (), 0, 0, guards, lettered)
            with (
                self.subTest(guards=guards),
                self.assertRaisesRegex(ValueError, reason),
            ):
                sim.check_ordinary(e, base, lettered)

    def test_bogus_git_dir_cannot_hide_a_bare_repository(self):
        with tempfile.TemporaryDirectory() as name:
            subprocess.run(["git", "init", "-q", "--bare", name], check=True)
            with (
                patch.object(tempfile, "gettempdir", return_value=name),
                patch.dict(os.environ, {"GIT_DIR": name + "/missing"}),
                self.assertRaisesRegex(ValueError, "outside Git"),
            ):
                sim.safe_temp()

    def test_refuse_in_checkout_scratch(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            (root / ".jj").mkdir()
            with (
                patch.object(tempfile, "gettempdir", return_value=name),
                self.assertRaisesRegex(ValueError, "outside Git"),
            ):
                sim.safe_temp()

    def test_ambiguous_repository_check_is_not_permission(self):
        with tempfile.TemporaryDirectory() as name:
            failure = subprocess.CompletedProcess(
                [], 128, b"", b"fatal: not a git repository: '/missing'\n"
            )
            with (
                patch.object(tempfile, "gettempdir", return_value=name),
                patch.object(subprocess, "run", return_value=failure),
                self.assertRaisesRegex(ValueError, "could not confirm"),
            ):
                sim.safe_temp()

    def test_wrong_zip_stops_before_decoder_or_compiler(self):
        with tempfile.TemporaryDirectory() as name:
            root = Path(name)
            bad = root / "not-stock"
            bad.write_bytes(b"not the stock update")
            with (
                patch.object(
                    sim, "pinned_file", side_effect=AssertionError("decoder used")
                ),
                self.assertRaisesRegex(ValueError, "exact December"),
            ):
                sim.private_panel(root, root, bad)
            self.assertFalse((root / "panel.bin").exists())
