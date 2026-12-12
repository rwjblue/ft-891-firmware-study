"""Synthetic tests for the local YFSW023 arithmetic audit."""

import hashlib
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from tools import check_main_sum as audit


class MCUSumTests(unittest.TestCase):
    def test_issue_190(self):
        image = bytearray(0x60000)
        struct.pack_into(">I", image, 0, 0x7C8)
        n, remainder = divmod(0x03F60950 - sum(image), 255)
        image[4 : 4 + n] = bytes([255]) * n
        image[4 + n] = remainder
        self.assertEqual(
            audit.mcu_sums(image, 0x60000, 0x01FE0000, "MAIN"), (0x03F60950, 0x05F40950)
        )
        # Neither number is proof of a byte match.
        image[4] -= 1
        image[-1] += 1
        self.assertEqual(
            audit.mcu_sums(image, 0x60000, 0x01FE0000, "MAIN"), (0x03F60950, 0x05F40950)
        )
        for bad in (image[:-1], image + bytes(0x20000), bytes(len(image))):
            with self.assertRaisesRegex(ValueError, "MAIN"):
                audit.mcu_sums(bad, 0x60000, 0x01FE0000, "MAIN")

    def test_panel_pc_prediction(self):
        # Synthetic aggregate, not a reported PANEL total.
        image = bytearray(0x60000)
        struct.pack_into(">I", image, 0, 0x10F6)
        n, remainder = divmod(0x056805CC - sum(image), 255)
        image[4 : 4 + n] = bytes([255]) * n
        image[4 + n] = remainder
        self.assertEqual(
            audit.mcu_sums(image, 0x60000, 0x01FE0000, "PANEL"),
            (0x056805CC, 0x076605CC),
        )
        with self.assertRaisesRegex(ValueError, "MAIN"):
            audit.mcu_sums(image, 0x60000, 0x01FE0000, "MAIN")
        struct.pack_into(">I", image, 0, 0x7C8)
        with self.assertRaisesRegex(ValueError, "PANEL"):
            audit.mcu_sums(image, 0x60000, 0x01FE0000, "PANEL")

    def test_offsets_require_both_fingerprints(self):
        # Deliberately different parameters: the result must come from the file.
        fake = bytearray(0x90000)
        struct.pack_into("<I", fake, 0x8E6F0, 12345)
        struct.pack_into("<I", fake, 0x8E705, 0x12345678)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "fixture.zip"
            with ZipFile(path, "w") as archive:
                archive.writestr("folder/YFSW023.exe", fake)
            with self.assertRaisesRegex(ValueError, "factory ZIP"):
                audit.pc_sum_parameters(path)
            data = path.read_bytes()
            ref = {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}
            with patch.object(audit.stock, "profile", return_value={"archive": ref}):
                with self.assertRaisesRegex(ValueError, "unrecognized updater"):
                    audit.pc_sum_parameters(path)
                digest = hashlib.sha256(fake).hexdigest()
                with patch.object(audit, "UPDATER_SHA256", digest):
                    self.assertEqual(audit.pc_sum_parameters(path), (12345, 0x12345678))
