"""Original fixtures for the fixed source-link checks; no target input bytes."""

import unittest
from unittest.mock import patch

from ft891study import splashcallsign as title
from ft891study import splashproof as proof


class SourceLinkTests(unittest.TestCase):
    def test_only_one_fixed_display_contribution_per_section(self):
        part = proof.Section(40, b"fake", frozenset({"READONLY", "CODE"}))
        row = " .draw 0x28 0x4 draw.o\n"
        with (
            patch.object(title, "OWNERS", {".draw": "draw.o"}),
            patch.object(title, "LAYOUT", {".draw": (40, 4, proof.digest(part.data))}),
        ):
            title.check_map({".draw": part}, row)
            for mapping in (
                row + row,
                row.replace("draw.o", "other.o"),
                row.replace("0x4", "0x5"),
            ):
                with self.assertRaisesRegex(ValueError, "map contribution"):
                    title.check_map({".draw": part}, mapping)
            for wrong in (
                proof.Section(40, b"fake", frozenset({"DATA", "READONLY"})),
                proof.Section(40, b"FAKE", part.flags),
            ):
                with self.assertRaises(ValueError):
                    title.check_map({".draw": wrong}, row)
            with self.assertRaisesRegex(ValueError, "unexpected"):
                title.check_map({".draw": part, ".extra": part}, row)

    def test_fixed_layout_keeps_text_art_and_original_lifetimes_separate(self):
        from ft891study.splashbaseline import bounds

        edges = bounds(title.LAYOUT, 0x60000)
        code = [(a, z) for a, z, n in edges if title.OWNERS[n] != "tiles.o"]
        data = [(a, z) for a, z, n in edges if title.OWNERS[n] == "tiles.o"]
        self.assertEqual(sum(z - a for a, z in code), 364)
        self.assertEqual(sum(z - a for a, z in data), 40)
        self.assertTrue(
            all(
                any(
                    lo <= a < z <= hi
                    for lo, hi in (
                        (0x219C, 0x21C4),
                        (0x21C4, 0x22A2),
                        (0x22DC, 0x2300),
                        (0x2300, 0x2324),
                        (0x5B88, 0x5B98),
                        (0x5BA6, 0x5BBA),
                    )
                )
                for a, z in code
            )
        )
        self.assertEqual(data, [(0x1FDC, 0x1FE0), (0x9F70, 0x9F7B), (0x9F7C, 0x9F95)])
