/** Offline unit tests for `sim/tests/verify-preset-menu-cat.ts` snapshot reuse and sharding. */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseShard,
  qualifyRegistry,
  selectShard,
  type MenuRegistryRow,
  type PresetMenuCodec,
  type PresetMenuSimLike,
} from "../sim/tests/verify-preset-menu-cat.ts";

class FakeRadioSim implements PresetMenuSimLike {
  values: Record<string, string>;
  restores = 0;
  faultOn = new Set<string>();

  constructor(initialValues: Record<string, string>) {
    this.values = { ...initialValues };
  }

  snapshot(): Uint8Array {
    return Buffer.from(JSON.stringify(this.values), "utf8");
  }

  restore(state: Uint8Array): void {
    this.values = JSON.parse(Buffer.from(state).toString("utf8")) as Record<string, string>;
    this.restores++;
  }

  cat(command: string): string {
    if (command === "TX;") return "TX0;";
    assert.ok(command.startsWith("EX") && command.endsWith(";"));
    const body = command.slice(2, -1);
    const menuId = `${body.slice(0, 2)}-${body.slice(2, 4)}`;
    const payload = body.slice(4);
    if (!payload) {
      return `EX${body.slice(0, 4)}${this.values[menuId]};`;
    }
    if (this.faultOn.has(menuId)) {
      throw new Error("simulated row fault");
    }
    this.values[menuId] = payload;
    return "";
  }
}

test("parseShard and selectShard partition all rows", () => {
  const ids: string[] = [];
  for (let section = 1; section <= 15; section++) {
    for (let row = 1; row <= 10; row++) {
      ids.push(`${String(section).padStart(2, "0")}-${String(row).padStart(2, "0")}`);
    }
  }
  assert.deepEqual(selectShard(ids, null), ids);
  const shards = [1, 2, 3, 4].map((k) => selectShard(ids, parseShard(`${k}/4`)));
  assert.deepEqual(shards.flat().sort(), [...ids].sort());
  for (const shard of shards) {
    assert.ok(shard.length >= Math.trunc(ids.length / 4));
  }
  for (const bad of ["0/4", "5/4", "1/0", "abc", "1/2/3"]) {
    assert.throws(() => parseShard(bad), /expected K\/N/);
  }
});

test("qualifyRegistry restores baseline snapshot before each row", () => {
  const registry: Record<string, MenuRegistryRow> = {
    "04-01": {
      read: { command: "EX0401;" },
      value: { type: "enum", options: ["OFF", "BUG", "ELEKEY-B"] },
    },
    "07-07": {
      read: { command: "EX0707;" },
      value: { type: "enum", options: ["USB", "LSB", "AUTO"] },
    },
  };
  const sim = new FakeRadioSim({ "04-01": "2", "07-07": "0" });
  const baseline = sim.snapshot();

  const codec: PresetMenuCodec = {
    list: () => registry,
    encode: (menuId, arg) => {
      if (!Object.hasOwn(registry, menuId)) return null;
      const options = registry[menuId].value.options ?? [];
      if (typeof arg !== "string" || !options.includes(arg)) return null;
      return `EX${menuId.replace("-", "")}${options.indexOf(arg)};`;
    },
    decode: (menuId, arg) => {
      if (!Object.hasOwn(registry, menuId)) return null;
      const options = registry[menuId].value.options ?? [];
      return options[Number.parseInt(arg.slice(6, -1), 10)] ?? null;
    },
  };

  const ok = qualifyRegistry(sim, baseline, ["04-01", "07-07"], ["04-01", "07-07"], "50 W", codec);
  assert.equal(ok, true);
  assert.equal(sim.restores, 2);

  sim.faultOn.add("04-01");
  sim.values["07-07"] = "2";
  const ok2 = qualifyRegistry(sim, baseline, ["04-01", "07-07"], ["04-01", "07-07"], "50 W", codec);
  assert.equal(ok2, false);
  assert.equal(sim.restores, 4);
  assert.equal(sim.values["07-07"], "0");
});
