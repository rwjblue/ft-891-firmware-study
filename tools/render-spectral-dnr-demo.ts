#!/usr/bin/env node
/**
 * Render real FT-891 DSP 02-05 audio comparisons for the Spectral DNR web demo.
 *
 * Feeds a 12 kHz mono 16-bit PCM WAV recording (e.g. live HF VOLMET USB from a
 * public KiwiSDR with NB/NR/squelch OFF) through the actual compiled FT-891
 * TMS320C6746 `dsp_dnr_update` (0x1180da0c) routine — both stock Yaesu
 * leaky-LMS (`opcode 0x48 = 0`) and patched `spectral-dnr` (`opcode 0x48 = 1`)
 * across all 15 DNR levels (`1..15`) — using `ft891-sim`'s `c674x-call`.
 *
 * Clean-room note: requires a user-supplied stock `FT-891_Firmware_Update_2022_12.zip`
 * (or decoded `AH065_V0205.dat`) strictly outside this repository. Only the
 * rendered MP3 audio clips are written to `site/web/audio/spectral-dnr/<clip-id>/`.
 *
 * Source attribution for default `shannon-volmet-8957khz` clip:
 *   Shannon VOLMET (8957 kHz USB, English aviation weather broadcast)
 *   Captured live 2027-01-02T15:17:17Z via public KiwiSDR DF3LZ (Hamburg, DE,
 *   33 m T2FD, http://85.183.11.108:8073), 300–2900 Hz USB passband, NB/NR/squelch OFF,
 *   avg S-meter -94.9 dBm, ~8.9 dB speech-to-noise dynamic range.
 *   Warmup: 0.0–4.2 s; rendered slice: 4.2–14.4 s (10.20 s).
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { applyPatchJsons } from "./check-dsp-sys-emu.ts";
import { buildC674xCall } from "./simbuild.ts";

function parseTiBootSections(blob: Uint8Array): { addr: number; data: Uint8Array }[] {
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const sections: { addr: number; data: Uint8Array }[] = [];
  let pos = 12;
  while (pos + 4 <= blob.length) {
    const secSize = view.getUint32(pos, true);
    if (secSize === 0) break;
    if (pos + 8 + secSize > blob.length) {
      throw new Error(`truncated TI boot-table section at 0x${pos.toString(16)}`);
    }
    const addr = view.getUint32(pos + 4, true);
    sections.push({ addr, data: blob.subarray(pos + 8, pos + 8 + secSize) });
    pos += 8 + secSize;
  }
  return sections;
}

const REPO_ROOT = resolve(import.meta.dirname, "..");
const L2_BASE = 0x11800000;
const L2_SIZE = 256 * 1024;
const DEFAULT_RET_SENTINEL = 0x1183ff80;

const AUTO_INIT = 0x118164e0;
const CINIT_TABLE = 0x11817400;
const SPECTRAL_BOOT_INIT = 0x11836e00;
const DNR_UPDATE = 0x1180da0c;
const RX_STAGE_BUF = 0x118264a0;

const REG_RX_MODE = 0x1183206e;      // 0 = USB, 1 = LSB
const REG_DNR_LEVEL = 0x11832096;    // 0 = OFF, 1..15
const REG_SPECTRAL_DNR = 0x1183209c; // 0 = YAESU stock LMS, 1 = SPECTRAL

const SAMPLE_RATE = 12000;
const BLOCK_LEN = 48;
const STOCK_LMS_DELAY = 36;     // exact 36-sample (3.00 ms) stock leaky-LMS decorrelation delay
const SPECTRAL_OLA_DELAY = 128; // exact 128-sample (10.67 ms) STFT OLA latency

function hex32(v: number): string {
  return `0x${(v >>> 0).toString(16).padStart(8, "0")}`;
}

function f32ToU32(val: number): number {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setFloat32(0, val, true);
  return view.getUint32(0, true);
}

function u32ToF32(bits: number): number {
  const buf = new ArrayBuffer(4);
  const view = new DataView(buf);
  view.setUint32(0, bits >>> 0, true);
  return view.getFloat32(0, true);
}

function readWavMono12k(wavPath: string): Float32Array {
  const buf = readFileSync(wavPath);
  if (buf.subarray(0, 4).toString("ascii") !== "RIFF" || buf.subarray(8, 12).toString("ascii") !== "WAVE") {
    throw new Error(`${wavPath}: not a RIFF/WAVE file`);
  }
  let pos = 12;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let audioFormat = 0;
  let dataChunk: Buffer | null = null;
  while (pos + 8 <= buf.length) {
    const id = buf.subarray(pos, pos + 4).toString("ascii");
    const size = buf.readUInt32LE(pos + 4);
    const body = buf.subarray(pos + 8, pos + 8 + size);
    if (id === "fmt ") {
      audioFormat = body.readUInt16LE(0);
      channels = body.readUInt16LE(2);
      sampleRate = body.readUInt32LE(4);
      bitsPerSample = body.readUInt16LE(14);
    } else if (id === "data") {
      dataChunk = body;
    }
    pos += 8 + size + (size & 1);
  }
  if (!dataChunk || audioFormat !== 1 || channels !== 1 || bitsPerSample !== 16) {
    throw new Error(`${wavPath}: expected mono 16-bit PCM WAV (got fmt=${audioFormat}, ch=${channels}, bits=${bitsPerSample})`);
  }
  if (sampleRate !== SAMPLE_RATE) {
    throw new Error(`${wavPath}: expected ${SAMPLE_RATE} Hz WAV, got ${sampleRate} Hz`);
  }
  const n = dataChunk.length >>> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = dataChunk.readInt16LE(i * 2) / 32768;
  }
  return out;
}

function extractStockDatFromZip(zipPath: string): Buffer {
  const list = spawnSync("unzip", ["-Z1", zipPath], { encoding: "utf8" });
  if (list.status !== 0) {
    throw new Error(`unzip -Z1 failed on ${zipPath}: ${list.stderr}`);
  }
  const match = list.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /(?:^|\/)AH065_V0205\.dat$/i.test(l));
  if (!match) {
    throw new Error(`AH065_V0205.dat not found in ${zipPath}`);
  }
  const extracted = spawnSync("unzip", ["-p", zipPath, match], { maxBuffer: 4 * 1024 * 1024 });
  if (extracted.status !== 0) {
    throw new Error(`unzip -p failed for ${match}: ${extracted.stderr?.toString("utf8")}`);
  }
  return Buffer.from(extracted.stdout);
}

function buildPatchedL2(stockDat: Buffer, patchJsonPath: string): Buffer {
  const baseL2 = Buffer.alloc(L2_SIZE);
  for (const { addr, data } of parseTiBootSections(stockDat)) {
    const off = addr - L2_BASE;
    if (off < 0 || off + data.length > L2_SIZE) {
      throw new Error(`TI boot section out of L2 range: 0x${addr.toString(16)} (${data.length} B)`);
    }
    baseL2.set(data, off);
  }
  const { l2 } = applyPatchJsons(baseL2, [patchJsonPath]);
  return l2;
}

function runDnrCondition(
  c674xCallBin: string,
  l2ImgPath: string,
  inputSamples: Float32Array,
  engine: "stock" | "spectral",
  level: number,
): Promise<Float32Array> {
  return new Promise((resolveRun, rejectRun) => {
    const blocks = Math.floor(inputSamples.length / BLOCK_LEN);
    const totalSamples = blocks * BLOCK_LEN;
    const lines: string[] = [
      "reset",
      `reg B3 ${hex32(DEFAULT_RET_SENTINEL)}`,
      `reg A4 ${hex32(CINIT_TABLE)}`,
      `run ${hex32(AUTO_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 500000`,
      `reg B3 ${hex32(DEFAULT_RET_SENTINEL)}`,
      `run ${hex32(SPECTRAL_BOOT_INIT)} ${hex32(DEFAULT_RET_SENTINEL)} 2000000`,
      `write16 ${hex32(REG_RX_MODE)} 0x0000`,
      `write16 ${hex32(REG_DNR_LEVEL)} ${hex32(level)}`,
      `write16 ${hex32(REG_SPECTRAL_DNR)} ${engine === "spectral" ? "0x0001" : "0x0000"}`,
    ];

    for (let b = 0; b < blocks; b++) {
      const baseIdx = b * BLOCK_LEN;
      for (let k = 0; k < BLOCK_LEN; k++) {
        lines.push(`write32 ${hex32(RX_STAGE_BUF + k * 4)} ${hex32(f32ToU32(inputSamples[baseIdx + k]))}`);
      }
      lines.push(`reg B3 ${hex32(DEFAULT_RET_SENTINEL)}`);
      lines.push(`reg A4 ${hex32(RX_STAGE_BUF)}`);
      lines.push(`run ${hex32(DNR_UPDATE)} ${hex32(DEFAULT_RET_SENTINEL)} 500000`);
      for (let k = 0; k < BLOCK_LEN; k++) {
        lines.push(`read32 ${hex32(RX_STAGE_BUF + k * 4)}`);
      }
    }
    lines.push("quit");

    const child = spawn(c674xCallBin, [l2ImgPath], { stdio: ["pipe", "pipe", "pipe"] });
    const out = new Float32Array(totalSamples);
    let stderr = "";
    let leftover = "";
    let lineIdx = 0;
    let outIdx = 0;
    const expectedLines = 2 + blocks * (1 + BLOCK_LEN); // AUTO_INIT + BOOT_INIT + blocks*(run + 48 read32)

    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    child.stdout.on("data", (chunk: Buffer) => {
      const text = leftover + chunk.toString("utf8");
      const parts = text.split("\n");
      leftover = parts.pop() ?? "";
      for (const raw of parts) {
        if (!raw) continue;
        const row = JSON.parse(raw) as { status?: number; stopped?: boolean; val?: string };
        if (lineIdx < 2) {
          if (row.status !== 0 || !row.stopped) {
            child.kill();
            rejectRun(new Error(`${engine}-${level}: init call #${lineIdx} failed: ${raw}`));
            return;
          }
        } else {
          const offsetInBlock = (lineIdx - 2) % (1 + BLOCK_LEN);
          if (offsetInBlock === 0) {
            if (row.status !== 0 || !row.stopped) {
              child.kill();
              rejectRun(new Error(`${engine}-${level}: dsp_dnr_update failed at block ${Math.floor((lineIdx - 2) / (1 + BLOCK_LEN))}: ${raw}`));
              return;
            }
          } else {
            const f = u32ToF32(Number(row.val));
            if (!Number.isFinite(f)) {
              child.kill();
              rejectRun(new Error(`${engine}-${level}: non-finite sample at idx ${outIdx}: ${row.val}`));
              return;
            }
            out[outIdx++] = f;
          }
        }
        lineIdx++;
      }
    });

    child.on("error", (err) => rejectRun(err));
    child.on("close", (code) => {
      if (code !== 0) {
        rejectRun(new Error(`${engine}-${level}: c674x-call exited ${code}: ${stderr.trim()}`));
        return;
      }
      if (lineIdx !== expectedLines || outIdx !== totalSamples) {
        rejectRun(new Error(`${engine}-${level}: output mismatch (lines=${lineIdx}/${expectedLines}, samples=${outIdx}/${totalSamples})`));
        return;
      }
      resolveRun(out);
    });

    child.stdin.end(`${lines.join("\n")}\n`);
  });
}

function encodeMp3(ffmpegBin: string, samples: Float32Array, outPath: string, gain: number): void {
  const scaled = new Float32Array(samples.length);
  let maxAbs = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] * gain;
    const clamped = Math.max(-0.99, Math.min(0.99, v));
    if (Math.abs(clamped) > maxAbs) maxAbs = Math.abs(clamped);
    scaled[i] = clamped;
  }
  const rawBytes = Buffer.from(scaled.buffer, scaled.byteOffset, scaled.byteLength);
  const proc = spawnSync(
    ffmpegBin,
    [
      "-y",
      "-hide_banner",
      "-loglevel", "error",
      "-f", "f32le",
      "-ar", String(SAMPLE_RATE),
      "-ac", "1",
      "-i", "pipe:0",
      "-ar", "24000",
      "-ac", "1",
      "-c:a", "libmp3lame",
      "-b:a", "24k",
      outPath,
    ],
    { input: rawBytes },
  );
  if (proc.status !== 0) {
    throw new Error(`ffmpeg failed for ${outPath}: ${proc.stderr?.toString("utf8")}`);
  }
}

function crossCorrPeakLag(ref: Float32Array, test: Float32Array, maxLag = 200): { lag: number; corr: number } {
  const n = Math.min(ref.length, test.length);
  let bestLag = 0;
  let bestCorr = -Infinity;
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let dot = 0;
    let eRef = 0;
    let eTest = 0;
    const start = Math.max(0, -lag);
    const end = Math.min(n, n - lag);
    for (let i = start; i < end; i++) {
      const a = ref[i];
      const b = test[i + lag];
      dot += a * b;
      eRef += a * a;
      eTest += b * b;
    }
    const corr = eRef > 0 && eTest > 0 ? dot / Math.sqrt(eRef * eTest) : 0;
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }
  return { lag: bestLag, corr: bestCorr };
}

function analyzeSignal(ref: Float32Array, test: Float32Array): {
  pauseDropDb: number;
  speechCorr: number;
  maxAbs: number;
  lag: number;
} {
  const frameLen = 600; // 50 ms
  const nFrames = Math.floor(Math.min(ref.length, test.length) / frameLen);
  const refEnergies: { idx: number; e: number }[] = [];
  for (let f = 0; f < nFrames; f++) {
    let e = 0;
    for (let k = 0; k < frameLen; k++) {
      const v = ref[f * frameLen + k];
      e += v * v;
    }
    refEnergies.push({ idx: f, e: e / frameLen });
  }
  const sorted = [...refEnergies].sort((a, b) => a.e - b.e);
  const pauseSet = new Set(sorted.slice(0, Math.max(1, Math.floor(nFrames * 0.20))).map((x) => x.idx));
  const speechSet = new Set(sorted.slice(Math.floor(nFrames * 0.65)).map((x) => x.idx));

  let refPauseE = 0;
  let testPauseE = 0;
  let dotSpeech = 0;
  let eRefSpeech = 0;
  let eTestSpeech = 0;
  let maxAbs = 0;

  for (let i = 0; i < test.length; i++) {
    if (Math.abs(test[i]) > maxAbs) maxAbs = Math.abs(test[i]);
  }
  for (let f = 0; f < nFrames; f++) {
    const base = f * frameLen;
    if (pauseSet.has(f)) {
      for (let k = 0; k < frameLen; k++) {
        refPauseE += ref[base + k] * ref[base + k];
        testPauseE += test[base + k] * test[base + k];
      }
    }
    if (speechSet.has(f)) {
      for (let k = 0; k < frameLen; k++) {
        const a = ref[base + k];
        const b = test[base + k];
        dotSpeech += a * b;
        eRefSpeech += a * a;
        eTestSpeech += b * b;
      }
    }
  }
  const pauseDropDb = 10 * Math.log10(Math.max(refPauseE, 1e-12) / Math.max(testPauseE, 1e-12));
  const { lag, corr: bestCorr } = crossCorrPeakLag(ref, test, 200);
  // Compute speech-frame correlation aligned at `lag` so adaptive FIR group delay doesn't mask correlation
  dotSpeech = 0;
  eRefSpeech = 0;
  eTestSpeech = 0;
  for (let f = 0; f < nFrames; f++) {
    if (!speechSet.has(f)) continue;
    const base = f * frameLen;
    for (let k = 0; k < frameLen; k++) {
      const i = base + k;
      const j = i + lag;
      if (j < 0 || j >= test.length) continue;
      const a = ref[i];
      const b = test[j];
      dotSpeech += a * b;
      eRefSpeech += a * a;
      eTestSpeech += b * b;
    }
  }
  const speechCorr = eRefSpeech > 0 && eTestSpeech > 0 ? dotSpeech / Math.sqrt(eRefSpeech * eTestSpeech) : bestCorr;
  return { pauseDropDb, speechCorr, maxAbs, lag };
}

async function main() {
  const { values } = parseArgs({
    options: {
      zip: { type: "string" },
      "stock-dat": { type: "string" },
      input: { type: "string" },
      "clip-id": { type: "string", default: "shannon-volmet-8957khz" },
      "out-dir": { type: "string" },
      start: { type: "string", default: "4.2" },
      duration: { type: "string", default: "10.2" },
      "input-scale": { type: "string", default: "0.5" },
      ffmpeg: { type: "string", default: "/opt/homebrew/bin/ffmpeg" },
      jobs: { type: "string", default: String(Math.min(8, Math.max(1, cpus().length))) },
    },
  });

  if (!values.input || (!values.zip && !values["stock-dat"])) {
    console.error("Usage: node tools/render-spectral-dnr-demo.ts --zip <FT-891_Firmware_Update_2022_12.zip> --input <12khz_mono.wav> [--clip-id shannon-volmet-8957khz] [--start 4.2] [--duration 10.9] [--input-scale 0.5]");
    process.exit(2);
  }

  const clipId = values["clip-id"]!;
  const outDir = values["out-dir"]
    ? resolve(values["out-dir"])
    : join(REPO_ROOT, "site/web/audio/spectral-dnr", clipId);
  const startSec = Number(values.start);
  const durationSec = Number(values.duration);
  const inputScale = Number(values["input-scale"]);
  const jobs = Math.max(1, Number.parseInt(values.jobs!, 10) || 4);
  const ffmpegBin = existsSync(values.ffmpeg!) ? values.ffmpeg! : "ffmpeg";

  const rawSamples = readWavMono12k(resolve(values.input));
  const startSample = Math.round(startSec * SAMPLE_RATE);
  const outSamples = Math.round(durationSec * SAMPLE_RATE);
  const neededSamples = Math.ceil((startSample + outSamples + SPECTRAL_OLA_DELAY) / BLOCK_LEN) * BLOCK_LEN;
  if (rawSamples.length < neededSamples) {
    throw new Error(`Input WAV too short: ${rawSamples.length} samples, need ${neededSamples} (start=${startSec}s + dur=${durationSec}s + 128 OLA samples)`);
  }
  const simInput = new Float32Array(neededSamples);
  for (let i = 0; i < neededSamples; i++) {
    simInput[i] = rawSamples[i] * inputScale;
  }

  const stockDat = values["stock-dat"]
    ? readFileSync(resolve(values["stock-dat"]))
    : extractStockDatFromZip(resolve(values.zip!));
  const patchJsonPath = join(REPO_ROOT, "site/web/patches/spectral-dnr.patch.json");
  const patchedL2 = buildPatchedL2(stockDat, patchJsonPath);
  const c674xCallBin = buildC674xCall();

  const workDir = mkdtempSync(join(tmpdir(), "ft891-dnr-demo-"));
  try {
    const l2ImgPath = join(workDir, "dsp_spectral_dnr.l2.bin");
    writeFileSync(l2ImgPath, patchedL2);

    type Job = { engine: "stock" | "spectral"; level: number };
    const queue: Job[] = [];
    for (let lvl = 1; lvl <= 15; lvl++) queue.push({ engine: "stock", level: lvl });
    for (let lvl = 1; lvl <= 15; lvl++) queue.push({ engine: "spectral", level: lvl });

    const results = new Map<string, Float32Array>();
    let cursor = 0;

    async function worker() {
      while (cursor < queue.length) {
        const job = queue[cursor++];
        const key = `${job.engine}-${String(job.level).padStart(2, "0")}`;
        const rawOut = await runDnrCondition(c674xCallBin, l2ImgPath, simInput, job.engine, job.level);
        const trimOffset = job.engine === "spectral" ? SPECTRAL_OLA_DELAY : STOCK_LMS_DELAY;
        const sliced = rawOut.subarray(startSample + trimOffset, startSample + trimOffset + outSamples);
        results.set(key, new Float32Array(sliced));
        process.stdout.write(`  rendered ${key}\n`);
      }
    }

    console.log(`Running 30 DSP 02-05 conditions (${(neededSamples / SAMPLE_RATE).toFixed(2)} s input, ${jobs} workers)...`);
    await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, () => worker()));

    const offSlice = new Float32Array(simInput.subarray(startSample, startSample + outSamples));

    // Use one shared playback gain across all 31 clips so noise-floor drops and
    // loudness differences between Off / Stock / Spectral stay 100% honest.
    let globalPeak = 0;
    for (const s of offSlice) if (Math.abs(s) > globalPeak) globalPeak = Math.abs(s);
    for (const arr of results.values()) {
      for (const s of arr) if (Math.abs(s) > globalPeak) globalPeak = Math.abs(s);
    }
    const playbackGain = globalPeak > 0 ? 0.85 / globalPeak : 1.0;

    console.log(`\nVerification summary (clip=${clipId}, duration=${durationSec.toFixed(2)} s, inputScale=${inputScale}, shared gain=${playbackGain.toFixed(3)}x):`);
    console.log("Condition     | Lag (samp) | Pause NR (dB) | Speech Corr | Peak");
    console.log("--------------+------------+---------------+-------------+-------");
    const checkKeys = ["stock-03", "stock-08", "stock-15", "spectral-03", "spectral-08", "spectral-15"];
    for (const key of checkKeys) {
      const m = analyzeSignal(offSlice, results.get(key)!);
      console.log(
        `${key.padEnd(13)} | ${String(m.lag).padStart(10)} | ${m.pauseDropDb.toFixed(2).padStart(13)} | ${m.speechCorr.toFixed(4).padStart(11)} | ${m.maxAbs.toFixed(3)}`,
      );
      if (Math.abs(m.lag) > 1) {
        throw new Error(`${key}: unexpected time alignment lag ${m.lag} samples (expected 0)`);
      }
      if (m.maxAbs > 0.99) {
        throw new Error(`${key}: clipping detected (maxAbs=${m.maxAbs})`);
      }
    }

    mkdirSync(outDir, { recursive: true });
    encodeMp3(ffmpegBin, offSlice, join(outDir, "off.mp3"), playbackGain);
    for (let lvl = 1; lvl <= 15; lvl++) {
      const pad = String(lvl).padStart(2, "0");
      encodeMp3(ffmpegBin, results.get(`stock-${pad}`)!, join(outDir, `stock-${pad}.mp3`), playbackGain);
      encodeMp3(ffmpegBin, results.get(`spectral-${pad}`)!, join(outDir, `spectral-${pad}.mp3`), playbackGain);
    }
    console.log(`\nWrote 31 MP3 files to ${outDir}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
}
