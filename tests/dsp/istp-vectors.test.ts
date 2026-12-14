import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { checkIstpVectors, istpTrials } from "../../tools/dsp/istp-vectors.ts";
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

const recordSize = 78;

function triple(data: Buffer, offset: number): number[] {
  return [data.readUInt32LE(offset), data.readUInt32LE(offset + 4), data.readUInt32LE(offset + 8)];
}

test("ISTP trials use two distinct controls and the expected first PC for every slot", () => {
  const trials = [...istpTrials()];
  assert.equal(trials.length, 32);
  const targets = [
    0x11800020, 0x11802020, 0x11802020, 0x11802020,
    0x11812ae0, 0x11803b98, 0x1180f454, 0x11812e20,
    0x1180f6c0, 0x11802020, 0x11802020, 0x11802020,
    0x11802020, 0x11802020, 0x11802020, 0x11816f00,
  ];
  const seeds = new Set<number>();
  for (const [i, { slot, sp, data }] of trials.entries()) {
    assert.equal(slot, Math.floor(i / 2));
    assert.equal(sp, i % 2 ? 0x11835c20 : 0x11835d20);
    assert.equal(data.length, recordSize);
    const [entry, b0, stack] = triple(data, 0);
    assert.equal(entry, 0x11802000 + slot * 32);
    assert.equal(stack, sp);
    assert.equal(b0, i % 2 ? 0xeca86420 + slot : 0x13579bdf - slot);
    assert.ok(!targets.includes(b0));
    seeds.add(b0);
    assert.deepEqual(triple(data, 21), [entry + 12, targets[slot], sp - 4]);
    assert.deepEqual(triple(data, 42), [entry + 24, targets[slot], sp]);
    assert.deepEqual(triple(data, recordSize - 24), [targets[slot], b0, sp]);
  }
  assert.equal(seeds.size, 32);
});

test("ISTP NMI self-transfer saves B0, reloads it and restores SP before B0", () => {
  const { data } = [...istpTrials()][2];
  const pc = 0x11802020, b0 = 0x13579bde, sp = 0x11835d20;
  assert.equal(data.length, recordSize);
  assert.deepEqual(triple(data, 0), [pc, b0, sp]);
  assert.deepEqual([data.readUInt32LE(12), data[16], data.readUInt32LE(17)], [0x91835d1c, 4, b0]);
  assert.deepEqual(triple(data, 21), [pc + 12, pc, sp - 4]);
  assert.deepEqual([data.readUInt32LE(33), data[37], data.readUInt32LE(38)], [0x11835d1c, 4, b0]);
  assert.deepEqual(triple(data, 42), [pc + 24, pc, sp]);
  assert.deepEqual(triple(data, 54), [pc, b0, sp]);
  assert.deepEqual(triple(data, 66), [0xb9fd3174, b0, 0x4602ce8b]);
});

test("checkIstpVectors rejects every changed NMI byte, including access tags and both guards", () => {
  const good = new Uint8Array(Buffer.concat([...istpTrials()].map(trial => trial.data)));
  checkIstpVectors(good);
  for (let field = 0; field < recordSize; field++) {
    const bad = good.slice();
    bad[2 * recordSize + field] ^= 0x80;
    assert.throws(() => checkIstpVectors(bad), /ISTP transfer \(slot 1, SP 0x11835d20\)/, `byte ${field}`);
  }
});

test("checkIstpVectors rejects wrong landings, reordered accesses or trials, and incomplete or extra data", () => {
  const records = [...istpTrials()].map(trial => trial.data);
  const good = Buffer.concat(records);
  const wrongPc = Buffer.from(good);
  // Replace the INT4 landing with INT5's first PC.
  wrongPc.set(records[10].subarray(54, 58), 8 * recordSize + 54);
  assert.throws(() => checkIstpVectors(wrongPc), /ISTP transfer \(slot 4,/);

  const nmi = 2 * recordSize;
  const reorderedAccess = Buffer.from(good);
  reorderedAccess.set(good.subarray(nmi + 33, nmi + 42), nmi + 12);
  reorderedAccess.set(good.subarray(nmi + 12, nmi + 21), nmi + 33);
  assert.throws(() => checkIstpVectors(reorderedAccess), /ISTP transfer \(slot 1,/);

  const reordered = records.slice();
  [reordered[4], reordered[6]] = [reordered[6], reordered[4]]; // Both route to NMI.
  assert.throws(() => checkIstpVectors(Buffer.concat(reordered)), /ISTP transfer \(slot 2,/);
  const missing = Buffer.concat(records.toSpliced(2, 1));
  assert.throws(() => checkIstpVectors(missing), /ISTP transfer \(slot 1,/);
  assert.throws(() => checkIstpVectors(good.subarray(0, -1)), /ISTP transfer \(slot 15, SP 0x11835c20\)/);
  const extra = Buffer.concat([good, Buffer.alloc(1)]);
  assert.throws(() => checkIstpVectors(extra), /unexpected trailing ISTP data/);
});
