"""Offline tests for the client-side WebAssembly FT-891 simulator & showcase site (sim/web/)."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import subprocess
import tempfile
import tomllib
import unittest
from pathlib import Path

from tests.site_contract import OFFLINE as SITE
from tests.site_contract import parse_page

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = REPO_ROOT / "sim" / "web"
BUNDLED_PATCHES = (
    "key-bus.patch.json",
    "menu-favorites.patch.json",
    "panel-relay.patch.json",
    "softkey-pages.patch.json",
    "idle-multi.patch.json",
    "profiles.patch.json",
    "quick-tune.patch.json",
    "atas-tune.patch.json",
    "build-version.patch.json",
    "dual-tx-meter.patch.json",
    "band-filters.patch.json",
    "data-wide-default.patch.json",
)


class WasmWebTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        build_task = REPO_ROOT / "mise" / "tasks" / "build-wasm"
        proc = subprocess.run(
            [str(build_task)],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"build-wasm failed:\nstdout:\n{proc.stdout}\nstderr:\n{proc.stderr}"
            )

    def test_web_assets_and_wasm_binary_present(self) -> None:
        for name in (
            "index.html",
            "mods.html",
            "simulator.html",
            "flash.html",
            "decoder.html",
            "decoder.js",
            "version_report.js",
            "radio_lock.js",
            "favicon.svg",
            "og-card.png",
            "style.css",
            "home.js",
            "mods.js",
            "app.js",
            "flash_ui.js",
            "patcher.js",
            "sfl_zip.js",
            "catalog.js",
            "supersession.js",
            "controls_meta.js",
            "sim_helpers.js",
            "walkthrough.js",
            "demo-walkthrough.mp4",
            "demo-walkthrough.webm",
            "demo-walkthrough-poster.jpg",
            "fw_cache.js",
            "build_id.js",
            "fram_backup.js",
            "wasm_api.c",
            "build_wasm.sh",
            "ft891sim.wasm",
            "test_wasm.mjs",
        ):
            path = (SITE if name.endswith(".html") else WEB_DIR) / name
            self.assertTrue(path.is_file(), f"missing {path}")

        wasm_bytes = (WEB_DIR / "ft891sim.wasm").read_bytes()
        self.assertGreater(len(wasm_bytes), 4096)
        self.assertEqual(wasm_bytes[:4], b"\x00asm")

        pages_wf = REPO_ROOT / ".github" / "workflows" / "pages.yml"
        self.assertTrue(pages_wf.is_file(), f"missing {pages_wf}")
        pages_text = pages_wf.read_text(encoding="utf-8")
        self.assertIn("sim/core/**", pages_text)
        self.assertIn("mise run build-site --force", pages_text)
        build = (REPO_ROOT / "site/build.ts").read_text(encoding="utf-8")
        self.assertIn('run("mise/tasks/build-wasm", ...force)', build)
        self.assertIn('run("mise/tasks/fetch-web-flasher", ...force)', build)
        self.assertIn('run("mise/tasks/build-changelog-index",', build)

        if (REPO_ROOT / ".jj").is_dir() and shutil.which("jj"):
            proc = subprocess.run(
                ["jj", "--no-pager", "file", "list", "--", "sim/web/ft891sim.wasm"],
                cwd=REPO_ROOT,
                capture_output=True,
                text=True,
                check=False,
            )
            tracked = proc.stdout.strip()
        else:
            tracked = subprocess.check_output(
                ["git", "ls-files", "--", "sim/web/ft891sim.wasm"],
                cwd=REPO_ROOT,
                text=True,
            ).strip()
        self.assertEqual(
            tracked,
            "",
            "sim/web/ft891sim.wasm must be built via mise run build-wasm, not committed",
        )
        ign = subprocess.run(
            ["git", "check-ignore", "--no-index", "-q", "sim/web/ft891sim.wasm"],
            cwd=REPO_ROOT,
            check=False,
        )
        self.assertEqual(
            ign.returncode, 0, "sim/web/ft891sim.wasm should be gitignored"
        )

    def test_multipage_html_entry_points_and_wasm_isolation(self) -> None:
        index_html = (SITE / "index.html").read_text(encoding="utf-8")
        mods_html = (SITE / "mods.html").read_text(encoding="utf-8")
        sim_html = (SITE / "simulator.html").read_text(encoding="utf-8")
        flash_html = (SITE / "flash.html").read_text(encoding="utf-8")
        decoder_html = (SITE / "decoder.html").read_text(encoding="utf-8")
        decoder_js = (WEB_DIR / "decoder.js").read_text(encoding="utf-8")
        home_js = (WEB_DIR / "home.js").read_text(encoding="utf-8")
        mods_js = (WEB_DIR / "mods.js").read_text(encoding="utf-8")
        flash_js = (WEB_DIR / "flash_ui.js").read_text(encoding="utf-8")

        engine_ref = tomllib.loads((REPO_ROOT / "data/891flash-web.toml").read_text())[
            "ref"
        ]

        def keyed(path: str, ref: bool = False) -> str:
            digest = hashlib.sha256((WEB_DIR / path).read_bytes()).hexdigest()
            pin = f"ref={engine_ref}&" if ref else ""
            return f"{path}?{pin}v={digest[:16]}"

        for html, entry in (
            (index_html, "home"),
            (mods_html, "mods"),
            (sim_html, "app"),
            (flash_html, "flash_ui"),
            (decoder_html, "decoder"),
        ):
            with self.subTest(entry=entry):
                flash = entry == "flash_ui"
                doc = parse_page(entry, html)
                theme, mapping, module = doc.iter("script")
                self.assertEqual(theme.attrib, {"src": "./site_theme.js"})
                self.assertEqual(mapping.attrib, {"type": "importmap"})
                self.assertEqual(
                    module.attrib,
                    {"type": "module", "src": keyed(f"./{entry}.js", flash)},
                )
                imports = json.loads(mapping.text)["imports"]
                # Every route, even indirect consumers, needs these exact keys.
                for name in ("catalog", "patch_evidence", "sha256"):
                    path = f"./{name}.js"
                    self.assertEqual(
                        imports[path], keyed(path, flash and name == "catalog")
                    )
                if flash:
                    for path in ("./patcher.js", "./mod_previews.js", "./build_id.js"):
                        self.assertEqual(
                            imports[path], keyed(path, path == "./build_id.js")
                        )

        self.assertNotIn('src="./app.js', index_html)
        self.assertIn('id="hero-video"', index_html)
        self.assertIn("./demo-walkthrough.webm", index_html)
        self.assertIn("./demo-walkthrough.mp4", index_html)
        self.assertIn("./mods.html", index_html)
        self.assertIn("./flash.html", index_html)
        self.assertIn("./simulator.html", index_html)

        self.assertNotIn('src="./app.js', mods_html)
        self.assertIn("./index.html", mods_html)
        self.assertIn("./flash.html", mods_html)
        self.assertIn("./simulator.html", mods_html)

        self.assertIn(f'id="panel-verification" data-ref="{engine_ref}"', flash_html)
        hashes = tomllib.loads((REPO_ROOT / "data/891flash-web.toml").read_text())[
            "files_sha256"
        ]
        for name, key in (("flash.js", "ENGINE"), ("transport.js", "TRANSPORT")):
            self.assertIn(f'PANEL_{key}_SHA256 = "{hashes[name]}"', flash_js)
        self.assertIn('id="btn-panel-map"', flash_html)
        for module in ("vendor/891flash/patch", "vendor/891flash/util"):
            self.assertIn(f'"./{module}.js?ref={engine_ref}"', flash_html)
        self.assertNotIn('src="./app.js', flash_html)
        self.assertIn("./index.html", flash_html)
        self.assertIn("./mods.html", flash_html)
        self.assertIn("./simulator.html", flash_html)
        self.assertIn("Franco Venturi", flash_html)
        self.assertNotIn('role="tablist"', flash_html)
        self.assertNotIn('id="decode-input"', flash_html)
        for asset in (decoder_html, decoder_js):
            for forbidden in (
                "flash_ui.js",
                "vendor/891flash",
                "fw_cache.js",
                "innerHTML",
            ):
                self.assertNotIn(forbidden, asset)

        for asset in (index_html, mods_html, sim_html, flash_html, flash_js):
            self.assertNotIn("enable-experimental-flashing", asset)
        self.assertLess(
            flash_html.index('id="setup-cat"'), flash_html.index('id="board-setup"')
        )
        self.assertRegex(flash_html, r'id="chk-dry-run"[^>]* checked')
        for control in ("chk-confirm-erase", "chk-skip-cat"):
            self.assertNotRegex(flash_html, rf'id="{control}"[^>]* checked')
            self.assertIn(f'id="{control}" autocomplete="off"', flash_html)

        self.assertIn("./index.html", sim_html)
        self.assertIn("./mods.html", sim_html)
        self.assertIn("./flash.html", sim_html)
        self.assertIn('id="mode-segmented"', sim_html)
        self.assertIn('class="mode-seg active" data-view="patched"', sim_html)
        self.assertIn('id="shared-deck"', sim_html)
        self.assertIn('id="control-inspector"', sim_html)
        self.assertIn('id="bench-tools-drawer"', sim_html)
        self.assertIn("lcd-softkey-hotspots", sim_html)
        self.assertIn('id="onboarding-stage"', sim_html)
        self.assertIn('id="onboarding-video"', sim_html)
        self.assertIn("./demo-walkthrough.webm", sim_html)
        self.assertIn("./demo-walkthrough.mp4", sim_html)
        self.assertIn("web.archive.org/web/20250531074125id_", sim_html)
        self.assertIn("Yaesu FT-891 Page (Files Tab)", sim_html)
        self.assertIn('class="yaesu-aside"', sim_html)
        self.assertIn('id="btn-onboarding-boot"', sim_html)
        self.assertIn('id="btn-setup-boot"', sim_html)
        self.assertIn('id="page-drop-overlay"', sim_html)
        self.assertIn('id="live-workbench"', sim_html)
        self.assertIn('id="missions-grid"', sim_html)
        self.assertIn('id="signal-presets"', sim_html)

        for script_text in (home_js, mods_js, flash_js, decoder_js):
            self.assertNotIn("ft891sim.wasm", script_text)
            self.assertNotIn("app.js", script_text)
        # Flasher UI handles untrusted manifests/URLs/serial replies — never use innerHTML.
        self.assertNotIn("innerHTML", flash_js)

        for html_text, expected_url in (
            (index_html, "https://ft891.n1rwj.com/"),
            (mods_html, "https://ft891.n1rwj.com/mods.html"),
            (sim_html, "https://ft891.n1rwj.com/simulator.html"),
            (flash_html, "https://ft891.n1rwj.com/flash.html"),
            (decoder_html, "https://ft891.n1rwj.com/decoder.html"),
        ):
            head = parse_page(expected_url, html_text).find("head")
            image = "https://ft891.n1rwj.com/og-card.png"
            for tag, key, name, attr, value in (
                ("link", "rel", "canonical", "href", expected_url),
                ("link", "rel", "icon", "href", "./favicon.svg"),
                ("meta", "property", "og:url", "content", expected_url),
                ("meta", "property", "og:image", "content", image),
                ("meta", "name", "twitter:card", "content", "summary_large_image"),
                ("meta", "name", "twitter:image", "content", image),
            ):
                tags = head.findall(f"{tag}[@{key}='{name}']")
                self.assertEqual([el.get(attr) for el in tags], [value], name)

    def test_html_js_dom_id_integrity(self) -> None:
        js_id_re = re.compile(
            r'(?:\$|document\.getElementById)\(\s*["\']([a-zA-Z0-9_-]+)["\']\s*\)'
        )
        pairs = (
            ("index.html", "home.js"),
            ("mods.html", "mods.js"),
            ("simulator.html", "app.js"),
            ("flash.html", "flash_ui.js"),
            ("decoder.html", "decoder.js"),
        )
        for html_name, js_name in pairs:
            doc = parse_page(html_name, (SITE / html_name).read_text(encoding="utf-8"))
            html_ids = {el.get("id") for el in doc.iter() if "id" in el.attrib}
            js_text = (WEB_DIR / js_name).read_text(encoding="utf-8")
            referenced_ids = set(js_id_re.findall(js_text))
            self.assertTrue(
                referenced_ids,
                f"expected at least one DOM ID lookup in {js_name}",
            )
            missing = sorted(referenced_ids - html_ids)
            self.assertEqual(
                missing,
                [],
                f"{js_name} references DOM ID(s) missing from {html_name}: {missing}",
            )

    def test_bundled_public_patches_have_no_stock_expect_bytes(self) -> None:
        from tools.sync_web_patches import validate_public_bundle

        patches_dir = WEB_DIR / "patches"
        docs: dict[str, dict] = {}
        for name in BUNDLED_PATCHES:
            path = patches_dir / name
            self.assertTrue(path.is_file(), f"missing bundled public patch {path}")
            data = json.loads(path.read_text(encoding="utf-8"))
            self.assertIn("targets", data)
            for board, target in data["targets"].items():
                for region in target.get("regions", []):
                    self.assertNotIn(
                        "expect",
                        region,
                        f"{name} ({board}) must not embed stock expect bytes",
                    )
            docs[name.removesuffix(".patch.json")] = data
        validate_public_bundle(docs)

    def test_sync_web_patches_validator_rejects_expect_and_collision(self) -> None:
        from tools.sync_web_patches import validate_public_bundle

        with self.assertRaisesRegex(ValueError, "expect"):
            validate_public_bundle(
                {
                    "bad": {
                        "targets": {
                            "main": {
                                "regions": [
                                    {
                                        "offset": "0x1000",
                                        "hex": "0000",
                                        "expect": "ffff",
                                    }
                                ]
                            }
                        }
                    }
                }
            )
        with self.assertRaisesRegex(ValueError, "collision"):
            validate_public_bundle(
                {
                    "p1": {
                        "targets": {
                            "main": {"regions": [{"offset": "0x40000", "hex": "1122"}]}
                        }
                    },
                    "p2": {
                        "targets": {
                            "main": {"regions": [{"offset": "0x40001", "hex": "3344"}]}
                        }
                    },
                }
            )

    def mixed_changelog(self):
        from tests.test_changelog import write_fixture
        from tools.build_changelog_index import build_changelog_index

        with tempfile.TemporaryDirectory() as tmp:
            patches = write_fixture(Path(tmp) / "patches")
            study = Path(tmp) / "study/CHANGELOG.md"
            day = study.parent / "changelog/2026-12-11"
            day.mkdir(parents=True)
            study.write_text("## 2026-12-11\n### Changed\n- Legacy flasher note.\n")
            (day / "page.toml").write_text(
                'section = "Fixed"\nsummary = "Same-day fix."\nmods = ["softkey-pages"]'
            )
            sources = [("ft-891-firmware-study", study), ("ft-891-patches", patches)]
            return build_changelog_index(sources)

    def test_mixed_changelog(self):
        from tools.build_changelog_index import build_changelog_index

        index = self.mixed_changelog()
        self.assertEqual(index, self.mixed_changelog())
        self.assertEqual(index["sources"], ["ft-891-firmware-study", "ft-891-patches"])
        self.assertEqual(index["repoVersions"], {})
        self.assertEqual(index["latestDate"], "2026-12-12")
        self.assertEqual(len(index["entries"]), 7)
        self.assertEqual(
            index["entries"][1],
            {
                "date": "2026-12-12",
                "section": "Changed",
                "source": "ft-891-patches",
                "summary": "The screen now shows which soft-key page is active.",
                "mods": ["softkey-pages"],
            },
        )
        self.assertEqual(index["entries"][2]["mods"], ["menu-favorites"])
        self.assertEqual(
            index["entries"][3]["mods"], ["menu-favorites", "softkey-pages"]
        )
        with tempfile.TemporaryDirectory() as tmp:
            archive = Path(tmp) / "CHANGELOG.md"
            archive.write_text("## 2026-12-12\n### Added\n- Legacy `quick-tune`.\n")
            sources = [("ft-891-patches", archive)]
            self.assertEqual(
                build_changelog_index(sources)["entries"][0]["mods"], ["quick-tune"]
            )
            day = archive.parent / "changelog/2026-12-12"
            day.mkdir(parents=True)
            for mod in ("no-such-mod", "panel-relay", "build-version", "recommended"):
                (day / "invalid.toml").write_text(
                    f'section = "Added"\nsummary = "Note."\nmods = ["{mod}"]'
                )
                with self.subTest(mod=mod), self.assertRaisesRegex(ValueError, mod):
                    build_changelog_index(sources)

    @unittest.skipUnless(shutil.which("node"), "node not available on PATH")
    def test_superseded_choices(self) -> None:
        subprocess.run(["node", "tests/superseded.mjs"], cwd=REPO_ROOT, check=True)

    @unittest.skipUnless(shutil.which("node"), "node not available on PATH")
    def test_version_reports(self) -> None:
        subprocess.run(["node", "tests/version_report.mjs"], cwd=REPO_ROOT, check=True)

    def test_node_wasm_dual_slot_and_patcher(self) -> None:
        node = shutil.which("node")
        if node is None:
            self.skipTest("node not available on PATH")
        proc = subprocess.run(
            [node, str(WEB_DIR / "test_wasm.mjs"), "--changelog-stdin"],
            input=json.dumps(self.mixed_changelog()),
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(
            proc.returncode,
            0,
            f"test_wasm.mjs failed:\nstdout:\n{proc.stdout}\nstderr:\n{proc.stderr}",
        )
        self.assertIn("tests passed", proc.stdout)

    def test_verify_stock_wasm_out_dir_guard_blocks_dotdot_prefix_and_symlinks(
        self,
    ) -> None:
        node = shutil.which("node")
        if node is None:
            self.skipTest("node not available on PATH")
        script = REPO_ROOT / "sim" / "tests" / "verify_stock_wasm.mjs"
        self.assertTrue(script.is_file(), f"missing {script}")
        with tempfile.TemporaryDirectory(prefix="ft891-outguard-") as tmp:
            tmp_path = Path(tmp)
            link_into_repo = tmp_path / "repo-link"
            link_into_repo.symlink_to(REPO_ROOT)
            dangling_link = tmp_path / "dangling-repo-link"
            dangling_link.symlink_to(REPO_ROOT / "nonexistent-subdir")
            out_dir = tmp_path / "out"
            out_dir.mkdir()
            bridge = out_dir / "bridge"
            bridge.symlink_to(REPO_ROOT / "sim")
            sneaky_file = out_dir / "AH065_M_V0110.bin"
            sneaky_file.symlink_to(str(bridge) + "/../leaked.bin")
            js = f"""
import assert from "node:assert/strict";
import path from "node:path";
import {{ pathToFileURL }} from "node:url";
const mod = await import(pathToFileURL({json.dumps(str(script))}).href);
const root = {json.dumps(str(REPO_ROOT))};
assert.throws(() => mod.assertSafeOutDir(root, root), /Refusing/);
assert.throws(() => mod.assertSafeOutDir(path.join(root, "..decoded"), root), /Refusing/);
assert.throws(() => mod.assertSafeOutDir(path.join({json.dumps(str(link_into_repo))}, "sub"), root), /Refusing/);
assert.throws(() => mod.assertSafeOutDir(path.join({json.dumps(str(dangling_link))}, "leaf"), root), /Refusing/);
assert.throws(() => mod.writeDecodedBinarySafe({json.dumps(str(out_dir))}, "AH065_M_V0110.bin", new Uint8Array([1]), root), /Refusing/);
const safe = mod.assertSafeOutDir(path.join({json.dumps(str(tmp_path))}, "decoded"), root);
assert.ok(safe.endsWith("decoded"));
console.log("out-dir guard ok");
"""
            proc = subprocess.run(
                [node, "--input-type=module", "-e", js],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(
                proc.returncode,
                0,
                f"out-dir guard test failed:\nstdout:\n{proc.stdout}\nstderr:\n{proc.stderr}",
            )
            self.assertIn("out-dir guard ok", proc.stdout)

    def test_web_flasher_manifest_fetcher_and_changelog_index(self) -> None:
        from tools.build_changelog_index import (
            build_changelog_index,
            parse_changelog_markdown,
        )
        from tools.fetch_web_flasher import (
            fetch_web_flasher,
            load_manifest,
            raw_file_url,
            sha256_bytes,
        )

        # Spec doc exists and is referenced from AGENTS.md and sim/README.md.
        spec_path = REPO_ROOT / "docs" / "build-version-spec.md"
        self.assertTrue(spec_path.is_file(), f"missing {spec_path}")
        self.assertIn(
            "docs/build-version-spec.md",
            (REPO_ROOT / "AGENTS.md").read_text(encoding="utf-8"),
        )
        self.assertIn(
            "docs/build-version-spec.md",
            (REPO_ROOT / "sim" / "README.md").read_text(encoding="utf-8"),
        )

        # data/891flash-web.toml stays in lockstep with FLASH_891_REF in catalog.js.
        manifest = load_manifest()
        self.assertRegex(manifest["ref"], r"^[0-9a-f]{40}$")
        catalog_text = (WEB_DIR / "catalog.js").read_text(encoding="utf-8")
        self.assertIn(
            f'export const FLASH_891_REF = "{manifest["ref"]}";', catalog_text
        )
        self.assertEqual(
            set(manifest["files_sha256"].keys()),
            {"transport.js", "flash.js", "patch.js", "util.js"},
        )
        self.assertEqual(
            raw_file_url(manifest["repo"], manifest["ref"], "flash.js"),
            f"https://raw.githubusercontent.com/{manifest['repo']}/{manifest['ref']}/cmd/891flash/web/src/flash.js",
        )

        # Generated vendor/891flash and changelog_index.json must be gitignored and untracked.
        for gen_rel in (
            "sim/web/vendor/891flash/flash.js",
            "sim/web/changelog_index.json",
        ):
            ign = subprocess.run(
                ["git", "check-ignore", "--no-index", "-q", gen_rel],
                cwd=REPO_ROOT,
                check=False,
            )
            self.assertEqual(ign.returncode, 0, f"{gen_rel} should be gitignored")
            if (REPO_ROOT / ".jj").is_dir() and shutil.which("jj"):
                proc = subprocess.run(
                    ["jj", "--no-pager", "file", "list", "--", gen_rel],
                    cwd=REPO_ROOT,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                tracked = proc.stdout.strip()
            else:
                tracked = subprocess.check_output(
                    ["git", "ls-files", "--", gen_rel],
                    cwd=REPO_ROOT,
                    text=True,
                ).strip()
            self.assertEqual(tracked, "", f"{gen_rel} must not be committed to git/jj")

        # Offline fetcher test against a temporary local fixture (valid + tampered).
        with tempfile.TemporaryDirectory(prefix="ft891-web-fetcher-") as tmp:
            tmp_path = Path(tmp)
            src_dir = tmp_path / "src"
            src_dir.mkdir()
            dest_dir = tmp_path / "dest"
            sample_files = {
                "transport.js": b"export class WebSerialTransport {}\n",
                "flash.js": b"import { sha256hex } from './patch.js'; export async function flashFirmware() { return sha256hex; }\n",
                "patch.js": b"export async function sha256hex() { return ''; }\n",
                "util.js": b"export const sleep = () => {};\n",
            }
            for fname, content in sample_files.items():
                (src_dir / fname).write_bytes(content)

            manifest_file = tmp_path / "manifest.toml"
            manifest_lines = [
                'repo = "rwjblue/891flash"',
                'ref = "' + "a" * 40 + '"',
                "[files_sha256]",
            ]
            for fname, content in sample_files.items():
                manifest_lines.append(f'"{fname}" = "{sha256_bytes(content)}"')
            manifest_file.write_text("\n".join(manifest_lines) + "\n", encoding="utf-8")

            meta = fetch_web_flasher(manifest_file, dest_dir, from_local=src_dir)
            self.assertEqual(meta["source"], "local")
            self.assertEqual(meta["ref"], "a" * 40)
            self.assertTrue((dest_dir / "flash.js").is_file())
            self.assertTrue((dest_dir / "meta.json").is_file())

            # A new engine commit changes provenance even with identical files.
            manifest_lines[1] = 'ref = "' + "b" * 40 + '"'
            manifest_file.write_text("\n".join(manifest_lines), encoding="utf-8")
            meta = fetch_web_flasher(manifest_file, dest_dir, from_local=src_dir)
            self.assertEqual(meta["ref"], "b" * 40)

            # Tampered byte must fail SHA-256 verification.
            (src_dir / "flash.js").write_bytes(b"export const tampered = true;\n")
            with self.assertRaisesRegex(ValueError, "SHA-256 mismatch"):
                fetch_web_flasher(
                    manifest_file, dest_dir, from_local=src_dir, force=True
                )

        # Offline changelog indexer test on real CHANGELOG.md + synthetic fixture.
        real_index = build_changelog_index(
            [("ft-891-firmware-study", REPO_ROOT / "CHANGELOG.md")]
        )
        self.assertEqual(real_index["schemaVersion"], 1)
        self.assertRegex(real_index["latestDate"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertGreater(len(real_index["entries"]), 0)
        self.assertIn("bundledPatches", real_index)
        self.assertIn("key-bus", real_index["bundledPatches"])
        self.assertIn("repoVersions", real_index)

        # Cross-validate createZipArchive() + buildFirmwareBundleFiles() with Python zipfile.
        node = shutil.which("node")
        if node is not None:
            import zipfile

            with tempfile.TemporaryDirectory(prefix="ft891-bundle-zip-") as tmp:
                zip_out = Path(tmp) / "bundle.zip"
                script = (
                    "import fs from 'node:fs';"
                    "import { createZipArchive } from './sfl_zip.js';"
                    "import { buildFirmwareBundleFiles } from './build_id.js';"
                    "const { entries } = buildFirmwareBundleFiles({"
                    "  code: '0CB-000003', date: '2026-12-11',"
                    "  commits: { 'ft-891-firmware-study': 'abc12345' },"
                    "  modIds: ['voltmeter'],"
                    "  boards: { main: { bytes: new Uint8Array([1,2,3,4]), baseSha256: 'aa', sha256: 'bb', modified: true, appliedPatches: ['voltmeter'] } },"
                    "  latestBackup: { bytes: new Uint8Array([0xa5, 0x5a, 0, 1]), pass2Bytes: new Uint8Array([0xa5, 0x5a, 0, 1]), sha256: 'deadbeef00', arenaUsedBytes: 0, baud: 38400, radioIdentity: 'ID0650;', capturedAt: Date.UTC(2026,11,11) },"
                    "  shareUrl: 'https://ft891.n1rwj.com/flash.html?code=0CB-000003',"
                    "});"
                    f"fs.writeFileSync({json.dumps(str(zip_out))}, createZipArchive(entries));"
                )
                proc = subprocess.run(
                    [node, "--input-type=module", "-e", script],
                    cwd=WEB_DIR,
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(proc.returncode, 0, proc.stderr)
                with zipfile.ZipFile(zip_out, "r") as zf:
                    self.assertIsNone(zf.testzip())
                    names = set(zf.namelist())
                    self.assertIn("manifest.json", names)
                    self.assertIn("README.txt", names)
                    self.assertIn("CHEAT_SHEET.txt", names)
                    self.assertIn("firmware/ft891-main-0CB-000003.bin", names)
                    self.assertIn(
                        "backup/ft891-fram-pass1-20261211-deadbeef.bin", names
                    )
                    self.assertIn(
                        "backup/ft891-fram-pass2-20261211-deadbeef.bin", names
                    )
                    manifest_doc = json.loads(zf.read("manifest.json").decode("utf-8"))
                    self.assertEqual(manifest_doc["buildCode"], "0CB-000003")
                    self.assertEqual(
                        manifest_doc["commits"]["ft-891-firmware-study"], "abc12345"
                    )
                    self.assertIn("CHEAT_SHEET.txt", manifest_doc["bundleFiles"])
                    cheat_text = zf.read("CHEAT_SHEET.txt").decode("utf-8")
                    self.assertIn("RM8;", cheat_text)
                    self.assertEqual(
                        zf.read("firmware/ft891-main-0CB-000003.bin"),
                        b"\x01\x02\x03\x04",
                    )

        synthetic_md = """# Changelog

## 2026-12-12

### Fixed
- Fix `quick-tune` TX teardown and `patches/atas-tune` settled SWR check.
- Require two verified FRAM backups before flashing.
- Internal Ghidra script cleanup unrelated to mods.
"""
        parsed = parse_changelog_markdown(
            synthetic_md, {"quick-tune", "atas-tune"}, source="test"
        )
        self.assertEqual(len(parsed), 2)
        self.assertEqual(parsed[0]["date"], "2026-12-12")
        self.assertEqual(parsed[0]["mods"], ["atas-tune", "quick-tune"])
        self.assertEqual(parsed[1]["mods"], ["*"])


if __name__ == "__main__":
    unittest.main()
