/**
 * Interactive client-side FT-891 Stock vs. Patched WebAssembly Simulator UI.
 * Clean-room MIT implementation.
 */

import {
  FLASH_SIZE,
  applyPatchJsonStack,
  inspectFirmwareImage,
} from "./patcher.js";

const LCD_W = 160;
const LCD_H = 48;
const LCD_SCALE = 3;

const DSP_MODE_NAMES = {
  0: "USB",
  1: "LSB",
  2: "CW-L",
  3: "RTTY-L",
  4: "DATA-L",
  5: "AM",
  6: "FM",
  7: "CW-U",
  8: "RTTY-U",
  9: "DATA-U",
};

const LCD_THEMES = {
  cyan: { bg: [10, 42, 62], fg: [148, 232, 255], diff: [255, 196, 61] },
  amber: { bg: [46, 26, 6], fg: [255, 194, 71], diff: [96, 232, 255] },
  white: { bg: [28, 34, 42], fg: [236, 244, 252], diff: [244, 114, 182] },
};

const KEY_LAYOUT = [
  [
    { id: 1, label: "F" },
    { id: 2, label: "A" },
    { id: 3, label: "B" },
    { id: 5, label: "C" },
    { id: 4, label: "CLAR" },
    { id: 0, label: "MULTI" },
  ],
  [
    { id: 11, label: "BAND/MODE" },
    { id: 9, label: "V/M" },
    { id: 10, label: "A/B" },
    { id: 12, label: "FAST" },
    { id: 6, label: "QMB" },
    { id: 7, label: "M→A" },
    { id: 8, label: "A→M" },
  ],
];

const state = {
  wasm: null,
  memory: null,
  stockMain: null,
  stockPanel: null,
  patchJsonFiles: [],
  prebuiltMain: null,
  prebuiltPanel: null,
  hasPatched: false,
  patchedLabel: "PATCHED",
  booting: false,
  running: false,
  paused: false,
  rafId: null,
  lastFrameTs: 0,
  pendingSimMs: 0,
  slots: [
    { active: false, ptt: false, latched: new Set(), pointerCounts: new Map(), scheduledReleases: [] },
    { active: false, ptt: false, latched: new Set(), pointerCounts: new Map(), scheduledReleases: [] },
  ],
};

const $ = (id) => document.getElementById(id);

function setGlobalStatus(msg, cls = "") {
  const el = $("status-global");
  el.textContent = msg;
  el.className = "status-line" + (cls ? ` ${cls}` : "");
}

function appendCatLog(line) {
  const el = $("cat-log");
  el.textContent = (el.textContent ? el.textContent + "\n" : "") + line;
  el.scrollTop = el.scrollHeight;
}

function targetSlots(originSlot) {
  if ($("chk-sync").checked && state.slots[0].active && state.slots[1].active) {
    return [0, 1];
  }
  return [originSlot];
}

function syncKeyState(slot, keyId) {
  if (!state.wasm || !state.slots[slot].active) return;
  const st = state.slots[slot];
  const pressed =
    st.latched.has(keyId) ||
    (st.pointerCounts.get(keyId) || 0) > 0 ||
    st.scheduledReleases.some((r) => r.keyId === keyId);
  state.wasm.wasm_set_key(slot, keyId, pressed ? 1 : 0);
}

function clearSlotInputs(slot) {
  const st = state.slots[slot];
  const keysToRelease = new Set([
    ...st.latched,
    ...st.pointerCounts.keys(),
    ...st.scheduledReleases.map((r) => r.keyId),
  ]);
  st.latched.clear();
  st.pointerCounts.clear();
  st.scheduledReleases = [];
  st.ptt = false;
  if (state.wasm) {
    for (const k of keysToRelease) {
      state.wasm.wasm_set_key(slot, k, 0);
    }
    state.wasm.wasm_set_ptt(slot, 0, 0);
  }
}

function applyMetersToActiveSlots() {
  if (!state.wasm) return;
  const smeter = Number($("sl-smeter").value) & 0xff;
  const vddDv = Number($("sl-vdd").value); // 90..155 -> 9.0V..15.5V
  const vddAdc = Math.max(0, Math.min(255, vddDv));
  const fwd = Number($("sl-fwd").value) & 0xff;
  const rev = Number($("sl-rev").value) & 0xff;

  $("val-smeter").textContent = `0x${smeter.toString(16).padStart(2, "0")}`;
  $("val-vdd").textContent = `${(vddDv / 10).toFixed(1)} V (0x${vddAdc.toString(16).padStart(2, "0")})`;
  $("val-fwd").textContent = `0x${fwd.toString(16).padStart(2, "0")}`;
  $("val-rev").textContent = `0x${rev.toString(16).padStart(2, "0")}`;

  for (let s = 0; s < 2; s++) {
    if (state.slots[s].active) {
      state.wasm.wasm_set_meters(s, smeter, vddAdc, fwd, rev, 0x40, 0x55, 0x30);
    }
  }
}

function buildControlsForSlot(slot) {
  const root = $(`controls-${slot}`);
  root.innerHTML = "";

  for (const rowKeys of KEY_LAYOUT) {
    const row = document.createElement("div");
    row.className = "key-row";
    for (const k of rowKeys) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "fp-btn";
      btn.textContent = k.label;
      btn.dataset.slot = String(slot);
      btn.dataset.keyId = String(k.id);
      btn.title = `Click/hold [${k.label}] (Shift+Click to latch held)`;

      let activePointerId = null;
      let pressedSlots = null;

      const setDown = (ev) => {
        ev.preventDefault();
        if (!state.running || state.booting) return;
        const targets = targetSlots(slot);
        if (ev.shiftKey) {
          for (const s of targets) {
            const st = state.slots[s];
            if (st.latched.has(k.id)) {
              st.latched.delete(k.id);
            } else {
              st.latched.add(k.id);
            }
            syncKeyState(s, k.id);
          }
          refreshButtonHighlights();
          return;
        }
        if (activePointerId !== null) return;
        activePointerId = ev.pointerId;
        pressedSlots = targets;
        for (const s of targets) {
          const st = state.slots[s];
          st.pointerCounts.set(k.id, (st.pointerCounts.get(k.id) || 0) + 1);
          syncKeyState(s, k.id);
        }
        btn.classList.add("pressed");
      };

      const setUp = (ev) => {
        if (pressedSlots === null || ev.pointerId !== activePointerId) return;
        ev.preventDefault();
        const released = pressedSlots;
        activePointerId = null;
        pressedSlots = null;
        btn.classList.remove("pressed");
        for (const s of released) {
          const st = state.slots[s];
          const prev = st.pointerCounts.get(k.id) || 0;
          if (prev <= 1) st.pointerCounts.delete(k.id);
          else st.pointerCounts.set(k.id, prev - 1);
          if (state.running && !state.booting) {
            syncKeyState(s, k.id);
          }
        }
      };

      btn.addEventListener("pointerdown", setDown);
      btn.addEventListener("pointerup", setUp);
      btn.addEventListener("pointerleave", setUp);
      btn.addEventListener("pointercancel", setUp);
      row.appendChild(btn);
    }
    root.appendChild(row);
  }

  // Quick gesture + PTT + Dials row
  const dialRow = document.createElement("div");
  dialRow.className = "dial-row";

  const makeQuickHold = (label, keyId, holdMs) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "fp-btn";
    b.textContent = label;
    b.addEventListener("click", () => {
      if (!state.running || state.booting) return;
      for (const s of targetSlots(slot)) {
        const nowMs = state.wasm.wasm_get_sim_ms(s);
        state.slots[s].scheduledReleases.push({ keyId, releaseAtMs: nowMs + holdMs });
        syncKeyState(s, keyId);
      }
    });
    return b;
  };

  const pttBtn = document.createElement("button");
  pttBtn.type = "button";
  pttBtn.className = "fp-btn";
  pttBtn.id = `btn-ptt-${slot}`;
  pttBtn.textContent = "PTT TX";
  pttBtn.addEventListener("click", () => {
    if (!state.running || state.booting) return;
    const next = !state.slots[slot].ptt;
    for (const s of targetSlots(slot)) {
      state.slots[s].ptt = next;
      state.wasm.wasm_set_ptt(s, next ? 1 : 0, 0);
    }
    refreshButtonHighlights();
  });

  const vfoBox = document.createElement("div");
  vfoBox.className = "dial-box";
  vfoBox.title = "Main VFO Dial (click or scroll wheel)";
  const vfoDown = document.createElement("button");
  vfoDown.type = "button";
  vfoDown.className = "fp-btn";
  vfoDown.textContent = "◄";
  const vfoLbl = document.createElement("span");
  vfoLbl.textContent = "VFO";
  const vfoUp = document.createElement("button");
  vfoUp.type = "button";
  vfoUp.className = "fp-btn";
  vfoUp.textContent = "►";
  const stepVfo = (delta) => {
    if (!state.running || state.booting) return;
    for (const s of targetSlots(slot)) {
      state.wasm.wasm_turn_main_dial(s, delta);
    }
  };
  vfoDown.addEventListener("click", () => stepVfo(-4));
  vfoUp.addEventListener("click", () => stepVfo(4));
  vfoBox.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      stepVfo(ev.deltaY < 0 ? 4 : -4);
    },
    { passive: false }
  );
  vfoBox.append(vfoDown, vfoLbl, vfoUp);

  const multiBox = document.createElement("div");
  multiBox.className = "dial-box";
  multiBox.title = "MULTI Knob (click or scroll wheel)";
  const multiDown = document.createElement("button");
  multiDown.type = "button";
  multiDown.className = "fp-btn";
  multiDown.textContent = "−";
  const multiLbl = document.createElement("span");
  multiLbl.textContent = "MULTI";
  const multiUp = document.createElement("button");
  multiUp.type = "button";
  multiUp.className = "fp-btn";
  multiUp.textContent = "+";
  const stepMulti = (detent) => {
    if (!state.running || state.booting) return;
    for (const s of targetSlots(slot)) {
      state.wasm.wasm_turn_multi(s, detent);
    }
  };
  multiDown.addEventListener("click", () => stepMulti(-1));
  multiUp.addEventListener("click", () => stepMulti(1));
  multiBox.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      stepMulti(ev.deltaY < 0 ? 1 : -1);
    },
    { passive: false }
  );
  multiBox.append(multiDown, multiLbl, multiUp);

  dialRow.append(
    vfoBox,
    multiBox,
    pttBtn,
    makeQuickHold("[F] 350ms", 1, 350),
    makeQuickHold("Menu [F] 1.2s", 1, 1250),
    makeQuickHold("MODE 1.2s", 11, 1200)
  );
  root.appendChild(dialRow);
}

function refreshButtonHighlights() {
  for (let s = 0; s < 2; s++) {
    const ptt = $(`btn-ptt-${s}`);
    if (ptt) {
      ptt.classList.toggle("ptt-on", state.slots[s].ptt);
    }
    const btns = document.querySelectorAll(`#controls-${s} button[data-key-id]`);
    for (const b of btns) {
      const kid = Number(b.dataset.keyId);
      b.classList.toggle("latched", state.slots[s].latched.has(kid));
    }
  }
}

function getLcdView(slot) {
  const ptr = state.wasm.wasm_lcd_ptr(slot);
  const len = state.wasm.wasm_lcd_size();
  return new Uint8Array(state.memory.buffer, ptr, len);
}

function renderSlotLcd(slot, compareFb = null) {
  const canvas = $(`lcd-${slot}`);
  const ctx = canvas.getContext("2d");
  const fb = getLcdView(slot);
  const theme = LCD_THEMES[$("select-theme").value] || LCD_THEMES.cyan;
  const img = ctx.createImageData(LCD_W * LCD_SCALE, LCD_H * LCD_SCALE);
  const data = img.data;
  const W = LCD_W * LCD_SCALE;

  for (let y = 0; y < LCD_H; y++) {
    const page = y >> 3;
    const bit = 1 << (y & 7);
    const rowOff = page * LCD_W;
    for (let x = 0; x < LCD_W; x++) {
      const lit = (fb[rowOff + x] & bit) !== 0;
      const otherLit = compareFb ? (compareFb[rowOff + x] & bit) !== 0 : lit;
      const isDiff = compareFb !== null && lit !== otherLit;
      const rgb = isDiff ? theme.diff : lit ? theme.fg : theme.bg;
      for (let dy = 0; dy < LCD_SCALE; dy++) {
        const py = (y * LCD_SCALE + dy) * W;
        for (let dx = 0; dx < LCD_SCALE; dx++) {
          const idx = (py + x * LCD_SCALE + dx) * 4;
          data[idx] = rgb[0];
          data[idx + 1] = rgb[1];
          data[idx + 2] = rgb[2];
          data[idx + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

function renderSlotTelemetry(slot) {
  const w = state.wasm;
  const simMs = w.wasm_get_sim_ms(slot);
  const leds = w.wasm_get_leds(slot);
  const vddDv = w.wasm_get_vdd_dv(slot);
  const txActive = w.wasm_get_dsp_field(slot, 3) !== 0;

  $(`meta-time-${slot}`).textContent = `${(simMs / 1000).toFixed(2)}s`;
  $(`meta-vdd-${slot}`).textContent = `${(vddDv / 10).toFixed(1)}V`;
  $(`led-rx-${slot}`).classList.toggle("rx-on", (leds & 0x80) !== 0 && !txActive);
  $(`led-tx-${slot}`).classList.toggle("tx-on", (leds & 0x40) !== 0 || txActive);

  const rxMode = w.wasm_get_dsp_field(slot, 4);
  const txMode = w.wasm_get_dsp_field(slot, 5);
  const rxModeName = DSP_MODE_NAMES[rxMode] || `0x${rxMode.toString(16)}`;
  const txModeName = DSP_MODE_NAMES[txMode] || `0x${txMode.toString(16)}`;
  let ifShift = w.wasm_get_dsp_field(slot, 8);
  if (ifShift & 0x8000) ifShift -= 0x10000;
  const cwPitch = w.wasm_get_dsp_field(slot, 9) * 10;
  const dnr = w.wasm_get_dsp_field(slot, 10);
  const dnf = w.wasm_get_dsp_field(slot, 11);
  const notch = w.wasm_get_dsp_field(slot, 12);
  const nb = w.wasm_get_dsp_field(slot, 16);
  const cmds = w.wasm_get_dsp_field(slot, 17);
  const wLsb = w.wasm_get_dsp_field(slot, 20);
  const wUsb = w.wasm_get_dsp_field(slot, 21);
  const wCw = w.wasm_get_dsp_field(slot, 22);

  const dspEl = $(`dsp-${slot}`);
  dspEl.innerHTML =
    `<div class="dsp-kv"><strong>STATE</strong> ${txActive ? "TX" : "RX"}</div>` +
    `<div class="dsp-kv"><strong>MODE</strong> ${rxModeName}/${txModeName}</div>` +
    `<div class="dsp-kv"><strong>WIDTH</strong> L:${wLsb} U:${wUsb} C:${wCw}</div>` +
    `<div class="dsp-kv"><strong>SHIFT</strong> ${ifShift * 10 >= 0 ? "+" : ""}${ifShift * 10}Hz</div>` +
    `<div class="dsp-kv"><strong>PITCH</strong> ${cwPitch}Hz</div>` +
    `<div class="dsp-kv"><strong>DNR/NB</strong> ${dnr}/${nb}</div>` +
    `<div class="dsp-kv"><strong>NOTCH</strong> DNF:${dnf} M:${notch}</div>` +
    `<div class="dsp-kv"><strong>DSP CMDS</strong> ${cmds}</div>`;
}

function updateViewLayout() {
  const mode = $("select-view").value;
  const grid = $("radios-grid");
  const u0 = $("unit-0");
  const u1 = $("unit-1");
  if (mode === "stock") {
    u0.classList.remove("hidden");
    u1.classList.add("hidden");
    grid.classList.add("single");
  } else if (mode === "patched") {
    u0.classList.add("hidden");
    u1.classList.remove("hidden");
    grid.classList.add("single");
  } else {
    u0.classList.remove("hidden");
    u1.classList.remove("hidden");
    grid.classList.remove("single");
  }
}

function syncControlButtons() {
  const readyToBoot = Boolean(!state.booting && state.wasm && state.stockMain && state.stockPanel);
  const interactive = Boolean(state.running && !state.booting);
  $("btn-boot").disabled = !readyToBoot;
  $("btn-pause").disabled = !interactive;
  $("btn-power-cycle").disabled = !interactive;
  $("btn-cat-send").disabled = !interactive;
  $("btn-fram-save").disabled = !interactive;
  $("btn-fram-copy").disabled = !interactive;
  for (const b of document.querySelectorAll(".cat-preset")) b.disabled = !interactive;
}

function checkReadyToBoot() {
  syncControlButtons();
}

async function stepBootAnimated(slots, totalMs = 3500) {
  const chunkMs = 250;
  for (let done = 0; done < totalMs; done += chunkMs) {
    const step = Math.min(chunkMs, totalMs - done);
    for (const s of slots) {
      const rc = state.wasm.wasm_step_ms(s, step);
      if (rc !== 0) {
        const mPc = state.wasm.wasm_get_main_fault_pc(s).toString(16);
        const pPc = state.wasm.wasm_get_panel_fault_pc(s).toString(16);
        throw new Error(`CPU fault on slot ${s} (MAIN 0x${mPc}, PANEL 0x${pPc})`);
      }
      renderSlotLcd(s, null);
      renderSlotTelemetry(s);
    }
    const pct = Math.min(100, Math.round(((done + step) / totalMs) * 100));
    setGlobalStatus(`Booting MAIN + PANEL from reset… ${pct}%`);
    await new Promise((r) => setTimeout(r, 0));
  }
}

function loadSlotFlash(slot, mainBytes, panelBytes) {
  const w = state.wasm;
  w.wasm_init(slot);
  const mPtr = w.wasm_main_flash_ptr(slot);
  const pPtr = w.wasm_panel_flash_ptr(slot);
  const mem = new Uint8Array(state.memory.buffer);
  mem.set(mainBytes.subarray(0, FLASH_SIZE), mPtr);
  mem.set(panelBytes.subarray(0, FLASH_SIZE), pPtr);
  w.wasm_reset(slot);
  state.slots[slot].active = true;
  clearSlotInputs(slot);
}

async function bootRadios() {
  if (state.booting || !state.wasm || !state.stockMain || !state.stockPanel) return;

  state.booting = true;
  syncControlButtons();

  let patchedMain = new Uint8Array(state.stockMain);
  let patchedPanel = new Uint8Array(state.stockPanel);
  let patchedLabel = "PATCHED (same as stock)";
  state.hasPatched = false;

  try {
    if (state.prebuiltMain || state.prebuiltPanel) {
      if (state.prebuiltMain) {
        if (state.prebuiltMain.length !== FLASH_SIZE) {
          throw new Error(`Pre-patched MAIN .bin must be ${FLASH_SIZE} bytes`);
        }
        patchedMain = new Uint8Array(state.prebuiltMain);
      }
      if (state.prebuiltPanel) {
        if (state.prebuiltPanel.length !== FLASH_SIZE) {
          throw new Error(`Pre-patched PANEL .bin must be ${FLASH_SIZE} bytes`);
        }
        patchedPanel = new Uint8Array(state.prebuiltPanel);
      }
      patchedLabel = "PATCHED (custom .bin)";
      state.hasPatched = true;
    } else if (state.patchJsonFiles.length > 0) {
      const res = await applyPatchJsonStack(
        state.stockMain,
        state.stockPanel,
        state.patchJsonFiles
      );
      patchedMain = res.mainBytes;
      patchedPanel = res.panelBytes;
      const names = res.appliedPatches.map((p) => p.id).join(" + ");
      patchedLabel = `PATCHED (${names})`;
      state.hasPatched = true;
      $("status-patches").textContent = `Applied ${res.appliedPatches.length} patch(es): ${names}`;
      $("status-patches").className = "status-line ok";
    }
  } catch (err) {
    state.booting = false;
    syncControlButtons();
    $("status-patches").textContent = `Patch error: ${err.message}`;
    $("status-patches").className = "status-line err";
    setGlobalStatus(`Patch error: ${err.message}`, "err");
    return;
  }

  state.running = false;
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }

  loadSlotFlash(0, state.stockMain, state.stockPanel);
  loadSlotFlash(1, patchedMain, patchedPanel);
  $("badge-1").textContent = patchedLabel;
  applyMetersToActiveSlots();

  try {
    await stepBootAnimated([0, 1], 3500);
  } catch (err) {
    state.booting = false;
    checkReadyToBoot();
    setGlobalStatus(err.message, "err");
    return;
  }

  state.booting = false;
  state.running = true;
  state.paused = false;
  state.lastFrameTs = performance.now();
  state.pendingSimMs = 0;
  $("btn-pause").textContent = "Pause";
  syncControlButtons();

  setGlobalStatus(
    state.hasPatched
      ? "Running Stock vs. Patched live in WebAssembly!"
      : "Running Stock live (add .patch.json or pre-patched .bin to compare!)",
    "ok"
  );
  refreshButtonHighlights();
  state.rafId = requestAnimationFrame(tickLoop);
}

function drainCatReplies() {
  for (let s = 0; s < 2; s++) {
    if (!state.slots[s].active) continue;
    let out = "";
    for (;;) {
      const b = state.wasm.wasm_cat_read_byte(s);
      if (b < 0) break;
      out += String.fromCharCode(b);
    }
    if (out.length > 0) {
      const tag = s === 0 ? "STOCK" : "PATCHED";
      appendCatLog(`[${tag}] ${out}`);
    }
  }
}

function tickLoop(now) {
  if (!state.running) return;
  if (!state.paused && !state.booting) {
    const elapsedMs = Math.max(0, Math.min(50, now - state.lastFrameTs));
    state.lastFrameTs = now;
    state.pendingSimMs += elapsedMs;
    const dt = Math.floor(state.pendingSimMs);
    if (dt > 0) {
      state.pendingSimMs -= dt;

      const view = $("select-view").value;
      const visibleSlots = view === "stock" ? [0] : view === "patched" ? [1] : [0, 1];
      let faulted = false;

      for (const s of [0, 1]) {
        if (!state.slots[s].active) continue;
        const rc = state.wasm.wasm_step_ms(s, dt);
        if (rc !== 0) {
          const mPc = state.wasm.wasm_get_main_fault_pc(s).toString(16);
          const pPc = state.wasm.wasm_get_panel_fault_pc(s).toString(16);
          state.paused = true;
          $("btn-pause").textContent = "Resume";
          setGlobalStatus(`CPU fault on slot ${s} (MAIN 0x${mPc}, PANEL 0x${pPc})`, "err");
          faulted = true;
          break;
        }
        const curMs = state.wasm.wasm_get_sim_ms(s);
        const pending = state.slots[s].scheduledReleases;
        for (let i = pending.length - 1; i >= 0; i--) {
          if (curMs >= pending[i].releaseAtMs) {
            const releasedKey = pending[i].keyId;
            pending.splice(i, 1);
            syncKeyState(s, releasedKey);
          }
        }
      }

      if (!faulted) {
        drainCatReplies();

        const showDiff =
          $("chk-diff").checked && visibleSlots.includes(0) && visibleSlots.includes(1);
        const stockFb = showDiff ? new Uint8Array(getLcdView(0)) : null;
        if (visibleSlots.includes(0)) {
          renderSlotLcd(0, null);
          renderSlotTelemetry(0);
        }
        if (visibleSlots.includes(1)) {
          renderSlotLcd(1, stockFb);
          renderSlotTelemetry(1);
        }
      }
    }
  } else {
    state.lastFrameTs = now;
    state.pendingSimMs = 0;
  }
  state.rafId = requestAnimationFrame(tickLoop);
}

function sendCatCommand(rawCmd) {
  if (!state.running || state.booting) return;
  let cmd = rawCmd.trim();
  if (!cmd) return;
  if (!cmd.endsWith(";")) cmd += ";";
  const view = $("select-view").value;
  const slots = view === "stock" ? [0] : view === "patched" ? [1] : [0, 1];
  appendCatLog(`> ${cmd}`);
  for (const s of slots) {
    for (let i = 0; i < cmd.length; i++) {
      state.wasm.wasm_cat_write_byte(s, cmd.charCodeAt(i) & 0x7f);
    }
  }
}

async function init() {
  buildControlsForSlot(0);
  buildControlsForSlot(1);
  updateViewLayout();

  try {
    const resp = await fetch("./ft891sim.wasm");
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const bytes = await resp.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    state.wasm = instance.exports;
    state.memory = instance.exports.memory;
    setGlobalStatus("ft891sim.wasm ready — drop decoded MAIN + PANEL .bin files to start.", "ok");
  } catch (err) {
    setGlobalStatus(`Failed to load ft891sim.wasm: ${err.message}`, "err");
  }

  $("file-main").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const info = await inspectFirmwareImage(bytes, "main");
    state.stockMain = bytes.length === FLASH_SIZE ? bytes : null;
    $("status-main").textContent = info.label;
    $("status-main").className =
      "status-line " + (info.isStock ? "ok" : info.isWrongBoard || bytes.length !== FLASH_SIZE ? "err" : "");
    $("box-main").classList.toggle("loaded", info.isStock);
    $("box-main").classList.toggle("warn", !info.isStock);
    checkReadyToBoot();
  });

  $("file-panel").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    const info = await inspectFirmwareImage(bytes, "panel");
    state.stockPanel = bytes.length === FLASH_SIZE ? bytes : null;
    $("status-panel").textContent = info.label;
    $("status-panel").className =
      "status-line " + (info.isStock ? "ok" : info.isWrongBoard || bytes.length !== FLASH_SIZE ? "err" : "");
    $("box-panel").classList.toggle("loaded", info.isStock);
    $("box-panel").classList.toggle("warn", !info.isStock);
    checkReadyToBoot();
  });

  $("file-patches").addEventListener("change", async (ev) => {
    const files = Array.from(ev.target.files || []);
    state.patchJsonFiles = [];
    if (files.length === 0) {
      $("status-patches").textContent = "None selected";
      $("status-patches").className = "status-line";
      $("box-patches").classList.remove("loaded");
      return;
    }
    try {
      for (const f of files) {
        const parsed = JSON.parse(await f.text());
        state.patchJsonFiles.push(parsed);
      }
      const names = state.patchJsonFiles.map((p, i) => p.id || p.name || files[i].name).join(", ");
      $("status-patches").textContent = `Queued ${files.length} patch(es): ${names}`;
      $("status-patches").className = "status-line ok";
      $("box-patches").classList.add("loaded");
    } catch (err) {
      state.patchJsonFiles = [];
      $("status-patches").textContent = `Invalid JSON: ${err.message}`;
      $("status-patches").className = "status-line err";
      $("box-patches").classList.remove("loaded");
    }
  });

  $("file-patched-main").addEventListener("change", async (ev) => {
    const f = ev.target.files?.[0];
    state.prebuiltMain = f ? new Uint8Array(await f.arrayBuffer()) : null;
    $("status-prebuilt").textContent = `MAIN: ${state.prebuiltMain ? state.prebuiltMain.length + " B" : "stock"} | PANEL: ${state.prebuiltPanel ? state.prebuiltPanel.length + " B" : "stock"}`;
  });

  $("file-patched-panel").addEventListener("change", async (ev) => {
    const f = ev.target.files?.[0];
    state.prebuiltPanel = f ? new Uint8Array(await f.arrayBuffer()) : null;
    $("status-prebuilt").textContent = `MAIN: ${state.prebuiltMain ? state.prebuiltMain.length + " B" : "stock"} | PANEL: ${state.prebuiltPanel ? state.prebuiltPanel.length + " B" : "stock"}`;
  });

  $("btn-boot").addEventListener("click", bootRadios);
  $("btn-pause").addEventListener("click", () => {
    if (!state.running || state.booting) return;
    state.paused = !state.paused;
    if (!state.paused) {
      state.lastFrameTs = performance.now();
      state.pendingSimMs = 0;
    }
    $("btn-pause").textContent = state.paused ? "Resume" : "Pause";
  });
  $("btn-power-cycle").addEventListener("click", async () => {
    if (!state.running || state.booting) return;
    state.booting = true;
    const prevPaused = state.paused;
    state.paused = true;
    syncControlButtons();
    const active = [0, 1].filter((s) => state.slots[s].active);
    for (const s of active) {
      clearSlotInputs(s);
      state.wasm.wasm_power_cycle(s);
    }
    applyMetersToActiveSlots();
    try {
      await stepBootAnimated(active, 3500);
      setGlobalStatus("Power-cycled both radios (32 KiB FRAM preserved).", "ok");
    } catch (err) {
      setGlobalStatus(err.message, "err");
    }
    state.booting = false;
    state.lastFrameTs = performance.now();
    state.pendingSimMs = 0;
    state.paused = prevPaused;
    syncControlButtons();
    refreshButtonHighlights();
  });

  $("select-view").addEventListener("change", updateViewLayout);

  for (const id of ["sl-smeter", "sl-vdd", "sl-fwd", "sl-rev"]) {
    $(id).addEventListener("input", applyMetersToActiveSlots);
  }

  $("btn-cat-send").addEventListener("click", () => {
    sendCatCommand($("cat-input").value);
    $("cat-input").value = "";
  });
  $("cat-input").addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      sendCatCommand($("cat-input").value);
      $("cat-input").value = "";
    }
  });
  for (const b of document.querySelectorAll(".cat-preset")) {
    b.addEventListener("click", () => sendCatCommand(b.dataset.cmd));
  }

  $("btn-fram-save").addEventListener("click", () => {
    if (!state.running || state.booting) return;
    const ptr = state.wasm.wasm_fram_ptr(0);
    const len = state.wasm.wasm_fram_size();
    const copy = new Uint8Array(state.memory.buffer, ptr, len).slice();
    const blob = new Blob([copy], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ft891-sim-fram.bin";
    a.click();
    URL.revokeObjectURL(url);
  });

  $("btn-fram-copy").addEventListener("click", async () => {
    if (!state.running || state.booting) return;
    state.booting = true;
    const prevPaused = state.paused;
    state.paused = true;
    syncControlButtons();
    const len = state.wasm.wasm_fram_size();
    const src = new Uint8Array(state.memory.buffer, state.wasm.wasm_fram_ptr(0), len);
    const dst = new Uint8Array(state.memory.buffer, state.wasm.wasm_fram_ptr(1), len);
    dst.set(src);
    clearSlotInputs(1);
    state.wasm.wasm_power_cycle(1);
    applyMetersToActiveSlots();
    try {
      await stepBootAnimated([1], 3500);
      setGlobalStatus("Copied 32 KiB FRAM from Stock -> Patched and power-cycled Patched.", "ok");
    } catch (err) {
      setGlobalStatus(err.message, "err");
    }
    state.booting = false;
    state.lastFrameTs = performance.now();
    state.pendingSimMs = 0;
    state.paused = prevPaused;
    syncControlButtons();
    refreshButtonHighlights();
  });
}

init();
