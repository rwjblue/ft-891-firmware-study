"""Offline unit tests for sim.tests.verify_preset_menu_cat snapshot reuse and sharding."""

import argparse
import unittest

from sim.tests import verify_preset_menu_cat as mod


class _FakeRadioSim:
    def __init__(self, initial_values):
        self._initial = dict(initial_values)
        self.values = dict(initial_values)
        self.restores = 0
        self.fault_on = set()

    def snapshot(self):
        return dict(self.values)

    def restore(self, state):
        self.values = dict(state)
        self.restores += 1

    def cat(self, command, wait_ms=500):
        del wait_ms
        if command == "TX;":
            return "TX0;"
        assert command.startswith("EX") and command.endswith(";")
        body = command[2:-1]
        menu_id = f"{body[:2]}-{body[2:4]}"
        payload = body[4:]
        if not payload:
            return f"EX{body[:4]}{self.values[menu_id]};"
        if menu_id in self.fault_on:
            raise AssertionError("simulated row fault")
        self.values[menu_id] = payload
        return ""


class VerifyPresetMenuCatTests(unittest.TestCase):
    def test_parse_and_select_shard_partitions_all_rows(self):
        ids = [
            f"{section:02d}-{row:02d}"
            for section in range(1, 16)
            for row in range(1, 11)
        ]
        self.assertEqual(mod.select_shard(ids, None), ids)
        shards = [mod.select_shard(ids, mod.parse_shard(f"{k}/4")) for k in range(1, 5)]
        self.assertEqual(
            sorted(item for shard in shards for item in shard), sorted(ids)
        )
        for shard in shards:
            self.assertGreaterEqual(len(shard), len(ids) // 4)
        for bad in ("0/4", "5/4", "1/0", "abc", "1/2/3"):
            with self.assertRaises(argparse.ArgumentTypeError):
                mod.parse_shard(bad)

    def test_qualify_registry_restores_baseline_snapshot_before_each_row(self):
        registry = {
            "04-01": {
                "read": {"command": "EX0401;"},
                "value": {"type": "enum", "options": ["OFF", "BUG", "ELEKEY-B"]},
            },
            "07-07": {
                "read": {"command": "EX0707;"},
                "value": {"type": "enum", "options": ["USB", "LSB", "AUTO"]},
            },
        }
        sim = _FakeRadioSim({"04-01": "2", "07-07": "0"})
        baseline = sim.snapshot()

        def codec(op, *args):
            if op == "list":
                return registry
            menu_id, arg = args
            if menu_id not in registry:
                return None
            options = registry[menu_id]["value"]["options"]
            if op == "encode":
                if not isinstance(arg, str) or arg not in options:
                    return None
                return f"EX{menu_id.replace('-', '')}{options.index(arg)};"
            if op == "decode":
                return options[int(arg[6:-1])]
            raise AssertionError(op)

        ok = mod.qualify_registry(
            sim,
            baseline,
            all_menu_ids=["04-01", "07-07"],
            target_ids=["04-01", "07-07"],
            variant="50 W",
            codec=codec,
        )
        self.assertTrue(ok)
        self.assertEqual(sim.restores, 2)

        # A fault on one row must not poison the next row because baseline is restored.
        sim.fault_on.add("04-01")
        sim.values["07-07"] = "2"
        ok = mod.qualify_registry(
            sim,
            baseline,
            all_menu_ids=["04-01", "07-07"],
            target_ids=["04-01", "07-07"],
            variant="50 W",
            codec=codec,
        )
        self.assertFalse(ok)
        self.assertEqual(sim.restores, 4)
        self.assertEqual(sim.values["07-07"], "0")


if __name__ == "__main__":
    unittest.main()
