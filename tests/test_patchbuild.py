"""Spec and JSON checks with fictional data; no H8 tools or firmware required."""

import hashlib
import json
import os
import stat
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import patchbuild as p
from tests.h8.patch.verify import link_map_symbols

SPEC = """
name = "Fictional patch"
version = "0.1"
note = "Not for a radio."

[target.main]
release = "01-10"

[[target.main.place]]
address = 2
sources = ["helper.s", "routine.c"]
headers = ["c/fixture.h"]
size = 4

[[target.main.hook]]
address = 8
insn = "jsr"
symbol = "_feature"

[[target.main.bytes]]
address = 15
hex = "AB"

[target.main.symbols]
_stock = 0xff0200
"""
MAIN = b"\x80\x81\xff\xff\xff\xff\x86\x87" + bytes(range(8, 16))
PANEL = bytes(reversed(MAIN))


def component(board, image, version):
    return {
        "board": board.upper(),
        "version": version,
        "name": f"fictional-{board}.SFL",
        "decoded_bytes": len(image),
        "decoded_sha256": hashlib.sha256(image).hexdigest(),
    }


class PatchTests(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        (self.root / "c").mkdir()
        for name in ("helper.s", "routine.c", "c/fixture.h"):
            (self.root / name).touch()
        self.profile = {
            "component": [
                component("main", MAIN, "01-10"),
                component("panel", PANEL, "01-01"),
            ]
        }
        self.spec_path = self.root / "patch.toml"
        self.main = self.root / "misleading-panel-name.bin"
        self.main.write_bytes(MAIN)
        self.panel = self.root / "other-name.bin"
        self.panel.write_bytes(PANEL)

    def spec(self, text=SPEC):
        self.spec_path.write_text(text, encoding="utf-8")
        return p.read_spec(self.spec_path, profile=self.profile)

    def linked(self, spec):
        return {
            "main": [
                spec.targets["main"].places[0].region(b"code"),
                p.Region(8, b"hook"),
            ]
        }

    def test_reads_relative_sources_and_stock_symbols(self):
        target = self.spec().targets["main"]
        (place,) = target.places
        self.assertEqual(place.sources, ("helper.s", "routine.c"))
        self.assertEqual(place.headers, ("c/fixture.h",))
        self.assertEqual(place.over, "erased")
        self.assertEqual(target.symbols, {"_stock": 0xFF0200})

    def test_link_script_places_all_text_before_rodata(self):
        target = self.spec(SPEC.replace("_stock =", "SECTIONS =")).targets["main"]
        script = p.linker_script(target, [("helper.o", "routine.o")], ["hook.o"])
        self.assertIn(".place0 0x2 :", script)
        self.assertIn(".hook0 0x8 :", script)
        self.assertIn('"SECTIONS" = 0xff0200;', script)
        self.assertLess(
            script.index("routine.o(.text"), script.index("helper.o(.rodata")
        )
        self.assertIn("*(COMMON)", script)
        self.assertIn("SIZEOF(.unsupported) == 0", script)

    def test_link_map_symbols_keep_h8_elf_spelling(self):
        listing = "                0x00000040                _patch_test\n"
        self.assertEqual(link_map_symbols(listing), {"_patch_test": 0x40})

    def test_rom_sections_need_read_only_loaded_bytes(self):
        def row(name, size, flags):
            return (
                f"  3 {name} {size:08x}  00000000  00000000  00000036  2**0  {flags}\n"
            )

        p.check_rom_sections(
            "test.s", row(".text", 2, "CONTENTS, ALLOC, LOAD, READONLY, CODE")
        )
        p.check_rom_sections("test.s", row(".text.empty", 0, "ALLOC, CODE"))
        for name, flags in (
            (".rodata.writable", "CONTENTS, ALLOC, LOAD, DATA"),
            (".text.nobits", "ALLOC, READONLY, CODE"),
            (".rodata.tls", "CONTENTS, ALLOC, LOAD, READONLY, DATA, THREAD_LOCAL"),
        ):
            with (
                self.subTest(name=name),
                self.assertRaisesRegex(ValueError, "ROM bytes"),
            ):
                p.check_rom_sections("test.s", row(name, 2, flags))

    def test_hook_must_resolve_to_an_exported_symbol_inside_a_place(self):
        hooks = self.spec().targets["main"].hooks
        places = [p.Region(2, b"code")]
        for binding in ("g     F", " w    F"):
            p.check_hook_symbols(
                hooks, places, f"00000002 {binding} .place0 00000000 _feature"
            )
        for line in (
            "00000002 g       *ABS* 00000000 _feature",
            "00000002 l     F .place0 00000000 _feature",
            "00000003 g     F .place0 00000000 _feature",
            "00000006 g     F .place0 00000000 _feature",
            "00000000         *UND* 00000000 _feature",
        ):
            with (
                self.subTest(line=line),
                self.assertRaisesRegex(ValueError, "placed symbol"),
            ):
                p.check_hook_symbols(hooks, places, line)

    def test_literal_only_build_does_not_need_tools_and_can_write_inside_git(self):
        self.spec(
            SPEC.split("[[target.main.place]]")[0]
            + '[[target.main.bytes]]\naddress = 15\nhex = "ab"\n'
        )
        subprocess.run(["git", "init", "-q", self.root], check=True)
        path = self.root / "out.json"
        with (
            patch.object(p.h8cc, "binutils", side_effect=AssertionError("no H8 tools")),
            self.assertRaisesRegex(ValueError, "outside Git/jj"),
        ):
            p.build_patch(self.spec_path, path, images=[self.main])
        self.assertFalse(path.exists())
        with patch.object(
            p.h8cc, "binutils", side_effect=AssertionError("no H8 tools")
        ):
            p.build_patch(self.spec_path, path)
            with self.assertRaisesRegex(ValueError, "new output file"):
                p.build_patch(self.spec_path, path)
            with self.assertRaisesRegex(ValueError, "build input"):
                p.build_patch(self.spec_path, self.spec_path, overwrite=True)
            path.write_text("stale")
            p.build_patch(self.spec_path, path, overwrite=True)
        target = json.loads(path.read_bytes())["targets"]["main"]
        self.assertEqual(target["base_name"], "AH065_M_V0110.bin")
        self.assertEqual(target["regions"], [{"offset": "0xf", "hex": "ab"}])

    def test_bad_spec(self):
        for old, new, error in (
            ('version = "0.1"', "version = 1", "version"),
            ("target.main", "target.dsp", "unsupported target"),
            ('release = "01-10"', 'release = "00-00"', "release"),
            ("address = 2", "address = 3", "even"),
            ("address = 8", "address = 7", "even"),
            ("address = 2", "address = true", "integer"),
            ("address = 8", "address = 14", "outside"),
            ("address = 8", "address = 4", "overlap"),
            ("address = 15", "address = -1", "outside"),
            ("address = 15", "address = 16", "outside"),
            ('hex = "AB"', 'hex = "A"', "hex"),
            ('hex = "AB"', 'hex = ""', "hex"),
            ('insn = "jsr"', 'insn = "bra"', "jsr or jmp"),
            ('symbol = "_feature"', 'symbol = "_bad;"', "symbol"),
            ('symbol = "_feature"', 'symbol = "_stock"', "placed symbol"),
            ('"helper.s", "routine.c"', "", "sources"),
            ('"helper.s"', '"helper.o"', "sources"),
            ('"helper.s"', '"../helper.s"', "relative"),
            ('"helper.s"', '"/helper.s"', "relative"),
            ('"helper.s"', '"missing.s"', "missing"),
            ("size = 4", "size = 0", "size"),
            ("size = 4", 'over = "auto"', "over"),
            ("size = 4", "sizes = 4", "sizes"),
            ("_stock = 0xff0200", "_stock = 0x1000000", "24-bit"),
        ):
            with self.subTest(new=new), self.assertRaisesRegex(ValueError, error):
                self.spec(SPEC.replace(old, new))

    def test_subdir_symlink_is_not_a_source(self):
        (self.root / "alias.s").symlink_to(self.root / "helper.s")
        with self.assertRaisesRegex(ValueError, "symlink"):
            self.spec(SPEC.replace('"helper.s"', '"alias.s"'))

    def test_layout_checks_linked_lengths_and_overlap(self):
        spec = self.spec()
        with self.assertRaisesRegex(ValueError, "expected 4 bytes, got 3"):
            spec.targets["main"].places[0].region(b"bad")
        for regions, error in (
            ([p.Region(13, b"3+1!")], "outside"),
            ([p.Region(3, b"")], "empty"),
            ([p.Region(14, b"xy")], "overlap"),  # Hits the literal at 15.
            ([p.Region(4, b"abc"), p.Region(2, b"def")], "overlap"),
        ):
            with (
                self.subTest(regions=regions),
                self.assertRaisesRegex(ValueError, error),
            ):
                p.patch_document(spec, {"main": regions}, {})
        doc = p.patch_document(
            spec, {"main": [p.Region(0, b"x"), p.Region(1, b"y")]}, {}
        )
        self.assertEqual(
            [r["offset"] for r in doc["targets"]["main"]["regions"]],
            ["0x0", "0x1", "0xf"],
        )

    def test_json_without_an_image_matches_891flash_shape(self):
        spec = self.spec()
        result = p.patch_document(spec, self.linked(spec), {})
        expected = {
            **({"id": spec.root.name} if p.PATCH_ID.fullmatch(spec.root.name) else {}),
            "name": "Fictional patch",
            "version": "0.1",
            "note": "Not for a radio.",
            "targets": {
                "main": {
                    "base_name": "fictional-main.bin",
                    "base_size": 16,
                    "base_sha256": hashlib.sha256(MAIN).hexdigest(),
                    "regions": [
                        {"offset": "0x2", "hex": "636f6465"},
                        {"offset": "0x8", "hex": "686f6f6b"},
                        {"offset": "0xf", "hex": "ab"},
                    ],
                }
            },
        }
        self.assertEqual(result, expected)

    def test_image_matches_by_fingerprint_not_name_order_or_size_alone(self):
        spec = self.spec(
            SPEC
            + '\n[target.panel]\nrelease = "01-01"\n[[target.panel.bytes]]\naddress = 0\nhex = "00"\n'
        )
        self.assertEqual(
            p.read_images([self.panel, self.main], spec), {"panel": PANEL, "main": MAIN}
        )
        self.assertEqual(p.read_images([], spec), {})
        for paths, error in (
            ([self.panel], "missing.*main"),
            ([self.main, self.main], "duplicate.*main"),
        ):
            with self.subTest(paths=paths), self.assertRaisesRegex(ValueError, error):
                p.read_images(paths, spec)
        spec = self.spec()
        for wrong in (PANEL, MAIN[:-1], MAIN + b"!", b"!" + MAIN[1:]):
            self.panel.write_bytes(wrong)
            with (
                self.subTest(wrong=wrong),
                self.assertRaisesRegex(ValueError, "size and SHA-256"),
            ):
                p.read_images([self.panel], spec)

    def test_private_json_uses_original_spans_and_full_result_hash(self):
        spec = self.spec()
        images = p.read_images([self.main], spec)
        target = p.patch_document(spec, self.linked(spec), images)["targets"]["main"]
        self.assertEqual(
            [r["expect"] for r in target["regions"]], ["ffffffff", "08090a0b", "0f"]
        )
        expected = b"\x80\x81code\x86\x87hook\x0c\x0d\x0e\xab"
        self.assertEqual(target["result_sha256"], hashlib.sha256(expected).hexdigest())

    def test_erased_placement_is_checked_at_every_byte_but_stock_is_allowed(self):
        bad = MAIN[:5] + b"\xfe" + MAIN[6:]
        self.profile["component"][0] = component("main", bad, "01-10")
        self.main.write_bytes(bad)
        spec = self.spec()
        with self.assertRaisesRegex(ValueError, "not erased"):
            p.patch_document(spec, self.linked(spec), p.read_images([self.main], spec))
        spec = self.spec(SPEC.replace("size = 4", 'size = 4\nover = "stock"'))
        doc = p.patch_document(
            spec, self.linked(spec), p.read_images([self.main], spec)
        )
        self.assertEqual(doc["targets"]["main"]["regions"][0]["expect"], "fffffffe")

    def test_private_output_is_exclusive_and_not_written_in_checkouts(self):
        spec = self.spec()
        doc = p.patch_document(
            spec, self.linked(spec), p.read_images([self.main], spec)
        )
        git, worktree, jj = (self.root / name for name in ("git", "worktree", "jj"))
        subprocess.run(["git", "init", "-q", git], check=True)
        worktree.mkdir()
        (worktree / ".git").write_text("gitdir: elsewhere", encoding="utf-8")
        jj.mkdir()
        (jj / ".jj").mkdir()
        alias = self.root / "alias"
        alias.symlink_to(git, target_is_directory=True)
        for parent in (git, worktree, jj, alias):
            path = parent / "out.json"
            with (
                self.subTest(parent=parent),
                self.assertRaisesRegex(ValueError, "outside Git/jj"),
            ):
                p.write_patch(path, doc, private=True)
            self.assertFalse(path.exists())
        private = self.root / "private.json"
        p.write_patch(private, doc, private=True)
        self.assertEqual(json.loads(private.read_bytes()), doc)
        self.assertEqual(stat.S_IMODE(private.stat().st_mode), 0o600)
        dangling = self.root / "dangling.json"
        dangling.symlink_to(self.root / "absent.json")
        for existing in (private, dangling):
            with self.assertRaisesRegex(ValueError, "new output file"):
                p.write_patch(existing, doc, private=True)
        self.assertEqual(json.loads(private.read_bytes()), doc)
        self.assertFalse(dangling.exists())
        p.write_patch(private, {"new": True}, private=True, overwrite=True)
        self.assertEqual(json.loads(private.read_bytes()), {"new": True})
        self.assertEqual(stat.S_IMODE(private.stat().st_mode), 0o600)
        for unsafe in (dangling, git, git / "out.json"):
            with self.assertRaises(ValueError):
                p.write_patch(unsafe, doc, private=True, overwrite=True)
        self.assertTrue(dangling.is_symlink())

    def test_private_output_is_refused_in_an_explicit_markerless_worktree(self):
        git, tree = self.root / "metadata", self.root / "worktree"
        subprocess.run(["git", "init", "--bare", "-q", git], check=True)
        tree.mkdir()
        out = tree / "private.json"
        spec = self.spec()
        doc = p.patch_document(
            spec, self.linked(spec), p.read_images([self.main], spec)
        )
        with (
            patch.dict(os.environ, {"GIT_DIR": str(git), "GIT_WORK_TREE": str(tree)}),
            self.assertRaisesRegex(ValueError, "outside Git/jj"),
        ):
            p.write_patch(out, doc, private=True)
        self.assertFalse(out.exists())

        config = ["git", "--git-dir", git, "config"]
        subprocess.run([*config, "core.bare", "false"], check=True)
        subprocess.run([*config, "core.worktree", tree], check=True)
        with patch.dict(os.environ, {"GIT_DIR": str(git)}):
            os.environ.pop("GIT_WORK_TREE", None)
            active = subprocess.check_output(
                ["git", "rev-parse", "--show-toplevel"], text=True
            )
            self.assertEqual(Path(active.removesuffix("\n")), tree)
            with self.assertRaisesRegex(ValueError, "outside Git/jj"):
                p.write_patch(out, doc, private=True)
        self.assertFalse(out.exists())

    def test_reads_ptrs_allocations_dependencies_and_stackable_document(self):
        v2_spec = """
name = "Stackable v2 patch"
version = "0.2"
note = "Tests ptrs, allocations, requires, conflicts, and expect."
requires = ["key-bus"]
conflicts = ["modekeys"]

[allocations]
main_ram = [{ start = 0xff9020, end = 0xff9024, note = "state" }]
fram = [{ start = 0x5800, end = 0x5810, note = "persist" }]
main_slots = [{ start = 0x40000, end = 0x40010, note = "table" }]

[target.main]
release = "01-10"

[[target.main.place]]
address = 2
sources = ["helper.s"]
size = 4

[[target.main.hook]]
address = 8
insn = "jsr"
symbol = "_feature"
expect = "08090a0b"

[[target.main.ptr]]
address = 12
symbol = "_feature"
over = "erased"

[target.main.symbols]
_stock = 0xff0200
"""
        spec = self.spec(v2_spec)
        self.assertEqual(spec.requires, ("key-bus",))
        self.assertEqual(spec.conflicts, ("modekeys",))
        self.assertEqual(spec.allocations.main_ram[0].start, 0xFF9020)
        self.assertEqual(spec.allocations.fram[0].end, 0x5810)
        self.assertEqual(spec.allocations.main_slots[0].end, 0x40010)
        target = spec.targets["main"]
        self.assertEqual(len(target.ptrs), 1)
        self.assertEqual(target.ptrs[0].resolved_expect(), b"\xff\xff\xff\xff")

        script = p.linker_script(target, [("helper.o",)], ["hook.o"], ["ptr.o"])
        self.assertIn("__place0_text_end = .;", script)
        self.assertIn(".ptr0 0xc : { ptr.o(.text) }", script)

        linked = {
            "main": [
                target.places[0].region(b"code"),
                p.Region(8, b"hook", expect=b"\x08\x09\x0a\x0b"),
                p.Region(
                    12, b"\x00\x00\x00\x02", erased=True, expect=b"\xff\xff\xff\xff"
                ),
            ]
        }
        doc = p.patch_document(spec, linked, {}, stackable=True)
        self.assertEqual(doc["allocations"]["main_ram"][0]["start"], 0xFF9020)
        self.assertEqual(doc["allocations"]["fram"][0]["end"], 0x5810)
        self.assertEqual(
            doc["allocations"], p.patch_document(spec, linked, {})["allocations"]
        )
        self.assertEqual(doc["requires"], ["key-bus"])
        self.assertEqual(doc["conflicts"], ["modekeys"])
        self.assertNotIn("result_sha256", doc["targets"]["main"])
        self.assertEqual(
            [r["expect"] for r in doc["targets"]["main"]["regions"]],
            ["ffffffff", "08090a0b", "ffffffff"],
        )

        # Expect mismatch against an image must fail closed
        bad_linked = {
            "main": [
                target.places[0].region(b"code"),
                p.Region(8, b"hook", expect=b"\xde\xad\xbe\xef"),
            ]
        }
        with self.assertRaisesRegex(ValueError, "expect mismatch"):
            p.patch_document(spec, bad_linked, p.read_images([self.main], spec))
