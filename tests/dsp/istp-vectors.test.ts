import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { loadMaps } from "../../tools/firmware-map.ts";

test("DSP 02-05 ISTP has 16 distinct entry points and eight first destinations", () => {
  const dsp = loadMaps(resolve(import.meta.dirname, "../.."))
    .find(table => table.board === "DSP" && table.version === "02-05");
  assert.ok(dsp);
  const byName = new Map(dsp.rows.map(row => [row.name, row]));
  const table = byName.get("dsp_istp_table")!;
  assert.equal(table.address, 0x11802000n);
  assert.equal(table.size, 16n * 32n);
  const slots = dsp.rows.filter(row => row.name.startsWith("dsp_vec_"));
  assert.equal(slots.length, 16);
  const targets = new Set<bigint>();
  for (const [slot, row] of slots.entries()) {
    const name = ["reset", "nmi_stub", "rsvd2", "rsvd3"][slot] ?? `int${slot}`;
    assert.equal(row.name, `dsp_vec_${name}`);
    assert.equal(row.kind, "code");
    assert.equal(row.evidence, "cpu");
    assert.equal(row.address, table.address + 32n * BigInt(slot));
    const addresses = row.note.match(/\b0x[0-9a-f]{8}\b/g);
    assert.equal(addresses?.length, 1, `expected a single destination for ${row.name}`);
    const target = BigInt(addresses![0]);
    if (slot === 0) {
      const gap = byName.get("l2_unloaded_low")!;
      assert.equal(target, 0x11800020n);
      assert.ok(gap.kind === "free" && gap.address <= target && target < gap.address + gap.size);
    } else if (slot === 15) {
      assert.equal(target, byName.get("dsp_entry_c_int00")!.address);
    } else if (slot >= 4 && slot <= 8) {
      assert.equal(target, byName.get(`dsp_isr_int${slot}`)!.address);
    } else {
      assert.equal(target, slots[1].address);
    }
    targets.add(target);
  }
  assert.equal(targets.size, 8);
});
