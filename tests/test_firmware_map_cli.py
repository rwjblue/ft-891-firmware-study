"""Exercise the offline map command against the checked-in tables."""

import csv
import subprocess
import sys
import unittest

from ft891study import firmware_map


class MapCliTests(unittest.TestCase):
    def run_map(self, *args):
        proc = subprocess.run(
            [sys.executable, "-m", "ft891study", "map", *args],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return proc.stdout

    def test_listing_and_filters(self):
        def rows(out):
            return list(csv.DictReader(out.splitlines(), delimiter="\t"))

        all_rows = rows(self.run_map())
        self.assertEqual(
            {(row["board"], row["version"]) for row in all_rows},
            {
                ("DSP", "02-05"),
                ("MAIN", "01-10"),
                ("PANEL", "01-01"),
            },
        )
        panel_cpu = [
            row
            for row in all_rows
            if row["board"] == "PANEL" and row["evidence"] == "cpu"
        ]
        self.assertTrue(panel_cpu)
        self.assertEqual(
            rows(self.run_map("--board", "PANEL", "--evidence", "cpu")), panel_cpu
        )
        upstream = [row for row in all_rows if row["evidence"] == "upstream"]
        self.assertTrue(upstream)
        self.assertEqual(rows(self.run_map("--evidence", "upstream")), upstream)

    def test_coverage_reports_flash_and_all_evidence_counts(self):
        output = self.run_map("--coverage")
        for table in firmware_map.load_all():
            with self.subTest(board=table.board):
                counts, mapped, available = firmware_map.coverage(table)
                summary = (
                    f"{table.board} {table.version}: {mapped}/{available} flash bytes mapped"
                    f" ({mapped / available:.2%})\n  "
                    + "  ".join(f"{evidence}={n}" for evidence, n in counts.items())
                    + "\n"
                )
                self.assertIn(summary, output)
                self.assertEqual(
                    self.run_map("--board", table.board, "--coverage"), summary
                )
