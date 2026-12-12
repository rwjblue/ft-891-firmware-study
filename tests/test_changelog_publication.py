"""Guard the Pages inputs without a network, sibling checkout or H8 tools."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools import build_changelog_index as indexer


class PublicationTests(unittest.TestCase):
    def test_pin_covers_the_shipped_bundle(self):
        revision = indexer.published_revision()
        self.assertRegex(revision, r"^[0-9a-f]{40}$")
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaisesRegex(ValueError, "web bundle changed"):
                indexer.published_revision(web_dir=root)
            pin = root / "pin.toml"
            pin.write_text('revision = "main"')
            with self.assertRaisesRegex(ValueError, "immutable"):
                indexer.published_revision(pin)

    def test_publication_requires_matching_clean_sources(self):
        revision = indexer.published_revision()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with self.assertRaisesRegex(ValueError, "expected patches checkout"):
                indexer.published_archive(root, revision)
            with patch.object(indexer, "_git_head_commit", return_value=revision):
                archive = root / "CHANGELOG.md"
                archive.touch()
                with self.assertRaisesRegex(ValueError, "expected both"):
                    indexer.published_archive(root, revision)
                (root / "changelog").mkdir()
                with patch.object(indexer.subprocess, "run") as status:
                    status.return_value.returncode = 0
                    status.return_value.stdout = b" M CHANGELOG.md"
                    with self.assertRaisesRegex(ValueError, "clean patches notes"):
                        indexer.published_archive(root, revision)
                    status.return_value.stdout = b""
                    self.assertEqual(indexer.published_archive(root, revision), archive)

    def test_pages_uses_the_pin_and_keeps_sources_outside_web(self):
        workflow = (indexer.REPO_ROOT / ".github/workflows/pages.yml").read_text()
        for trigger in (
            "changelog/**",
            "tools/changelog.py",
            "tools/build_changelog_index.py",
            "data/patches-web.toml",
        ):
            self.assertIn(f'"{trigger}"', workflow)
        self.assertIn("repository: rwjblue/ft-891-patches", workflow)
        self.assertIn("ref: ${{ steps.patches.outputs.revision }}", workflow)
        self.assertIn("path: patch-notes", workflow)
        self.assertIn(
            "mise run build-changelog-index --published-patches patch-notes", workflow
        )
        self.assertIn("path: sim/web", workflow)
