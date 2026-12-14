"""Offline tests for the client-side WebAssembly FT-891 simulator & showcase site (sim/web/)."""

from __future__ import annotations

import json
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
            "decoder.js",
            "version_report.js",
            "radio_lock.js",
            "favicon.svg",
            "og-card.png",
            "og-mods.png",
            "og-simulator.png",
            "og-flash.png",
            "og-decoder.png",
            "og-recovery.png",
            "og-how-the-radio-works.png",
            "og-how-we-studied-it.png",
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
            "manual_pdf.js",
            "fram_backup.js",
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

    def test_bundled_public_patches_have_no_stock_expect_bytes(self) -> None:
        from tools.sync_web_patches import BUNDLED_PATCH_IDS, validate_public_bundle

        patches_dir = WEB_DIR / "patches"
        self.assertCountEqual(
            (f"{patch_id}.patch.json" for patch_id in BUNDLED_PATCH_IDS),
            (path.name for path in patches_dir.glob("*.patch.json") if path.is_file()),
        )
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
            [node, str(WEB_DIR / "test_wasm.mjs")],
            stdin=subprocess.DEVNULL,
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

    def test_generated_web_assets_and_firmware_bundle(self) -> None:
        # Generated vendor/891flash and changelog_index.json must be gitignored and untracked.
        for gen_rel in (
            "sim/web/vendor/891flash/flash.js",
            "sim/web/changelog_index.json",
            "sim/web/mod_guides_data.js",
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
                    self.assertIn("OPERATOR_MANUAL.pdf", names)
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
                    pdf_bytes = zf.read("OPERATOR_MANUAL.pdf")
                    self.assertTrue(pdf_bytes.startswith(b"%PDF-1.4\n"))
                    self.assertTrue(pdf_bytes.endswith(b"%%EOF\n"))
                    self.assertIn(b"0CB-000003", pdf_bytes)
                    self.assertEqual(
                        zf.read("firmware/ft891-main-0CB-000003.bin"),
                        b"\x01\x02\x03\x04",
                    )


if __name__ == "__main__":
    unittest.main()
