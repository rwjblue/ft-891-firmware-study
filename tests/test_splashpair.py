"""Check the splash history policy with fictional commits and source files."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import splashpair as pair


class HistoryAuditTests(unittest.TestCase):
    def test_unrelated_commits_are_listed_unaudited(self):
        for rows in (
            [("3", "0", "data/example.tsv")],
            [("-", "-", "tests/ghidra/Example.java")],
            [],
        ):
            with self.subTest(rows=rows):
                self.assertEqual(
                    pair.audit_commit("unrelated", "Another Author", "Notes", rows),
                    {
                        "id": "unrelated",
                        "author": "Another Author",
                        "subject": "Notes",
                        "changed_paths": len(rows),
                        "audited": False,
                    },
                )

    def test_text_input_updates_pass_even_with_unrelated_binary_changes(self):
        for path in ("mise.lock", "data/voltmeter-source.sha256"):
            with self.subTest(path=path):
                entry = pair.audit_commit(
                    "text",
                    "Robert Jackson",
                    "Update pins",
                    [("1", "1", path), ("-", "-", "docs/example.tsv")],
                )
                self.assertTrue(entry["audited"])
                self.assertEqual(entry["changed_paths"], 2)

    def test_binary_change_to_an_input_is_rejected(self):
        # A historical path need not exist in the current checkout.
        with self.assertRaisesRegex(ValueError, "non-text"):
            pair.audit_commit(
                "binary", "Robert Jackson", "Remove old input", [("-", "-", "c/old.c")]
            )

    def test_input_change_from_another_author_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "unexpected author"):
            pair.audit_commit(
                "other", "Another Author", "Edit source", [("2", "1", "c/example.c")]
            )

    def test_audit_uses_the_same_root_relative_globs_as_source_hashing(self):
        paths = {
            "c/example.c": True,
            "tests/h8/splash/example.s": True,
            "mise.sim.lock": True,
            "mise/tasks/panel-splash": True,
            "examples/c/example.c": False,
            "c/subdir/example.c": False,
            "examples/mise.sim.lock": False,
            "mise/tasks/test": False,
        }
        with (
            tempfile.TemporaryDirectory() as work,
            patch.object(pair, "ROOT", Path(work)),
        ):
            for name in paths:
                path = Path(work) / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text("example\n", encoding="utf-8")
            sources = pair.original_sources()

        self.assertEqual(
            set(sources), {name for name, included in paths.items() if included}
        )
        for name in paths:
            with self.subTest(name=name):
                entry = pair.audit_commit(
                    "scope", "Robert Jackson", "Edit", [("1", "0", name)]
                )
                self.assertEqual(entry["audited"], name in sources)
