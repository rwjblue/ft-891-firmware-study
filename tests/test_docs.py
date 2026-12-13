"""Offline checks for the Markdown conventions used by the study."""

import re
import unittest
from collections import Counter
from pathlib import Path
from urllib.parse import unquote, urlsplit

from ft891study import firmware_map
from tests.site_contract import OFFLINE, ROUTES

ROOT = Path(__file__).resolve().parents[1]


def documents():
    yield from ROOT.glob("*.md")
    for directory in ("docs", "sim", "tests/h8"):
        yield from (ROOT / directory).rglob("*.md")


def headings(path):
    # GitHub-style anchors for the simple ATX headings used in these notes.
    for title in re.findall(r"^#+ (.+)$", path.read_text(), re.MULTILINE):
        yield re.sub(r"[^\w -]", "", title.lower()).replace(" ", "-")


class DocumentationTests(unittest.TestCase):
    def test_local_links(self):
        for page in documents():
            for href in re.findall(r"\]\(([^)\s]+)\)", page.read_text()):
                link = urlsplit(href)
                if link.scheme or link.netloc:
                    continue
                target = page.parent / unquote(link.path) if link.path else page
                with self.subTest(page=str(page.relative_to(ROOT)), href=href):
                    self.assertTrue(target.exists(), "missing local link target")
                    if link.fragment and target.suffix == ".md":
                        self.assertIn(unquote(link.fragment), set(headings(target)))

    def test_website_reading_links(self):
        prefix = "https://github.com/rwjblue/ft-891-firmware-study/blob/main/"
        self.assertEqual({page.name for page in OFFLINE.glob("*.html")}, ROUTES)
        for name in sorted(ROUTES):
            page = OFFLINE / name
            for href in re.findall(r'href="([^"]+)"', page.read_text()):
                if href.startswith(prefix):
                    with self.subTest(page=page.name, href=href):
                        target = unquote(urlsplit(href.removeprefix(prefix)).path)
                        self.assertTrue((ROOT / target).is_file())

    def test_study_commands(self):
        tasks = ROOT / "mise/tasks"
        for page in documents():
            if page.name == "CHANGELOG.md":  # Historical invocations stay historical.
                continue
            with self.subTest(page=str(page.relative_to(ROOT))):
                for command in re.finditer(
                    r"mise ((?:-E [\w-]+ )*)run ([\w-]+)( -- )?", page.read_text()
                ):
                    envs, task, separator = command.groups()
                    for env in re.findall(r"-E ([\w-]+)", envs):
                        self.assertTrue((ROOT / f"mise.{env}.toml").is_file(), env)
                    self.assertTrue((tasks / task).is_file(), command[0])
                    self.assertIsNone(separator, f"Pass flags directly: {command[0]}")

    def test_evidence_table_tracks_live_maps(self):
        status = (ROOT / "docs/status.md").read_text().splitlines()
        for board in firmware_map.load_all():
            counts = Counter(row.evidence for row in board.rows)
            label = f"**{board.board} {board.version}**"
            values = [f"{counts[tag]:,}" for tag in firmware_map.EVIDENCE]
            row = " | ".join([label, *values, f"{len(board.rows):,}"])
            self.assertIn(
                f"| {row} |", status, "Update docs/status.md from study progress"
            )
