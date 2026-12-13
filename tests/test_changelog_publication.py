"""Guard the Pages inputs without a network, sibling checkout or H8 tools."""

import os
import subprocess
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

    def test_preview_serves_only_a_successful_full_build_on_loopback(self):
        preview = indexer.REPO_ROOT / "mise/tasks/sim-web"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            build = root / "mise/tasks/build-site"
            build.parent.mkdir(parents=True)
            server = root / "python3"
            for command in (build, server):
                command.write_text('#!/bin/sh\necho "$*" >> calls\n')
                command.chmod(0o755)
            calls = root / "calls"
            env = {**os.environ, "PATH": f"{root}:{os.environ['PATH']}"}
            for args, force, port in [
                ([], "", 8892),
                (["--port", "9001", "--build"], "--force", 9001),
            ]:
                calls.write_text("")
                subprocess.run(
                    [preview, *args], cwd=root, env=env, check=True, capture_output=True
                )
                self.assertEqual(
                    calls.read_text().splitlines(),
                    [
                        force,
                        f"-m http.server {port} --bind 127.0.0.1 --directory site/dist",
                    ],
                )
            calls.unlink()
            build.write_text("#!/bin/sh\nexit 1\n")
            failed = subprocess.run(
                [preview], cwd=root, env=env, capture_output=True, check=False
            )
            self.assertNotEqual(failed.returncode, 0)
            self.assertFalse(calls.exists())

    def test_pages_uses_the_pin_and_keeps_sources_outside_web(self):
        workflow = (indexer.REPO_ROOT / ".github/workflows/pages.yml").read_text()
        for trigger in (
            "changelog/**",
            "tools/changelog.py",
            "tools/build_changelog_index.py",
            "data/patches-web.toml",
            "data/891flash-web.toml",
            "site/**",
            ".npmrc",
            "package.json",
            "package-lock.json",
            "tsconfig.json",
            "mise/tasks/setup",
            "tools/sync_web_modules.mjs",
            "tools/sync_web_patches.py",
            "tests/site_contract.py",
            "mise/tasks/build-site",
        ):
            self.assertIn(f'"{trigger}"', workflow)
        self.assertIn("repository: rwjblue/ft-891-patches", workflow)
        self.assertIn("ref: ${{ steps.patches.outputs.revision }}", workflow)
        self.assertIn("path: patch-notes", workflow)
        self.assertEqual(workflow.count("mise run setup"), 1)
        self.assertLess(workflow.index("mise run setup"), workflow.index("id: patches"))
        setup = (indexer.REPO_ROOT / "mise/tasks/setup").read_text()
        self.assertIn("npm ci --ignore-scripts --no-audit --no-fund", setup)
        build = "mise run build-site --force --published-patches patch-notes"
        self.assertLess(workflow.index("path: patch-notes"), workflow.index(build))
        self.assertLess(
            workflow.index(build), workflow.index("actions/upload-pages-artifact")
        )
        self.assertEqual(workflow.count("actions/upload-pages-artifact"), 1)
        self.assertEqual(
            [
                line.strip()
                for line in workflow.splitlines()
                if line.strip().startswith("path:")
            ],
            ["path: patch-notes", "path: site/dist"],
        )
