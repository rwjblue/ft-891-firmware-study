/**
 * Reusable interactive Web Audio A/B demo widget for mod detail modals.
 *
 * Zero innerHTML, Safari/iOS-safe lazy AudioContext construction on Play,
 * 15 ms equal-power GainNode crossfades for glitch-free mid-syllable A/B
 * switching, debounced slider fetching, and per-session AudioBuffer caching.
 *
 * Clean-room MIT implementation.
 */

const CROSSFADE_SEC = 0.015;
const SLIDER_DEBOUNCE_MS = 80;

export const MOD_AUDIO_DEMOS = Object.freeze({
  "spectral-dnr": Object.freeze({
    id: "spectral-dnr",
    clipId: "shannon-volmet-8957khz",
    heading: "Hear the difference on live HF SSB",
    subtitle:
      "Real on-air Shannon VOLMET (8957 kHz USB) run through FT-891 DSP 02-05 firmware — switch modes mid-sentence.",
    sourceNote:
      "Live Shannon VOLMET 8957 kHz USB (DF3LZ KiwiSDR, NB/NR off), processed through FT-891 DSP 02-05 firmware.",
    basePath: "./audio/spectral-dnr/shannon-volmet-8957khz",
    durationSec: 10.2,
    defaultEngine: "stock",
    defaultActiveEngine: "spectral",
    defaultLevel: 8,
    minLevel: 1,
    maxLevel: 15,
    engines: Object.freeze([
      Object.freeze({ id: "off", label: "DNR Off", usesLevel: false }),
      Object.freeze({ id: "stock", label: "Stock Yaesu", usesLevel: true }),
      Object.freeze({ id: "spectral", label: "Spectral DNR", usesLevel: true }),
    ]),
    presets: Object.freeze([
      Object.freeze({ level: 3, label: "3 · Light" }),
      Object.freeze({ level: 8, label: "8 · Everyday" }),
      Object.freeze({ level: 15, label: "15 · Max" }),
    ]),
  }),
});

export function hasModAudioDemo(modId) {
  return Boolean(modId && Object.hasOwn(MOD_AUDIO_DEMOS, modId));
}

export function clampDemoLevel(demo, level) {
  const min = Number(demo?.minLevel ?? 1);
  const max = Number(demo?.maxLevel ?? 15);
  const parsed = Math.round(Number(level));
  if (!Number.isFinite(parsed)) return Number(demo?.defaultLevel ?? min);
  return Math.max(min, Math.min(max, parsed));
}

export function resolveDemoClipUrl(demo, engineId, level) {
  if (!demo) return "";
  const engine = demo.engines.find((e) => e.id === engineId) || demo.engines[0];
  if (!engine.usesLevel) {
    return `${demo.basePath}/${engine.id}.mp3`;
  }
  const lvl = String(clampDemoLevel(demo, level)).padStart(2, "0");
  return `${demo.basePath}/${engine.id}-${lvl}.mp3`;
}

function formatTime(seconds) {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const mins = Math.floor(safe / 60);
  const secs = Math.floor(safe % 60);
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function makeEqualPowerCurve(fadeIn, steps = 32) {
  const curve = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const t = i / (steps - 1);
    curve[i] = fadeIn ? Math.sin(t * Math.PI * 0.5) : Math.cos(t * Math.PI * 0.5);
  }
  return curve;
}

const CURVE_IN = makeEqualPowerCurve(true);
const CURVE_OUT = makeEqualPowerCurve(false);

function applyGainRamp(gainParam, ctx, now, fadeIn) {
  const from = fadeIn ? 0 : Math.max(0.0001, gainParam.value);
  const to = fadeIn ? 1 : 0;
  if (typeof gainParam.cancelScheduledValues === "function") {
    gainParam.cancelScheduledValues(now);
  }
  gainParam.setValueAtTime(from, now);
  if (typeof gainParam.setValueCurveAtTime === "function" && fadeIn) {
    try {
      gainParam.setValueCurveAtTime(CURVE_IN, now, CROSSFADE_SEC);
      return;
    } catch {
      // Fallback below if browser rejects overlapping curve scheduling.
    }
  } else if (typeof gainParam.setValueCurveAtTime === "function" && !fadeIn) {
    try {
      const scaled = new Float32Array(CURVE_OUT.length);
      for (let i = 0; i < CURVE_OUT.length; i++) scaled[i] = CURVE_OUT[i] * from;
      gainParam.setValueCurveAtTime(scaled, now, CROSSFADE_SEC);
      return;
    } catch {
      // Fallback below.
    }
  }
  gainParam.linearRampToValueAtTime(to, now + CROSSFADE_SEC);
}

/**
 * Mount the interactive audio comparison demo inside `hostEl`.
 * Returns `{ modId, destroy }` or `null` if `modId` has no registered demo.
 */
export function createModAudioDemo(modId, hostEl, doc = globalThis.document) {
  if (!hasModAudioDemo(modId) || !hostEl || !doc) return null;
  const demo = MOD_AUDIO_DEMOS[modId];

  let destroyed = false;
  let audioCtx = null;
  let activeSource = null;
  let activeGain = null;
  let activeBuffer = null;
  let isPlaying = false;
  let wantsPlay = false;
  let isLooping = true;
  let isScrubbing = false;
  let playbackOffsetSec = 0;
  let startedAtCtxSec = 0;
  let durationSec = Number(demo.durationSec) || 0;
  let currentEngine = demo.defaultEngine;
  let lastActiveEngine = demo.defaultActiveEngine || "spectral";
  let currentLevel = clampDemoLevel(demo, demo.defaultLevel);
  let switchSeq = 0;
  let sliderTimer = null;
  let rafId = 0;

  const rawCache = new Map();
  const rawPending = new Map();
  const decodedCache = new Map();
  const decodedPending = new Map();
  const controllers = new Set();

  function getCounterpartEngine(engineId) {
    if (engineId === "stock") return "spectral";
    if (engineId === "spectral") return "stock";
    return lastActiveEngine;
  }

  function resolveRuntimeAudioUrl(url) {
    if (!url || /^https?:\/\//i.test(url)) return url;
    try {
      const base = new URL("./", import.meta.url);
      if (/^https?:$/i.test(base.protocol)) {
        return new URL(url, base).href;
      }
    } catch {
      // Fallback to raw relative URL in non-HTTP environments.
    }
    return url;
  }

  function fetchRawBytes(url) {
    if (rawCache.has(url)) return Promise.resolve(rawCache.get(url));
    if (rawPending.has(url)) return rawPending.get(url);
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    if (ctrl) controllers.add(ctrl);
    const p = fetch(resolveRuntimeAudioUrl(url), ctrl ? { signal: ctrl.signal } : undefined)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading audio clip`);
        return res.arrayBuffer();
      })
      .then((buf) => {
        rawCache.set(url, buf);
        return buf;
      })
      .finally(() => {
        if (ctrl) controllers.delete(ctrl);
        rawPending.delete(url);
      });
    rawPending.set(url, p);
    return p;
  }

  function ensureAudioContext() {
    if (audioCtx) return audioCtx;
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (typeof AudioCtx !== "function") {
      throw new Error("Web Audio API is not available in this browser.");
    }
    audioCtx = new AudioCtx();
    return audioCtx;
  }

  async function loadDecodedBuffer(url) {
    if (decodedCache.has(url)) return decodedCache.get(url);
    if (decodedPending.has(url)) return decodedPending.get(url);
    const ctx = ensureAudioContext();
    const p = fetchRawBytes(url)
      .then((raw) => ctx.decodeAudioData(raw.slice(0)))
      .then((decoded) => {
        decodedCache.set(url, decoded);
        if (decoded.duration > 0) {
          durationSec = decoded.duration;
        }
        return decoded;
      })
      .finally(() => {
        decodedPending.delete(url);
      });
    decodedPending.set(url, p);
    return p;
  }

  function prefetchPair(engineId, level) {
    const activeUrl = resolveDemoClipUrl(demo, engineId, level);
    const counterpartUrl = resolveDemoClipUrl(demo, getCounterpartEngine(engineId), level);
    for (const url of new Set([activeUrl, counterpartUrl])) {
      if (!url) continue;
      if (audioCtx) {
        loadDecodedBuffer(url).catch(() => {});
      } else {
        fetchRawBytes(url).catch(() => {});
      }
    }
  }

  function currentPositionSec() {
    if (!durationSec) return 0;
    if (!isPlaying || !audioCtx) {
      return Math.max(0, Math.min(durationSec, playbackOffsetSec));
    }
    const elapsed = Math.max(0, audioCtx.currentTime - startedAtCtxSec);
    const raw = playbackOffsetSec + elapsed;
    if (isLooping) {
      return durationSec > 0 ? raw % durationSec : 0;
    }
    return Math.min(durationSec, raw);
  }

  function stopSourceNode(src, gain, immediate = false) {
    if (!src) return;
    src.onended = null;
    try {
      if (immediate || !audioCtx || !gain) {
        src.stop();
        src.disconnect();
        if (gain) gain.disconnect();
      } else {
        const now = audioCtx.currentTime;
        applyGainRamp(gain.gain, audioCtx, now, false);
        src.stop(now + CROSSFADE_SEC + 0.015);
        src.onended = () => {
          try { src.disconnect(); } catch {}
          try { gain.disconnect(); } catch {}
        };
      }
    } catch {
      try { src.disconnect(); } catch {}
      try { if (gain) gain.disconnect(); } catch {}
    }
  }

  function startBufferAt(buffer, offsetSec, crossfade) {
    if (destroyed || !audioCtx) return;
    const now = audioCtx.currentTime;
    const safeDur = buffer.duration || durationSec || 1;
    durationSec = safeDur;
    const startPos = isLooping
      ? ((offsetSec % safeDur) + safeDur) % safeDur
      : Math.max(0, Math.min(Math.max(0, safeDur - 0.01), offsetSec));

    const prevSource = activeSource;
    const prevGain = activeGain;

    const src = audioCtx.createBufferSource();
    src.buffer = buffer;
    src.loop = isLooping;
    const gain = audioCtx.createGain();
    src.connect(gain);
    gain.connect(audioCtx.destination);

    if (crossfade && prevSource) {
      applyGainRamp(gain.gain, audioCtx, now, true);
      stopSourceNode(prevSource, prevGain, false);
    } else {
      gain.gain.setValueAtTime(1, now);
      if (prevSource) stopSourceNode(prevSource, prevGain, true);
    }

    src.onended = () => {
      if (destroyed || activeSource !== src) return;
      if (!isLooping) {
        isPlaying = false;
        wantsPlay = false;
        playbackOffsetSec = 0;
        activeSource = null;
        activeGain = null;
        stopProgressLoop();
        syncUi();
      }
    };

    src.start(now, startPos);
    activeSource = src;
    activeGain = gain;
    activeBuffer = buffer;
    playbackOffsetSec = startPos;
    startedAtCtxSec = now;
    isPlaying = true;
    startProgressLoop();
    syncUi();
  }

  function setStatus(text, isError = false) {
    statusEl.textContent = text;
    statusEl.classList.toggle("is-error", Boolean(isError));
  }

  async function switchToCurrent({ autoPlay = false } = {}) {
    if (autoPlay) wantsPlay = true;
    const seq = ++switchSeq;
    const url = resolveDemoClipUrl(demo, currentEngine, currentLevel);
    prefetchPair(currentEngine, currentLevel);
    if (!isPlaying && !wantsPlay) {
      syncUi();
      return;
    }
    syncUi();
    setStatus(decodedCache.has(url) ? "" : "Loading audio…");
    try {
      const ctx = ensureAudioContext();
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      const buf = await loadDecodedBuffer(url);
      if (destroyed || seq !== switchSeq || !wantsPlay) return;
      const pos = currentPositionSec();
      const shouldCrossfade = isPlaying && activeSource !== null;
      startBufferAt(buf, pos, shouldCrossfade);
      setStatus("");
    } catch (err) {
      if (destroyed || seq !== switchSeq) return;
      if (err?.name === "AbortError") return;
      if (!isPlaying) {
        wantsPlay = false;
        syncUi();
      }
      setStatus(err?.message || "Could not load audio sample.", true);
    }
  }

  function pausePlayback() {
    if (!isPlaying && !wantsPlay) return;
    wantsPlay = false;
    switchSeq++;
    if (sliderTimer !== null) {
      clearTimeout(sliderTimer);
      sliderTimer = null;
    }
    playbackOffsetSec = currentPositionSec();
    isPlaying = false;
    stopSourceNode(activeSource, activeGain, false);
    activeSource = null;
    activeGain = null;
    stopProgressLoop();
    setStatus("");
    syncUi();
  }

  function startProgressLoop() {
    if (rafId || typeof globalThis.requestAnimationFrame !== "function") return;
    const tick = () => {
      rafId = 0;
      if (destroyed || !isPlaying) return;
      updateTimeReadout();
      rafId = globalThis.requestAnimationFrame(tick);
    };
    rafId = globalThis.requestAnimationFrame(tick);
  }

  function stopProgressLoop() {
    if (rafId && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(rafId);
    }
    rafId = 0;
  }

  function updateTimeReadout() {
    const pos = currentPositionSec();
    timeEl.textContent = `${formatTime(pos)} / ${formatTime(durationSec)}`;
    if (!isScrubbing && durationSec > 0) {
      scrubInput.value = String(Math.round((pos / durationSec) * 1000));
    }
  }

  // ── Build DOM (zero innerHTML) ───────────────────────────────────────────
  hostEl.replaceChildren();

  const wrap = doc.createElement("section");
  wrap.className = "mod-audio-demo";
  wrap.setAttribute("aria-label", demo.heading);

  const head = doc.createElement("div");
  head.className = "mod-audio-demo-head";
  const headText = doc.createElement("div");
  const titleEl = doc.createElement("h3");
  titleEl.className = "mod-audio-demo-title";
  titleEl.textContent = demo.heading;
  const subEl = doc.createElement("p");
  subEl.className = "mod-audio-demo-sub small muted";
  subEl.textContent = demo.subtitle;
  headText.append(titleEl, subEl);
  head.appendChild(headText);

  const engineGroup = doc.createElement("div");
  engineGroup.className = "mod-audio-engine-group";
  engineGroup.setAttribute("role", "group");
  engineGroup.setAttribute("aria-label", "Noise reduction mode");

  const engineButtons = new Map();
  for (const eng of demo.engines) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "mod-audio-engine-btn";
    btn.dataset.engine = eng.id;
    btn.textContent = eng.label;
    btn.addEventListener("click", () => {
      if (eng.usesLevel) lastActiveEngine = eng.id;
      if (currentEngine === eng.id) return;
      currentEngine = eng.id;
      syncUi();
      void switchToCurrent({ autoPlay: false });
    });
    engineButtons.set(eng.id, btn);
    engineGroup.appendChild(btn);
  }

  const transportRow = doc.createElement("div");
  transportRow.className = "mod-audio-transport";

  const playBtn = doc.createElement("button");
  playBtn.type = "button";
  playBtn.className = "btn btn-primary btn-sm mod-audio-play-btn";
  playBtn.addEventListener("click", () => {
    if (isPlaying || wantsPlay) {
      pausePlayback();
    } else {
      void switchToCurrent({ autoPlay: true });
    }
  });

  const scrubWrap = doc.createElement("label");
  scrubWrap.className = "mod-audio-scrub-wrap";
  const scrubSr = doc.createElement("span");
  scrubSr.className = "sr-only";
  scrubSr.textContent = "Playback position";
  const scrubInput = doc.createElement("input");
  scrubInput.type = "range";
  scrubInput.className = "mod-audio-scrub";
  scrubInput.min = "0";
  scrubInput.max = "1000";
  scrubInput.step = "1";
  scrubInput.value = "0";
  scrubInput.addEventListener("pointerdown", () => { isScrubbing = true; });
  scrubInput.addEventListener("pointerup", () => { isScrubbing = false; });
  scrubInput.addEventListener("input", () => {
    if (!durationSec) return;
    const targetSec = (Number(scrubInput.value) / 1000) * durationSec;
    timeEl.textContent = `${formatTime(targetSec)} / ${formatTime(durationSec)}`;
  });
  scrubInput.addEventListener("change", () => {
    isScrubbing = false;
    if (!durationSec) return;
    const targetSec = (Number(scrubInput.value) / 1000) * durationSec;
    playbackOffsetSec = targetSec;
    if (isPlaying && activeBuffer) {
      startBufferAt(activeBuffer, targetSec, true);
    } else {
      updateTimeReadout();
    }
  });
  scrubWrap.append(scrubSr, scrubInput);

  const timeEl = doc.createElement("span");
  timeEl.className = "mod-audio-time small muted";
  timeEl.textContent = "0:00 / 0:10";

  const loopBtn = doc.createElement("button");
  loopBtn.type = "button";
  loopBtn.className = "btn btn-ghost btn-sm mod-audio-loop-btn";
  loopBtn.textContent = "Loop";
  loopBtn.addEventListener("click", () => {
    if (isPlaying && audioCtx) {
      playbackOffsetSec = currentPositionSec();
      startedAtCtxSec = audioCtx.currentTime;
    }
    isLooping = !isLooping;
    if (activeSource) {
      activeSource.loop = isLooping;
    }
    syncUi();
  });

  transportRow.append(playBtn, scrubWrap, timeEl, loopBtn);

  const levelRow = doc.createElement("div");
  levelRow.className = "mod-audio-level-row";

  const levelLabelWrap = doc.createElement("div");
  levelLabelWrap.className = "mod-audio-level-head";
  const levelLabel = doc.createElement("label");
  levelLabel.className = "mod-audio-level-label small";
  const sliderId = `mod-audio-level-${demo.id}`;
  levelLabel.htmlFor = sliderId;
  levelLabel.textContent = "DNR level";
  const levelValEl = doc.createElement("span");
  levelValEl.className = "mod-audio-level-val";
  levelLabelWrap.append(levelLabel, levelValEl);

  const levelSlider = doc.createElement("input");
  levelSlider.type = "range";
  levelSlider.id = sliderId;
  levelSlider.className = "mod-audio-level-slider";
  levelSlider.min = String(demo.minLevel);
  levelSlider.max = String(demo.maxLevel);
  levelSlider.step = "1";
  levelSlider.value = String(currentLevel);

  function engageLevelFromControl(nextLevel, immediate = false) {
    currentLevel = clampDemoLevel(demo, nextLevel);
    levelSlider.value = String(currentLevel);
    const curEngObj = demo.engines.find((e) => e.id === currentEngine);
    if (!curEngObj?.usesLevel) {
      currentEngine = lastActiveEngine || demo.defaultActiveEngine || "spectral";
    }
    syncUi();
    if (sliderTimer !== null) {
      clearTimeout(sliderTimer);
      sliderTimer = null;
    }
    if (immediate) {
      void switchToCurrent({ autoPlay: false });
    } else {
      sliderTimer = setTimeout(() => {
        sliderTimer = null;
        void switchToCurrent({ autoPlay: false });
      }, SLIDER_DEBOUNCE_MS);
    }
  }

  levelSlider.addEventListener("input", () => {
    engageLevelFromControl(levelSlider.value, false);
  });
  levelSlider.addEventListener("change", () => {
    engageLevelFromControl(levelSlider.value, true);
  });

  const presetsRow = doc.createElement("div");
  presetsRow.className = "mod-audio-presets";
  const presetButtons = new Map();
  for (const preset of demo.presets) {
    const chip = doc.createElement("button");
    chip.type = "button";
    chip.className = "mod-audio-preset-chip";
    chip.dataset.level = String(preset.level);
    chip.textContent = preset.label;
    chip.addEventListener("click", () => {
      engageLevelFromControl(preset.level, true);
    });
    presetButtons.set(preset.level, chip);
    presetsRow.appendChild(chip);
  }

  levelRow.append(levelLabelWrap, levelSlider, presetsRow);

  const footRow = doc.createElement("div");
  footRow.className = "mod-audio-foot";
  const sourceEl = doc.createElement("span");
  sourceEl.className = "mod-audio-source small muted";
  sourceEl.textContent = demo.sourceNote;
  const statusEl = doc.createElement("span");
  statusEl.className = "mod-audio-status small";
  statusEl.setAttribute("role", "status");
  statusEl.setAttribute("aria-live", "polite");
  footRow.append(sourceEl, statusEl);

  wrap.append(head, engineGroup, transportRow, levelRow, footRow);
  hostEl.appendChild(wrap);

  function syncUi() {
    const curEngObj = demo.engines.find((e) => e.id === currentEngine);
    const activePlay = isPlaying || wantsPlay;
    playBtn.textContent = activePlay ? "⏸ Pause" : "▶ Play";
    playBtn.setAttribute("aria-pressed", String(activePlay));
    loopBtn.setAttribute("aria-pressed", String(isLooping));
    loopBtn.classList.toggle("is-active", isLooping);

    for (const [id, btn] of engineButtons) {
      const active = id === currentEngine;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    }

    levelValEl.textContent = curEngObj?.usesLevel
      ? `DNR ${currentLevel}`
      : `DNR ${currentLevel} (bypassed)`;
    levelRow.classList.toggle("is-bypassed", !curEngObj?.usesLevel);

    for (const [lvl, chip] of presetButtons) {
      const active = Boolean(curEngObj?.usesLevel) && lvl === currentLevel;
      chip.classList.toggle("active", active);
      chip.setAttribute("aria-pressed", String(active));
    }

    updateTimeReadout();
  }

  syncUi();
  // Warm only the active clip + its counterpart while the modal is open.
  prefetchPair(currentEngine, currentLevel);

  return {
    modId,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      switchSeq++;
      stopProgressLoop();
      if (sliderTimer !== null) {
        clearTimeout(sliderTimer);
        sliderTimer = null;
      }
      for (const ctrl of controllers) {
        try { ctrl.abort(); } catch {}
      }
      controllers.clear();
      stopSourceNode(activeSource, activeGain, true);
      activeSource = null;
      activeGain = null;
      activeBuffer = null;
      isPlaying = false;
      wantsPlay = false;
      if (audioCtx && typeof audioCtx.close === "function") {
        audioCtx.close().catch(() => {});
      }
      audioCtx = null;
      rawCache.clear();
      rawPending.clear();
      decodedCache.clear();
      decodedPending.clear();
      hostEl.replaceChildren();
    },
  };
}
