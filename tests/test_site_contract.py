"""Prove the site checker detects bad output without changing the served tree."""

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from tests import site_contract as site


class SiteContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        subprocess.run([site.REPO / "mise/tasks/build-wasm"], cwd=site.REPO, check=True)
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        for name in site.ASSETS:
            dest = cls.root / name
            dest.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(site.WEB / name, dest)
        pages, _ = site.reference_pages(cls.root)
        for name, html in pages.items():
            (cls.root / name).write_text(html)
        index = site.changelog.build_changelog_index(
            [("ft-891-firmware-study", site.REPO / "CHANGELOG.md")]
        )
        (cls.root / site.INDEX).write_text(json.dumps(index, sort_keys=True))

    def test_clean_offline_copy(self):
        self.assertEqual(site.check_site(self.root).keys(), site.ASSETS)

    def test_semantics_ignore_layout_not_content(self):
        def parsed(html):
            return list(
                site.semantics(site.parse_page("fixture", "<!doctype html>" + html))
            )

        before = parsed('<p lang="en" id="example">Two words</p>')
        self.assertEqual(
            before, parsed('<p id="example" lang="en">\n Two    words </p>')
        )
        self.assertNotEqual(before, parsed('<p lang="en" id="example">Changed</p>'))
        self.assertNotEqual(parsed("<pre>a b</pre>"), parsed("<pre>a  b</pre>"))

    def test_reject_malformed_markup(self):
        for html in ('<script src="./site_theme.js"/>', "<div></span>", "<div>"):
            with (
                self.subTest(html=html),
                self.assertRaisesRegex(ValueError, "invalid HTML"),
            ):
                site.parse_page("fixture", "<!doctype html>" + html)

    def test_writer_pin_needs_both_metadata_and_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            writer = root / site.VENDOR
            writer.mkdir(parents=True)
            module = writer / "example.js"
            module.write_text("// fixture")
            pin = {
                "ref": "a" * 40,
                "repo": "example/test",
                "files_sha256": {module.name: site.sha256(module)},
            }
            meta = writer / "meta.json"
            expected = {**pin, "source": "remote", "unpinned": False}
            for change in ({"unpinned": True}, {"ref": "b" * 40}):
                meta.write_text(json.dumps({**expected, **change}))
                with self.assertRaisesRegex(ValueError, "writer metadata"):
                    site.check_writer(root, pin)
            meta.write_text(json.dumps(expected))
            self.assertEqual(
                site.check_writer(root, pin),
                {site.VENDOR + module.name: site.sha256(module)},
            )
            module.write_text("// damaged")
            with self.assertRaisesRegex(ValueError, "writer SHA-256"):
                site.check_writer(root, pin)

    def test_reject_drift(self):
        cases = [
            ("index.html", 'id="hero-video"', 'id="missing"', "DOM IDs"),
            (
                "index.html",
                'https://github.com/rwjblue"',
                '#ecosystem"',
                "N1RWJ nav badge",
            ),
            (
                "index.html",
                "<strong>Robert Jackson</strong>",
                "<strong>Other</strong>",
                "Overview byline",
            ),
            ("flash.html", "Built on <a", "Powered by <a", "Flash engine credit"),
            ("mods.html", "./mods.js?v=", "./mods.js?v=0", "stale module entry"),
            ("mods.html", "./style.css?ui=", "./style.css?ui=0", "expected"),
            ("index.html", "./sha256.js?v=", "./sha256.js?v=0", "stale import map"),
            ("flash.html", "./catalog.js?ref=", "./catalog.js?ref=old", "import map"),
            (
                "flash.html",
                'id="chk-skip-cat"',
                'id="chk-skip-cat" checked',
                "chk-skip-cat",
            ),
            ("index.html", "./recovery.html", "./lost.html", "bad local target"),
            ("decoder.html", 'id="decode-clear"', 'id="decode-input"', "duplicate IDs"),
            (site.INDEX, '"repoVersions":', '"stale":', "repoVersions"),
            ("catalog.js", "FLASH_891_REF", "stale", "SHA-256"),
            (
                "mods.html",
                'aria-controls="catalog-grid"',
                'aria-controls="missing"',
                "aria-controls",
            ),
            (
                "recovery.html",
                'id="if-programming-fails"',
                'id="lost"',
                "if-programming-fails",
            ),
        ]
        for page, old, new, error in cases:
            with self.subTest(page=page, old=old):
                path = self.root / page
                original = path.read_text()
                self.assertIn(old, original)
                try:
                    path.write_text(original.replace(old, new, 1))
                    with self.assertRaisesRegex(ValueError, error):
                        site.check_site(self.root)
                finally:
                    path.write_text(original)

    def test_theme_must_block_before_styles(self):
        path = self.root / "recovery.html"
        original = path.read_text()
        script = '<script src="./site_theme.js"></script>'
        try:
            path.write_text(
                original.replace(script, "").replace("</head>", script + "</head>")
            )
            with self.assertRaisesRegex(ValueError, "theme before CSS"):
                site.check_site(self.root)
        finally:
            path.write_text(original)

    def test_only_expected_files(self):
        extra = self.root / "leftover.html"
        self.addCleanup(extra.unlink)
        extra.write_text("stale")
        with self.assertRaisesRegex(ValueError, "extra .*leftover.html"):
            site.check_site(self.root)
