"""Offline tests for the client-side WebAssembly FT-891 simulator & showcase site (sim/web/)."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = REPO_ROOT / "sim" / "web"
BUNDLED_PATCHES = (
    "key-bus.patch.json",
    "menu-favorites.patch.json",
    "softkey-pages.patch.json",
    "idle-multi.patch.json",
    "profiles.patch.json",
    "quick-tune.patch.json",
    "atas-tune.patch.json",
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
            "favicon.svg",
            "og-card.png",
            "style.css",
            "home.js",
            "mods.js",
            "app.js",
            "patcher.js",
            "sfl_zip.js",
            "catalog.js",
            "controls_meta.js",
            "sim_helpers.js",
            "walkthrough.js",
            "demo-walkthrough.mp4",
            "demo-walkthrough.webm",
            "demo-walkthrough-poster.jpg",
            "fw_cache.js",
            "wasm_api.c",
            "build_wasm.sh",
            "ft891sim.wasm",
            "test_wasm.mjs",
        ):
            path = WEB_DIR / name
            self.assertTrue(path.is_file(), f"missing {path}")

        wasm_bytes = (WEB_DIR / "ft891sim.wasm").read_bytes()
        self.assertGreater(len(wasm_bytes), 4096)
        self.assertEqual(wasm_bytes[:4], b"\x00asm")

        pages_wf = REPO_ROOT / ".github" / "workflows" / "pages.yml"
        self.assertTrue(pages_wf.is_file(), f"missing {pages_wf}")
        pages_text = pages_wf.read_text(encoding="utf-8")
        self.assertIn("sim/core/**", pages_text)
        self.assertIn("mise run build-wasm", pages_text)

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
        index_html = (WEB_DIR / "index.html").read_text(encoding="utf-8")
        mods_html = (WEB_DIR / "mods.html").read_text(encoding="utf-8")
        sim_html = (WEB_DIR / "simulator.html").read_text(encoding="utf-8")
        home_js = (WEB_DIR / "home.js").read_text(encoding="utf-8")
        mods_js = (WEB_DIR / "mods.js").read_text(encoding="utf-8")

        self.assertIn('src="./home.js"', index_html)
        self.assertNotIn('src="./app.js"', index_html)
        self.assertIn('id="hero-video"', index_html)
        self.assertIn("./demo-walkthrough.webm", index_html)
        self.assertIn("./demo-walkthrough.mp4", index_html)
        self.assertIn("./mods.html", index_html)
        self.assertIn("./simulator.html", index_html)

        self.assertIn('src="./mods.js"', mods_html)
        self.assertNotIn('src="./app.js"', mods_html)
        self.assertIn("./index.html", mods_html)
        self.assertIn("./simulator.html", mods_html)

        self.assertIn('src="./app.js"', sim_html)
        self.assertIn("./index.html", sim_html)
        self.assertIn("./mods.html", sim_html)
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

        for script_text in (home_js, mods_js):
            self.assertNotIn("ft891sim.wasm", script_text)
            self.assertNotIn("app.js", script_text)

        for html_text, expected_url in (
            (index_html, "https://ft891.n1rwj.com/"),
            (mods_html, "https://ft891.n1rwj.com/mods.html"),
            (sim_html, "https://ft891.n1rwj.com/simulator.html"),
        ):
            self.assertIn(f'<link rel="canonical" href="{expected_url}" />', html_text)
            self.assertIn(
                f'<meta property="og:url" content="{expected_url}" />', html_text
            )
            self.assertIn(
                '<meta property="og:image" content="https://ft891.n1rwj.com/og-card.png" />',
                html_text,
            )
            self.assertIn(
                '<meta name="twitter:card" content="summary_large_image" />',
                html_text,
            )
            self.assertIn(
                '<meta name="twitter:image" content="https://ft891.n1rwj.com/og-card.png" />',
                html_text,
            )
            self.assertIn('href="./favicon.svg"', html_text)

    def test_html_js_dom_id_integrity(self) -> None:
        id_attr_re = re.compile(r'\bid="([^"]+)"')
        js_id_re = re.compile(
            r'(?:\$|document\.getElementById)\(\s*["\']([a-zA-Z0-9_-]+)["\']\s*\)'
        )
        pairs = (
            ("index.html", "home.js"),
            ("mods.html", "mods.js"),
            ("simulator.html", "app.js"),
        )
        for html_name, js_name in pairs:
            html_ids = set(
                id_attr_re.findall((WEB_DIR / html_name).read_text(encoding="utf-8"))
            )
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

    def test_node_wasm_dual_slot_and_patcher(self) -> None:
        node = shutil.which("node")
        if node is None:
            self.skipTest("node not available on PATH")
        proc = subprocess.run(
            [node, str(WEB_DIR / "test_wasm.mjs")],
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


if __name__ == "__main__":
    unittest.main()
