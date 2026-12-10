"""Lint fictional maps without opening a decoded image or going online."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from ft891study import firmware_map, stock

HEADER = "address\tsize\tkind\tname\tevidence\tsource\tnote"
COMPONENT = {
    "board": "MAIN",
    "version": "00-01",
    "decoded_bytes": 128,
    "decoded_sha256": "a" * 64,
}


def row(
    address="0x10",
    size="8",
    kind="code",
    name="example",
    evidence="cpu",
    source="example.md",
    note="",
):
    return "\t".join((address, size, kind, name, evidence, source, note))


class MapLintTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "study"
        self.root.mkdir()
        (self.root / "example.md").touch()
        (self.root.parent / "outside.md").touch()
        profile = patch.object(
            stock, "profile", return_value={"component": [COMPONENT]}
        )
        profile.start()
        self.addCleanup(profile.stop)

    def write_table(self, name, *rows, header=HEADER):
        table = self.root / name
        table.parent.mkdir(exist_ok=True)
        table.write_text("\n".join((header, *rows)) + "\n", encoding="utf-8")
        return table

    def load(self, *rows, header=HEADER, name="MAIN-00-01.tsv"):
        return firmware_map.load(
            self.write_table(name, *rows, header=header), root=self.root
        )

    def test_filename_selects_decoded_component(self):
        table = self.load(row())
        self.assertEqual(table.board, "MAIN")
        self.assertEqual(table.version, "00-01")
        self.assertEqual(table.decoded_bytes, 128)
        self.assertEqual(table.decoded_sha256, COMPONENT["decoded_sha256"])
        for name in ("MAIN-00-02.tsv", "PANEL-00-01.tsv"):
            with (
                self.subTest(name=name),
                self.assertRaisesRegex(ValueError, "component"),
            ):
                self.load(row(), name=name)

    def test_header_and_column_count(self):
        with self.assertRaisesRegex(ValueError, r"\.tsv:1: .*header"):
            self.load(row(), header=HEADER.replace("evidence", "proof"))
        for line in (row().removesuffix("\t"), row() + "\textra", ""):
            with (
                self.subTest(line=line),
                self.assertRaisesRegex(ValueError, r"\.tsv:2: .*columns"),
            ):
                self.load(line)

    def test_field_formats(self):
        for field, values in (
            ("address", ("10", "0xA", "0x-1", "0x")),
            ("size", ("0", "-1", "0x8", "8.0")),
            ("kind", ("text", "CODE", "")),
            ("name", ("Example", "1example", "some-example", "")),
            ("evidence", ("simulator", "CPU", "")),
        ):
            for value in values:
                with (
                    self.subTest(field=field, value=value),
                    self.assertRaisesRegex(ValueError, field),
                ):
                    self.load(row(**{field: value}))

    def test_sort_order(self):
        first = row("0x8", "2", name="first")
        outer = row("0x10", "16", name="outer")
        inner = row("0x10", "8", name="inner")
        point = row("0x10", "", name="point")
        self.assertEqual(len(self.load(first, outer, inner, point).rows), 4)
        for a, b in ((outer, first), (inner, outer), (point, inner)):
            with self.subTest(a=a, b=b), self.assertRaisesRegex(ValueError, "sort"):
                self.load(a, b)

    def test_duplicate_names_and_spans(self):
        with self.assertRaisesRegex(ValueError, "duplicate name"):
            self.load(row(), row("0x20"))
        for size in ("8", ""):
            with (
                self.subTest(size=size),
                self.assertRaisesRegex(ValueError, "duplicate address and size"),
            ):
                self.load(row(size=size), row(size=size, name="other"))

    def test_merges_independently_sorted_board_tables_in_address_order(self):
        self.write_table(
            "MAIN-00-01/routines.tsv",
            row("0x8", "2", name="first"),
            row("0x10", "16", name="outer"),
        )
        self.write_table("MAIN-00-01/data.tsv", row("0x20", "4", name="next"))
        self.write_table("MAIN-00-01/ignore.txt", "irrelevant")
        table = self.load(row("0x10", "4", name="inner"))
        self.assertEqual(
            [r.name for r in table.rows], ["first", "outer", "inner", "next"]
        )
        self.assertEqual(firmware_map.coverage(table)[1:], (22, 128))

    def test_checks_sort_order_inside_each_shard(self):
        self.write_table(
            "MAIN-00-01/unsorted.tsv", row("0x30"), row("0x20", name="earlier")
        )
        with self.assertRaisesRegex(ValueError, r"unsorted\.tsv:3: .*sort"):
            self.load()

    def test_rejects_duplicate_name_between_base_and_shard(self):
        self.write_table("MAIN-00-01/extra.tsv", row("0x20"))
        with self.assertRaisesRegex(
            ValueError, r"extra\.tsv:2: duplicate name.*MAIN-00-01\.tsv:2"
        ):
            self.load(row())

    def test_rejects_duplicate_span_between_shards(self):
        self.write_table("MAIN-00-01/a.tsv", row())
        self.write_table("MAIN-00-01/b.tsv", row(name="other"))
        with self.assertRaisesRegex(
            ValueError, r"b\.tsv:2: duplicate address and size.*a\.tsv:2"
        ):
            self.load()

    def test_rejects_partial_overlap_between_shards(self):
        self.write_table("MAIN-00-01/a.tsv", row("0x14", "8", name="a"))
        self.write_table("MAIN-00-01/b.tsv", row("0x18", "8", name="b"))
        with self.assertRaisesRegex(
            ValueError, r"b\.tsv:2: .*overlaps a without nesting.*a\.tsv:2"
        ):
            self.load(row("0x10", "32", name="outer"))

    def test_digest_tracks_base_and_shard_bytes_and_paths(self):
        base = self.load(row()).map_sha256
        path = self.write_table("MAIN-00-01/z.tsv", row("0x30", name="later"))
        shard = self.load(row()).map_sha256
        self.assertNotEqual(shard, base)
        self.assertNotEqual(shard, self.load(row(note="different")).map_sha256)
        self.write_table(
            "MAIN-00-01/z.tsv", row("0x30", name="later", note="different")
        )
        self.assertNotEqual(shard, self.load(row()).map_sha256)
        self.write_table("MAIN-00-01/z.tsv", row("0x30", name="later"))
        self.assertEqual(shard, self.load(row()).map_sha256)
        path = path.rename(path.with_name("a.tsv"))
        self.assertNotEqual(shard, self.load(row()).map_sha256)
        path.unlink()
        self.assertEqual(base, self.load(row()).map_sha256)

    def test_flash_and_cpu_address_spaces(self):
        self.load(row("0x78"), row("0x80", kind="io", name="register"))
        for kind in ("code", "data", "free", "label"):
            for address, size in (("0x79", "8"), ("0x80", "")):
                with (
                    self.subTest(kind=kind, address=address),
                    self.assertRaisesRegex(ValueError, "inside"),
                ):
                    self.load(row(address, size, kind))
        for kind in ("ram", "io"):
            for size in ("8", ""):
                with (
                    self.subTest(kind=kind, size=size),
                    self.assertRaisesRegex(ValueError, "outside"),
                ):
                    self.load(row("0x7f", size, kind))

    def test_nesting_points_and_adjacent_ranges(self):
        table = self.load(
            row("0x10", "16", name="outer"),
            row("0x14", "4", name="field"),
            row("0x17", "", name="entry"),
            row("0x18", "8", name="tail"),
            row("0x20", "3", name="next"),
        )
        self.assertIsNone(table.rows[2].size)
        self.assertEqual(
            table.rows[2].fields(),
            ("0x17", "", "code", "entry", "cpu", "example.md", ""),
        )

    def test_label_retains_span_but_does_not_count_as_code_or_data(self):
        table = self.load(
            row("0x8", "8", "code", "routine"),
            row("0x9", "1", "label", "operand"),
            row("0x10", "4", "label", "landmark"),
        )
        self.assertEqual(table.rows[1].size, 1)
        self.assertEqual(firmware_map.coverage(table)[1:], (8, 128))

    def test_partial_overlap_even_within_an_outer_range(self):
        outer = row("0x10", "32", name="outer")
        a = row("0x14", "8", name="a")
        b = row("0x18", "8", name="b")
        for rows in ((a, b), (outer, a, b)):
            with (
                self.subTest(rows=rows),
                self.assertRaisesRegex(ValueError, "overlap.*a"),
            ):
                self.load(*rows)

    def test_sources(self):
        github = "https://github.com/example/study/blob/"
        raw = "https://raw.githubusercontent.com/example/study/"
        api = "https://api.github.com/repos/example/study/contents/file.md"
        sha = "d" * 40
        for source in (
            "example.md",
            "https://example.org/ref",
            f"{github}{sha}/file.md#L1",
            f"{raw}{sha}/file.md",
            f"{api}?ref={sha}",
        ):
            with self.subTest(source=source):
                self.load(row(source=source))
        for source in (
            "",
            "missing.md",
            "../outside.md",
            str(self.root / "example.md"),
            "http://example.org/ref",
            "https:///ref",
            "https://example.org:bogus/ref",
        ):
            with (
                self.subTest(source=source),
                self.assertRaisesRegex(ValueError, "source"),
            ):
                self.load(row(source=source))
        for source in (
            f"{github}main/file.md",
            f"{github}deadbeef/file.md",
            f"{github}{sha}d/file.md",
            f"{github}main/{sha}",
            f"{raw}main/file.md",
            api,
            f"{api}?ref=main",
            f"{api}?ref=main&ref={sha}",
        ):
            with (
                self.subTest(source=source),
                self.assertRaisesRegex(ValueError, "40-character commit"),
            ):
                self.load(row(source=source))

    def test_github_source_rejects_dot_segments(self):
        prefix = "https://github.com/example/study/blob/" + "d" * 40
        for path in ("../main/file.md", "%2e%2e/main/file.md"):
            with (
                self.subTest(path=path),
                self.assertRaisesRegex(ValueError, "dot segments"),
            ):
                self.load(row(source=f"{prefix}/{path}"))

    def test_coverage_excludes_erased_bytes_inside_named_code(self):
        table = self.load(
            row("0x0", "128", name="bank"),
            row("0x40", "64", "free", "erased"),
            row("0x50", "8", "free", "erased_piece"),
            row("0x58", "8", name="patch"),
        )
        self.assertEqual(firmware_map.coverage(table)[1:], (64, 64))

    def test_coverage_counts_rows_but_not_nested_or_unknown_flash_bytes(self):
        table = self.load(
            row("0x10", "16", name="program"),
            row("0x10", "4", "data", "operand", "stock-binary"),
            row("0x20", "8", "data", "records", "stock-binary"),
            row("0x30", "", name="entry", evidence="manual"),
            row("0x50", "48", "free", "erased", "upstream"),
            row("0x58", "8", "code", "patch", "upstream"),
            row("0x60", "8", "free", "erased_piece", "upstream"),
            row("0x80", "1", "ram", "state", "bench"),
        )
        self.assertEqual(
            firmware_map.coverage(table),
            (
                {"manual": 1, "stock-binary": 2, "cpu": 1, "bench": 1, "upstream": 3},
                24,
                80,
            ),
        )
