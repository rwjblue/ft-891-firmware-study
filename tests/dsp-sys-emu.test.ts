import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  applyPatchJsons,
  ensureNativeRunner,
  L2_BASE,
  L2_SIZE,
  parseCliArgs,
  ROOT,
  runSysEmu,
  type SysEmuMetrics,
  validateCompletionMetrics,
  validateStockMetrics,
} from "../tools/check-dsp-sys-emu.ts";

function passingMetrics(): SysEmuMetrics {
  return {
    status: "ok",
    reached_dsp_main: true,
    simulated_ms: 14.2,
    total_cycles: 5_234_688,
    active_cycles: 5_234_688,
    idle_cycles: 0,
    megpd_sleep_cycles: 0,
    int5_frames: 40,
    audio_frames_published: 3,
    audio_frames_consumed: 3,
    audio_frame_overruns: 0,
    spi1_transfers: 580,
    spi1_rate_hz: 44_200.0,
    int7_wakeups: 580,
    wakeups: { "4": 7, "5": 40, "6": 8, "7": 580, "8": 0 },
    uart0_replies: [
      { label: "version", cmd: "f0", reply: "0502", latency_cycles: 90000 },
      { label: "rx_mode_usb", cmd: "310100", reply: "06", latency_cycles: 80000 },
      { label: "smeter", cmd: "a1", reply: "ff00", latency_cycles: 110000 },
    ],
    tx_toggle_tested: true,
    tx_active_observed: true,
    rx_return_observed: true,
    emifa_writes: 0,
    emifa_sbl_faults: 0,
  };
}

function withTempDir<T>(prefix: string, fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function packU32Le(...values: number[]): Buffer {
  const buf = Buffer.alloc(values.length * 4);
  values.forEach((v, i) => buf.writeUInt32LE(v >>> 0, i * 4));
  return buf;
}

function hexAddr(addr: number): string {
  return `0x${(addr >>> 0).toString(16)}`;
}

/* ---- Minimal C674x instruction encoders for synthetic L2 test images ---- */

function encNop(count = 1): number {
  return (((count - 1) & 0xf) << 13) >>> 0;
}

function encMvkS(imm16: number, dst: number, side: number): number {
  return (((dst & 31) << 23) | ((imm16 & 0xffff) << 7) | 0x28 | ((side & 1) << 1)) >>> 0;
}

function encMvkhS(hi16: number, dst: number, side: number): number {
  return (((dst & 31) << 23) | ((hi16 & 0xffff) << 7) | 0x68 | ((side & 1) << 1)) >>> 0;
}

function encStwD(src: number, base: number, ucst5 = 0, y = 1, s = 0): number {
  return (
    (((src & 31) << 23) |
      ((base & 31) << 18) |
      ((ucst5 & 31) << 13) |
      (1 << 9) |
      ((y & 1) << 7) |
      0x74 |
      ((s & 1) << 1)) >>>
    0
  );
}

function encBRegS2(reg: number, predCreg = 0): number {
  return (((predCreg & 7) << 29) | ((reg & 31) << 18) | 0x00000362) >>> 0;
}

function emitMov32(words: number[], reg: number, side: number, val: number): void {
  words.push(encMvkS(val & 0xffff, reg, side));
  words.push(encMvkhS((val >>> 16) & 0xffff, reg, side));
}

function emitMmioWr(words: number[], addr: number, val: number): void {
  emitMov32(words, 4, 1, addr); // B4 = addr
  emitMov32(words, 5, 0, val); // A5 = val
  words.push(encStwD(5, 4, 0, 1, 0));
}

function packL2(words: readonly number[], baseOff = 0): Buffer {
  const buf = Buffer.alloc(L2_SIZE);
  for (let i = 0; i < words.length; i++) {
    buf.writeUInt32LE(words[i] >>> 0, baseOff + i * 4);
  }
  return buf;
}

/* ---- Minimal RIFF/WAVE read/write helpers (44-byte canonical PCM/float header) ---- */

function writeWav(
  path: string,
  opts: {
    fmtTag: number;
    channels: number;
    sampleRate: number;
    bits: number;
    payload: Uint8Array;
  },
): void {
  const blockAlign = opts.channels * (opts.bits / 8);
  const byteRate = opts.sampleRate * blockAlign;
  const hdr = Buffer.alloc(44);
  hdr.write("RIFF", 0, "ascii");
  hdr.writeUInt32LE(36 + opts.payload.length, 4);
  hdr.write("WAVE", 8, "ascii");
  hdr.write("fmt ", 12, "ascii");
  hdr.writeUInt32LE(16, 16);
  hdr.writeUInt16LE(opts.fmtTag, 20);
  hdr.writeUInt16LE(opts.channels, 22);
  hdr.writeUInt32LE(opts.sampleRate, 24);
  hdr.writeUInt32LE(byteRate, 28);
  hdr.writeUInt16LE(blockAlign, 32);
  hdr.writeUInt16LE(opts.bits, 34);
  hdr.write("data", 36, "ascii");
  hdr.writeUInt32LE(opts.payload.length, 40);
  writeFileSync(path, Buffer.concat([hdr, opts.payload]));
}

interface ParsedWav {
  fmtTag: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  sampWidth: number;
  data: Buffer;
}

function readWav(path: string): ParsedWav {
  const raw = readFileSync(path);
  assert.ok(raw.length >= 44, "WAV file shorter than 44 bytes");
  assert.equal(raw.subarray(0, 4).toString("ascii"), "RIFF");
  assert.equal(raw.subarray(8, 12).toString("ascii"), "WAVE");

  let fmtTag = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let data: Buffer | null = null;
  let pos = 12;
  while (pos + 8 <= raw.length) {
    const id = raw.subarray(pos, pos + 4).toString("ascii");
    const size = raw.readUInt32LE(pos + 4);
    const bodyStart = pos + 8;
    const bodyEnd = bodyStart + size;
    assert.ok(bodyEnd <= raw.length, `truncated WAV chunk ${id}`);
    if (id === "fmt ") {
      assert.ok(size >= 16, "WAV fmt chunk too short");
      fmtTag = raw.readUInt16LE(bodyStart);
      channels = raw.readUInt16LE(bodyStart + 2);
      sampleRate = raw.readUInt32LE(bodyStart + 4);
      bitsPerSample = raw.readUInt16LE(bodyStart + 14);
    } else if (id === "data") {
      data = raw.subarray(bodyStart, bodyEnd);
    }
    pos = bodyEnd + (size & 1);
  }
  assert.ok(data !== null, "WAV file missing data chunk");
  return {
    fmtTag,
    channels,
    sampleRate,
    bitsPerSample,
    sampWidth: bitsPerSample / 8,
    data,
  };
}

function decodePcm16(data: Buffer): number[] {
  const samples: number[] = [];
  for (let i = 0; i + 1 < data.length; i += 2) {
    samples.push(data.readInt16LE(i));
  }
  return samples;
}

function decodePcm24(data: Buffer): number[] {
  const samples: number[] = [];
  for (let i = 0; i + 2 < data.length; i += 3) {
    let v = data[i] | (data[i + 1] << 8) | (data[i + 2] << 16);
    if (v & 0x800000) v -= 0x1000000;
    samples.push(v);
  }
  return samples;
}

function buildAudioLoopbackImage(): Buffer {
  const words: number[] = [];
  // Configure EDMA PaRAM 0 (RX -> 0x11820000, 64 B = 8 stereo frames)
  emitMmioWr(words, 0x01c04000 + 0x00, 1 << 20);
  emitMmioWr(words, 0x01c04000 + 0x08, 0x00010040);
  emitMmioWr(words, 0x01c04000 + 0x0c, 0x11820000);
  emitMmioWr(words, 0x01c04000 + 0x14, 0x0000ffff);
  // Configure EDMA PaRAM 1 (TX <- 0x11820000, same buffer -> direct loopback)
  emitMmioWr(words, 0x01c04020 + 0x04, 0x11820000);
  emitMmioWr(words, 0x01c04020 + 0x08, 0x00010040);
  emitMmioWr(words, 0x01c04020 + 0x14, 0x0000ffff);
  // Enable EDMA ch0 & ch1 + McASP0 GBLCTL RX/TX
  emitMmioWr(words, 0x01c02230, 0x00000003);
  emitMmioWr(words, 0x01d00044, 0x00001c1c);
  // Self-loop at current PC
  const loopPc = L2_BASE + (words.length + 2) * 4;
  emitMov32(words, 4, 1, loopPc);
  words.push(encBRegS2(4));
  words.push(encNop(5));
  return packL2(words);
}

describe("DSP sys-emu validation", () => {
  it("accepts healthy stock metrics", () => {
    validateStockMetrics(passingMetrics(), { txToggle: true });
  });

  it("rejects EMIFA writes", () => {
    const metrics = passingMetrics();
    metrics.emifa_writes = 1;
    assert.throws(() => validateStockMetrics(metrics), /EMIFA CS2/);
  });

  it("rejects audio frame overruns", () => {
    const metrics = passingMetrics();
    metrics.audio_frame_overruns = 1;
    assert.throws(() => validateStockMetrics(metrics), /overruns/);
  });

  it("rejects bad UART version reply", () => {
    const metrics = passingMetrics();
    metrics.uart0_replies![0].reply = "0000";
    assert.throws(() => validateStockMetrics(metrics), /0xf0/);
  });

  it("rejects insufficient INT5 frames", () => {
    const metrics = passingMetrics();
    metrics.int5_frames = 12;
    assert.throws(() => validateStockMetrics(metrics), /INT5/);
  });

  it("rejects missing TX toggle observation when enabled", () => {
    const metrics = passingMetrics();
    metrics.tx_active_observed = false;
    assert.throws(() => validateStockMetrics(metrics, { txToggle: true }), /TX toggle/);
    // Allowed when txToggle is disabled
    validateStockMetrics(metrics, { txToggle: false });
  });

  it("rejects budget exhaustion and short INT5 counts in validateCompletionMetrics", () => {
    const metrics = passingMetrics();
    validateCompletionMetrics(metrics, { minInt5: 40 });
    const exhausted: SysEmuMetrics = {
      ...metrics,
      status: "budget_exhausted",
      target_reached: false,
      int5_frames: 0,
    };
    assert.throws(() => validateCompletionMetrics(exhausted, { minInt5: 40 }), /budget_exhausted/);
    const short: SysEmuMetrics = { ...metrics, int5_frames: 10 };
    assert.throws(() => validateCompletionMetrics(short, { minInt5: 40 }), /INT5/);
  });
});

describe("DSP sys-emu patch overlays and native backend", () => {
  it("applies dat-l2 overlays and enforces expect checks", () => {
    const base = Buffer.alloc(L2_SIZE);
    Buffer.from("11223344", "hex").copy(base, 0x100);
    withTempDir("dsp-sys-emu-datl2-", (tmp) => {
      const p = join(tmp, "overlay.patch.json");
      writeFileSync(
        p,
        JSON.stringify({
          id: "unit-dat-l2",
          targets: {
            dsp: {
              format: "dat-l2",
              sections: [{ address: hexAddr(L2_BASE + 0x200), hex: "aabbccdd" }],
              regions: [
                {
                  address: hexAddr(L2_BASE + 0x100),
                  expect: "11223344",
                  hex: "55667788",
                },
              ],
            },
          },
        }),
        "utf8",
      );
      const { l2: patched, appliedIds } = applyPatchJsons(base, [p]);
      assert.deepEqual(appliedIds, ["unit-dat-l2"]);
      assert.deepEqual(patched.subarray(0x100, 0x104), Buffer.from("55667788", "hex"));
      assert.deepEqual(patched.subarray(0x200, 0x204), Buffer.from("aabbccdd", "hex"));

      // Expect mismatch must fail closed
      base[0x100] = 0xff;
      assert.throws(() => applyPatchJsons(base, [p]), /expect mismatch/);
    });
  });

  it("lifts legacy format='dat' patches into L2 RAM", () => {
    // Tiny synthetic TI boot table (.dat): 12-byte header + 1 section + 0 terminator
    const rawDat = Buffer.concat([
      Buffer.alloc(12),
      packU32Le(4, L2_BASE + 0x40),
      Buffer.from("01020304", "hex"),
      packU32Le(0),
    ]);
    withTempDir("dsp-sys-emu-legacy-", (tmp) => {
      const datPath = join(tmp, "fake.dat");
      writeFileSync(datPath, rawDat);
      const p = join(tmp, "legacy.patch.json");
      writeFileSync(
        p,
        JSON.stringify({
          id: "unit-legacy-dat",
          targets: {
            dsp: {
              format: "dat",
              regions: [{ offset: 20, expect: "01020304", hex: "deadbeef" }],
            },
          },
        }),
        "utf8",
      );
      const { l2: patched, appliedIds } = applyPatchJsons(Buffer.alloc(L2_SIZE), [p], datPath);
      assert.deepEqual(appliedIds, ["unit-legacy-dat"]);
      assert.deepEqual(patched.subarray(0x40, 0x44), Buffer.from("deadbeef", "hex"));
    });
  });

  it("stacks legacy dat and modern dat-l2 patches order-independently and catches collisions", () => {
    const stockSec = Buffer.from("0102030405060708090a0b0c0d0e0f10", "hex");
    const rawDat = Buffer.concat([
      Buffer.alloc(12),
      packU32Le(stockSec.length, L2_BASE + 0x40),
      stockSec,
      packU32Le(0),
    ]);

    const baseL2 = Buffer.alloc(L2_SIZE);
    stockSec.copy(baseL2, 0x40);

    withTempDir("dsp-sys-emu-stack-", (tmp) => {
      const datPath = join(tmp, "stock.dat");
      writeFileSync(datPath, rawDat);

      // Legacy dat patch edits bytes 0x40..0x44 and appends a new section at 0x100
      const newSec = Buffer.concat([packU32Le(4, L2_BASE + 0x100), Buffer.from("cafebabe", "hex")]);
      const pLegacy = join(tmp, "legacy.patch.json");
      writeFileSync(
        pLegacy,
        JSON.stringify({
          id: "legacy-scope",
          targets: {
            dsp: {
              format: "dat",
              result_size: rawDat.length + newSec.length,
              regions: [
                { offset: 20, expect: "01020304", hex: "deadbeef" },
                {
                  offset: rawDat.length - 4,
                  hex: Buffer.concat([newSec, packU32Le(0)]).toString("hex"),
                },
              ],
            },
          },
        }),
        "utf8",
      );

      // Modern dat-l2 patch edits disjoint bytes 0x48..0x4c + new section at 0x200
      const pL2 = join(tmp, "modern.patch.json");
      writeFileSync(
        pL2,
        JSON.stringify({
          id: "modern-idle",
          targets: {
            dsp: {
              format: "dat-l2",
              sections: [{ address: hexAddr(L2_BASE + 0x200), hex: "11223344" }],
              regions: [{ offset: hexAddr(L2_BASE + 0x48), expect: "090a0b0c", hex: "aabbccdd" }],
            },
          },
        }),
        "utf8",
      );

      const { l2: fwd, appliedIds: fwdIds } = applyPatchJsons(baseL2, [pLegacy, pL2], datPath);
      const { l2: rev, appliedIds: revIds } = applyPatchJsons(baseL2, [pL2, pLegacy], datPath);
      assert.deepEqual(fwdIds, ["legacy-scope", "modern-idle"]);
      assert.deepEqual(revIds, ["modern-idle", "legacy-scope"]);
      assert.deepEqual(fwd, rev);
      assert.deepEqual(fwd.subarray(0x40, 0x44), Buffer.from("deadbeef", "hex"));
      assert.deepEqual(fwd.subarray(0x48, 0x4c), Buffer.from("aabbccdd", "hex"));
      assert.deepEqual(fwd.subarray(0x100, 0x104), Buffer.from("cafebabe", "hex"));
      assert.deepEqual(fwd.subarray(0x200, 0x204), Buffer.from("11223344", "hex"));

      // Overlapping edits at 0x40..0x44 must be rejected in BOTH orders
      const pCollide = join(tmp, "collide.patch.json");
      writeFileSync(
        pCollide,
        JSON.stringify({
          id: "colliding-l2",
          targets: {
            dsp: {
              format: "dat-l2",
              regions: [{ offset: hexAddr(L2_BASE + 0x40), hex: "55667788" }],
            },
          },
        }),
        "utf8",
      );
      assert.throws(() => applyPatchJsons(baseL2, [pLegacy, pCollide], datPath), /collision/);
      assert.throws(() => applyPatchJsons(baseL2, [pCollide, pLegacy], datPath), /collision/);

      // Overlapping dat-l2 sections must also be rejected
      const pSecCollide = join(tmp, "sec-collide.patch.json");
      writeFileSync(
        pSecCollide,
        JSON.stringify({
          id: "sec-collide",
          targets: {
            dsp: {
              format: "dat-l2",
              sections: [{ address: hexAddr(L2_BASE + 0x200), hex: "99887766" }],
            },
          },
        }),
        "utf8",
      );
      assert.throws(() => applyPatchJsons(baseL2, [pL2, pSecCollide]), /collision/);
    });
  });

  it("runs a synthetic L2 image in both interpreter and AOT modes", () => {
    const l2 = Buffer.alloc(4096);
    withTempDir("dsp-sys-emu-synth-", (tmp) => {
      const img = join(tmp, "synthetic.bin");
      writeFileSync(img, l2);
      for (const aot of [false, true]) {
        const metrics = runSysEmu(img, {
          backend: "native",
          entry: hexAddr(L2_BASE),
          minInt5: 0,
          maxCycles: 16,
          txToggle: null,
          verifyStock: false,
          aot,
        });
        assert.equal(metrics.status, "ok");
        assert.equal(metrics.total_cycles, 16);
        assert.equal(metrics.active_cycles, 16);
        assert.equal(metrics.emifa_writes, 0);
        assert.equal(metrics.dvs_flash_guard, true);
        assert.ok(metrics.profile !== undefined);
        assert.equal(metrics.profile.int5_budget_cycles, 122880);
        assert.equal(metrics.profile.frame4ms_budget_cycles, 1474560);
      }
    });
  });
});

describe("DSP Layer 5 harness", () => {
  const runner = ensureNativeRunner();

  it("handles WAV in/out PCM16, PCM24, float32 resampling, and invalid WAV errors", () => {
    const imgBytes = buildAudioLoopbackImage();
    withTempDir("dsp-sys-emu-wav-", (tmp) => {
      const img = join(tmp, "loopback.bin");
      writeFileSync(img, imgBytes);

      // 1) PCM16 96 kHz mono -> 16-bit WAV out exact roundtrip
      const in16 = join(tmp, "in16.wav");
      const out16 = join(tmp, "out16.wav");
      const base16 = [0, 1234, -2345, 16000, -16000, 30000, -30000, 500];
      const src16 = [...base16, ...base16];
      const payload16 = Buffer.alloc(src16.length * 2);
      src16.forEach((v, i) => payload16.writeInt16LE(v, i * 2));
      writeWav(in16, { fmtTag: 1, channels: 1, sampleRate: 96000, bits: 16, payload: payload16 });

      const m16 = runSysEmu(img, {
        backend: "native",
        entry: hexAddr(L2_BASE),
        minInt5: 0,
        maxCycles: 300_000, // 2 DMA ticks -> 16 stereo frames
        txToggle: null,
        verifyStock: false,
        aot: false,
        wavIn: in16,
        wavOut: out16,
        wavBits: 16,
        noUartScript: true,
      });
      assert.equal(m16.status, "ok");
      const w16 = readWav(out16);
      assert.deepEqual([w16.channels, w16.sampWidth, w16.sampleRate], [1, 2, 96000]);
      const got16 = decodePcm16(w16.data);
      assert.deepEqual(got16.slice(0, src16.length), src16);

      // 2) PCM24 96 kHz stereo -> 24-bit WAV out preserves slot0 exact 24-bit precision
      const in24 = join(tmp, "in24.wav");
      const out24 = join(tmp, "out24.wav");
      const src24L = [
        0x123456,
        -0x234567,
        0x000001,
        -0x000001,
        0x7fffff,
        -0x800000,
        42,
        -42,
      ];
      const raw24 = Buffer.alloc(src24L.length * 6);
      src24L.forEach((v, i) => {
        const u = v & 0xffffff;
        raw24[i * 6 + 0] = u & 0xff;
        raw24[i * 6 + 1] = (u >>> 8) & 0xff;
        raw24[i * 6 + 2] = (u >>> 16) & 0xff;
      });
      writeWav(in24, { fmtTag: 1, channels: 2, sampleRate: 96000, bits: 24, payload: raw24 });

      runSysEmu(img, {
        backend: "native",
        entry: hexAddr(L2_BASE),
        minInt5: 0,
        maxCycles: 150_000, // 1 DMA tick -> 8 frames
        txToggle: null,
        verifyStock: false,
        aot: false,
        wavIn: in24,
        wavOut: out24,
        wavBits: 24,
        noUartScript: true,
      });
      const w24 = readWav(out24);
      assert.deepEqual([w24.channels, w24.sampWidth, w24.sampleRate], [1, 3, 96000]);
      const got24 = decodePcm24(w24.data);
      assert.deepEqual(got24.slice(0, src24L.length), src24L);

      // 3) IEEE float32 48 kHz mono -> resampled to 96 kHz -> 16-bit WAV out
      const inF32 = join(tmp, "in_f32_48k.wav");
      const outF32 = join(tmp, "out_f32.wav");
      const f32Vals = [0.5, 0.5, -0.5, -0.5, 0.25, 0.25, 0.0, 0.0];
      const payloadF32 = Buffer.alloc(f32Vals.length * 4);
      f32Vals.forEach((v, i) => payloadF32.writeFloatLE(v, i * 4));
      writeWav(inF32, { fmtTag: 3, channels: 1, sampleRate: 48000, bits: 32, payload: payloadF32 });

      runSysEmu(img, {
        backend: "native",
        entry: hexAddr(L2_BASE),
        minInt5: 0,
        maxCycles: 150_000,
        txToggle: null,
        verifyStock: false,
        aot: false,
        wavIn: inF32,
        wavOut: outF32,
        wavBits: 16,
        noUartScript: true,
      });
      const gotF = decodePcm16(readWav(outF32).data);
      assert.ok(Math.abs(gotF[0] - 16384) <= 2, `got_f[0]=${gotF[0]}`);
      assert.ok(Math.abs(gotF[1] - 16384) <= 2, `got_f[1]=${gotF[1]}`);

      // 4) Invalid WAV header & unsupported sample rate must fail loudly
      const badHdr = join(tmp, "bad.wav");
      writeFileSync(badHdr, Buffer.from("NOT_A_WAV_FILE".repeat(8), "ascii"));
      const pBad = spawnSync(runner, ["--image", img, "--wav-in", badHdr, "--no-aot"], {
        encoding: "utf8",
      });
      assert.notEqual(pBad.status, 0);
      assert.match(pBad.stderr, /RIFF\/WAVE/);

      const badSr = join(tmp, "bad_sr.wav");
      writeWav(badSr, {
        fmtTag: 1,
        channels: 1,
        sampleRate: 1234,
        bits: 16,
        payload: Buffer.alloc(4),
      });
      const pSr = spawnSync(runner, ["--image", img, "--wav-in", badSr, "--no-aot"], {
        encoding: "utf8",
      });
      assert.notEqual(pSr.status, 0);
      assert.match(pSr.stderr, /unsupported sample rate/);
    });
  });

  it("injects timed UART0 commands and validates --cmd errors", () => {
    const words: number[] = [];
    emitMov32(words, 4, 1, L2_BASE + 8);
    words.push(encBRegS2(4));
    words.push(encNop(5));
    withTempDir("dsp-sys-emu-cmd-", (tmp) => {
      const img = join(tmp, "loop.bin");
      writeFileSync(img, packL2(words));

      const m = runSysEmu(img, {
        backend: "native",
        entry: hexAddr(L2_BASE),
        minInt5: 0,
        maxCycles: 300_000,
        txToggle: null,
        verifyStock: false,
        aot: false,
        cmds: ["0.5:310000", "0.2:f0"],
        noUartScript: true,
      });
      assert.equal(m.timed_cmds_injected, 2);
      assert.equal(m.uart0_rx_count, 4);

      // With a positive INT5 target and a late --cmd that never settles before
      // max_cycles, c674x_run must report budget_exhausted / target_reached=false
      const mShort = runSysEmu(img, {
        backend: "native",
        entry: hexAddr(L2_BASE),
        minInt5: 1,
        maxCycles: 300_000,
        txToggle: null,
        verifyStock: false,
        aot: false,
        cmds: ["10:f0"],
        noUartScript: true,
      });
      assert.equal(mShort.status, "budget_exhausted");
      assert.equal(mShort.target_reached, false);

      const pBad = spawnSync(runner, ["--image", img, "--cmd", "bad:zz", "--no-aot"], {
        encoding: "utf8",
      });
      assert.equal(pBad.status, 2);
      assert.match(pBad.stderr, /invalid --cmd/);
    });
  });

  it("enforces --fail-on-overrun and GP1[1] profiler measurements", () => {
    // Synthetic program: set GP1[1] (bit 17), spin > 1,474,560 cycles, clear GP1[1], loop
    const words: number[] = [];
    emitMmioWr(words, 0x01e26018, 1 << 17); // SET_DATA01 bit 17
    // A1 = 220000 (~1,540,000 cycles at 7 cycles/iter > 1,474,560!)
    emitMov32(words, 1, 0, 220000);
    const loopPc = L2_BASE + (words.length + 2) * 4;
    emitMov32(words, 5, 1, loopPc);
    // [A1] ADD.L1 -1, A1, A1
    words.push(((4 << 29) | (1 << 23) | (1 << 18) | (0x1f << 13) | 0x0058) >>> 0);
    words.push(encBRegS2(5, 4));
    words.push(encNop(5));
    emitMmioWr(words, 0x01e2601c, 1 << 17); // CLR_DATA01 bit 17
    const donePc = L2_BASE + (words.length + 2) * 4;
    emitMov32(words, 4, 1, donePc);
    words.push(encBRegS2(4));
    words.push(encNop(5));

    withTempDir("dsp-sys-emu-overrun-", (tmp) => {
      const img = join(tmp, "overrun.bin");
      writeFileSync(img, packL2(words));

      // Without --fail-on-overrun: exits 0 and reports exact overrun count
      const m = runSysEmu(img, {
        backend: "native",
        entry: hexAddr(L2_BASE),
        minInt5: 0,
        maxCycles: 1_600_000,
        txToggle: null,
        verifyStock: false,
        aot: false,
        failOnOverrun: false,
        noUartScript: true,
      });
      assert.equal(m.profile?.gp1_1_pulse_count, 1);
      assert.ok((m.profile?.gp1_1_cycles_max ?? 0) > 1_474_560);
      assert.equal(m.profile?.frame4ms_overruns, 1);

      // With --fail-on-overrun: exits non-zero (rc=3) with clear diagnostic
      const outJson = join(tmp, "overrun.json");
      const proc = spawnSync(
        runner,
        [
          "--image",
          img,
          "--entry",
          hexAddr(L2_BASE),
          "--min-int5",
          "0",
          "--max-cycles",
          "1600000",
          "--no-uart-script",
          "--no-aot",
          "--fail-on-overrun",
          "--out-json",
          outJson,
        ],
        { encoding: "utf8" },
      );
      assert.equal(proc.status, 3);
      assert.match(proc.stderr, /CPU budget overrun/);
      assert.equal(existsSync(outJson), true);
    });
  });

  it("enforces DVS flash guards across interpreter and AOT modes", () => {
    withTempDir("dsp-sys-emu-dvs-", (tmp) => {
      // Case 1: EMIFA NOR write (0x60180010)
      const wEmifa: number[] = [];
      emitMmioWr(wEmifa, 0x60180010, 0x12345678);
      const loopPc = L2_BASE + (wEmifa.length + 2) * 4;
      emitMov32(wEmifa, 4, 1, loopPc);
      wEmifa.push(encBRegS2(4));
      wEmifa.push(encNop(5));
      const imgEmifa = join(tmp, "emifa.bin");
      writeFileSync(imgEmifa, packL2(wEmifa));

      // Case 2: DVS NOR writer entrypoint PC (0x1180ac34)
      const wWriter: number[] = [];
      emitMov32(wWriter, 4, 1, 0x1180ac34);
      wWriter.push(encBRegS2(4));
      wWriter.push(encNop(5));
      const imgWriter = join(tmp, "writer.bin");
      const l2Writer = packL2(wWriter);
      // Put self-loop at 0x1180ac34 so --allow-dvs-flash finishes cleanly
      const wAt: number[] = [];
      emitMov32(wAt, 4, 1, 0x1180ac34 + 8);
      wAt.push(encBRegS2(4));
      wAt.push(encNop(5));
      wAt.forEach((w, i) => l2Writer.writeUInt32LE(w >>> 0, 0x1180ac34 - L2_BASE + i * 4));
      writeFileSync(imgWriter, l2Writer);

      // Case 3: dsp_dvs_state unexpected write (0x11833300)
      const wState: number[] = [];
      emitMmioWr(wState, 0x11833300, 0x0000cafe);
      const loopS = L2_BASE + (wState.length + 2) * 4;
      emitMov32(wState, 4, 1, loopS);
      wState.push(encBRegS2(4));
      wState.push(encNop(5));
      const imgState = join(tmp, "state.bin");
      writeFileSync(imgState, packL2(wState));

      const cases: readonly [string, string][] = [
        [imgEmifa, "reason=emifa_nor_write"],
        [imgWriter, "reason=dvs_writer_entry"],
        [imgState, "reason=dvs_state_unexpected_write"],
      ];
      for (const aotFlag of ["--no-aot", "--aot"]) {
        for (const [imgPath, expectedReason] of cases) {
          // Guard enabled by default -> must fail loudly
          const pFail = spawnSync(
            runner,
            [
              "--image",
              imgPath,
              "--entry",
              hexAddr(L2_BASE),
              "--min-int5",
              "0",
              "--max-cycles",
              "64",
              "--no-uart-script",
              aotFlag,
              "--aot-cache-dir",
              join(tmp, "aot-cache"),
            ],
            { encoding: "utf8" },
          );
          assert.notEqual(pFail.status, 0, `${aotFlag} ${imgPath}`);
          assert.match(pFail.stderr, /dvs_flash_guard tripped/);
          assert.ok(pFail.stderr.includes(expectedReason), `expected ${expectedReason} in ${pFail.stderr}`);

          // Opt-out via --allow-dvs-flash -> succeeds cleanly
          const pOk = spawnSync(
            runner,
            [
              "--image",
              imgPath,
              "--entry",
              hexAddr(L2_BASE),
              "--min-int5",
              "0",
              "--max-cycles",
              "64",
              "--no-uart-script",
              "--allow-dvs-flash",
              aotFlag,
              "--aot-cache-dir",
              join(tmp, "aot-cache"),
            ],
            { encoding: "utf8" },
          );
          assert.equal(pOk.status, 0, pOk.stderr);
          const doc = JSON.parse(pOk.stdout) as SysEmuMetrics;
          assert.equal(doc.status, "ok");
          assert.equal(doc.dvs_flash_guard, false);
        }
      }
    });
  });
});

describe("DSP sys-emu CLI and Python compatibility shim", () => {
  it("parses all CLI flags including repeatable options, aliases, and --flag=value", () => {
    const parsed = parseCliArgs([
      "decoded.bin",
      "--backend=native",
      "--entry",
      "0x11800000",
      "--min-int5=12",
      "--max-cycles",
      "500000",
      "--timer2-prescale=50",
      "--tx-toggle=",
      "--patch-json",
      "a.json",
      "--patch-json=b.json",
      "--stock-dat",
      "stock.dat",
      "--no-aot",
      "--aot",
      "--wav-in",
      "in.wav",
      "--wav-out=out.wav",
      "--wav-bits",
      "24",
      "--cmd",
      "1:f0",
      "--cmd=2:a1",
      "--budget-fail",
      "--allow-dvs-flash",
      "--out-json",
      "metrics.json",
      "--json",
      "--skip-stock-assertions",
    ]);
    assert.equal(parsed.decodedImage, "decoded.bin");
    assert.equal(parsed.backend, "native");
    assert.equal(parsed.entry, "0x11800000");
    assert.equal(parsed.minInt5, 12);
    assert.equal(parsed.maxCycles, 500000);
    assert.equal(parsed.timer2Prescale, 50);
    assert.equal(parsed.txToggle, "");
    assert.deepEqual(parsed.patchJsons, ["a.json", "b.json"]);
    assert.equal(parsed.stockDat, "stock.dat");
    assert.equal(parsed.aot, true);
    assert.equal(parsed.wavIn, "in.wav");
    assert.equal(parsed.wavOut, "out.wav");
    assert.equal(parsed.wavBits, 24);
    assert.deepEqual(parsed.cmds, ["1:f0", "2:a1"]);
    assert.equal(parsed.failOnOverrun, true);
    assert.equal(parsed.allowDvsFlash, true);
    assert.equal(parsed.outJson, "metrics.json");
    assert.equal(parsed.json, true);
    assert.equal(parsed.skipStockAssertions, true);

    assert.throws(() => parseCliArgs(["--wav-bits", "32", "decoded.bin"]), /invalid choice/);
    assert.throws(() => parseCliArgs(["--backend", "bogus", "decoded.bin"]), /invalid choice/);
    assert.throws(() => parseCliArgs(["--unknown-flag", "decoded.bin"]), /unrecognized argument/);
    assert.throws(() => parseCliArgs([]), /required: decoded_image/);
  });

  it("forwards cleanly from tools/check_dsp_sys_emu.py to tools/check-dsp-sys-emu.ts", () => {
    const shimPath = join(ROOT, "tools", "check_dsp_sys_emu.py");
    const shimText = readFileSync(shimPath, "utf8");
    // ft-891-patches probes tools/check_dsp_sys_emu.py for "--fail-on-overrun" before enabling it.
    assert.ok(shimText.includes("--fail-on-overrun"), "shim must preserve --fail-on-overrun probe marker");

    const helpProc = spawnSync("python3", ["-m", "tools.check_dsp_sys_emu", "--help"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    assert.equal(helpProc.status, 0, helpProc.stderr);
    assert.match(helpProc.stdout, /tools\/check-dsp-sys-emu\.ts/);
    assert.match(helpProc.stdout, /--fail-on-overrun/);
    assert.match(helpProc.stdout, /--skip-stock-assertions/);

    withTempDir("dsp-sys-emu-shim-", (tmp) => {
      const fakeBin = join(tmp, "not-stock.bin");
      writeFileSync(fakeBin, Buffer.alloc(L2_SIZE));
      const proc = spawnSync(
        "python3",
        [
          "-m",
          "tools.check_dsp_sys_emu",
          fakeBin,
          "--backend",
          "native",
          "--skip-stock-assertions",
          "--json",
          "--fail-on-overrun",
        ],
        { cwd: ROOT, encoding: "utf8" },
      );
      assert.equal(proc.status, 2);
      assert.match(proc.stderr, /check-dsp-sys-emu: error: expected decoded stock DSP/);
    });
  });
});
