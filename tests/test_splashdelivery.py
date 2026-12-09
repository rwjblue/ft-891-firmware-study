"""Exercise final delivery using only fictional bytes in private test directories."""

import copy
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import splashdelivery as delivery
from ft891study import splashpair as pair
from ft891study import splashproof as proof


class PrivatePairTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.out = self.root / "out"
        self.files = {}
        self.hashes = {}
        variants = {}
        for k in ("baseline", "callsign"):
            self.files[k] = self.root / k
            self.files[k].write_bytes(k.encode())
            d, s = proof.digest((k + "-decoded").encode()), proof.digest(k.encode())
            self.hashes[k] = (d, s)
            variants[k] = {
                "decoded_sha256": d,
                "sfl_sha256": s,
                "installed_event_records": 364,
            }
        self.receipt = {
            "two_fresh_builds": True,
            "builds": [{"variants": variants}, {"variants": copy.deepcopy(variants)}],
        }
        mock = patch.object(delivery, "HASHES", self.hashes)
        mock.start()
        self.addCleanup(mock.stop)

    def test_complete_set_is_private_and_cannot_replace_an_existing_path(self):
        sha = delivery.deliver(self.out, self.files, self.receipt)
        self.assertEqual(proof.digest((self.out / "receipt.json").read_bytes()), sha)
        self.assertEqual(
            json.loads((self.out / "receipt.json").read_text()), self.receipt
        )
        self.assertEqual(
            {p.name for p in self.out.iterdir()},
            {"baseline", "callsign", "receipt.json"},
        )
        for name in self.files:
            f = self.out / name / delivery.baseline.FILENAME
            self.assertEqual(f.read_bytes(), name.encode())
            self.assertEqual(f.stat().st_mode & 0o077, 0)
        with self.assertRaisesRegex(ValueError, "existing"):
            delivery.deliver(self.out, self.files, self.receipt)

    def test_no_half_pair_or_stage_left_on_validation_or_rename_failure(self):
        with self.assertRaisesRegex(ValueError, "partial"):
            delivery.deliver(
                self.out, {"baseline": self.files["baseline"]}, self.receipt
            )
        for key, bad in (("sfl_sha256", "wrong"), ("installed_event_records", 363)):
            with (
                patch.dict(
                    self.receipt["builds"][1]["variants"]["callsign"], {key: bad}
                ),
                self.assertRaisesRegex(ValueError, "both installed"),
            ):
                first = self.receipt["builds"][0]["variants"]["callsign"]
                self.assertEqual(
                    (first["decoded_sha256"], first["sfl_sha256"]),
                    self.hashes["callsign"],
                )
                self.assertEqual(first["installed_event_records"], 364)
                delivery.deliver(self.out, self.files, self.receipt)
        with (
            patch.object(
                delivery,
                "rename_new",
                side_effect=OSError("exclusive rename unavailable"),
            ),
            self.assertRaises(OSError),
        ):
            delivery.deliver(self.out, self.files, self.receipt)
        self.files["callsign"].write_bytes(b"wrong")
        with self.assertRaisesRegex(ValueError, "changed"):
            delivery.deliver(self.out, self.files, self.receipt)
        self.assertEqual(set(self.root.iterdir()), set(self.files.values()))

    def test_racing_empty_destination_is_not_replaced(self):
        real_rename = delivery.rename_new
        other = []

        def race(fd, stage, name):
            self.out.mkdir()
            other.append(self.out.stat().st_ino)
            return real_rename(fd, stage, name)

        with (
            patch.object(delivery, "rename_new", side_effect=race),
            self.assertRaises(FileExistsError),
        ):
            delivery.deliver(self.out, self.files, self.receipt)
        self.assertEqual(list(self.out.iterdir()), [])
        self.assertEqual(self.out.stat().st_ino, other[0])

    def test_checkout_alias_and_dangling_destination_are_refused(self):
        link = self.root / "alias"
        actual = self.root / "real"
        actual.mkdir()
        (actual / ".jj").mkdir()
        link.symlink_to(actual, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "outside"):
            delivery.destination(link / "new")
        self.out.symlink_to(self.root / "missing")
        with self.assertRaisesRegex(ValueError, "existing"):
            delivery.destination(self.out)
        self.assertTrue(os.path.lexists(self.out))

    def test_both_private_arguments_required_before_output(self):
        for args in (
            ["--out", str(self.out)],
            ["--tools", "test", "--out", str(self.out)],
        ):
            proc = subprocess.run(
                [os.sys.executable, "-m", "ft891study.splashsim", *args],
                cwd=pair.ROOT,
                capture_output=True,
                check=False,
            )
            self.assertEqual(proc.returncode, 2)
            self.assertFalse(self.out.exists())
