"""Offline tests for the client-side WebAssembly FT-891 simulator & showcase site (sim/web/)."""

from __future__ import annotations

import json
import shutil
import subprocess
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = REPO_ROOT / "sim" / "web"
BUNDLED_PATCHES = (
    "key-bus.patch.json",
    "menu-favorites.patch.json",
    "softkey-pages.patch.json",
    "idle-multi.patch.json",
    "dual-tx-meter.patch.json",
    "band-filters.patch.json",
)


class WasmWebTests(unittest.TestCase):
    def test_web_assets_and_wasm_binary_present(self) -> None:
        for name in (
            "index.html",
            "style.css",
            "app.js",
            "patcher.js",
            "sfl_zip.js",
            "catalog.js",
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

    def test_bundled_public_patches_have_no_stock_expect_bytes(self) -> None:
        patches_dir = WEB_DIR / "patches"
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


if __name__ == "__main__":
    unittest.main()
