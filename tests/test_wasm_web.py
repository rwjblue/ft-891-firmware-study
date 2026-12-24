"""Offline tests for the client-side WebAssembly FT-891 simulator & showcase site (site/web/)."""

from __future__ import annotations

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = REPO_ROOT / "site" / "web"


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

    def test_generated_web_assets_and_firmware_bundle(self) -> None:
        # Generated vendor/891flash and changelog_index.json must be gitignored and untracked.
        for gen_rel in (
            "site/web/vendor/891flash/flash.js",
            "site/web/changelog_index.json",
            "site/web/menu_bus_data.js",
            "site/web/mod_guides_data.js",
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
