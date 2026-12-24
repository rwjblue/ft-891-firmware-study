import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  buildOrderStub,
  type C674xCinitResult,
  type C674xRead32Result,
  type C674xRunResult,
  DEFAULT_RET_SENTINEL,
  encAddImmL1,
  encBRegS2,
  encNop,
  ensureC674xCallBinary,
  f32ToU32,
  f64ToU64,
  f64ToWords,
  L2_BASE,
  L2_SIZE,
  runC674xBatch,
  u32ToF32,
  verifyStockDspBin,
  wordsToF64,
  wordsToU64,
} from "../../tools/check-dsp-routines.ts";

function writeU32(buf: Buffer, addr: number, val: number): void {
  buf.writeUInt32LE(val >>> 0, addr - L2_BASE);
}

describe("c674x_call isolated routine runner", () => {
  const binPath = ensureC674xCallBinary();

  it("executes a synthetic C674x routine and stops cleanly at the return sentinel", () => {
    const dir = mkdtempSync(join(tmpdir(), "c674x-call-test-"));
    try {
      const imgPath = join(dir, "synthetic.bin");
      const l2 = Buffer.alloc(L2_SIZE);
      const ENTRY = L2_BASE + 0x1000;
      // ADD.L1 7, A4, A4; B.S2 B3; NOP 5
      writeU32(l2, ENTRY + 0, encAddImmL1(7, 4, 4));
      writeU32(l2, ENTRY + 4, encBRegS2(3));
      writeU32(l2, ENTRY + 8, encNop(5));
      writeFileSync(imgPath, l2);

      const out = runC674xBatch(binPath, imgPath, [
        "reset",
        "reg A4 0x00000023",
        `run 0x${ENTRY.toString(16)} 0x${DEFAULT_RET_SENTINEL.toString(16)} 100`,
      ]);
      const res = out[0] as C674xRunResult;
      assert.equal(res.status, 0);
      assert.equal(res.stopped, true);
      assert.equal(res.pc, `0x${DEFAULT_RET_SENTINEL.toString(16)}`);
      assert.equal(res.a4, "0x0000002a");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records hook call order and A4 argument via buildOrderStub", () => {
    const dir = mkdtempSync(join(tmpdir(), "c674x-stub-test-"));
    try {
      const imgPath = join(dir, "synthetic.bin");
      const l2 = Buffer.alloc(L2_SIZE);
      const LOG_BASE = L2_BASE + 0x3fa00;
      const STUB_A = L2_BASE + 0x1000;
      const STUB_B = L2_BASE + 0x1040;
      buildOrderStub(LOG_BASE, 1).forEach((w, i) => writeU32(l2, STUB_A + i * 4, w));
      buildOrderStub(LOG_BASE, 2, 3).forEach((w, i) => writeU32(l2, STUB_B + i * 4, w));
      writeFileSync(imgPath, l2);

      const out = runC674xBatch(binPath, imgPath, [
        "reset",
        `run 0x${STUB_A.toString(16)} 0x${DEFAULT_RET_SENTINEL.toString(16)} 100`,
        "reg A4 0x12345678",
        `run 0x${STUB_B.toString(16)} 0x${DEFAULT_RET_SENTINEL.toString(16)} 100`,
        `read32 0x${LOG_BASE.toString(16)}`,
        `read32 0x${(LOG_BASE + 4).toString(16)}`,
        `read32 0x${(LOG_BASE + 8).toString(16)}`,
        `read32 0x${(LOG_BASE + 12).toString(16)}`,
      ]);
      assert.equal((out[0] as C674xRunResult).stopped, true);
      assert.equal((out[1] as C674xRunResult).stopped, true);
      assert.equal((out[2] as C674xRead32Result).val, "0x00000002");
      assert.equal((out[3] as C674xRead32Result).val, "0x00000001");
      assert.equal((out[4] as C674xRead32Result).val, "0x00000002");
      assert.equal((out[5] as C674xRead32Result).val, "0x12345678");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates synthetic .cinit records and catches mismatches or stray writes", () => {
    const dir = mkdtempSync(join(tmpdir(), "c674x-cinit-test-"));
    try {
      const imgPath = join(dir, "synthetic.bin");
      const l2 = Buffer.alloc(L2_SIZE);
      const CINIT = L2_BASE + 0x2000;
      const DST1 = L2_BASE + 0x3000;
      const DST2 = L2_BASE + 0x3010;
      // Record 1: 4 bytes at DST1 = 0xaabbccdd (padded to 8-byte boundary -> next at +16)
      writeU32(l2, CINIT + 0, 4);
      writeU32(l2, CINIT + 4, DST1);
      writeU32(l2, CINIT + 8, 0xaabbccdd);
      // Record 2: 4 bytes at DST2 = 0x11223344
      writeU32(l2, CINIT + 16, 4);
      writeU32(l2, CINIT + 20, DST2);
      writeU32(l2, CINIT + 24, 0x11223344);
      // Terminator
      writeU32(l2, CINIT + 32, 0);
      writeFileSync(imgPath, l2);

      const out = runC674xBatch(binPath, imgPath, [
        "reset",
        // Before unpacking: 8 byte mismatches
        `verify_cinit 0x${CINIT.toString(16)}`,
        // After exact unpack: 0 mismatches, 0 unexpected writes
        `write32 0x${DST1.toString(16)} 0xaabbccdd`,
        `write32 0x${DST2.toString(16)} 0x11223344`,
        `verify_cinit 0x${CINIT.toString(16)}`,
        // Stray write outside .cinit destinations is caught
        `write32 0x${(L2_BASE + 0x3100).toString(16)} 0xdeadbeef`,
        `verify_cinit 0x${CINIT.toString(16)}`,
      ]);
      const before = out[0] as C674xCinitResult;
      assert.equal(before.ok, false);
      assert.equal(before.records, 2);
      assert.equal(before.bytes, 8);
      assert.equal(before.mismatches, 8);

      const exact = out[1] as C674xCinitResult;
      assert.deepEqual(exact, { ok: true, records: 2, bytes: 8, mismatches: 0, unexpected_writes: 0 });

      const stray = out[2] as C674xCinitResult;
      assert.deepEqual(stray, { ok: false, records: 2, bytes: 8, mismatches: 0, unexpected_writes: 4 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects non-stock binaries in verifyStockDspBin", () => {
    const dir = mkdtempSync(join(tmpdir(), "c674x-stock-test-"));
    try {
      const badPath = join(dir, "zero.bin");
      writeFileSync(badPath, Buffer.alloc(L2_SIZE));
      assert.throws(() => verifyStockDspBin(badPath), /expected decoded stock DSP 02-05/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("round-trips IEEE-754 float32 and binary64 register words accurately", () => {
    const [lo, hi] = f64ToWords(-1234.5);
    assert.equal(wordsToF64(lo, hi), -1234.5);
    assert.equal(wordsToU64(lo, hi), f64ToU64(-1234.5));
    assert.equal(u32ToF32(f32ToU32(10.0)), 10.0);
    assert.equal(f32ToU32(1.0), 0x3f800000);
  });
});
