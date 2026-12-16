const ENTRY = 0x11814420, STACK = 0x11835d20, RETURN = 0x11800000;
const SEEDS = [0, 0x5a5a5a5a];
const MASK = 0xffff_ffffn, MAX = 0xffff_ffff_ffff_ffffn;
const LIMB_HIGH = 1n << 31n, PAIR_HIGH = 1n << 63n;

const INPUTS = [
  [0x0000_0002_8000_0001n, 0xc000_0000_8000_0003n],
  [0n, MAX],
  [0x1_0000_0000n, 0x1_0000_0000n],
  [0xffff_ffff_0000_0000n, MASK],
  [MASK, 0xffff_ffff_0000_0000n],
  [0x1_ffff_ffffn, 0x1_ffff_ffffn],
  [1n, PAIR_HIGH - 1n], [1n, PAIR_HIGH], [1n, PAIR_HIGH + 1n], [3n, PAIR_HIGH],
  [0x1_ffff_ffffn, MAX], [0x2_ffff_ffffn, MAX], [MAX, 0x2_ffff_ffffn],
  [PAIR_HIGH - 1n, MAX],
] as const;

// Direct entry only: two top-bit-set operands are outside the reviewed domain.
export function rtsMulhi(x: bigint, y: bigint): bigint {
  if (x < 0n || x > MAX || y < 0n || y > MAX || (x >= PAIR_HIGH && y >= PAIR_HIGH)) {
    throw new Error("rts-mulhi operands outside the unsigned direct-entry domain");
  }
  return (x * y) >> 64n;
}

function scratch(x: bigint, y: bigint) {
  const x0 = x & MASK, x1 = x >> 32n, y0 = y & MASK, y1 = y >> 32n;
  const p01 = x0 * y1, p10 = x1 * y0;
  const h10 = p10 >> 32n;
  const sumV = ((x0 * y0) >> 32n) + (p01 & MASK);
  const v = sumV & MASK, t = (p01 >> 32n) + (sumV >> 32n);
  const sumU = v + (p10 & MASK);
  const u = sumU & MASK, w = (t + h10 + (sumU >> 32n)) & MASK;
  return { tv: (t << 32n) | v, wu: (w << 32n) | u, late: w < LIMB_HIGH && (t >= LIMB_HIGH || h10 >= LIMB_HIGH) };
}

export function checkRtsMulhi(bytes: Uint8Array) {
  const recordBytes = 286, expectedBytes = SEEDS.length * INPUTS.length * recordBytes;
  if (bytes.byteLength !== expectedBytes) {
    throw new Error(`rts-mulhi report length mismatch: expected ${expectedBytes}, got ${bytes.byteLength}`);
  }
  const report = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let calls = 0, earlyCalls = 0, lateCalls = 0;
  for (const [seedIndex, seed] of SEEDS.entries()) {
    const sp = STACK - 256 * seedIndex, link = RETURN + 32 * seedIndex;
    const poison = (address: number) => (seed ^ address) >>> 0;
    for (const [x, y] of INPUTS) {
      let offset = calls * recordBytes;
      const byte = () => report.getUint8(offset++);
      const word = () => { const i = offset; offset += 4; return report.getUint32(i, true); };
      const pair = () => { const i = offset; offset += 8; return report.getBigUint64(i, true); };
      const expect = (condition: boolean, field: string) => {
        if (!condition) throw new Error(`rts-mulhi trial ${calls}: ${field} mismatch`);
      };
      const event = (phase: string, advance: number, write: boolean, address: number, value: bigint) => {
        expect(byte() === advance, `${phase} E3 advance`);
        expect(byte() === (write ? 1 : 0), `${phase} RAM operation`);
        expect(byte() === 8, `${phase} width`);
        expect(word() === address, `${phase} address`);
        expect(pair() === value, `${phase} value`);
      };

      expect(word() === seed && word() === ENTRY, "seed or entry packet");
      const actualX = pair(), actualY = pair();
      const q = rtsMulhi(actualX, actualY);
      expect(actualX === x && actualY === y, "entry operands");
      const { tv, wu, late } = scratch(x, y);
      expect(word() === link && word() === sp, "entry link or stack");
      for (let address = sp - 32; address < sp + 8; address += 4) {
        expect(word() === poison(address), "entry RAM poison");
      }

      const returnIssue = late ? 40 : 41;
      expect(word() === (late ? 0x118145d0 : 0x118145b4), "reload issue packet");
      expect(word() === (late ? 0x118145e0 : 0x118145c4), "return issue packet");
      expect(word() === (late ? 0x118145e4 : 0x118145c4), "reached return branch slot");
      expect(byte() === (late ? 34 : 35), "reload issue advance");
      expect(byte() === returnIssue, "return issue advance");
      expect(byte() === returnIssue + 5, "transfer advance");
      expect(byte() === 4, "pre-transfer event count");
      event("saveTV", 21, true, sp - 16, tv);
      event("saveWU", 26, true, sp - 8, wu);
      event("readTV", 27, false, sp - 16, tv);
      event("readWU", late ? 36 : 37, false, sp - 8, wu);

      expect(pair() === q, "transfer A5:A4");
      expect(word() === link && word() === sp, "transfer link or restored stack");
      expect(pair() === tv && pair() === wu, "transfer RAM before tail commit");
      expect(byte() === 1 && byte() === 1, "pending instruction or write count");
      expect(byte() === 2 && byte() === 1, "pending store age or advances remaining");
      expect(byte() === 1 && byte() === 1, "pending predicate or enable");
      expect(byte() === 8, "pending store width");
      expect(word() === 0x118145f8, "pending store slot");
      expect(word() === sp - 8, "pending store captured address");
      expect(pair() === q, "pending store captured value");

      // The target latch is not yet populated at the logical transfer marker.
      expect(byte() === returnIssue + 6, "idle 1 advance");
      expect(word() === link, "idle 1 target latch");
      expect(byte() === 1, "idle 1 event count");
      event("saveQ on idle 1", returnIssue + 6, true, sp - 8, q);
      expect(byte() === returnIssue + 7, "idle 2 advance");
      expect(byte() === 0, "idle 2 event count");

      expect(word() === link && word() === link && word() === sp, "final PC, link or restored stack");
      expect(pair() === q, "final A5:A4");
      for (const delta of [-32, -28, -24, -20]) expect(word() === poison(sp + delta), "final lower RAM guard");
      expect(pair() === tv, "final S-16 cell");
      expect(pair() === q, "final S-8 cell");
      for (const delta of [0, 4]) expect(word() === poison(sp + delta), "final upper RAM guard");
      calls++;
      if (late) lateCalls++;
      else earlyCalls++;
    }
  }
  return { calls, earlyCalls, lateCalls };
}
