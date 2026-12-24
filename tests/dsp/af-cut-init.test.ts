import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { afCutInitTrials, checkAfCutInit } from "../../tools/dsp/af-cut-init.ts";
import { loadMaps } from "../../tools/firmware-map.ts";

// Shared with the Python access tests: [first address, bytes, writes per byte], excluding stack.
const spans: Record<string, unknown> = JSON.parse(readFileSync(new URL("./af-cut-init.json", import.meta.url), "utf8"));
const dsp = loadMaps(resolve(import.meta.dirname, "../.."))
  .find(table => table.board === "DSP" && table.version === "02-05");
assert.ok(dsp);
const rows = new Map(dsp.rows.map(row => [row.name, row]));

function region(...names: string[]) {
  const first = rows.get(names[0])!.address;
  let end = first;
  for (const name of names) {
    const row = rows.get(name)!;
    assert.equal(row.kind, "ram");
    assert.equal(row.evidence, "cpu");
    assert.equal(row.address, end, name);
    end += row.size;
  }
  return { first, end, bytes: Number(end - first) };
}

function span(start: bigint, bytes: number, writes = 1) {
  return [`0x${start.toString(16)}`, bytes, writes];
}

test("boot AF clears the biquad prefix and both FIR lines twice, skipping the pads and passband cache", () => {
  const delay = region("dsp_af_delay_ring_buf");
  const biquad = region("dsp_af_biquad_hist_buf");
  const tx = region("dsp_af_fir_tx_delay_buf"), rx = region("dsp_af_fir_rx_delay_buf");
  const descriptors = region("dsp_af_fir_tx_desc", "dsp_af_fir_rx_desc");
  const staging = region("dsp_af_fir_ring_buf");
  const history = region("dsp_af_stage_clear_buf");
  const dc = region("dsp_tx_baseband_dc_state");
  const controls = region("dsp_af_delay_ring_mode", "dsp_af_delay_ring_wr_idx", "dsp_af_delay_ring_rd_idx",
    "dsp_af_delay_ring_count");
  const handles = region("dsp_af_fir_tx_handle", "dsp_af_fir_rx_handle", "dsp_af_fir_ring_wr_idx",
    "dsp_af_fir_ring_rd_idx");
  assert.equal(biquad.bytes, 2 * 72 + 5 * 32);
  assert.equal(tx.bytes, 71 * 4);
  assert.equal(rx.bytes, tx.bytes);
  assert.equal(rx.end, descriptors.first);
  assert.deepEqual([tx.first - biquad.end, rx.first - tx.end, staging.first - descriptors.end,
    history.first - staging.end, handles.first - controls.end], [144n, 4n, 4n, 32n, 12n]);
  assert.deepEqual(spans.chain, [
    span(delay.first, delay.bytes), span(biquad.first, 2 * 72, 2), span(biquad.end - 160n, 5 * 32),
    span(tx.first, tx.bytes, 2), span(rx.first, rx.bytes, 2), span(descriptors.first, descriptors.bytes),
    span(staging.first, staging.bytes), span(history.first, history.bytes), span(dc.first, dc.bytes),
    span(controls.first, controls.bytes), span(handles.first, handles.bytes),
  ]);
});

test("RX cut clears abut each other and SSB; the two halfword overlays run in opposite order", () => {
  const low = region("dsp_rx_lcut_state"), high = region("dsp_rx_hcut_state");
  assert.equal(low.end, high.first);
  assert.equal(high.end, region("dsp_rx_demod_ssb_state").first);
  assert.equal(low.bytes, 12 * 8);
  assert.equal(high.bytes, low.bytes);
  assert.deepEqual(spans.low, [span(low.first, low.bytes), span(low.first, 2), span(low.first + 8n, 2)]);
  assert.deepEqual(spans.high, [span(high.first, high.bytes), span(high.first + 8n, 2), span(high.first, 2)]);
});

const records = [...afCutInitTrials()];
const report = Buffer.concat(records);

test("AF and RX cut trials repeat all writes on returned state and agree with the synthetic Python oracle", () => {
  assert.equal(records.length, 12);
  for (let i = 0; i < 12; i += 2) assert.deepEqual(records[i], records[i + 1]);
  // Digest of af_cut_init_trials(), with no firmware input.
  assert.equal(report.length, 50268);
  assert.equal(createHash("sha256").update(report).digest("hex"),
    "08a375b1b7e944cdf24cf7f5465aa3a27019c0bbabdec2e62a6b2aa8dfbbaa41");
  for (const [i, seed] of [[0, 0], [6, 0x5a]]) {
    const af = records[i].subarray(-3736);
    assert.deepEqual(af.subarray(8, 2056), Buffer.alloc(2048));
    const history = af.subarray(2064);
    assert.deepEqual(history.subarray(8, 312), Buffer.alloc(304));
    for (const [start, length] of [[0x11831150, 144], [0x118312fc, 4], [0x1183143c, 4], [0x11831560, 32]]) {
      for (let p = start; p < start + length; p++) assert.equal(history[p - 0x11831018], 128 + ((p % 128) ^ seed));
    }
    for (const [trial, offset] of [[i + 2, 104], [i + 4, 8]]) {
      const blocks = records[trial].subarray(-228, -20);
      const expected = Buffer.from(Array.from({ length: 208 }, (_, j) => 128 + (((0x118330a0 + j) % 128) ^ seed)));
      expected.fill(0, offset, offset + 96);
      expected.writeUInt16LE(999, offset);
      expected.writeUInt16LE(999, offset + 8);
      assert.deepEqual(blocks, expected);
    }
  }
});

test("checkAfCutInit rejects changed links, sentinel order, poison, report order and length", () => {
  assert.deepEqual(checkAfCutInit(Uint8Array.from(report)), { records: 12 });
  for (const [i, offset] of [
    [0, 516 + 5], // Resampler link.
    [1, -3736 + 2064 + 0x12fc - 0x1018], // TX delay line padding.
    [2, 18 + 21], // High-Cut memset length.
    [10, -228 + 104], // Untouched High-Cut block.
    [11, -1], // Stack guard.
  ]) {
    const bad = Buffer.from(records[i]);
    bad[offset < 0 ? bad.length + offset : offset] ^= 1;
    assert.throws(() => checkAfCutInit(Buffer.concat(records.with(i, bad))),
      { message: `unexpected AF/cut init record ${i}` });
  }
  // Swap only the two seven-byte halfword stores, leaving the final bytes unchanged.
  for (const i of [2, 4]) {
    const cut = records[i];
    const at = cut.length - 228 - 9 - 14;
    const bad = Buffer.concat([
      cut.subarray(0, at), cut.subarray(at + 7, at + 14), cut.subarray(at, at + 7), cut.subarray(at + 14),
    ]);
    assert.throws(() => checkAfCutInit(Buffer.concat(records.with(i, bad))), /unexpected AF\/cut init/);
  }
  assert.throws(() => checkAfCutInit(Buffer.concat(records.with(2, records[4]).with(4, records[2]))), /record 2$/);
  assert.throws(() => checkAfCutInit(report.subarray(0, -1)), /record 11$/);
  assert.throws(() => checkAfCutInit(Buffer.concat([report, Buffer.of(0)])), /extra AF\/cut init/);
});
