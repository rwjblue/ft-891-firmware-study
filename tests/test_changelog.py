"""Shared offline contract examples for the two FT-891 checkouts."""

import tempfile
import unittest
from pathlib import Path

from tools.changelog import read_fragments, render

MODS = {"softkey-pages", "menu-favorites"}
EXAMPLE = """section = "Changed"
summary = "The screen now shows which soft-key page is active."
mods = ["softkey-pages"]
"""


def write_fixture(root):
    archive = root / "CHANGELOG.md"
    day = root / "changelog/2026-12-12"
    day.mkdir(parents=True)
    archive.write_text(
        "## 2026-12-12\n### Fixed\n- Legacy [link](docs.md) for `patches/menu-favorites`.\n"
        "  Keep this continuation.\n\n## 2026-12-10\n### Added\n- Older `softkey-pages` note.\n"
    )
    (day / "page.toml").write_text(EXAMPLE + 'links = ["https://example.org/pull/1"]\n')
    (day / "both.toml").write_text(
        'section = "Fixed"\nsummary = "Both keys work."\nmods = ["menu-favorites", "softkey-pages"]'
    )
    (day / "everyone.toml").write_text(
        'section = "Added"\nsummary = "All operators."\nmods = ["*"]'
    )
    (day / "docs.toml").write_text(
        'section = "Changed"\nsummary = "Flasher docs for `softkey-pages`."\nmods = []'
    )
    return archive


class ChangelogTests(unittest.TestCase):
    def test_render(self):
        with tempfile.TemporaryDirectory() as tmp:
            archive = write_fixture(Path(tmp))
            self.assertEqual(
                render(archive, MODS),
                """# Changelog

## 2026-12-12

### Added

- All operators.

### Changed

- Flasher docs for `softkey-pages`.
- The screen now shows which soft-key page is active. <https://example.org/pull/1>

### Fixed

- Legacy [link](docs.md) for `patches/menu-favorites`.
  Keep this continuation.

- Both keys work.

## 2026-12-10

### Added

- Older `softkey-pages` note.
""",
            )

    def test_reject_bad_notes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            day = root / "changelog/2026-12-12"
            day.mkdir(parents=True)
            path = day / "example.toml"
            for invalid in (
                EXAMPLE.replace("Changed", "Other"),
                EXAMPLE.split("summary")[0] + "mods = []",
                'section = "Fixed"\nsummary = "  "\nmods = []',
                EXAMPLE.split("mods")[0],
                EXAMPLE + 'source = "other"',
                EXAMPLE + 'links = "https://example.org/pull/1"',
                EXAMPLE + 'links = ["bad"]',
                *[
                    EXAMPLE.replace('["softkey-pages"]', value)
                    for value in (
                        '"*"',
                        "[1]",
                        '["unknown"]',
                        '["patches/softkey-pages"]',
                        '["softkey-pages", "softkey-pages"]',
                        '["*", "softkey-pages"]',
                    )
                ],
            ):
                with (
                    self.subTest(invalid=invalid),
                    self.assertRaisesRegex(ValueError, "example.toml"),
                ):
                    path.write_text(invalid)
                    read_fragments(root, MODS)
            path.write_text(EXAMPLE)
            for name in ("2026-02-29", "20261212", "2026-1-01"):
                bad = day.rename(day.with_name(name))
                with self.subTest(name=name), self.assertRaisesRegex(ValueError, name):
                    read_fragments(root, MODS)
                bad.rename(day)
