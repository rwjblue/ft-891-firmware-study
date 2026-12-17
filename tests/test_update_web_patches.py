"""Offline publication batches using synthetic public patches and local Git remotes."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path

from tools.sync_web_patches import BUNDLED_PATCH_IDS, format_patch_json

ROOT = Path(__file__).resolve().parents[1]
PINS = "data/patches-web.toml"
HISTORY = "data/firmware-distributions"
WEB = "site/web"
SELECTABLE = ("atas-tune", "band-filters")
AUTOMATIC = {
    "build-version": "BUILD_VERSION_SHA256",
    "panel-relay": "PANEL_RELAY_SHA256",
}


def git(root: Path, *args: str) -> str:
    return subprocess.check_output(
        [
            "git",
            "-c",
            "user.name=Batch Fixture",
            "-c",
            "user.email=fixture@example.invalid",
            "-c",
            "commit.gpgSign=false",
            "-c",
            "core.hooksPath=/dev/null",
            *args,
        ],
        cwd=root,
        text=True,
    ).strip()


def write(root: Path, path: str, text: str) -> None:
    target = root / path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")


def commit(root: Path, message: str) -> str:
    git(root, "add", "-A")
    git(root, "commit", "-qm", message)
    return git(root, "rev-parse", "HEAD")


def sha256(data: str) -> str:
    return hashlib.sha256(data.encode()).hexdigest()


def bundle_sha256(root: Path) -> str:
    return sha256(
        "".join(
            f"{sha256(path.read_text())}  patches/{path.name}\n"
            for path in sorted((root / WEB / "patches").glob("*.patch.json"))
        )
    )


class UpdateWebPatchesTests(unittest.TestCase):
    def setUp(self) -> None:
        temp = tempfile.TemporaryDirectory(prefix="ft891-batch-fixture-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.patches = self.root / "public-patches"
        self.patches.mkdir()
        git(self.patches, "init", "-q", "--initial-branch=main")
        for patch_id in BUNDLED_PATCH_IDS:
            self.patch(patch_id)
        self.patch_note("Initial patches.")
        self.pin = commit(self.patches, "Initial patches")
        self.base = self.root / "published-study"
        self.base.mkdir()
        git(self.base, "init", "-q", "--initial-branch=main")
        write(self.base, ".gitignore", "/node_modules\n/site/web/mod_guides_data.js\n")
        write(self.base, "package.json", '{"type":"module"}\n')
        (self.base / "node_modules").symlink_to(
            ROOT / "node_modules", target_is_directory=True
        )
        for path in (
            "tools/build-changelog-index.ts",
            "tools/build-mod-guides.ts",
            "tools/changelog.ts",
            "tools/firmware-distribution.ts",
            "tools/sync_web_patches.py",
            "tools/toml.ts",
            f"{WEB}/distribution_recipe.js",
            f"{WEB}/build_code_v2.js",
            *(f"data/mods/{patch_id}.toml" for patch_id in SELECTABLE),
        ):
            write(self.base, path, (ROOT / path).read_text())
        for patch_id in BUNDLED_PATCH_IDS:
            write(
                self.base, f"{WEB}/patches/{patch_id}.patch.json", self.patch(patch_id)
            )
        write(
            self.base,
            PINS,
            f'bundle_revision = "{self.pin}"\nrevision = "{self.pin}"\n'
            f'bundle_sha256 = "{bundle_sha256(self.base)}"\n',
        )
        entries = {}
        for patch_id in BUNDLED_PATCH_IDS:
            raw = (self.base / WEB / f"patches/{patch_id}.patch.json").read_text()
            entries[patch_id] = (
                f'  {{\n    id: "{patch_id}",\n    version: "1.0.0",\n'
                f"    bitIndex: {BUNDLED_PATCH_IDS.index(patch_id)},\n"
                '    requires: [], conflicts: [],\n    source: { type: "local",\n'
                f'      url: "./patches/{patch_id}.patch.json",\n'
                f'      sha256: "{sha256(raw)}",\n    }},\n  }},\n'
            )
        write(
            self.base,
            f"{WEB}/catalog.js",
            f'export const PATCHES_REPO_BASE = "https://github.com/rwjblue/ft-891-patches/blob/{self.pin}";\n'
            "export const PATCH_CATALOG = [\n"
            + "".join(entries[patch_id] for patch_id in SELECTABLE)
            + "];\nexport const PATCH_BY_ID = {};\nexport const DISTRIBUTION_PRESETS = [];\n"
            + "export const GRID_PROVIDERS = [\n"
            + "".join(
                entries[p]
                for p in BUNDLED_PATCH_IDS
                if p not in SELECTABLE + tuple(AUTOMATIC)
            )
            + "];\n",
        )
        pins = "".join(
            f'const {name} = "{sha256(self.patch(patch_id))}";\n'
            for patch_id, name in AUTOMATIC.items()
        )
        write(
            self.base,
            f"{WEB}/patcher.js",
            pins + "export const STOCK_FINGERPRINTS = {};\n"
            "export const automaticMainPatchUrl = id => `./patches/${id}.patch.json?sha256=${"
            'id === "build-version" ? BUILD_VERSION_SHA256 : PANEL_RELAY_SHA256}`;\n',
        )
        write(
            self.base, f"{WEB}/build_id.js", "export const BUILD_VERSION_SLOTS = {};\n"
        )
        write(
            self.base,
            f"{WEB}/patch_evidence.js",
            "// local-evidence:start\n// local-evidence:end\n",
        )
        write(
            self.base,
            "changelog/2026-01-01/fixture.toml",
            'section = "Added"\naudience = "developer"\nsummary = "Fixture."\n',
        )
        subprocess.run(
            ["node", "tools/firmware-distribution.ts", "--write"],
            cwd=self.base,
            check=True,
            capture_output=True,
        )
        self.original_history = (self.base / HISTORY / "1.json").read_bytes()
        self.base_head = commit(self.base, "Publish initial distribution")
        self.study = self.root / "study"
        git(self.root, "clone", "-q", str(self.base), str(self.study))
        (self.study / "node_modules").symlink_to(
            ROOT / "node_modules", target_is_directory=True
        )
        # Stand in only for the upstream compiler. The study uses its real sync,
        # digest, distribution and notes validation tools against the local clones.
        write(
            self.root,
            "bin/mise",
            '#!/bin/sh\nset -eu\n[ "$1 $2 $3 $4 $6" = "-E h8 run build-patch --out" ]\ncp "$5.json" "$7"\n',
        )
        (self.root / "bin/mise").chmod(0o755)

    def patch(
        self,
        patch_id: str,
        *,
        version: str = "1.0.0",
        byte: str = "aa",
        offset: int | None = None,
    ) -> str:
        if offset is None:
            offset = BUNDLED_PATCH_IDS.index(patch_id)
        raw = format_patch_json(
            {
                "id": patch_id,
                "version": version,
                "targets": {"main": {"regions": [{"offset": offset, "hex": byte}]}},
            }
        )
        spec = f"patches/{patch_id}/patch.toml"
        write(self.patches, spec, f'version = "{version}"\n')
        write(self.patches, f"{spec}.json", raw)
        return raw

    def patch_note(self, summary: str, mod: str = "atas-tune") -> None:
        write(
            self.patches,
            "changelog/2026-01-01/patch.toml",
            f'section = "Changed"\naudience = "operator"\nsummary = "{summary}"\nmods = ["{mod}"]\n',
        )

    def batch(
        self,
        *,
        rev: str | None = None,
        dry_run: bool = False,
        coordination: str = "clear",
    ) -> subprocess.CompletedProcess:
        return subprocess.run(
            [
                "node",
                "--input-type=module",
                "-e",
                """
                import { updateWebPatches, checkCompetingPublications } from './tools/update-web-patches.ts';
                const [repository, studyRemote, patchesRemote, revision, dryRun, coordination] = process.argv.slice(1);
                try {
                  await updateWebPatches({ repository, studyRemote, patchesRemote, revision: revision || undefined,
                    dryRun: dryRun === 'True', checkOpenPullRequests: cwd => checkCompetingPublications(cwd, url => {
                      if (url.includes('/files?')) {
                        if (coordination === 'failed') throw new Error('fixture: API request failed');
                        return [[coordination === 'conflict' ? { filename: 'renamed.json',
                          previous_filename: 'data/firmware-distributions/2.json' } : { filename: 'README.md' }]];
                      }
                      return [[{ number: 123, html_url: 'https://github.com/example/study/pull/123' }]];
                    }) });
                } catch (error) { console.error(error.message); process.exitCode = 1; }
            """,
                str(self.study),
                str(self.base),
                str(self.patches),
                rev or "",
                str(dry_run),
                coordination,
            ],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
            env={**os.environ, "PATH": f"{self.root / 'bin'}:{os.environ['PATH']}"},
        )

    def batch_ok(self, **kwargs) -> str:
        result = self.batch(**kwargs)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        return result.stdout

    def assert_clean(self) -> None:
        self.assertEqual(
            git(self.study, "status", "--porcelain", "--untracked-files=all"), ""
        )
        self.assertEqual(git(self.study, "rev-parse", "HEAD"), self.base_head)
        self.assertEqual(git(self.study, "rev-parse", "origin/main"), self.base_head)
        self.assertFalse((self.study / WEB / "changelog_index.json").exists())
        self.assertFalse((self.study / WEB / "mod_guides_data.js").exists())

    def test_dry_run_and_batch_update_pins_evidence_automatic_components_and_one_snapshot(
        self,
    ) -> None:
        self.patch("atas-tune", version="1.1.0", byte="bb")
        commit(self.patches, "Change one selectable patch")
        automatic = self.patch("panel-relay", version="2.0.0", byte="cc")
        self.patch_note("The selectable patch changed.")
        self.patch("unbundled", offset=255)
        selected = commit(
            self.patches, "Change automatic panel patch and add an unintegrated mod"
        )
        source_file = "patches/atas-tune/patch.toml.json"
        write(self.patches, source_file, "Dirty local source, not part of main.\n")
        report = self.batch_ok(dry_run=True)
        for expected in (
            "would change",
            "atas-tune: 1.0.0 -> 1.1.0",
            "panel-relay: 1.0.0 -> 2.0.0",
            "review integration: unbundled",
            "Distribution 2 proposed",
        ):
            self.assertIn(expected, report)
        self.assert_clean()

        self.assertIn("Prepared unstaged changes", self.batch_ok())
        self.assertEqual(
            (self.patches / source_file).read_text(),
            "Dirty local source, not part of main.\n",
        )
        self.assertEqual(git(self.patches, "rev-parse", "HEAD"), selected)
        pin = tomllib.loads((self.study / PINS).read_text())
        self.assertEqual(
            pin,
            {
                "revision": selected,
                "bundle_revision": selected,
                "bundle_sha256": bundle_sha256(self.study),
            },
        )
        self.assertIn(selected, (self.study / WEB / "catalog.js").read_text())
        self.assertIn('version: "1.1.0"', (self.study / WEB / "catalog.js").read_text())
        self.assertIn(
            'id: "atas-tune", version: "1.1"',
            (self.study / WEB / "patch_evidence.js").read_text(),
        )
        self.assertIn(sha256(automatic), (self.study / WEB / "patcher.js").read_text())
        self.assertFalse((self.study / WEB / "patches/unbundled.patch.json").exists())
        snapshots = sorted((self.study / HISTORY).glob("*.json"))
        self.assertEqual([path.name for path in snapshots], ["1.json", "2.json"])
        self.assertEqual(snapshots[0].read_bytes(), self.original_history)
        snapshot = json.loads(snapshots[1].read_text())
        self.assertEqual(
            snapshot["provenance"]["panel-relay"]["sha256"], sha256(automatic)
        )
        self.assertEqual(git(self.study, "diff", "--cached", "--name-only"), "")
        before = {path: path.stat().st_mtime_ns for path in snapshots}
        self.assertIn(
            "exact batch is already prepared", self.batch_ok(coordination="conflict")
        )
        self.assertEqual({path: path.stat().st_mtime_ns for path in snapshots}, before)

    def test_short_merged_ref_notes_and_metadata_do_not_consume_a_revision(
        self,
    ) -> None:
        self.patch("atas-tune", version="1.1.0")
        self.patch_note("Notes and metadata only.")
        selected = commit(self.patches, "Update notes and version metadata")
        self.patch("band-filters", byte="dd")
        commit(self.patches, "Later merged firmware change")
        report = self.batch_ok(rev=selected[:12], coordination="conflict")
        self.assertIn("Distribution 1 unchanged", report)
        self.assertFalse((self.study / HISTORY / "2.json").exists())
        self.assertIn(selected, (self.study / PINS).read_text())
        commit(self.study, "Publish metadata-only update locally")
        self.assertIn("Already up to date", self.batch_ok(rev=selected))
        self.assertEqual(git(self.study, "status", "--porcelain"), "")

    def test_bad_unmerged_and_older_refs_do_not_modify_the_checkout(self) -> None:
        git(self.patches, "checkout", "-qb", "unmerged")
        self.patch("atas-tune", byte="bb")
        unmerged = commit(self.patches, "Unmerged change")
        git(self.patches, "checkout", "-q", "main")
        for rev, diagnostic in (
            ("HEAD", "requires a full or short commit SHA"),
            (unmerged, "not merged"),
            ("f" * 40, "not an unambiguous commit SHA"),
        ):
            with self.subTest(rev=rev):
                result = self.batch(rev=rev)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(diagnostic, result.stderr)
                self.assert_clean()
        self.patch("atas-tune", byte="cc")
        commit(self.patches, "Merged change")
        self.batch_ok()
        commit(self.study, "Record pending batch")
        result = self.batch(rev=self.pin)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("does not descend from the current pin", result.stderr)
        self.assertEqual(git(self.study, "status", "--porcelain"), "")

    def test_coordination_and_failed_validation_leave_no_partial_update(self) -> None:
        self.patch("atas-tune", byte="bb")
        commit(self.patches, "Change selectable patch")
        for coordination, diagnostic in (
            ("conflict", "Coordinate distribution publication order"),
            ("failed", "Could not check open study PRs"),
        ):
            with self.subTest(coordination=coordination):
                result = self.batch(coordination=coordination)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(diagnostic, result.stderr)
                self.assert_clean()
        self.patch_note("An unpublished mod note.", "unbundled")
        commit(self.patches, "Add note with an unknown mod ID")
        result = self.batch()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unknown mod IDs: ['unbundled']", result.stderr)
        self.assert_clean()
        self.patch("atas-tune", offset=BUNDLED_PATCH_IDS.index("band-filters"))
        commit(self.patches, "Add an overlapping patch")
        result = self.batch()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("flash byte collision", result.stderr)
        self.assert_clean()
        (self.patches / "patches/atas-tune/patch.toml").unlink()
        commit(self.patches, "Remove a configured patch upstream")
        result = self.batch()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Missing configured patch manifests: atas-tune", result.stderr)
        self.assert_clean()

    def test_local_edits_and_stale_study_base_are_not_overwritten(self) -> None:
        self.patch("atas-tune", byte="bb")
        commit(self.patches, "Change selectable patch")
        write(self.study, f"{WEB}/patch_evidence.js", "Local evidence edit.\n")
        result = self.batch()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("has local edits", result.stderr)
        self.assertEqual(
            (self.study / WEB / "patch_evidence.js").read_text(),
            "Local evidence edit.\n",
        )
        self.assertFalse((self.study / HISTORY / "2.json").exists())
        git(self.study, "restore", f"{WEB}/patch_evidence.js")
        write(self.study, f"{HISTORY}/2.json", "Local snapshot.\n")
        result = self.batch()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("refusing to overwrite", result.stderr)
        self.assertEqual(
            (self.study / HISTORY / "2.json").read_text(), "Local snapshot.\n"
        )
        (self.study / HISTORY / "2.json").unlink()
        write(self.base, "README.md", "Updated study target.\n")
        commit(self.base, "Advance study main")
        result = self.batch()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("behind origin/main", result.stderr)
        self.assert_clean()
