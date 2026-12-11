"""Offline tests for the client-side WebAssembly FT-891 simulator demo (sim/web/)."""

from __future__ import annotations

import shutil
import subprocess
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = REPO_ROOT / "sim" / "web"


class WasmWebTests(unittest.TestCase):
    def test_web_assets_and_wasm_binary_present(self) -> None:
        for name in (
            "index.html",
            "style.css",
            "app.js",
            "patcher.js",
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
