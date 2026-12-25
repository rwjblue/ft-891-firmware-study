/**
 * Dedicated Web Worker hosting the FT-891 Tri-MCU WebAssembly simulator
 * (MAIN + PANEL H8SX/1653 + always-on C6746 DSP) and its client-side
 * C674x-to-WebAssembly bytecode JIT compiler.
 *
 * Unlike a Service Worker, a dedicated Web Worker is never registered or
 * persisted by the browser: reloading the page terminates the old worker
 * and loads the content-hashed URL (`SIM_WORKER_URL`) fresh on every deploy.
 *
 * Because module workers do not inherit the document's `<script type="importmap">`,
 * this worker keeps zero static top-level imports and dynamically imports its
 * three zero-import leaf dependencies with the exact content-hashed `?v=` tokens
 * passed in the `"init"` handshake.
 */

export const SIM_WORKER_URL = import.meta.url;

const MODULE_VERSION_RE = /^[0-9a-f]{16}$/;
function versionQuery(version) {
  return typeof version === "string" && MODULE_VERSION_RE.test(version) ? `?v=${version}` : "";
}

const FRAME_POST_INTERVAL_MS = 14;
const BENCH_POST_INTERVAL_MS = 120;
const RX_FLICKER_INTERVAL_MS = 65;
const JIT_POLL_INTERVAL_MS = 150;
const WORKER_STEP_TARGET_MS = 8;

function readSlotVfoFreqHz(wasm, slot) {
  const b0 = wasm.wasm_read_main_ram(slot, 0xff20ba);
  const b1 = wasm.wasm_read_main_ram(slot, 0xff20bb);
  const b2 = wasm.wasm_read_main_ram(slot, 0xff20bc);
  const b3 = wasm.wasm_read_main_ram(slot, 0xff20bd);
  const hz = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
  return hz >= 30000 && hz <= 56000000 ? hz : 7000000;
}

function activeWidthCodeForMode(wasm, slot, rxMode) {
  if (wasm.wasm_get_dsp_field(slot, 2) === 0) return null;
  if (rxMode === 1) return wasm.wasm_get_dsp_field(slot, 20); // LSB
  if (rxMode === 0) return wasm.wasm_get_dsp_field(slot, 21); // USB
  if (rxMode === 2 || rxMode === 7) return wasm.wasm_get_dsp_field(slot, 22); // CW
  if (rxMode === 3 || rxMode === 8) return wasm.wasm_get_dsp_field(slot, 23); // RTTY
  if (rxMode === 4 || rxMode === 9) return wasm.wasm_get_dsp_field(slot, 24); // DATA
  return null;
}

function drainSlotCat(wasm, slot) {
  let out = "";
  for (;;) {
    const b = wasm.wasm_cat_read_byte(slot);
    if (b < 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

export function createSimWorkerRuntime(emit) {
  let wasm = null;
  let memory = null;
  let deps = null;
  let dspJit = null;

  let running = false;
  let paused = false;
  let booting = false;
  let bootGen = 0;
  let dspSlot = -1;
  let viewMode = "patched";
  let benchOpen = false;
  let installedPatchIds = new Set();
  const slotActive = [false, false];

  let metersConfig = {
    baseSmeter: 53,
    vddAdc: 138,
    fwd: 128,
    rev: 32,
    afPot: 128,
    fc50Attached: false,
    rawSwr10: 17,
    atasAttached: false,
  };
  let lastLiveRxSignals = [null, null];

  let loopTimer = null;
  let lastTickTs = 0;
  let pendingSimMs = 0;
  let simMsPerWallCost = 0.25;
  let lastFramePostTs = -Infinity;
  let lastBenchPostTs = -Infinity;
  let lastRxFlickerTs = -Infinity;
  let lastJitPollTs = -Infinity;
  const lastSentLcdWrites = [-1, -1];
  const lastSentSidetoneHz = [-1, -1];
  const lastSentDvsMode = [-1, -1];

  let dspAudioCfg = {
    enabled: false,
    scene: 1,
    noisePct: 22,
    qrn: false,
    txMonitor: true,
  };

  function syncDspAudioToWasm(active = running && !booting && !paused && dspSlot >= 0) {
    if (!wasm || typeof wasm.wasm_audio_enable !== "function") return;
    const enable = Boolean(active && dspAudioCfg.enabled);
    if (enable && typeof wasm.wasm_audio_set_scene === "function") {
      wasm.wasm_audio_set_scene(
        dspAudioCfg.scene | 0,
        Math.max(0, Math.min(100, Math.round(dspAudioCfg.noisePct))),
        dspAudioCfg.qrn ? 1 : 0,
        dspAudioCfg.txMonitor ? 1 : 0
      );
    }
    wasm.wasm_audio_enable(enable ? 1 : 0);
  }

  function pushHostAudioRing(samples, pushFn) {
    if (
      !wasm ||
      typeof wasm.wasm_audio_in_buf_ptr !== "function" ||
      typeof pushFn !== "function" ||
      !(samples instanceof Float32Array) ||
      samples.length === 0
    ) {
      return;
    }
    const ptr = wasm.wasm_audio_in_buf_ptr();
    const CHUNK = 4096;
    for (let off = 0; off < samples.length; off += CHUNK) {
      const len = Math.min(CHUNK, samples.length - off);
      const dst = new Float32Array(memory.buffer, ptr, len);
      dst.set(samples.subarray(off, off + len));
      pushFn(len);
    }
  }

  function pushHostIqRing(interleaved) {
    if (
      !wasm ||
      typeof wasm.wasm_audio_in_buf_ptr !== "function" ||
      typeof wasm.wasm_audio_push_rx_iq !== "function" ||
      !(interleaved instanceof Float32Array) ||
      interleaved.length < 2
    ) {
      return;
    }
    const ptr = wasm.wasm_audio_in_buf_ptr();
    const evenLen = interleaved.length & ~1;
    const CHUNK_FLOATS = 4096; // 2048 complex (I, Q) frames per push
    for (let off = 0; off < evenLen; off += CHUNK_FLOATS) {
      const floatLen = Math.min(CHUNK_FLOATS, evenLen - off);
      const frames = floatLen >>> 1;
      if (frames === 0) break;
      const dst = new Float32Array(memory.buffer, ptr, floatLen);
      dst.set(interleaved.subarray(off, off + floatLen));
      wasm.wasm_audio_push_rx_iq(frames);
    }
  }

  function stopLoop() {
    if (loopTimer !== null) {
      clearTimeout(loopTimer);
      loopTimer = null;
    }
  }

  function applyMetersConfig(forceLiveRx = false) {
    if (!wasm) return;
    const m = metersConfig;
    for (let s = 0; s < 2; s++) {
      if (!slotActive[s]) continue;
      wasm.wasm_set_meters(s, m.baseSmeter, m.vddAdc, m.fwd, m.rev, 0x40, 0x55, 0x30);
      wasm.wasm_set_af_pot(s, m.afPot);
      wasm.wasm_set_fc50(s, m.fc50Attached ? 1 : 0, 800);
      wasm.wasm_set_fc50_load(s, m.fc50Attached ? m.rawSwr10 : 0, 11, 600);
      wasm.wasm_set_atas(s, m.atasAttached ? 1 : 0, -1, 12, 45, 0);
    }
    if (forceLiveRx && running && !booting) {
      updateLiveRxMeters(true);
    }
  }

  function updateLiveRxMeters(force = false) {
    if (!wasm || !running || booting) return;
    const now = performance.now();
    if (!force && now - lastRxFlickerTs < RX_FLICKER_INTERVAL_MS) return;
    lastRxFlickerTs = now;

    const m = metersConfig;
    const hasSweep = installedPatchIds.has("swr-sweep");
    for (let s = 0; s < 2; s++) {
      if (!slotActive[s]) continue;
      const txActive = wasm.wasm_get_dsp_field(s, 3) !== 0;
      const rxMode = wasm.wasm_get_dsp_field(s, 4);
      const cwPitchHz = wasm.wasm_get_dsp_field(s, 9) * 10 || 700;
      const simMs = wasm.wasm_get_sim_ms(s);
      const freqHz = readSlotVfoFreqHz(wasm, s);
      const reflected = hasSweep ? deps.sweepReflectedAdc(deps.sweepTxHz(wasm, s), m.rev) : m.rev;
      if (
        s === dspSlot &&
        dspAudioCfg.enabled &&
        typeof wasm.wasm_audio_get_stat === "function"
      ) {
        const rxIfRms = wasm.wasm_audio_get_stat(s, 5);
        const liveSmeter =
          txActive || rxIfRms === 0
            ? 0
            : Math.max(0, Math.min(255, Math.round(28 + 38 * Math.log10(1 + rxIfRms / 45))));
        wasm.wasm_set_meters(s, liveSmeter, m.vddAdc, m.fwd, reflected, 0x40, 0x55, 0x30);
        lastLiveRxSignals[s] = { smeter: liveSmeter, toneHz: 0, label: "Live C6746 DSP" };
        continue;
      }
      const sig = deps.computeLiveRxSignal({
        baseSmeter: m.baseSmeter,
        freqHz,
        mode: rxMode,
        simMs,
        txActive,
        cwPitchHz,
      });
      wasm.wasm_set_meters(s, sig.smeter, m.vddAdc, m.fwd, reflected, 0x40, 0x55, 0x30);
      lastLiveRxSignals[s] = sig;
    }
  }

  function buildBenchPayload(slot) {
    const w = wasm;
    return {
      txMode: w.wasm_get_dsp_field(slot, 5),
      dnf: w.wasm_get_dsp_field(slot, 11),
      notch: w.wasm_get_dsp_field(slot, 12),
      nb: w.wasm_get_dsp_field(slot, 16),
      cmds: w.wasm_get_dsp_field(slot, 17),
      wLsb: w.wasm_get_dsp_field(slot, 20),
      wUsb: w.wasm_get_dsp_field(slot, 21),
      wCw: w.wasm_get_dsp_field(slot, 22),
      wdtMain: w.wasm_get_board_field(slot, 0),
      wdtPanel: w.wasm_get_board_field(slot, 1),
      wdtMainGap: w.wasm_get_board_field(slot, 2),
      wdtPanelGap: w.wasm_get_board_field(slot, 3),
      fcAttached: w.wasm_get_board_field(slot, 8) !== 0,
      fcWait: w.wasm_get_board_field(slot, 9) !== 0,
      fcCmds: w.wasm_get_board_field(slot, 10),
      fcMatched: w.wasm_get_board_field(slot, 16) !== 0,
      fcBypassed: w.wasm_get_board_field(slot, 17) !== 0,
      fcSwr10: w.wasm_get_board_field(slot, 18),
      fcMem: w.wasm_get_board_field(slot, 19),
      atasAttached: w.wasm_get_board_field(slot, 21) !== 0,
      atasDir: w.wasm_get_board_field(slot, 22),
      atasPosUm: w.wasm_get_board_field(slot, 23),
      atasSwr10: w.wasm_get_board_field(slot, 25),
      dspRt: deps.readDspRtSnapshot(w, slot),
    };
  }

  function collectSnapshots({ forceLcd = false, forceBench = false, includeCat = true } = {}) {
    const now = performance.now();
    const includeBench = forceBench || (benchOpen && now - lastBenchPostTs >= BENCH_POST_INTERVAL_MS);
    if (includeBench) lastBenchPostTs = now;

    const transfer = [];
    const slots = [null, null];
    let hasUrgentEvent = false;

    for (let s = 0; s < 2; s++) {
      if (!slotActive[s] || !wasm) continue;
      const w = wasm;
      const lcdWrites = w.wasm_get_lcd_writes(s) >>> 0;
      let lcd = null;
      if (forceLcd || lcdWrites !== lastSentLcdWrites[s]) {
        const ptr = w.wasm_lcd_ptr(s);
        const len = w.wasm_lcd_size();
        lcd = new Uint8Array(memory.buffer, ptr, len).slice();
        transfer.push(lcd.buffer);
        lastSentLcdWrites[s] = lcdWrites;
      }

      const txActive = w.wasm_get_dsp_field(s, 3) !== 0;
      const rxMode = w.wasm_get_dsp_field(s, 4);
      let ifShift = w.wasm_get_dsp_field(s, 8);
      if (ifShift & 0x8000) ifShift -= 1 << 16;
      const cwPitch = w.wasm_get_dsp_field(s, 9) * 10;
      const dnr = w.wasm_get_dsp_field(s, 10);
      const widthCode = activeWidthCodeForMode(w, s, rxMode);
      const sidetoneHz = w.wasm_get_board_field(s, 14);
      const dvs = deps.readDvsSnapshot(w, s);
      const catReplies = includeCat ? drainSlotCat(w, s) : "";

      if (sidetoneHz !== lastSentSidetoneHz[s]) {
        lastSentSidetoneHz[s] = sidetoneHz;
        hasUrgentEvent = true;
      }
      if (dvs.mode !== lastSentDvsMode[s]) {
        lastSentDvsMode[s] = dvs.mode;
        hasUrgentEvent = true;
      }
      if (catReplies.length > 0) {
        hasUrgentEvent = true;
      }

      slots[s] = {
        active: true,
        simMs: w.wasm_get_sim_ms(s),
        leds: w.wasm_get_leds(s),
        vddDv: w.wasm_get_vdd_dv(s),
        lcdWrites,
        lcd,
        txActive,
        rxMode,
        ifShift,
        cwPitch,
        dnr,
        widthCode,
        sidetoneHz,
        vfoHz: readSlotVfoFreqHz(w, s),
        rxSignal: lastLiveRxSignals[s],
        kyrOn: (w.wasm_read_main_ram(s, 0xff8cd4) & 0x40) !== 0,
        atasTargetIdx: s === 1 ? w.wasm_read_main_ram(1, 0xff9038) : 0,
        modsTool: s === 1 ? deps.selectedModsTool(w) : null,
        qtuneOpen: s === 1 ? w.wasm_read_main_ram(1, 0xff9034) === 3 : false,
        proflState: s === 1 ? w.wasm_read_main_ram(1, 0xff9050) : 0,
        dvs,
        catReplies,
        bench: includeBench ? buildBenchPayload(s) : null,
      };
    }

    return { slots, transfer, hasUrgentEvent };
  }

  function postFrame(opts = {}) {
    if (!wasm) return;
    const { slots, transfer } = collectSnapshots(opts);
    lastFramePostTs = performance.now();
    emit(
      {
        type: "frame",
        slots,
        dspSlot,
        jitStatus: dspJit ? dspJit.status() : null,
      },
      transfer
    );
  }

  function exportSlotSnapshot(slot) {
    if (
      !wasm ||
      typeof wasm.wasm_snapshot_export !== "function" ||
      typeof wasm.wasm_snapshot_buf_ptr !== "function"
    ) {
      return null;
    }
    const len = wasm.wasm_snapshot_export(slot);
    if (len <= 0) return null;
    const ptr = wasm.wasm_snapshot_buf_ptr();
    return new Uint8Array(memory.buffer, ptr, len).slice();
  }

  function importSlotSnapshot(slot, bytes) {
    if (
      !wasm ||
      !bytes ||
      bytes.length === 0 ||
      typeof wasm.wasm_snapshot_import !== "function" ||
      typeof wasm.wasm_snapshot_buf_ptr !== "function" ||
      typeof wasm.wasm_snapshot_buf_cap !== "function"
    ) {
      return false;
    }
    const cap = wasm.wasm_snapshot_buf_cap() >>> 0;
    if (bytes.length > cap) return false;
    const ptr = wasm.wasm_snapshot_buf_ptr();
    new Uint8Array(memory.buffer, ptr, bytes.length).set(bytes);
    return wasm.wasm_snapshot_import(slot, bytes.length) === 1;
  }

  function loadSlotFlash(slot, mainBytes, panelBytes, installed, dspBytes = null) {
    wasm.wasm_init(slot);
    if (installed.has("swr-sweep")) deps.seedSweepBench(wasm, slot);
    else if (installed.has("swr-hold") || installed.has("quick-tune")) deps.seedHoldBench(wasm, slot);
    const flashSize = wasm.wasm_flash_size();
    const mPtr = wasm.wasm_main_flash_ptr(slot);
    const pPtr = wasm.wasm_panel_flash_ptr(slot);
    const mem = new Uint8Array(memory.buffer);
    mem.set(mainBytes.subarray(0, flashSize), mPtr);
    mem.set(panelBytes.subarray(0, flashSize), pPtr);
    if (dspBytes && typeof wasm.wasm_dsp_dat_ptr === "function" && typeof wasm.wasm_load_dsp_dat === "function") {
      const maxLen = typeof wasm.wasm_dsp_l2_size === "function" ? wasm.wasm_dsp_l2_size() : 262144;
      if (dspBytes.length === 0 || dspBytes.length > maxLen) {
        throw new Error(`Invalid DSP .dat length (${dspBytes.length} bytes)`);
      }
      const datPtr = wasm.wasm_dsp_dat_ptr();
      mem.set(dspBytes, datPtr);
      if (wasm.wasm_load_dsp_dat(slot, dspBytes.length) !== 1) {
        throw new Error("Failed to load DSP firmware (.dat boot table rejected by C6746 loader)");
      }
    }
    wasm.wasm_reset(slot);
    slotActive[slot] = true;
    lastSentLcdWrites[slot] = -1;
    lastSentSidetoneHz[slot] = -1;
    lastSentDvsMode[slot] = -1;
    lastLiveRxSignals[slot] = null;
  }

  async function stepBootAnimated(slots, totalMs, myBootGen) {
    const hasActiveDsp = dspSlot >= 0 && slots.includes(dspSlot);
    let done = 0;
    while (done < totalMs) {
      if (myBootGen !== bootGen) return false;
      let chunkMs = 500;
      if (hasActiveDsp) {
        const poll = deps.readDspJitPollState(wasm, dspSlot);
        if (dspJit?.isAttached()) {
          chunkMs = 200;
        } else if (poll.attached && !poll.inReset) {
          chunkMs = 25;
        } else {
          chunkMs = 50;
        }
      }
      const step = Math.min(chunkMs, totalMs - done);
      for (const s of slots) {
        const rc = wasm.wasm_step_ms(s, step);
        if (rc !== 0) {
          throw new Error(deps.formatSimFaultMessage(wasm, s));
        }
      }
      done += step;

      if (hasActiveDsp && dspJit && !dspJit.isAttached() && !dspJit.isCompiling() && dspJit.isSupported()) {
        const poll = deps.readDspJitPollState(wasm, dspSlot);
        if (poll.attached && !poll.inReset && poll.int5Frames >= deps.DSP_JIT_WARMUP_INT5_FRAMES) {
          emit({
            type: "boot-progress",
            pct: Math.min(100, Math.round((done / totalMs) * 100)),
            statusText: "Compiling C6746 DSP WebAssembly JIT…",
            slots: null,
          });
          await new Promise((r) => setTimeout(r, 0));
          if (myBootGen !== bootGen) return false;
          await dspJit.maybeTrigger(wasm, poll, performance.now());
          if (myBootGen !== bootGen) return false;
        }
      }

      const pct = Math.min(100, Math.round((done / totalMs) * 100));
      const mcuLabel = hasActiveDsp
        ? dspJit?.isAttached()
          ? "MAIN + PANEL + C6746 JIT"
          : "MAIN + PANEL + C6746 DSP"
        : "MAIN + PANEL";
      const { slots: snaps, transfer } = collectSnapshots({ forceLcd: false, forceBench: benchOpen, includeCat: false });
      emit(
        {
          type: "boot-progress",
          pct,
          mcuLabel,
          statusText: `Booting ${mcuLabel} from reset… ${pct}%`,
          slots: snaps,
          dspSlot,
          jitStatus: dspJit ? dspJit.status() : null,
        },
        transfer
      );
      await new Promise((r) => setTimeout(r, 0));
    }
    return myBootGen === bootGen;
  }

  function scheduleLoop(delayMs = 0) {
    if (!running || paused || booting || !wasm) return;
    stopLoop();
    loopTimer = setTimeout(tickStep, Math.max(0, Math.round(delayMs)));
  }

  function tickStep() {
    loopTimer = null;
    if (!running || paused || booting || !wasm) return;

    const now = performance.now();
    const elapsedMs = Math.max(0, Math.min(50, now - lastTickTs));
    lastTickTs = now;

    // Dedicated Worker thread is decoupled from UI vblank (60/120 Hz), so we can
    // use a generous wall cap (24 ms) to stay at 1.0x RT while yielding frequently
    // (~8-10 ms chunks) so incoming key/dial events & async JIT compiles stay responsive.
    const { dt, nextPending } = deps.computeAdaptiveStepBudget({
      pendingSimMs: pendingSimMs + elapsedMs,
      msPerSimMs: simMsPerWallCost,
      maxFrameWallMs: 24,
      maxSimMsPerFrame: 25,
    });
    pendingSimMs = nextPending;

    let stepWallMs = 0;
    if (dt > 0) {
      const stepStart = performance.now();
      let faulted = false;
      for (let s = 0; s < 2; s++) {
        if (!slotActive[s]) continue;
        const rc = wasm.wasm_step_ms(s, dt);
        if (rc !== 0) {
          paused = true;
          stopLoop();
          const msg = deps.formatSimFaultMessage(wasm, s);
          const { slots, transfer } = collectSnapshots({ forceLcd: true, forceBench: true });
          emit({ type: "fault", slot: s, message: msg, slots, dspSlot, jitStatus: dspJit ? dspJit.status() : null }, transfer);
          faulted = true;
          break;
        }
      }
      if (faulted) return;

      stepWallMs = Math.max(0.05, performance.now() - stepStart);
      simMsPerWallCost = simMsPerWallCost * 0.8 + (stepWallMs / dt) * 0.2;

      if (dspSlot >= 0 && slotActive[dspSlot] && dspJit && now - lastJitPollTs >= JIT_POLL_INTERVAL_MS) {
        lastJitPollTs = now;
        const poll = deps.readDspJitPollState(wasm, dspSlot);
        dspJit.maybeTrigger(wasm, poll, now);
      }

      if (
        dspSlot >= 0 &&
        slotActive[dspSlot] &&
        dspAudioCfg.enabled &&
        typeof wasm.wasm_audio_drain_tx === "function" &&
        typeof wasm.wasm_audio_tx_buf_ptr === "function"
      ) {
        const n = wasm.wasm_audio_drain_tx(4096);
        if (n > 0) {
          const ptr = wasm.wasm_audio_tx_buf_ptr();
          const pcm = new Float32Array(memory.buffer, ptr, n).slice();
          const hasStat = typeof wasm.wasm_audio_get_stat === "function";
          const stats = hasStat
            ? {
                micRingAvail: wasm.wasm_audio_get_stat(dspSlot, 1),
                rxVoiceAvail: wasm.wasm_audio_get_stat(dspSlot, 2),
                txIfPeak: wasm.wasm_audio_get_stat(dspSlot, 3),
                txIfRms: wasm.wasm_audio_get_stat(dspSlot, 4),
                rxIfRms: wasm.wasm_audio_get_stat(dspSlot, 5),
                hwMuted: wasm.wasm_audio_get_stat(dspSlot, 6) !== 0,
                afDac: wasm.wasm_audio_get_stat(dspSlot, 7),
                scopeActive: wasm.wasm_audio_get_stat(dspSlot, 8) !== 0,
                iqRingAvail: wasm.wasm_audio_get_stat(dspSlot, 10),
                iqCenterHz: wasm.wasm_audio_get_stat(dspSlot, 11),
                iqSampleRateHz: wasm.wasm_audio_get_stat(dspSlot, 12),
              }
            : null;
          emit({ type: "dsp-audio", slot: dspSlot, pcm, stats }, [pcm.buffer]);
        }
      }

      updateLiveRxMeters(false);

      const postNow = performance.now();
      const dueForFrame = postNow - lastFramePostTs >= FRAME_POST_INTERVAL_MS;
      const dueForBench = benchOpen && postNow - lastBenchPostTs >= BENCH_POST_INTERVAL_MS;
      if (dueForFrame || dueForBench) {
        const { slots, transfer } = collectSnapshots({ forceLcd: false, forceBench: dueForBench });
        lastFramePostTs = postNow;
        emit({ type: "frame", slots, dspSlot, jitStatus: dspJit ? dspJit.status() : null }, transfer);
      } else {
        // Check urgent low-latency audio/CAT/DVS transitions between visual frames.
        const audioSlot = viewMode === "stock" ? 0 : slotActive[1] ? 1 : 0;
        const hz = slotActive[audioSlot] ? wasm.wasm_get_board_field(audioSlot, 14) : 0;
        if (slotActive[audioSlot] && hz !== lastSentSidetoneHz[audioSlot]) {
          postFrame({ forceLcd: false, forceBench: false });
        }
      }
    }

    const nextDelay = pendingSimMs >= 2 ? 0 : Math.max(1, WORKER_STEP_TARGET_MS - stepWallMs);
    scheduleLoop(nextDelay);
  }

  async function handleMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    switch (msg.type) {
      case "init": {
        try {
          const versions = msg.versions && typeof msg.versions === "object" ? msg.versions : {};
          const qJit = versionQuery(versions.jit);
          const qHelpers = versionQuery(versions.helpers);
          const qDvs = versionQuery(versions.dvs);
          const [jitMod, helperMod, dvsMod, wasmResult] = await Promise.all([
            import(`./c674x_wasm_jit.js${qJit}`),
            import(`./sim_runtime_helpers.js${qHelpers}`),
            import(`./dvs_audio.js${qDvs}`),
            WebAssembly.instantiate(msg.wasmBytes, {}),
          ]);
          deps = {
            compileAndAttachWasmJit: jitMod.compileAndAttachWasmJit,
            detachWasmJit: jitMod.detachWasmJit,
            supportsWasmTailCall: jitMod.supportsWasmTailCall,
            seedHoldBench: helperMod.seedHoldBench,
            seedSweepBench: helperMod.seedSweepBench,
            tuneSweepBench: helperMod.tuneSweepBench,
            sweepReflectedAdc: helperMod.sweepReflectedAdc,
            sweepTxHz: helperMod.sweepTxHz,
            selectedModsTool: helperMod.selectedModsTool,
            computeLiveRxSignal: helperMod.computeLiveRxSignal,
            readDspRtSnapshot: helperMod.readDspRtSnapshot,
            readDspJitPollState: helperMod.readDspJitPollState,
            formatSimFaultMessage: helperMod.formatSimFaultMessage,
            createDspJitController: helperMod.createDspJitController,
            computeAdaptiveStepBudget: helperMod.computeAdaptiveStepBudget,
            DSP_JIT_WARMUP_INT5_FRAMES: helperMod.DSP_JIT_WARMUP_INT5_FRAMES,
            DEFAULT_CW_MEMORY_1: dvsMod.DEFAULT_CW_MEMORY_1,
            readDvsSnapshot: dvsMod.readDvsSnapshot,
            seedCwKeyerMemory1: dvsMod.seedCwKeyerMemory1,
          };
          wasm = wasmResult.instance.exports;
          memory = wasm.memory;
          dspJit = deps.createDspJitController({
            compileFn: deps.compileAndAttachWasmJit,
            detachFn: deps.detachWasmJit,
            supportsTailCallFn: deps.supportsWasmTailCall,
            onStateChange: () => {
              if (running && !booting && dspSlot >= 0) {
                postFrame({ forceLcd: false, forceBench: benchOpen });
              }
            },
          });
          emit({
            type: "ready",
            reqId: msg.reqId,
            tailCallSupported: dspJit.isSupported(),
            snapshotSchemaVersion:
              typeof wasm.wasm_snapshot_schema_version === "function"
                ? wasm.wasm_snapshot_schema_version() >>> 0
                : 0,
            loadedUrls: {
              jit: jitMod.JIT_MODULE_URL || "",
              helpers: helperMod.RUNTIME_HELPERS_URL || "",
              dvs: dvsMod.DVS_MODULE_URL || "",
            },
          });
        } catch (err) {
          emit({
            type: "init-error",
            reqId: msg.reqId,
            message: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      case "boot": {
        const myBootGen = ++bootGen;
        stopLoop();
        booting = true;
        running = false;
        paused = false;
        installedPatchIds = new Set(msg.installedPatchIds || []);
        viewMode = msg.viewMode || "patched";
        benchOpen = Boolean(msg.benchOpen);
        if (msg.metersConfig) metersConfig = { ...metersConfig, ...msg.metersConfig };

        dspJit?.reset(wasm, -1);
        syncDspAudioToWasm(false);
        if (typeof wasm.wasm_detach_dsp === "function") {
          wasm.wasm_detach_dsp(0);
          wasm.wasm_detach_dsp(1);
        }
        dspSlot = typeof msg.dspSlot === "number" ? msg.dspSlot : -1;

        const bootSlots =
          Array.isArray(msg.activeSlots) && msg.activeSlots.length > 0
            ? msg.activeSlots.filter((s) => s === 0 || s === 1)
            : [0, 1];
        const hasSlot0 = bootSlots.includes(0);
        const hasSlot1 = bootSlots.includes(1);
        slotActive[0] = false;
        slotActive[1] = false;

        const stockMainBytes = hasSlot0 && msg.stockMain ? new Uint8Array(msg.stockMain) : null;
        const stockPanelBytes = hasSlot0 && msg.stockPanel ? new Uint8Array(msg.stockPanel) : null;
        const stockDspBytes = hasSlot0 && dspSlot === 0 && msg.stockDsp ? new Uint8Array(msg.stockDsp) : null;
        const patchedMainBytes = hasSlot1 && msg.patchedMain ? new Uint8Array(msg.patchedMain) : null;
        const patchedPanelBytes = hasSlot1 && msg.patchedPanel ? new Uint8Array(msg.patchedPanel) : null;
        const patchedDspBytes = hasSlot1 && dspSlot === 1 && msg.patchedDsp ? new Uint8Array(msg.patchedDsp) : null;

        const loadBothSlots = () => {
          if (hasSlot0) {
            loadSlotFlash(0, stockMainBytes, stockPanelBytes, installedPatchIds, stockDspBytes);
          }
          if (hasSlot1) {
            loadSlotFlash(1, patchedMainBytes, patchedPanelBytes, installedPatchIds, patchedDspBytes);
          }
          if (dspSlot >= 0 && slotActive[dspSlot]) {
            dspJit?.reset(wasm, dspSlot);
          }
          applyMetersConfig(false);
          if (msg.cwKeyState) {
            for (const entry of msg.cwKeyState) {
              if (slotActive[entry.slot]) {
                wasm.wasm_set_cw_key(entry.slot, entry.dot ? 1 : 0, entry.dash ? 1 : 0, entry.txReq ? 1 : 0);
              }
            }
          }
        };

        try {
          loadBothSlots();
        } catch (err) {
          dspSlot = -1;
          dspJit?.reset(wasm, -1);
          booting = false;
          emit({
            type: "boot-error",
            reqId: msg.reqId,
            message: `Firmware load error: ${err instanceof Error ? err.message : String(err)}`,
          });
          return;
        }

        let restoredFromSnapshot = false;
        let capturedSnapshot = null;
        try {
          const hasSnapForBootSlots =
            msg.snapshot &&
            (!hasSlot0 || Boolean(msg.snapshot.slot0Bytes)) &&
            (!hasSlot1 || Boolean(msg.snapshot.slot1Bytes));
          if (hasSnapForBootSlots) {
            emit({
              type: "boot-progress",
              pct: 50,
              statusText: "Restoring cached post-boot snapshot…",
              slots: null,
            });
            const ok0 = !hasSlot0 || importSlotSnapshot(0, new Uint8Array(msg.snapshot.slot0Bytes));
            const ok1 = !hasSlot1 || importSlotSnapshot(1, new Uint8Array(msg.snapshot.slot1Bytes));
            if (ok0 && ok1) {
              applyMetersConfig(false);
              if (msg.cwKeyState) {
                for (const entry of msg.cwKeyState) {
                  if (slotActive[entry.slot]) {
                    wasm.wasm_set_cw_key(entry.slot, entry.dot ? 1 : 0, entry.dash ? 1 : 0, entry.txReq ? 1 : 0);
                  }
                }
              }
              if (dspSlot >= 0 && slotActive[dspSlot]) {
                // Warm the freshly-invalidated C674x packet cache for 15 ms so the WASM JIT
                // compiles and attaches immediately before returning to the live UI.
                for (const s of bootSlots) {
                  const rc = wasm.wasm_step_ms(s, 15);
                  if (rc !== 0) {
                    throw new Error(deps.formatSimFaultMessage(wasm, s));
                  }
                }
                if (myBootGen !== bootGen) return;
                if (dspJit && dspJit.isSupported()) {
                  const poll = deps.readDspJitPollState(wasm, dspSlot);
                  if (poll.attached && !poll.inReset && poll.pktCacheCount > 0) {
                    emit({
                      type: "boot-progress",
                      pct: 85,
                      statusText: "Compiling C6746 DSP WebAssembly JIT…",
                      slots: null,
                    });
                    await dspJit.maybeTrigger(wasm, poll, performance.now());
                    if (myBootGen !== bootGen) return;
                  }
                }
              }
              restoredFromSnapshot = true;
            } else {
              // Corrupt/mismatched snapshot: cleanly reset and fall back to cold boot.
              if (typeof wasm.wasm_detach_dsp === "function") {
                wasm.wasm_detach_dsp(0);
                wasm.wasm_detach_dsp(1);
              }
              loadBothSlots();
            }
          }

          if (!restoredFromSnapshot) {
            const ok1 = await stepBootAnimated(bootSlots, 6200, myBootGen);
            if (!ok1) return;
            for (const s of bootSlots) deps.seedCwKeyerMemory1(wasm, s, deps.DEFAULT_CW_MEMORY_1);
            if (msg.sweepBench) {
              for (const s of bootSlots) deps.tuneSweepBench(wasm, s);
              const ok2 = await stepBootAnimated(bootSlots, 350, myBootGen);
              if (!ok2) return;
            }
            if (msg.captureSnapshot) {
              const slot0Bytes = hasSlot0 ? exportSlotSnapshot(0) : null;
              const slot1Bytes = hasSlot1 ? exportSlotSnapshot(1) : null;
              if ((!hasSlot0 || slot0Bytes) && (!hasSlot1 || slot1Bytes)) {
                capturedSnapshot = { slot0Bytes, slot1Bytes };
              }
            }
          }
        } catch (err) {
          if (myBootGen !== bootGen) return;
          booting = false;
          emit({
            type: "boot-error",
            reqId: msg.reqId,
            message: err instanceof Error ? err.message : String(err),
          });
          return;
        }

        if (myBootGen !== bootGen) return;
        booting = false;
        running = true;
        paused = false;
        lastTickTs = performance.now();
        pendingSimMs = 0;
        simMsPerWallCost = dspSlot >= 0 ? (dspJit?.isAttached() ? 0.45 : 2.0) : 0.15;
        lastFramePostTs = -Infinity;
        lastBenchPostTs = -Infinity;
        lastRxFlickerTs = -Infinity;
        lastJitPollTs = -Infinity;
        syncDspAudioToWasm(true);
        updateLiveRxMeters(true);

        const { slots, transfer } = collectSnapshots({ forceLcd: true, forceBench: true });
        if (capturedSnapshot) {
          if (capturedSnapshot.slot0Bytes) transfer.push(capturedSnapshot.slot0Bytes.buffer);
          if (capturedSnapshot.slot1Bytes) transfer.push(capturedSnapshot.slot1Bytes.buffer);
        }
        emit(
          {
            type: "boot-done",
            reqId: msg.reqId,
            dspSlot,
            jitAttached: Boolean(dspJit?.isAttached()),
            jitStatus: dspJit ? dspJit.status() : null,
            restoredFromSnapshot,
            snapshot: capturedSnapshot,
            slots,
          },
          transfer
        );
        scheduleLoop(0);
        return;
      }

      case "power-cycle": {
        const myBootGen = ++bootGen;
        stopLoop();
        booting = true;
        syncDspAudioToWasm(false);
        const prevPaused = Boolean(msg.prevPaused);
        if (msg.metersConfig) metersConfig = { ...metersConfig, ...msg.metersConfig };
        const active = (msg.activeSlots || []).filter((s) => slotActive[s]);
        applyMetersConfig(false);
        for (const s of active) {
          if (s === dspSlot) dspJit?.reset(wasm, dspSlot);
          wasm.wasm_power_cycle(s);
          lastSentLcdWrites[s] = -1;
          lastSentSidetoneHz[s] = -1;
          lastSentDvsMode[s] = -1;
        }
        applyMetersConfig(false);
        if (msg.cwKeyState) {
          for (const entry of msg.cwKeyState) {
            if (slotActive[entry.slot]) {
              wasm.wasm_set_cw_key(entry.slot, entry.dot ? 1 : 0, entry.dash ? 1 : 0, entry.txReq ? 1 : 0);
            }
          }
        }
        try {
          const ok = await stepBootAnimated(active, 6200, myBootGen);
          if (!ok) return;
        } catch (err) {
          if (myBootGen !== bootGen) return;
          booting = false;
          paused = prevPaused;
          emit({ type: "req-error", reqId: msg.reqId, message: err instanceof Error ? err.message : String(err) });
          if (running && !paused) {
            lastTickTs = performance.now();
            pendingSimMs = 0;
            scheduleLoop(0);
          }
          return;
        }
        if (myBootGen !== bootGen) return;
        booting = false;
        paused = prevPaused;
        lastTickTs = performance.now();
        pendingSimMs = 0;
        syncDspAudioToWasm();
        const { slots, transfer } = collectSnapshots({ forceLcd: true, forceBench: true });
        emit(
          {
            type: "power-cycle-done",
            reqId: msg.reqId,
            dspSlot,
            jitAttached: Boolean(dspJit?.isAttached()),
            jitStatus: dspJit ? dspJit.status() : null,
            slots,
          },
          transfer
        );
        if (running && !paused) scheduleLoop(0);
        return;
      }

      case "copy-fram": {
        const myBootGen = ++bootGen;
        stopLoop();
        booting = true;
        syncDspAudioToWasm(false);
        const prevPaused = Boolean(msg.prevPaused);
        if (msg.metersConfig) metersConfig = { ...metersConfig, ...msg.metersConfig };
        const len = wasm.wasm_fram_size();
        const dst = new Uint8Array(memory.buffer, wasm.wasm_fram_ptr(1), len);
        if (msg.srcFramBytes) {
          const provided = new Uint8Array(msg.srcFramBytes);
          if (provided.length !== len) {
            booting = false;
            paused = prevPaused;
            emit({ type: "req-error", reqId: msg.reqId, message: `Expected ${len}-byte FRAM image, got ${provided.length}` });
            if (running && !paused) scheduleLoop(0);
            return;
          }
          dst.set(provided);
        } else {
          const src = new Uint8Array(memory.buffer, wasm.wasm_fram_ptr(0), len);
          dst.set(src);
        }
        if (dspSlot === 1) dspJit?.reset(wasm, 1);
        wasm.wasm_power_cycle(1);
        lastSentLcdWrites[1] = -1;
        lastSentSidetoneHz[1] = -1;
        lastSentDvsMode[1] = -1;
        applyMetersConfig(false);
        if (msg.cwKeyState) {
          for (const entry of msg.cwKeyState) {
            if (slotActive[entry.slot]) {
              wasm.wasm_set_cw_key(entry.slot, entry.dot ? 1 : 0, entry.dash ? 1 : 0, entry.txReq ? 1 : 0);
            }
          }
        }
        try {
          const ok = await stepBootAnimated([1], 6200, myBootGen);
          if (!ok) return;
        } catch (err) {
          if (myBootGen !== bootGen) return;
          booting = false;
          paused = prevPaused;
          emit({ type: "req-error", reqId: msg.reqId, message: err instanceof Error ? err.message : String(err) });
          if (running && !paused) {
            lastTickTs = performance.now();
            pendingSimMs = 0;
            scheduleLoop(0);
          }
          return;
        }
        if (myBootGen !== bootGen) return;
        booting = false;
        paused = prevPaused;
        lastTickTs = performance.now();
        pendingSimMs = 0;
        syncDspAudioToWasm();
        const { slots, transfer } = collectSnapshots({ forceLcd: true, forceBench: true });
        emit(
          {
            type: "copy-fram-done",
            reqId: msg.reqId,
            dspSlot,
            jitAttached: Boolean(dspJit?.isAttached()),
            jitStatus: dspJit ? dspJit.status() : null,
            slots,
          },
          transfer
        );
        if (running && !paused) scheduleLoop(0);
        return;
      }

      case "read-fram": {
        if (!wasm) return;
        const slot = msg.slot === 0 ? 0 : 1;
        const ptr = wasm.wasm_fram_ptr(slot);
        const len = wasm.wasm_fram_size();
        const copy = new Uint8Array(memory.buffer, ptr, len).slice();
        emit({ type: "fram-data", reqId: msg.reqId, slot, bytes: copy }, [copy.buffer]);
        return;
      }

      case "export-snapshot": {
        if (!wasm) {
          emit({ type: "req-error", reqId: msg.reqId, message: "WebAssembly simulator is not initialized" });
          return;
        }
        const slot = msg.slot === 0 ? 0 : 1;
        if (!slotActive[slot]) {
          emit({ type: "req-error", reqId: msg.reqId, message: `Radio slot ${slot} is not active` });
          return;
        }
        const bytes = exportSlotSnapshot(slot);
        if (!bytes) {
          emit({ type: "req-error", reqId: msg.reqId, message: "Snapshot export is not supported or failed" });
          return;
        }
        emit(
          { type: "snapshot-data", reqId: msg.reqId, slot, bytes, dspAttached: slot === dspSlot },
          [bytes.buffer]
        );
        return;
      }

      case "import-snapshot": {
        if (!wasm) {
          emit({ type: "req-error", reqId: msg.reqId, message: "WebAssembly simulator is not initialized" });
          return;
        }
        const slot = msg.slot === 0 ? 0 : 1;
        if (!slotActive[slot]) {
          emit({ type: "req-error", reqId: msg.reqId, message: `Radio slot ${slot} is not active` });
          return;
        }
        const myBootGen = ++bootGen;
        stopLoop();
        booting = true;
        syncDspAudioToWasm(false);
        const prevPaused = Boolean(msg.prevPaused);
        if (msg.metersConfig) metersConfig = { ...metersConfig, ...msg.metersConfig };
        try {
          const raw = new Uint8Array(msg.bytes);
          if (!importSlotSnapshot(slot, raw)) {
            throw new Error(
              "Snapshot rejected (invalid F891SNAP header/CRC/schema, or DSP attachment mismatch — make sure DSP firmware matches the snapshot)."
            );
          }
          lastSentLcdWrites[slot] = -1;
          lastSentSidetoneHz[slot] = -1;
          lastSentDvsMode[slot] = -1;
          applyMetersConfig(false);
          if (msg.cwKeyState) {
            for (const entry of msg.cwKeyState) {
              if (slotActive[entry.slot]) {
                wasm.wasm_set_cw_key(entry.slot, entry.dot ? 1 : 0, entry.dash ? 1 : 0, entry.txReq ? 1 : 0);
              }
            }
          }
          if (slot === dspSlot) {
            dspJit?.reset(wasm, dspSlot);
            const rc = wasm.wasm_step_ms(slot, 15);
            if (rc !== 0) {
              throw new Error(deps.formatSimFaultMessage(wasm, slot));
            }
            if (myBootGen !== bootGen) return;
            if (dspJit && dspJit.isSupported()) {
              const poll = deps.readDspJitPollState(wasm, dspSlot);
              if (poll.attached && !poll.inReset && poll.pktCacheCount > 0) {
                await dspJit.maybeTrigger(wasm, poll, performance.now());
                if (myBootGen !== bootGen) return;
              }
            }
          }
        } catch (err) {
          if (myBootGen !== bootGen) return;
          booting = false;
          paused = prevPaused;
          emit({
            type: "req-error",
            reqId: msg.reqId,
            message: err instanceof Error ? err.message : String(err),
          });
          if (running && !paused) {
            lastTickTs = performance.now();
            pendingSimMs = 0;
            scheduleLoop(0);
          }
          return;
        }
        if (myBootGen !== bootGen) return;
        booting = false;
        paused = prevPaused;
        lastTickTs = performance.now();
        pendingSimMs = 0;
        syncDspAudioToWasm(true);
        updateLiveRxMeters(true);
        const { slots, transfer } = collectSnapshots({ forceLcd: true, forceBench: true });
        emit(
          {
            type: "import-snapshot-done",
            reqId: msg.reqId,
            slot,
            dspSlot,
            jitAttached: Boolean(dspJit?.isAttached()),
            jitStatus: dspJit ? dspJit.status() : null,
            slots,
          },
          transfer
        );
        if (running && !paused) scheduleLoop(0);
        return;
      }

      case "forget": {
        bootGen += 1;
        stopLoop();
        running = false;
        booting = false;
        paused = false;
        dspJit?.reset(wasm, -1);
        syncDspAudioToWasm(false);
        if (typeof wasm?.wasm_detach_dsp === "function") {
          wasm.wasm_detach_dsp(0);
          wasm.wasm_detach_dsp(1);
        }
        dspSlot = -1;
        slotActive[0] = false;
        slotActive[1] = false;
        return;
      }

      case "set-paused": {
        paused = Boolean(msg.paused);
        syncDspAudioToWasm();
        if (paused) {
          stopLoop();
        } else if (running && !booting) {
          lastTickTs = performance.now();
          pendingSimMs = 0;
          scheduleLoop(0);
        }
        return;
      }

      case "set-ui-state": {
        if (typeof msg.viewMode === "string") viewMode = msg.viewMode;
        const prevBench = benchOpen;
        if (typeof msg.benchOpen === "boolean") benchOpen = msg.benchOpen;
        if (benchOpen && !prevBench && running && !booting) {
          postFrame({ forceLcd: false, forceBench: true });
        }
        return;
      }

      case "set-meters-config": {
        metersConfig = { ...metersConfig, ...msg.config };
        applyMetersConfig(Boolean(msg.force));
        return;
      }

      case "set-key": {
        if (wasm && slotActive[msg.slot]) {
          wasm.wasm_set_key(msg.slot, msg.keyId, msg.pressed ? 1 : 0);
        }
        return;
      }

      case "set-ptt": {
        if (wasm && slotActive[msg.slot]) {
          wasm.wasm_set_ptt(msg.slot, msg.micPtt ? 1 : 0, msg.dataPtt ? 1 : 0);
        }
        return;
      }

      case "set-cw-key": {
        if (wasm && slotActive[msg.slot]) {
          wasm.wasm_set_cw_key(msg.slot, msg.dot ? 1 : 0, msg.dash ? 1 : 0, msg.txReq ? 1 : 0);
        }
        return;
      }

      case "clear-slot-inputs": {
        if (wasm && slotActive[msg.slot]) {
          for (const k of msg.keys || []) {
            wasm.wasm_set_key(msg.slot, k, 0);
          }
          wasm.wasm_set_ptt(msg.slot, 0, 0);
          wasm.wasm_set_cw_key(msg.slot, 0, 0, 0);
        }
        return;
      }

      case "turn-dial": {
        if (wasm && slotActive[msg.slot]) wasm.wasm_turn_main_dial(msg.slot, msg.delta);
        return;
      }

      case "turn-multi": {
        if (wasm && slotActive[msg.slot]) wasm.wasm_turn_multi(msg.slot, msg.delta);
        return;
      }

      case "turn-enc3": {
        if (wasm && slotActive[msg.slot]) wasm.wasm_turn_enc3(msg.slot, msg.delta);
        return;
      }

      case "cat-write": {
        if (wasm && slotActive[msg.slot] && typeof msg.cmd === "string") {
          for (let i = 0; i < msg.cmd.length; i++) {
            wasm.wasm_cat_write_byte(msg.slot, msg.cmd.charCodeAt(i) & 0x7f);
          }
        }
        return;
      }

      case "set-dvs-channel": {
        if (wasm && slotActive[msg.slot]) {
          wasm.wasm_set_dvs_channel(msg.slot, msg.ch, msg.durMs, msg.flags || 0);
        }
        return;
      }

      case "set-dsp-audio": {
        if (typeof msg.enabled === "boolean") dspAudioCfg.enabled = msg.enabled;
        if (typeof msg.scene === "number") dspAudioCfg.scene = msg.scene;
        if (typeof msg.noisePct === "number") dspAudioCfg.noisePct = msg.noisePct;
        if (typeof msg.qrn === "boolean") dspAudioCfg.qrn = msg.qrn;
        if (typeof msg.txMonitor === "boolean") dspAudioCfg.txMonitor = msg.txMonitor;
        syncDspAudioToWasm();
        return;
      }

      case "push-dsp-mic": {
        if (wasm && dspSlot >= 0 && slotActive[dspSlot]) {
          pushHostAudioRing(msg.pcm, wasm.wasm_audio_push_mic);
        }
        return;
      }

      case "push-dsp-rx-voice": {
        if (wasm && dspSlot >= 0 && slotActive[dspSlot]) {
          pushHostAudioRing(msg.pcm, wasm.wasm_audio_push_rx_voice);
        }
        return;
      }

      case "clear-dsp-rx-voice": {
        if (wasm && typeof wasm.wasm_audio_clear_rx_voice === "function") {
          wasm.wasm_audio_clear_rx_voice();
        }
        return;
      }

      case "set-dsp-rx-iq": {
        if (wasm && typeof wasm.wasm_audio_set_rx_iq === "function") {
          const centerHz = Math.max(30_000, Math.min(56_000_000, Math.round(msg.centerHz || 14_030_000)));
          const sampleRateHz = Math.max(4_000, Math.min(192_000, Math.round(msg.sampleRateHz || 48_000)));
          wasm.wasm_audio_set_rx_iq(centerHz, sampleRateHz, msg.swapIq ? 1 : 0);
        }
        return;
      }

      case "push-dsp-rx-iq": {
        if (wasm && dspSlot >= 0 && slotActive[dspSlot]) {
          pushHostIqRing(msg.iq);
        }
        return;
      }

      case "clear-dsp-rx-iq": {
        if (wasm && typeof wasm.wasm_audio_clear_rx_iq === "function") {
          wasm.wasm_audio_clear_rx_iq();
        }
        return;
      }

      case "request-snapshot": {
        if (wasm && running) {
          postFrame({ forceLcd: Boolean(msg.forceLcd), forceBench: Boolean(msg.forceBench) });
        }
        return;
      }

      default:
        return;
    }
  }

  return {
    handleMessage,
    stopLoop,
    getState: () => ({ running, paused, booting, dspSlot, slotActive: [...slotActive] }),
  };
}

if (typeof self !== "undefined" && typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  const runtime = createSimWorkerRuntime((msg, transfer) => self.postMessage(msg, transfer || []));
  self.addEventListener("message", (ev) => {
    runtime.handleMessage(ev.data);
  });
}
