import select
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class PublicationLockTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bin_dir = root / "bin"
        bin_dir.mkdir()
        (bin_dir / "python").symlink_to(sys.executable)
        node = bin_dir / "node"
        node.write_text(
            '#!/bin/sh\nprintf "%s\\n" "$*"\nif [ "${HOLD:-}" ]; then read -r release; fi\n'
        )
        node.chmod(0o755)
        self.env = {
            "PATH": str(bin_dir),
            "HOME": str(root),
            "XDG_STATE_HOME": str(root / "state"),
        }
        self.checkouts = [root / "first", root / "second"]
        for checkout in self.checkouts:
            modules = checkout / "node_modules/typescript/bin"
            modules.mkdir(parents=True)
            (modules / "tsc").touch()
            (checkout / "mise").symlink_to(ROOT / "mise", target_is_directory=True)

    def command(self, task):
        return ["/bin/bash", str(ROOT / "mise/tasks/publication" / task), "--dry-run"]

    def run_task(self, task):
        return subprocess.run(
            self.command(task),
            cwd=self.checkouts[1],
            env=self.env,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )

    def test_dry_run_does_not_require_personal_with_lock(self):
        for task in ("prepare", "merge", "collapse"):
            with self.subTest(task=task):
                result = self.run_task(task)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(
                    result.stdout.strip(), f"tools/publication-{task}.ts --dry-run"
                )

    def test_tasks_exclude_other_local_checkout_until_writer_exits(self):
        with subprocess.Popen(
            self.command("collapse"),
            cwd=self.checkouts[0],
            env={**self.env, "HOLD": "1"},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        ) as holder:
            try:
                self.assertTrue(
                    select.select([holder.stdout], [], [], 5)[0],
                    "lock holder did not start",
                )
                self.assertEqual(
                    holder.stdout.readline().strip(),
                    "tools/publication-collapse.ts --dry-run",
                )
                for task in ("prepare", "merge", "collapse"):
                    with self.subTest(task=task):
                        blocked = self.run_task(task)
                        self.assertNotEqual(blocked.returncode, 0)
                        self.assertIn(
                            "Another local firmware publication task holds",
                            blocked.stderr,
                        )
                        self.assertEqual(blocked.stdout, "")
                _, stderr = holder.communicate("release\n", timeout=5)
                self.assertEqual(holder.returncode, 0, stderr)
            finally:
                if holder.poll() is None:
                    holder.kill()
                    holder.communicate(timeout=5)
        released = self.run_task("prepare")
        self.assertEqual(released.returncode, 0, released.stderr)
        self.assertEqual(
            released.stdout.strip(), "tools/publication-prepare.ts --dry-run"
        )
