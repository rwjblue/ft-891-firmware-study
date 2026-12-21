#!/usr/bin/env node
/**
 * Re-record site/web/demo-walkthrough.{mp4,webm} and demo-walkthrough-poster.jpg
 * from the live browser simulator.
 *
 * Freshly records all four chapters (0: SWR Sweep via [F] -> MODS -> SWEEP -> MULTI,
 * 1: Hold [F] -> CLAR key page flip, 2: Dual TX PO + SWR meters, 3: Synced dual-faceplate
 * Compare vs. Stock) against the current FT-891 simulator UI using a local user-supplied
 * December 2022 Yaesu firmware ZIP (never copied into the repository).
 *
 * Requires: built site (`mise run build-site` or `mise run test-site`),
 * `agent-browser`, `ffmpeg`, and `ffprobe` on PATH.
 *
 * Clean-room MIT implementation.
 */

import { execFile, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const MIME_TYPES = new Map([
  [".html", "text/html"],
  [".css", "text/css"],
  [".js", "text/javascript"],
  [".mjs", "text/javascript"],
  [".json", "application/json"],
  [".wasm", "application/wasm"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
]);

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FPS = 25;
const OUT_W = 960;
const OUT_H = 510;
// Must stay locked to site/web/walkthrough.js and site/web/test_wasm.mjs.
const CHAPTER_FRAMES = Object.freeze({
  swrSweep: 239,     // 0.00s .. 9.56s (keyframe 0)
  shiftPg2: 94,      // 9.56s .. 13.32s (keyframe 239)
  dualTx: 90,        // 13.32s .. 16.92s (keyframe 333)
  compareStock: 203, // 16.92s .. 25.04s (keyframe 423)
});
const KEYFRAMES = [
  0,
  CHAPTER_FRAMES.swrSweep,
  CHAPTER_FRAMES.swrSweep + CHAPTER_FRAMES.shiftPg2,
  CHAPTER_FRAMES.swrSweep + CHAPTER_FRAMES.shiftPg2 + CHAPTER_FRAMES.dualTx,
];
const TOTAL_FRAMES = KEYFRAMES[3] + CHAPTER_FRAMES.compareStock; // 626 = 25.04s

function usage(code = 0) {
  console.log(
    `Usage: node tools/record-walkthrough.mjs --zip <FT-891_Firmware_Update_2022_12.zip> [options]

Options:
  --zip <path>       Path to official December 2022 Yaesu FT-891 firmware ZIP (required)
  --root <dir>       Built site directory to serve (default: site/dist)
  --out-dir <dir>    Output directory for demo-walkthrough.{mp4,webm} and poster (default: site/web)
  --help             Show this help message`
  );
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {
    zip: "",
    root: join(REPO_ROOT, "site", "dist"),
    outDir: join(REPO_ROOT, "site", "web"),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") usage(0);
    else if (a === "--zip") opts.zip = resolve(argv[++i] || "");
    else if (a === "--root") opts.root = resolve(argv[++i] || "");
    else if (a === "--out-dir") opts.outDir = resolve(argv[++i] || "");
    else {
      console.error(`Unknown argument: ${a}`);
      usage(2);
    }
  }
  if (!opts.zip || !existsSync(opts.zip)) {
    console.error("Error: --zip must point to an existing FT-891 December 2022 firmware ZIP.");
    usage(2);
  }
  if (!existsSync(join(opts.root, "simulator.html"))) {
    console.error(`Error: ${opts.root} does not contain simulator.html (run mise run build-site first).`);
    process.exit(2);
  }
  return opts;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function run(cmd, args, opts = {}) {
  const { stdout } = await execFileAsync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    ...opts,
  });
  return stdout;
}

function startStaticServer(rootDir) {
  return new Promise((resolvePromise, reject) => {
    const server = createServer((req, res) => {
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405).end();
        return;
      }
      let reqPath;
      try {
        reqPath = decodeURIComponent((req.url ?? "/").split(/[?#]/, 1)[0]);
      } catch {
        res.writeHead(400).end();
        return;
      }
      if (reqPath === "/") reqPath = "/index.html";
      const filePath = resolve(rootDir, `.${reqPath}`);
      if (!filePath.startsWith(rootDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
        res.writeHead(404).end();
        return;
      }
      const bytes = readFileSync(filePath);
      res.writeHead(200, {
        "Content-Type": MIME_TYPES.get(extname(filePath)) ?? "application/octet-stream",
        "Content-Length": bytes.length,
        "Cache-Control": "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : bytes);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Expected loopback port"));
        return;
      }
      resolvePromise({ server, port: addr.port });
    });
  });
}

function makeAb(session) {
  const ab = (...args) => run("agent-browser", ["--session", session, ...args]);
  const abEval = async (script) => {
    const out = await run("agent-browser", ["--session", session, "eval", script]);
    return out.trim();
  };
  const abBatch = (commands) =>
    new Promise((resolvePromise, reject) => {
      const child = spawn("agent-browser", ["--session", session, "batch", "--bail"], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += d.toString();
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString();
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolvePromise(stdout);
        else reject(new Error(`agent-browser batch failed (${code}): ${stderr || stdout}`));
      });
      // A busy DSP worker can advance much more slowly than wall time.
      // Hold keys through debounce and let SWEEP finish on the radio's clock.
      child.stdin.end(JSON.stringify(commands.flatMap(([op, ...args]) => {
        if (op !== "wait") return [[op, ...args]];
        const waits = [];
        // Bound each browser evaluation even for a full 41-point pass.
        for (let ms = Number(args[0]); ms > 0; ms -= 1000) {
          waits.push(["eval", `(async () => {
            const time = () => parseFloat(document.getElementById("meta-time-1").textContent);
            const target = time() + ${Math.min(ms, 1000) / 1000};
            const deadline = performance.now() + 25000;
            while (time() < target) {
              if (performance.now() > deadline) throw Error("Simulator clock stalled");
              await new Promise(requestAnimationFrame);
            }
          })()`]);
        }
        return waits;
      })));
    });
  return { ab, abEval, abBatch };
}

async function getElementCenter(abEval, selector) {
  const raw = await abEval(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) throw new Error("Missing selector: " + ${JSON.stringify(selector)});
    const r = el.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
  })()`);
  return JSON.parse(JSON.parse(raw));
}

function batchClickAt(pt, { duration = 300, steps = 12, seed = 1, holdMs = 80 } = {}) {
  return [
    [
      "mouse",
      "move",
      String(pt.x),
      String(pt.y),
      "--duration",
      String(duration),
      "--steps",
      String(steps),
      "--human",
      "--seed",
      String(seed),
    ],
    ["mouse", "down", "left"],
    ["wait", String(holdMs)],
    ["mouse", "up", "left"],
  ];
}

function setVddJs(decivolts) {
  return `(() => { const v = document.getElementById("sl-vdd"); if (v) { v.value = ${JSON.stringify(String(decivolts))}; v.dispatchEvent(new Event("input", { bubbles: true })); } })()`;
}

async function probeDuration(path) {
  const out = await run("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration",
    "-of",
    "default=nw=1:nk=1",
    path,
  ]);
  return Number(out.trim());
}

async function normalizeClip(srcPath, dstPath, targetFrames, { fitDuration = false } = {}) {
  const filters = [];
  if (fitDuration) {
    const actualSec = await probeDuration(srcPath);
    const targetSec = targetFrames / FPS;
    if (Number.isFinite(actualSec) && actualSec > 0.1) {
      const ratio = targetSec / actualSec;
      filters.push(`setpts=(${ratio.toFixed(6)})*PTS`);
    }
  }
  // Normalize to exact targetFrames at 25fps 960x510 with crisp scaling and dark chassis matte
  filters.push(
    `fps=${FPS}`,
    `scale=${OUT_W}:${OUT_H}:force_original_aspect_ratio=decrease:flags=lanczos`,
    `pad=${OUT_W}:${OUT_H}:(ow-iw)/2:(oh-ih)/2:color=#070a10`,
    `tpad=stop_mode=clone:stop_duration=4`,
    `trim=start_frame=0:end_frame=${targetFrames}`,
    `setpts=PTS-STARTPTS`,
    `format=yuv420p`
  );
  await run("ffmpeg", [
    "-y",
    "-v",
    "error",
    "-i",
    srcPath,
    "-an",
    "-vf",
    filters.join(","),
    "-c:v",
    "libx264",
    "-crf",
    "12",
    "-preset",
    "fast",
    dstPath,
  ]);
}

function publishFile(srcPath, dstPath) {
  const dir = dirname(dstPath);
  mkdirSync(dir, { recursive: true });
  const staged = join(dir, `.${basename(dstPath)}.${process.pid}.tmp`);
  try {
    copyFileSync(srcPath, staged);
    renameSync(staged, dstPath);
  } catch (err) {
    rmSync(staged, { force: true });
    throw err;
  }
}

async function verifyEncodedVideo(path) {
  const info = JSON.parse(
    await run("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=width,height,r_frame_rate",
      "-show_entries",
      "format=duration,size",
      "-of",
      "json",
      path,
    ])
  );
  const stream = info.streams[0];
  if (stream.width !== OUT_W || stream.height !== OUT_H) {
    throw new Error(`${path}: expected ${OUT_W}x${OUT_H}, got ${stream.width}x${stream.height}`);
  }
  const frameInfo = JSON.parse(
    await run("ffprobe", [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "frame=key_frame",
      "-of",
      "json",
      path,
    ])
  );
  const frames = Array.isArray(frameInfo.frames) ? frameInfo.frames : [];
  if (frames.length !== TOTAL_FRAMES) {
    throw new Error(`${path}: expected ${TOTAL_FRAMES} frames, got ${frames.length}`);
  }
  const actualKeyframes = new Set();
  frames.forEach((frame, idx) => {
    if (Number(frame.key_frame) === 1) actualKeyframes.add(idx);
  });
  for (const kf of KEYFRAMES) {
    if (!actualKeyframes.has(kf)) {
      throw new Error(`${path}: missing required chapter keyframe at frame ${kf}`);
    }
  }
  const kb = (Number(info.format.size) / 1024).toFixed(1);
  console.log(
    `Verified ${path}: ${stream.width}x${stream.height}, ${frames.length} frames (${Number(info.format.duration).toFixed(2)}s), keyframes at [${KEYFRAMES.join(", ")}], ${kb} KiB`
  );
}

const STAGE_CSS = `
  .site-nav, .sim-header, #sim-supersessions, #sim-cheat-drawer, #setup-workbench,
  .workbench-bar .select-wrap, .workbench-bar .toolbar-spacer, .workbench-bar .runtime-actions,
  .workbench-bar .workbench-status-row,
  #chord-banner, #control-inspector, .kbd-hint-strip, .activities-section, #guided-bar,
  .signals-panel, #bench-tools-drawer, .site-footer {
    display: none !important;
  }
  html, body {
    background: #070a10 !important;
    overflow: hidden !important;
  }
  .sim-main {
    padding: 12px 0 !important;
  }
  .container {
    max-width: 1340px !important;
    padding: 0 14px !important;
  }
  .workbench-bar {
    max-width: 1080px !important;
    margin: 0 auto 8px !important;
    padding: 6px 12px !important;
  }
  .radio-stage {
    margin-bottom: 0 !important;
  }
  .radio-stage .radios-grid {
    margin-bottom: 0 !important;
  }
  #shared-deck {
    display: none !important;
  }
`;

async function bootSimulator({ ab, abEval, url, zip, uploadZip }) {
  console.log(`Opening ${url} ...`);
  await ab("set", "viewport", "1120", "640");
  await ab("set", "media", "dark");
  await ab("open", url);
  if (uploadZip) {
    await ab("wait", "--text", "WebAssembly simulator ready");
    console.log("Uploading local firmware ZIP into in-memory simulator...");
    await ab("upload", "#file-yaesu-zip", zip);
  }

  // Wait for virtual radio(s) to finish booting past the Yaesu splash
  for (let i = 0; i < 160; i++) {
    const raw = await abEval(`(() => {
      const wb = document.getElementById("live-workbench");
      const pause = document.getElementById("btn-pause");
      const t1 = document.getElementById("meta-time-1")?.textContent || "0.00s";
      const st = document.getElementById("status-global")?.textContent || "";
      return JSON.stringify({
        ready: Boolean(wb && !wb.classList.contains("hidden") && pause && !pause.disabled && parseFloat(t1) >= 6.0),
        t1,
        st,
      });
    })()`);
    const info = JSON.parse(JSON.parse(raw));
    if (info.ready) {
      console.log(`Virtual FT-891 booted (t=${info.t1})`);
      break;
    }
    if (i === 159) {
      throw new Error(`Timed out waiting for virtual FT-891 to finish booting (t=${info.t1}, status=${info.st})`);
    }
    await sleep(250);
  }

  // Apply clean stage CSS so the FT-891 faceplate fills the 960x510 recording cleanly
  await abEval(`(() => {
    let style = document.getElementById("walkthrough-stage-css");
    if (!style) {
      style = document.createElement("style");
      style.id = "walkthrough-stage-css";
      document.head.appendChild(style);
    }
    style.textContent = ${JSON.stringify(STAGE_CSS)};
    window.scrollTo(0, 0);
  })()`);
  // Keep viewport wide enough (>= 1120px) for the full 3-column desktop FT-891 faceplate
  // at the exact 960:510 aspect ratio (1120 / 595 = 960 / 510).
  await ab("set", "viewport", "1120", "595");
  await sleep(400);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const work = mkdtempSync(join(tmpdir(), "ft891-walkthrough-"));
  const { server, port } = await startStaticServer(opts.root);
  const session = (await run("agent-browser", ["session", "id", "--scope", "worktree", "--prefix", "rec-wt"])).trim();
  const { ab, abEval, abBatch } = makeAb(session);

  try {
    // 1. Boot SWR Sweep mode and record Chapter 0 live:
    //    Tap [F] x4 through F-LIST to MODS -> press MULTI PUSH to run SWEEP ->
    //    watch trace complete -> turn MULTI counter-clockwise to step the cursor toward the dip.
    await bootSimulator({
      ab,
      abEval,
      url: `http://127.0.0.1:${port}/simulator.html?mods=swr-sweep`,
      zip: opts.zip,
      uploadZip: true,
    });
    const swrF = await getElementCenter(abEval, '#controls-1 .fp-btn[data-control-id="f"]');
    const swrPush = await getElementCenter(abEval, "#controls-1 .rotary-push-btn");
    const swrDec = await getElementCenter(abEval, '#controls-1 [aria-label="Turn MULTI counter-clockwise"]');
    await ab("mouse", "move", "560", "565");
    await sleep(200);

    console.log("Recording Chapter 0 (SWR Sweep: [F] -> MODS -> SWEEP -> MULTI)...");
    const ch0Raw = join(work, "ch0_raw.mp4");
    const multiSteps = [];
    for (let k = 0; k < 8; k++) {
      multiSteps.push(["mouse", "down", "left"], ["wait", "45"], ["mouse", "up", "left"], ["wait", "175"]);
    }
    await abBatch([
      ["record", "start", ch0Raw, "--fps", String(FPS), "--cursor"],
      ["wait", "400"],
      // Glide to [F] and tap 4 times: FUNCTION-1 -> FUNCTION-2 -> CW SETTING -> MODS (SWEEP)
      ...batchClickAt(swrF, { duration: 300, steps: 12, seed: 1, holdMs: 55 }),
      ["wait", "240"],
      ["mouse", "down", "left"],
      ["wait", "55"],
      ["mouse", "up", "left"],
      ["wait", "240"],
      ["mouse", "down", "left"],
      ["wait", "55"],
      ["mouse", "up", "left"],
      ["wait", "240"],
      ["mouse", "down", "left"],
      ["wait", "55"],
      ["mouse", "up", "left"],
      ["wait", "550"],
      // Press MULTI PUSH to launch SWEEP and wait for the simulated trace + cursor to finish
      ...batchClickAt(swrPush, { duration: 320, steps: 12, seed: 2, holdMs: 70 }),
      ["wait", "10500"],
      // Once the VFO is restored the graph stays frozen for inspection.
      [
        "mouse",
        "move",
        String(swrDec.x),
        String(swrDec.y),
        "--duration",
        "240",
        "--steps",
        "10",
        "--human",
        "--seed",
        "3",
      ],
      ...multiSteps,
      ["wait", "400"],
      ["record", "stop"],
    ]);

    // 2. Reload default simulator (Recommended + Two Pages, auto-boots from cached ZIP) for Chapters 1..3
    await bootSimulator({
      ab,
      abEval,
      url: `http://127.0.0.1:${port}/simulator.html`,
      zip: opts.zip,
      uploadZip: false,
    });
    const singleBox = await abEval(`(() => {
      const st = document.querySelector(".radio-stage")?.getBoundingClientRect();
      const wb = document.querySelector(".workbench-bar")?.getBoundingClientRect();
      return JSON.stringify({ wbBottom: wb?.bottom, stageBottom: st?.bottom, vh: window.innerHeight });
    })()`);
    console.log(`Single-radio framing: ${singleBox}`);

    // Pre-resolve single-radio faceplate button coordinates before recording so
    // timing inside agent-browser batch stays tight (important for the <1s Hold [F] chord window).
    const s1HoldF = await getElementCenter(abEval, '#controls-1 .fp-btn[data-control-id="hold-f"]');
    const s1Clar = await getElementCenter(abEval, '#controls-1 .fp-btn[data-control-id="clar"]');
    const s1Ptt = await getElementCenter(abEval, '#controls-1 .fp-btn[data-control-id="ptt"]');

    // Move pointer to neutral resting spot before Chapter 1
    await ab("mouse", "move", "560", "565");
    await sleep(200);

    // 3. Record Chapter 1 (shift-pg2: Hold [F] -> physical [CLAR] flips Page 1 -> Page 2)
    console.log("Recording Chapter 1 (Switch key pages)...");
    const ch1Raw = join(work, "ch1_raw.mp4");
    await abBatch([
      ["record", "start", ch1Raw, "--fps", String(FPS), "--cursor"],
      ["wait", "550"],
      ...batchClickAt(s1HoldF, { duration: 320, steps: 12, seed: 11, holdMs: 50 }),
      // Pause briefly so Shift Preview (DNR/IPO/WDH/PG2) flashes on the LCD before the fast
      // --steps 6 glide to physical [CLAR] lands well under the 1.0s long-press MENU timer.
      ["wait", "220"],
      ...batchClickAt(s1Clar, { duration: 160, steps: 6, seed: 12, holdMs: 60 }),
      ["wait", "1750"],
      ["record", "stop"],
    ]);

    // 4. Record Chapter 2 (dual-tx: Key PTT TX with 13.2V battery sag -> unkey)
    console.log("Recording Chapter 2 (Dual TX meters)...");
    const ch2Raw = join(work, "ch2_raw.mp4");
    await abBatch([
      ["record", "start", ch2Raw, "--fps", String(FPS), "--cursor"],
      ["wait", "350"],
      ...batchClickAt(s1Ptt, { duration: 300, steps: 12, seed: 21, holdMs: 80 }),
      ["eval", setVddJs(132)],
      ["wait", "1550"],
      ["mouse", "down", "left"],
      ["wait", "80"],
      ["mouse", "up", "left"],
      ["eval", setVddJs(138)],
      ["wait", "950"],
      ["record", "stop"],
    ]);

    // 5. Switch to Compare vs. Stock (synced stacked dual FT-891 faceplates) & resize to exact 960:510 fit
    console.log("Recording Chapter 3 (Compare vs. Stock, synced dual faceplates)...");
    await ab("set", "viewport", "1556", "827");
    await abEval(`(() => {
      document.querySelector('[data-view="both"]').click();
      window.scrollTo(0, 0);
    })()`);
    await sleep(500);
    const compareBox = await abEval(`(() => {
      const st = document.querySelector(".radio-stage")?.getBoundingClientRect();
      const wb = document.querySelector(".workbench-bar")?.getBoundingClientRect();
      return JSON.stringify({ wbBottom: wb?.bottom, stageBottom: st?.bottom, vh: window.innerHeight });
    })()`);
    console.log(`Compare-view framing: ${compareBox}`);
    const c1Ptt = await getElementCenter(abEval, '#controls-1 .fp-btn[data-control-id="ptt"]');
    const c1HoldF = await getElementCenter(abEval, '#controls-1 .fp-btn[data-control-id="hold-f"]');
    await ab("mouse", "move", "778", "775");
    await sleep(150);

    const ch3Raw = join(work, "ch3_raw.mp4");
    await abBatch([
      ["record", "start", ch3Raw, "--fps", String(FPS), "--cursor"],
      ["wait", "850"],
      // Key PTT on Patched (bottom) — both synced radios transmit together!
      ...batchClickAt(c1Ptt, { duration: 360, steps: 14, seed: 31, holdMs: 80 }),
      ["eval", setVddJs(132)],
      ["wait", "2250"],
      ["mouse", "down", "left"],
      ["wait", "80"],
      ["mouse", "up", "left"],
      ["eval", setVddJs(138)],
      ["wait", "950"],
      // Arm Hold [F] on Patched — both radios light [F] together; Patched previews Shift shortcuts
      // in pink diff while Stock stays plain. Stop recording before the 1.0s long-press MENU timer
      // (and without releasing [F] so Stock does not open FUNCTION-1).
      ...batchClickAt(c1HoldF, { duration: 360, steps: 14, seed: 32, holdMs: 50 }),
      ["wait", "820"],
      ["record", "stop"],
    ]);

    await ab("close");

    // 6. Normalize chapters to exact frame counts matching WALKTHROUGH_CHAPTERS
    const [d0, d1, d2, d3] = await Promise.all([
      probeDuration(ch0Raw),
      probeDuration(ch1Raw),
      probeDuration(ch2Raw),
      probeDuration(ch3Raw),
    ]);
    console.log(
      `Raw clip durations: ch0=${d0.toFixed(2)}s (target ${(CHAPTER_FRAMES.swrSweep / FPS).toFixed(2)}s), ` +
        `ch1=${d1.toFixed(2)}s (target ${(CHAPTER_FRAMES.shiftPg2 / FPS).toFixed(2)}s), ` +
        `ch2=${d2.toFixed(2)}s (target ${(CHAPTER_FRAMES.dualTx / FPS).toFixed(2)}s), ` +
        `ch3=${d3.toFixed(2)}s (target ${(CHAPTER_FRAMES.compareStock / FPS).toFixed(2)}s)`
    );
    console.log("Normalizing chapters to exact 25fps frame counts...");
    const ch0Clip = join(work, "ch0.mp4");
    const ch1Clip = join(work, "ch1.mp4");
    const ch2Clip = join(work, "ch2.mp4");
    const ch3Clip = join(work, "ch3.mp4");
    await normalizeClip(ch0Raw, ch0Clip, CHAPTER_FRAMES.swrSweep, { fitDuration: true });
    await normalizeClip(ch1Raw, ch1Clip, CHAPTER_FRAMES.shiftPg2, { fitDuration: true });
    await normalizeClip(ch2Raw, ch2Clip, CHAPTER_FRAMES.dualTx, { fitDuration: true });
    await normalizeClip(ch3Raw, ch3Clip, CHAPTER_FRAMES.compareStock, { fitDuration: true });

    // Extract poster JPEG from the completed SWR Sweep cursor frame near the end of Chapter 0
    const posterTmp = join(work, "demo-walkthrough-poster.jpg");
    await run("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      ch0Clip,
      "-vf",
      "select=eq(n\\,230)",
      "-frames:v",
      "1",
      "-q:v",
      "3",
      posterTmp,
    ]);

    // 7. Concatenate + encode H.264 MP4 and VP9 WebM with exact chapter keyframes
    const keyframeExpr = `expr:${KEYFRAMES.map((n) => `eq(n,${n})`).join("+")}`;
    const concatFilter = "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0,format=yuv420p[v]";
    const mp4Tmp = join(work, "demo-walkthrough.mp4");
    const webmTmp = join(work, "demo-walkthrough.webm");

    console.log("Encoding H.264 MP4...");
    await run("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      ch0Clip,
      "-i",
      ch1Clip,
      "-i",
      ch2Clip,
      "-i",
      ch3Clip,
      "-filter_complex",
      concatFilter,
      "-map",
      "[v]",
      "-r",
      String(FPS),
      "-c:v",
      "libx264",
      "-preset",
      "slow",
      "-crf",
      "23",
      "-sc_threshold",
      "0",
      "-g",
      "250",
      "-force_key_frames",
      keyframeExpr,
      "-movflags",
      "+faststart",
      mp4Tmp,
    ]);

    console.log("Encoding VP9 WebM...");
    await run("ffmpeg", [
      "-y",
      "-v",
      "error",
      "-i",
      ch0Clip,
      "-i",
      ch1Clip,
      "-i",
      ch2Clip,
      "-i",
      ch3Clip,
      "-filter_complex",
      concatFilter,
      "-map",
      "[v]",
      "-r",
      String(FPS),
      "-c:v",
      "libvpx-vp9",
      "-crf",
      "34",
      "-b:v",
      "0",
      "-row-mt",
      "1",
      "-g",
      "250",
      "-force_key_frames",
      keyframeExpr,
      webmTmp,
    ]);

    await verifyEncodedVideo(mp4Tmp);
    await verifyEncodedVideo(webmTmp);

    const mp4Dst = join(opts.outDir, "demo-walkthrough.mp4");
    const webmDst = join(opts.outDir, "demo-walkthrough.webm");
    const posterDst = join(opts.outDir, "demo-walkthrough-poster.jpg");
    publishFile(mp4Tmp, mp4Dst);
    publishFile(webmTmp, webmDst);
    publishFile(posterTmp, posterDst);
    console.log(
      `Wrote ${mp4Dst} (${(statSync(mp4Dst).size / 1024).toFixed(1)} KiB), ` +
        `${webmDst} (${(statSync(webmDst).size / 1024).toFixed(1)} KiB), and ` +
        `${posterDst} (${(statSync(posterDst).size / 1024).toFixed(1)} KiB)`
    );
  } finally {
    try {
      await ab("close");
    } catch {
      // ignore
    }
    server.close();
    server.closeAllConnections();
    rmSync(work, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
