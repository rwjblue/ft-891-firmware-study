/** Synthetic controls: plausible pixels alone do not validate this source link. */

import assert from "node:assert/strict";
import { test } from "node:test";
import * as legend from "../tools/splash/splashlegend.ts";
import type { SplashEvent } from "../tools/splash/splashsim.ts";

function rstripSpaceZero(buf: Buffer): Buffer {
  let end = buf.length;
  while (end > 0 && (buf[end - 1] === 0x20 || buf[end - 1] === 0x00)) end--;
  return buf.subarray(0, end);
}

test("message cases reach every length, nibble, and hold branch", () => {
  const rows = legend.cases();
  assert.ok(rows.every(([name]) => name.length === 10));
  assert.deepEqual(
    new Set(rows.map(([n]) => rstripSpaceZero(n).length)),
    new Set(Array.from({ length: 11 }, (_, i) => i)),
  );
  const allNibbles = new Set(Array.from({ length: 16 }, (_, i) => i));
  for (const digits of [
    rows.map(([, a]) => a),
    rows.map(([, , v]) => v >> 4),
    rows.map(([, , v]) => v & 15),
  ]) {
    assert.deepEqual(new Set(digits), allNibbles);
  }
  const modePairs = new Set(rows.map(([, , , m]) => `${m & 128}:${m & 15}`));
  const expectedPairs = new Set<string>();
  for (const h of [0, 128]) {
    for (let n = 0; n < 16; n++) expectedPairs.add(`${h}:${n}`);
  }
  assert.deepEqual(modePairs, expectedPairs);
  assert.deepEqual(rows[rows.length - 3].slice(1), rows[rows.length - 2].slice(1));
  assert.deepEqual(rows[rows.length - 2][0], rows[rows.length - 1][0]);
});

test("equal pixels cannot hide a different context or write", () => {
  const frame = Buffer.alloc(960);
  const e: SplashEvent = {
    kind: 2,
    regs: [0, 0, 0, 0, 0, 0, 0, 0],
    ccr: 128,
    state: 255,
    guards: [0x91, 0x69],
    frame,
  };
  const seq: SplashEvent[] = [e, { ...e, kind: 3 }, { ...e, kind: 5 }];
  const ram = [
    Buffer.alloc(legend.RAM_SIZE),
    Buffer.alloc(legend.RAM_SIZE),
    Buffer.alloc(legend.RAM_SIZE),
  ];
  legend.verifyMessage(seq, ram, seq, ram, frame, frame, 0);
  const badRam = Buffer.from(ram[2]);
  badRam[badRam.length - 1] = "x".charCodeAt(0);
  for (const [altered, memory, reason] of [
    [[seq[0], seq[1], { ...seq[2], ccr: 129 }], ram, /differs/],
    [seq, [ram[0], ram[1], badRam], /differs/],
  ] as const) {
    assert.throws(() => legend.verifyMessage(seq, ram, altered, memory, frame, frame, 0), reason);
  }
  assert.throws(
    () => legend.verifyMessage(seq, ram, seq, ram, frame, frame, 128),
    /countdown/,
  );
  assert.throws(
    () =>
      legend.verifyMessage(
        seq,
        [Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0)],
        seq,
        [Buffer.alloc(0), Buffer.alloc(0), Buffer.alloc(0)],
        frame,
        frame,
        0,
      ),
    /truncated/,
  );
});
