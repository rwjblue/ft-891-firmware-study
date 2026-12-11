"""Offline unit tests for ft891study.patchsim (no Yaesu firmware required)."""

import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from ft891study import patchsim as ps


def _profile(main_bytes):
    return {
        "component": [
            {
                "board": "MAIN",
                "version": "01-10",
                "name": "fictional-main.SFL",
                "decoded_bytes": len(main_bytes),
                "decoded_sha256": hashlib.sha256(main_bytes).hexdigest(),
            }
        ]
    }


class PatchSimTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.base = bytes(b"\x00" * 0x100 + b"\xff" * 0x100)
        self.profile = _profile(self.base)

    def _make_patch(self, name, toml_body):
        d = self.root / name
        d.mkdir()
        (d / "entry.s").write_text(".h8300sx\n.text\n.global _fn\n_fn:\n\trts\n")
        (d / "patch.toml").write_text(toml_body)
        return d

    def test_read_stack_spec_parses_ptr_and_metadata(self):
        d = self._make_patch(
            "consumer",
            'name = "Consumer"\nversion = "0.1"\nnote = "Test"\n'
            'requires = ["bus"]\nconflicts = ["other"]\n'
            "[[allocations.main_ram]]\nstart = 0xff9000\nend = 0xff9004\n"
            "[[allocations.fram]]\nstart = 0x5800\nend = 0x5804\n"
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.place]]\naddress = 0x120\nsources = ["entry.s"]\nover = "erased"\n'
            '[[target.main.ptr]]\naddress = 0x100\nsymbol = "_fn"\nover = "erased"\n',
        )
        spec = ps.read_stack_spec(d, profile=self.profile)
        self.assertEqual(spec.id, "consumer")
        self.assertEqual(spec.requires, ("bus",))
        self.assertEqual(spec.conflicts, ("other",))
        self.assertEqual(len(spec.allocations), 2)
        self.assertEqual(len(spec.targets["main"].ptrs), 1)
        self.assertEqual(spec.targets["main"].ptrs[0].address, 0x100)

    def test_validate_stack_metadata_rejects_missing_req_conflicts_and_alloc_overlap(
        self,
    ):
        bus = ps.read_stack_spec(
            self._make_patch(
                "bus",
                'name = "Bus"\nversion = "0.1"\nnote = "Test"\n'
                "[[allocations.main_ram]]\nstart = 0xff9000\nend = 0xff9004\n"
                '[target.main]\nrelease = "01-10"\n'
                '[[target.main.place]]\naddress = 0x120\nsources = ["entry.s"]\nover = "erased"\n',
            ),
            profile=self.profile,
        )
        cons = ps.read_stack_spec(
            self._make_patch(
                "cons",
                'name = "Cons"\nversion = "0.1"\nnote = "Test"\n'
                'requires = ["bus"]\nconflicts = ["bad"]\n'
                "[[allocations.main_ram]]\nstart = 0xff9004\nend = 0xff9008\n"
                '[target.main]\nrelease = "01-10"\n'
                '[[target.main.place]]\naddress = 0x140\nsources = ["entry.s"]\nover = "erased"\n',
            ),
            profile=self.profile,
        )
        bad = ps.read_stack_spec(
            self._make_patch(
                "bad",
                'name = "Bad"\nversion = "0.1"\nnote = "Test"\n'
                '[target.main]\nrelease = "01-10"\n'
                '[[target.main.place]]\naddress = 0x160\nsources = ["entry.s"]\nover = "erased"\n',
            ),
            profile=self.profile,
        )
        overlap = ps.read_stack_spec(
            self._make_patch(
                "overlap",
                'name = "Overlap"\nversion = "0.1"\nnote = "Test"\n'
                "[[allocations.main_ram]]\nstart = 0xff9002\nend = 0xff9006\n"
                '[target.main]\nrelease = "01-10"\n'
                '[[target.main.place]]\naddress = 0x180\nsources = ["entry.s"]\nover = "erased"\n',
            ),
            profile=self.profile,
        )
        ps.validate_stack_metadata((bus, cons))
        with self.assertRaisesRegex(ValueError, "requires missing patch"):
            ps.validate_stack_metadata((cons,))
        with self.assertRaisesRegex(ValueError, "conflicts with"):
            ps.validate_stack_metadata((bus, cons, bad))
        with self.assertRaisesRegex(ValueError, "allocation overlap in main_ram"):
            ps.validate_stack_metadata((bus, overlap))

    def test_apply_regions_detects_overlaps_and_non_erased_bytes(self):
        r1 = ps.AppliedRegion("p1", "place", 0x100, b"\x54\x70", True)
        r2 = ps.AppliedRegion("p2", "ptr", 0x104, b"\x00\x04\x01\x00", True)
        patched = ps.apply_regions("main", self.base, (r1, r2))
        self.assertEqual(patched[0x100:0x102], b"\x54\x70")
        self.assertEqual(patched[0x104:0x108], b"\x00\x04\x01\x00")

        # Overlapping flash region must fail
        r_dup = ps.AppliedRegion("p3", "ptr", 0x106, b"\x00\x04\x02\x00", True)
        with self.assertRaisesRegex(ValueError, "flash overlap"):
            ps.apply_regions("main", self.base, (r1, r2, r_dup))

        # over = "erased" on non-0xFF stock bytes must fail
        r_non_erased = ps.AppliedRegion("p4", "place", 0x20, b"\x54\x70", True)
        with self.assertRaisesRegex(ValueError, "not erased"):
            ps.apply_regions("main", self.base, (r_non_erased,))

    def test_inject_stubs_encodes_jmp_and_protects_patched_regions(self):
        r1 = ps.AppliedRegion("p1", "hook", 0x10, b"\x5a\x04\x01\x00", False)
        out = ps.inject_stubs(self.base, {0x20: 0x060124}, (r1,))
        self.assertEqual(out[0x20:0x24], bytes([0x5A, 0x06, 0x01, 0x24]))

        with self.assertRaisesRegex(ValueError, "collides with patch"):
            ps.inject_stubs(self.base, {0x10: 0x060124}, (r1,))

    def test_compose_stack_supports_bytes_only_patch_without_linking(self):
        d = self._make_patch(
            "bytesonly",
            'name = "Bytes Only"\nversion = "0.1"\nnote = "Test"\n'
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.bytes]]\naddress = 0x10\nhex = "5470"\n',
        )
        res = ps.compose_stack(
            [d],
            {"main": self.base},
            bindir=Path("/nonexistent-bindir"),
            profile=self.profile,
        )
        self.assertEqual(res.images["main"][0x10:0x12], b"\x54\x70")
        self.assertEqual(len(res.regions["main"]), 1)
        self.assertEqual(res.regions["main"][0].kind, "bytes")

    def _make_json_patch(self, filename, regions, *, base=None):
        img = self.base if base is None else base
        p = self.root / filename
        p.write_text(
            json.dumps(
                {
                    "name": "JSON Test Patch",
                    "version": "1.0",
                    "note": "Offline unit test",
                    "targets": {
                        "main": {
                            "base_name": "fictional-main.bin",
                            "base_size": len(img),
                            "base_sha256": hashlib.sha256(img).hexdigest(),
                            "regions": regions,
                        }
                    },
                }
            )
        )
        return p

    def test_read_and_compose_json_patch_alongside_toml_patch(self):
        toml_dir = self._make_patch(
            "bytesonly",
            'name = "Bytes Only"\nversion = "0.1"\nnote = "Test"\n'
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.bytes]]\naddress = 0x10\nhex = "5470"\n',
        )
        jp = self._make_json_patch(
            "ft891_testmod.patch.json",
            [
                {"offset": "0x20", "expect": "00000000", "hex": "5a000180"},
                {"offset": "0x180", "expect": "ffff", "hex": "5470"},
            ],
        )
        spec = ps.read_stack_spec(jp)
        self.assertEqual(spec.id, "ft891_testmod")
        self.assertEqual(len(spec.targets["main"].edits), 2)
        self.assertEqual(spec.targets["main"].edits[0].expect, b"\x00\x00\x00\x00")

        res = ps.compose_stack(
            [toml_dir, jp],
            {"main": self.base},
            bindir=Path("/nonexistent-bindir"),
            profile=self.profile,
        )
        self.assertEqual(res.images["main"][0x10:0x12], b"\x54\x70")
        self.assertEqual(res.images["main"][0x20:0x24], b"\x5a\x00\x01\x80")
        self.assertEqual(res.images["main"][0x180:0x182], b"\x54\x70")

    def test_json_patch_rejects_expect_mismatch_and_flash_overlap(self):
        bad_expect = self._make_json_patch(
            "bad_expect.patch.json",
            [{"offset": "0x20", "expect": "deadbeef", "hex": "5a000180"}],
        )
        with self.assertRaisesRegex(ValueError, "do not match expect"):
            ps.compose_stack(
                [bad_expect],
                {"main": self.base},
                bindir=Path("/nonexistent-bindir"),
                profile=self.profile,
            )

        bad_len = self._make_json_patch(
            "bad_len.patch.json",
            [{"offset": "0x20", "expect": "0000", "hex": "5a000180"}],
        )
        with self.assertRaisesRegex(ValueError, "expect length must match hex length"):
            ps.read_stack_spec(bad_len)

        toml_dir = self._make_patch(
            "collide_toml",
            'name = "Collide"\nversion = "0.1"\nnote = "Test"\n'
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.bytes]]\naddress = 0x22\nhex = "1234"\n',
        )
        jp = self._make_json_patch(
            "collide_json.patch.json",
            [{"offset": "0x20", "expect": "00000000", "hex": "5a000180"}],
        )
        with self.assertRaisesRegex(ValueError, "flash overlap"):
            ps.compose_stack(
                [toml_dir, jp],
                {"main": self.base},
                bindir=Path("/nonexistent-bindir"),
                profile=self.profile,
            )

    def test_toml_bytes_expect_enforced_in_compose_stack(self):
        bad_toml = self._make_patch(
            "bad_toml_expect",
            'name = "Bad TOML expect"\nversion = "0.1"\nnote = "Test"\n'
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.bytes]]\naddress = 0x20\nhex = "5470"\nexpect = "ffff"\n',
        )
        with self.assertRaisesRegex(ValueError, "do not match expect"):
            ps.compose_stack(
                [bad_toml],
                {"main": self.base},
                bindir=Path("/nonexistent-bindir"),
                profile=self.profile,
            )

        good_toml = self._make_patch(
            "good_toml_expect",
            'name = "Good TOML expect"\nversion = "0.1"\nnote = "Test"\n'
            '[target.main]\nrelease = "01-10"\n'
            '[[target.main.bytes]]\naddress = 0x20\nhex = "5470"\nexpect = "0000"\n',
        )
        res = ps.compose_stack(
            [good_toml],
            {"main": self.base},
            bindir=Path("/nonexistent-bindir"),
            profile=self.profile,
        )
        self.assertEqual(res.images["main"][0x20:0x22], b"\x54\x70")


if __name__ == "__main__":
    unittest.main()
