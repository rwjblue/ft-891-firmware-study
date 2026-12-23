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
BUNDLED_PATCHES = (
    "key-bus.patch.json",
    "display-bus.patch.json",
    "badge-bus.patch.json",
    "s-meter-hold.patch.json",
    "swr-hold.patch.json",
    "lifecycle-bus.patch.json",
    "function-pages.patch.json",
    "scratch-bus.patch.json",
    "swr-meter.patch.json",
    "swr-replay.patch.json",
    "swr-sweep.patch.json",
    "tx-bus.patch.json",
    "menu-favorites.patch.json",
    "mode-select.patch.json",
    "panel-relay.patch.json",
    "softkey-pages.patch.json",
    "shift-multi.patch.json",
    "profiles.patch.json",
    "quick-tune.patch.json",
    "atas-tune.patch.json",
    "cat-atas-tune.patch.json",
    "cat-dvs-upload.patch.json",
    "cessb.patch.json",
    "cw-decode.patch.json",
    "build-version.patch.json",
    "dual-tx-meter.patch.json",
    "band-filters.patch.json",
    "band-key.patch.json",
    "data-wide-default.patch.json",
    "dsp-idle.patch.json",
    "dynamic-power.patch.json",
    "menu-bus.patch.json",
    "true-ipo.patch.json",
    "voice-memory-repeat.patch.json",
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

    def test_sync_catalog_aliases(self) -> None:
        from tools.sync_web_patches import format_patch_json, sync_catalog_metadata

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "catalog.js"
            path.write_text((WEB_DIR / "catalog.js").read_text())
            doc = json.loads(
                (WEB_DIR / "patches/menu-favorites.patch.json").read_text()
            )
            original = path.read_text()

            def sync(check_only=True):
                return sync_catalog_metadata(
                    {doc["id"]: doc},
                    {doc["id"]: format_patch_json(doc)},
                    path,
                    check_only=check_only,
                )

            self.assertFalse(sync())
            doc["aliases"] = ["old-menu", "older_menu"]
            self.assertTrue(sync())
            self.assertEqual(path.read_text(), original)
            self.assertTrue(sync(False))
            self.assertFalse(sync())
            synced = path.read_text()
            self.assertIn('    aliases: ["old-menu", "older_menu"],', synced)
            # An alias-only edit must be detected even when the pin is current.
            path.write_text(synced.replace("older_menu", "stale-menu"))
            self.assertTrue(sync())
            self.assertTrue(sync(False))
            del doc["aliases"]
            self.assertTrue(sync(False))
            self.assertEqual(path.read_text(), original)

    def test_sync_catalog_dsp_dat_overhead(self) -> None:
        from tools.sync_web_patches import (
            compute_dsp_dat_overhead,
            format_patch_json,
            sync_catalog_metadata,
        )

        # Every bundled DSP patch in site/web/patches/ must match catalog.js dspDatOverhead.
        catalog_text = (WEB_DIR / "catalog.js").read_text(encoding="utf-8")
        dsp_docs: dict[str, dict] = {}
        rendered: dict[str, str] = {}
        for patch_path in sorted((WEB_DIR / "patches").glob("*.patch.json")):
            doc = json.loads(patch_path.read_text(encoding="utf-8"))
            overhead = compute_dsp_dat_overhead(doc)
            if overhead is not None:
                patch_id = doc["id"]
                dsp_docs[patch_id] = doc
                rendered[patch_id] = format_patch_json(doc)
                self.assertIn(f"    dspDatOverhead: {overhead},\n", catalog_text)
        self.assertGreaterEqual(len(dsp_docs), 3)
        self.assertEqual(compute_dsp_dat_overhead(dsp_docs["dsp-idle"]), 360)
        self.assertEqual(compute_dsp_dat_overhead(dsp_docs["cat-dvs-upload"]), 1384)
        self.assertEqual(compute_dsp_dat_overhead(dsp_docs["cessb"]), 2696)

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "catalog.js"
            path.write_text(catalog_text, encoding="utf-8")
            self.assertFalse(
                sync_catalog_metadata(dsp_docs, rendered, path, check_only=True)
            )
            # Stale dspDatOverhead must be detected and corrected automatically.
            stale = catalog_text.replace(
                "dspDatOverhead: 360,", "dspDatOverhead: 999,", 1
            )
            path.write_text(stale, encoding="utf-8")
            self.assertTrue(
                sync_catalog_metadata(dsp_docs, rendered, path, check_only=True)
            )
            self.assertTrue(
                sync_catalog_metadata(dsp_docs, rendered, path, check_only=False)
            )
            self.assertEqual(path.read_text(encoding="utf-8"), catalog_text)

    def test_sync_rejects_ambiguous_patch_names(self) -> None:
        from tools.sync_web_patches import validate_aliases

        catalog = (WEB_DIR / "catalog.js").read_text()
        for aliases in (
            None,
            "old",
            [1],
            ["Bad"],
            ["*"],
            ["old", "old"],
            ["self"],
            ["other"],
            ["shared"],
            ["voltmeter"],
            ["swr-plot"],
        ):
            docs = {"self": {"aliases": aliases}, "other": {"aliases": ["shared"]}}
            with (
                self.subTest(aliases=aliases),
                self.assertRaisesRegex(ValueError, "alias"),
            ):
                validate_aliases(docs, catalog)

    def test_sync_rejects_profiles_without_function_pages(self) -> None:
        from tools.sync_web_patches import validate_public_bundle

        with self.assertRaisesRegex(
            ValueError, "profiles: missing bundled dependency function-pages"
        ):
            validate_public_bundle({"profiles": {"requires": ["function-pages"]}})

    def test_idle_multi_evidence_limits_issue_70_to_the_original_trial(self) -> None:
        from tools.sync_web_patches import render_local_evidence_block

        doc = {
            "id": "idle-multi",
            "version": "0.3.0",
            "testing": {
                "status": "issue",
                "note": "F + turn beeped and dismissed preview; plain MULTI had no visible WDH response (#70).",
            },
        }

        def evidence(version: str) -> str:
            return render_local_evidence_block(
                {"idle-multi": {**doc, "version": version}}
            )

        for version in ("0.2.0", "0.3.0"):
            self.assertIn('status: "cpu"', evidence(version))
        for version in ("0.1.0", "0.4.0"):
            self.assertIn("#70", evidence(version))
        doc["testing"]["note"] = "New finding"
        self.assertIn("New finding", evidence("0.3.0"))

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
        # Bundled dat-l2 DSP patches require CS4270 + ["02-05"] hardware_guard and zero expect/collisions
        valid_dsp = {
            "hardware_guard": {"codec": "CS4270", "compatible_versions": ["02-05"]},
            "targets": {
                "dsp": {
                    "format": "dat-l2",
                    "sections": [{"address": "0x11834d24", "hex": "00e00100"}],
                    "regions": [{"offset": "0x11815000", "hex": "00000000"}],
                }
            },
        }
        validate_public_bundle({"dsp-ok": valid_dsp})
        with self.assertRaisesRegex(ValueError, "hardware_guard"):
            validate_public_bundle(
                {
                    "dsp-no-guard": {
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": "0x11834d24", "hex": "00e00100"}
                                ],
                            }
                        }
                    }
                }
            )
        with self.assertRaisesRegex(ValueError, "CS4270"):
            validate_public_bundle(
                {
                    "dsp-bad-codec": {
                        "hardware_guard": {
                            "codec": "TLV320",
                            "compatible_versions": ["02-05"],
                        },
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": "0x11834d24", "hex": "00e00100"}
                                ],
                            }
                        },
                    }
                }
            )
        with self.assertRaisesRegex(ValueError, "02-05"):
            validate_public_bundle(
                {
                    "dsp-bad-ver": {
                        "hardware_guard": {
                            "codec": "CS4270",
                            "compatible_versions": ["02-04"],
                        },
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": "0x11834d24", "hex": "00e00100"}
                                ],
                            }
                        },
                    }
                }
            )
        with self.assertRaisesRegex(ValueError, "DSP L2 byte collision"):
            validate_public_bundle(
                {
                    "dsp-a": valid_dsp,
                    "dsp-b": {
                        "hardware_guard": {
                            "codec": "CS4270",
                            "compatible_versions": ["02-05"],
                        },
                        "targets": {
                            "dsp": {
                                "format": "dat-l2",
                                "sections": [
                                    {"address": "0x11834d24", "hex": "11223344"}
                                ],
                            }
                        },
                    },
                }
            )
        # Reject l2_unloaded_low [0x11800000, 0x11802000) for both sections and regions
        for bad_target, needle in (
            (
                {
                    "format": "dat-l2",
                    "sections": [{"address": "0x11801000", "hex": "00e00100"}],
                },
                "writable L2 bounds",
            ),
            (
                {
                    "format": "dat-l2",
                    "regions": [{"offset": "0x11801ffc", "hex": "00000000"}],
                },
                "writable L2 RAM",
            ),
            # Reject loose offset/address/data aliases
            (
                {
                    "format": "dat-l2",
                    "sections": [{"offset": "0x11834d24", "hex": "00e00100"}],
                },
                "address",
            ),
            (
                {
                    "format": "dat-l2",
                    "sections": [{"address": "0x11834d24", "data": "00e00100"}],
                },
                "hex",
            ),
            (
                {
                    "format": "dat-l2",
                    "regions": [{"address": "0x11815000", "hex": "00000000"}],
                },
                "offset",
            ),
            (
                {
                    "format": "dat-l2",
                    "regions": [{"offset": "0x11815000", "data": "00000000"}],
                },
                "hex",
            ),
        ):
            with (
                self.subTest(bad_target=bad_target),
                self.assertRaisesRegex(ValueError, needle),
            ):
                validate_public_bundle(
                    {
                        "dsp-bad": {
                            "hardware_guard": {
                                "codec": "CS4270",
                                "compatible_versions": ["02-05"],
                            },
                            "targets": {"dsp": bad_target},
                        }
                    }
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
