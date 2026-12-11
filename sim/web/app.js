/**
 * Interactive FT-891 Open Firmware showcase + Dual-MCU WebAssembly simulator.
 * Runs two independent FT-891 boards (Stock vs. Patched) 100% locally in browser memory.
 * Clean-room MIT implementation.
 */

import { FLASH_SIZE, inspectFirmwareImage, applyPatchJsonStack } from "./patcher.js";
import { decodeFirmwareFile, extractYaesuFirmwareZip } from "./sfl_zip.js";
import { saveCachedFirmware, loadCachedFirmware, clearCachedFirmware } from "./fw_cache.js";
import {
  PATCH_CATALOG,
  PATCH_BY_ID,
  DISTRIBUTION_PRESETS,
  togglePatchSelection,
  canonicalOrderPatchIds,
  fetchCatalogPatchJson,
} from "./catalog.js";

const LCD_W = 160;
const LCD_H = 48;
const LCD_SCALE = 3;

const LCD_THEMES = {
  cyan: { bg: [7, 22, 31], fg: [94, 234, 212], diff: [251, 113, 133] },
  amber: { bg: [24, 15, 5], fg: [251, 191, 36], diff: [56, 189, 248] },
  ice: { bg: [9, 17, 36], fg: [147, 197, 253], diff: [244, 114, 182] },
  classic: { bg: [210, 220, 198], fg: [24, 30, 22], diff: [220, 38, 38] },
};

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

const KEY_LAYOUT = [
  [
    { id: 1, label: "[F]" },
    { id: 2, label: "[A]" },
    { id: 3, label: "[B]" },
    { id: 5, label: "[C]" },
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

const HERO_SCENES = {
  rx: {
    tx: false,
    caption:
      "Always-on battery voltage (13.8V) in the top-right corner, plus per-band filter, DNR, and Clarifier memory that survives every band change.",
    html: `
      <div class="hlcd-row">
        <span>VFO-A · CW-U · WDH 500Hz · DNR 4</span>
        <span class="hlcd-volt">13.8V</span>
      </div>
      <div class="hlcd-freq">7.032.00</div>
      <div class="hlcd-bar-row">
        <span>S</span>
        <div class="hlcd-bar-track"><div class="hlcd-bar-fill" style="width:52%"></div></div>
        <span>S7</span>
      </div>
      <div class="hlcd-sub">VFO-B 14.062.00 · Per-band filters &amp; DNR preserved</div>
      <div class="hlcd-softkeys">
        <div class="hlcd-sk">NAR</div>
        <div class="hlcd-sk">ZIN</div>
        <div class="hlcd-sk">SPD</div>
        <div class="hlcd-sk">CLA</div>
      </div>
    `,
  },
  shift: {
    tx: false,
    caption:
      "Hold [F] briefly to preview your Shift layer on screen: 3 custom Menu Favorites (KEY / PWR / BFO), Page 2 soft keys (PG2), and your live RF power dial (MLT:HF SSB PWR).",
    html: `
      <div class="hlcd-row">
        <span>VFO-A · USB · [F]-SHIFT LAYER ACTIVE</span>
        <span class="hlcd-volt">13.8V</span>
      </div>
      <div class="hlcd-freq">14.285.00</div>
      <div class="hlcd-row">
        <span class="hlcd-mod-highlight">MLT: HF SSB PWR</span>
        <span class="hlcd-sub">Release [F] to cancel</span>
      </div>
      <div class="hlcd-softkeys">
        <div class="hlcd-sk inv">KEY</div>
        <div class="hlcd-sk inv">PWR</div>
        <div class="hlcd-sk inv">BFO</div>
        <div class="hlcd-sk inv">PG2</div>
      </div>
    `,
  },
  tx: {
    tx: true,
    caption:
      "Key PTT to watch two live TX meters at once (PO + SWR, ALC + PO, COMP + ALC, or ID + PO) alongside battery voltage — automatically restoring VFO-B when you return to receive.",
    html: `
      <div class="hlcd-row">
        <span>TX · USB · DUAL TX METER ACTIVE</span>
        <span class="hlcd-volt">13.2V</span>
      </div>
      <div class="hlcd-freq">14.285.00</div>
      <div class="hlcd-bar-row">
        <span>PO </span>
        <div class="hlcd-bar-track"><div class="hlcd-bar-fill" style="width:76%"></div></div>
        <span>75W</span>
      </div>
      <div class="hlcd-bar-row" style="color:#fda4af">
        <span>SWR</span>
        <div class="hlcd-bar-track"><div class="hlcd-bar-fill" style="width:24%"></div></div>
        <span>1.3:1</span>
      </div>
      <div class="hlcd-softkeys">
        <div class="hlcd-sk">MTR</div>
        <div class="hlcd-sk">TNR</div>
        <div class="hlcd-sk">MON</div>
        <div class="hlcd-sk">CLA</div>
      </div>
    `,
  },
  power: {
    tx: false,
    caption:
      "Hold [F] and turn MULTI anywhere on the operating screen to dial transmit power up or down with a live on-screen readout — without ever leaving your QSO.",
    html: `
      <div class="hlcd-row">
        <span>VFO-A · USB · SHIFTED MULTI DIAL</span>
        <span class="hlcd-volt">13.8V</span>
      </div>
      <div class="hlcd-freq">14.285.00</div>
      <div class="hlcd-row">
        <span class="hlcd-mod-highlight" style="width:100%;display:flex;justify-content:space-between">
          <span>HF SSB PWR</span>
          <span>50W</span>
        </span>
      </div>
      <div class="hlcd-softkeys">
        <div class="hlcd-sk">WDH</div>
        <div class="hlcd-sk">DNR</div>
        <div class="hlcd-sk">MON</div>
        <div class="hlcd-sk">CLA</div>
      </div>
    `,
  },
};

const state = {
  wasm: null,
  memory: null,
  stockMain: null,
  stockPanel: null,
  stockMainIsVerified: false,
  stockPanelIsVerified: false,
  stockMainName: "MAIN 01-10",
  stockPanelName: "PANEL 01-01",
  userTouchedFirmware: false,
  hasCachedFirmware: false,
  firmwareSeq: { main: 0, panel: 0 },
  cacheSeq: 0,
  selectedPresetId: "recommended",
  selectedPatchIds: new Set(DISTRIBUTION_PRESETS[0].patchIds),
  extraPatchJsonFiles: [],
  prebuiltMain: null,
  prebuiltPanel: null,
  hasPatched: false,
  booting: false,
  running: false,
  paused: false,
  rafId: null,
  lastFrameTs: 0,
  pendingSimMs: 0,
  slots: [
    { active: false, ptt: false, latched: new Set(), pointerCounts: new Map(), scheduledReleases: [], scheduledActions: [] },
    { active: false, ptt: false, latched: new Set(), pointerCounts: new Map(), scheduledReleases: [], scheduledActions: [] },
  ],
};

const $ = (id) => document.getElementById(id);

function setGlobalStatus(msg, cls = "") {
  const el = $("status-global");
  el.textContent = msg;
  el.className = "status-line global-status" + (cls ? ` ${cls}` : "");
}

function setGuidedNote(msg, cls = "") {
  const el = $("guided-note");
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
  st.scheduledActions = [];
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
  const vddDv = Number($("sl-vdd").value);
  const vddAdc = Math.max(0, Math.min(255, vddDv));
  const fwd = Number($("sl-fwd").value) & 0xff;
  const rev = Number($("sl-rev").value) & 0xff;

  $("val-smeter").textContent = `${Math.round((smeter / 255) * 100)}%`;
  $("val-vdd").textContent = `${(vddDv / 10).toFixed(1)} V`;
  $("val-fwd").textContent = `${Math.round((fwd / 255) * 100)}%`;
  $("val-rev").textContent = `${Math.round((rev / 255) * 100)}%`;

  for (let s = 0; s < 2; s++) {
    if (state.slots[s].active) {
      state.wasm.wasm_set_meters(s, smeter, vddAdc, fwd, rev, 0x40, 0x55, 0x30);
    }
  }
}

/* ── Hero Preview & Mod Catalog ────────────────────────────────────────── */

function renderHeroPreview(sceneKey) {
  const scene = HERO_SCENES[sceneKey] || HERO_SCENES.rx;
  $("hero-lcd-screen").innerHTML = scene.html;
  $("hero-lcd-caption").textContent = scene.caption;
  $("hero-tx-led").classList.toggle("tx-lit", scene.tx);
  for (const tab of document.querySelectorAll(".preview-tab")) {
    const active = tab.dataset.scene === sceneKey;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  }
}

function renderCatalog(filter = "all") {
  const grid = $("catalog-grid");
  grid.innerHTML = "";
  const items = PATCH_CATALOG.filter((p) => {
    if (filter === "all") return true;
    if (filter === "recommended") return p.inRecommended;
    return p.category === filter;
  });

  for (const p of items) {
    const card = document.createElement("article");
    card.className = "mod-card" + (p.inRecommended ? " in-rec" : "");

    const top = document.createElement("div");
    top.className = "mod-top";

    const badges = document.createElement("div");
    badges.className = "mod-badges";

    const stBadge = document.createElement("span");
    stBadge.className = `status-badge ${p.status === "bench" ? "badge-bench" : "badge-cpu"}`;
    stBadge.textContent = p.statusLabel;
    badges.appendChild(stBadge);

    for (const b of p.boards) {
      const bb = document.createElement("span");
      bb.className = "status-badge badge-board";
      bb.textContent = b;
      badges.appendChild(bb);
    }

    if (p.inRecommended) {
      const rb = document.createElement("span");
      rb.className = "pill pill-cyan";
      rb.textContent = p.simulatable ? "★ Recommended" : "★ Radio Bonus";
      badges.appendChild(rb);
    }

    top.appendChild(badges);

    const title = document.createElement("h3");
    title.textContent = p.name;

    const author = document.createElement("div");
    author.className = "mod-author";
    author.textContent = `${p.author} · ${p.repo}` + (p.recommendedNote ? ` · ${p.recommendedNote}` : "");

    const compare = document.createElement("div");
    compare.className = "mod-compare";
    const pain = document.createElement("div");
    pain.className = "mod-pain";
    pain.innerHTML = `<strong>Stock:</strong> `;
    pain.appendChild(document.createTextNode(p.painPoint));
    const fix = document.createElement("div");
    fix.className = "mod-fix";
    fix.innerHTML = `<strong>Patched:</strong> `;
    fix.appendChild(document.createTextNode(p.solution));
    compare.append(pain, fix);

    const gesture = document.createElement("div");
    gesture.className = "mod-gesture";
    gesture.textContent = p.gesture;

    const footer = document.createElement("div");
    footer.className = "mod-footer";
    const fp = document.createElement("span");
    fp.className = "mono";
    fp.textContent = p.footprint;
    const link = document.createElement("a");
    link.href = p.docUrl;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = "Details & Source ↗";
    footer.append(fp, link);

    card.append(top, title, author, compare, gesture, footer);
    grid.appendChild(card);
  }
}

/* ── Distribution Presets & Patch Checklist ────────────────────────────── */

function matchActivePresetId() {
  const ordered = canonicalOrderPatchIds(state.selectedPatchIds).join(",");
  for (const preset of DISTRIBUTION_PRESETS) {
    const pOrd = canonicalOrderPatchIds(preset.patchIds).join(",");
    if (pOrd === ordered) return preset.id;
  }
  return "custom";
}

function renderPresetAndChecklist(noteMsg = "") {
  state.selectedPresetId = matchActivePresetId();

  const bar = $("preset-bar");
  bar.innerHTML = "";
  for (const preset of DISTRIBUTION_PRESETS) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preset-btn" + (state.selectedPresetId === preset.id ? " active" : "");
    btn.textContent = preset.shortLabel;
    btn.title = preset.description;
    btn.addEventListener("click", () => selectPreset(preset.id));
    bar.appendChild(btn);
  }
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "preset-btn" + (state.selectedPatchIds.size === 0 ? " active" : "");
  clearBtn.textContent = "Stock Only";
  clearBtn.addEventListener("click", () => {
    state.selectedPatchIds.clear();
    renderPresetAndChecklist("Cleared mod pack (Radio #2 will mirror stock unless custom files are loaded).");
  });
  bar.appendChild(clearBtn);

  const activePreset = DISTRIBUTION_PRESETS.find((p) => p.id === state.selectedPresetId);
  $("preset-desc").textContent = activePreset
    ? activePreset.description
    : state.selectedPatchIds.size > 0
      ? `Custom stack: ${state.selectedPatchIds.size} mod(s) selected.`
      : "No preset mods selected — drop custom .patch.json files or pick a preset above.";

  const list = $("patch-checklist");
  list.innerHTML = "";
  for (const p of PATCH_CATALOG) {
    if (!p.simulatable) continue;
    const checked = state.selectedPatchIds.has(p.id);
    const lbl = document.createElement("label");
    lbl.className = "patch-check" + (checked ? " checked" : "");
    lbl.title = `${p.name} (${p.repo}) — ${p.solution}`;

    const left = document.createElement("span");
    left.className = "patch-check-left";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = checked;
    cb.addEventListener("change", () => {
      const res = togglePatchSelection(state.selectedPatchIds, p.id, cb.checked);
      state.selectedPatchIds = res.nextIds;
      renderPresetAndChecklist(res.notes.join(" · "));
    });
    const txt = document.createElement("span");
    txt.textContent = p.shortName;
    left.append(cb, txt);

    const tag = document.createElement("span");
    tag.className = "patch-check-tag " + (p.source.type === "remote" ? "tag-franco" : "tag-rwj");
    tag.textContent = p.source.type === "remote" ? "891flash" : "lab";

    lbl.append(left, tag);
    list.appendChild(lbl);
  }

  $("patch-selection-note").textContent =
    noteMsg || (state.running ? "Selection updated — click Boot Stock vs. Patched to reload Radio #2." : "");
  $("patch-selection-note").className = "status-line" + (noteMsg || state.running ? " ok" : "");
}

function selectPreset(presetId) {
  const preset = DISTRIBUTION_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  state.selectedPatchIds = new Set(preset.patchIds);
  renderPresetAndChecklist(`Selected ${preset.name}.`);
}

/* ── Front-Panel Controls & Rendering ──────────────────────────────────── */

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
            if (st.latched.has(k.id)) st.latched.delete(k.id);
            else st.latched.add(k.id);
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
    makeQuickHold("[F] 600ms", 1, 600),
    makeQuickHold("Menu [F] 2.1s", 1, 2100),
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
      const isAdded = compareFb !== null && lit && !otherLit;
      const rgb = isAdded ? theme.diff : lit ? theme.fg : theme.bg;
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
  if (ifShift & 0x8000) ifShift -= 1 << 16;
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
  $("btn-fw-forget").disabled = Boolean(state.booting);
  for (const b of document.querySelectorAll(".cat-preset")) b.disabled = !interactive;
  for (const b of document.querySelectorAll(".btn-demo")) b.disabled = !interactive;
}

/* ── Boot & Execution Loop ─────────────────────────────────────────────── */

async function stepBootAnimated(slots, totalMs = 6200) {
  const chunkMs = 500;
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

  const stockMain = new Uint8Array(state.stockMain);
  const stockPanel = new Uint8Array(state.stockPanel);
  const prebuiltMain = state.prebuiltMain ? new Uint8Array(state.prebuiltMain) : null;
  const prebuiltPanel = state.prebuiltPanel ? new Uint8Array(state.prebuiltPanel) : null;
  const orderedIds = canonicalOrderPatchIds(state.selectedPatchIds);
  const snapshotPresetId = state.selectedPresetId;
  const extraPatches = state.extraPatchJsonFiles.slice();

  let patchedMain = new Uint8Array(stockMain);
  let patchedPanel = new Uint8Array(stockPanel);
  let patchedBadge = "SAME AS STOCK";
  let hasPatched = false;

  try {
    if (prebuiltMain || prebuiltPanel) {
      if (prebuiltMain) {
        if (prebuiltMain.length !== FLASH_SIZE) {
          throw new Error(`Pre-patched MAIN must decode to ${FLASH_SIZE} bytes`);
        }
        patchedMain = prebuiltMain;
      }
      if (prebuiltPanel) {
        if (prebuiltPanel.length !== FLASH_SIZE) {
          throw new Error(`Pre-patched PANEL must decode to ${FLASH_SIZE} bytes`);
        }
        patchedPanel = prebuiltPanel;
      }
      patchedBadge = "CUSTOM .BIN/.SFL";
      hasPatched = true;
    } else {
      const patchObjects = [];
      if (orderedIds.length > 0) {
        setGlobalStatus(`Loading ${orderedIds.length} patch definition(s)…`);
        for (const id of orderedIds) {
          patchObjects.push(await fetchCatalogPatchJson(id));
        }
      }
      for (const extra of extraPatches) {
        patchObjects.push(extra);
      }

      if (patchObjects.length > 0) {
        setGlobalStatus(`Applying & verifying ${patchObjects.length} patch(es) in memory…`);
        const res = await applyPatchJsonStack(stockMain, stockPanel, patchObjects);
        patchedMain = res.mainBytes;
        patchedPanel = res.panelBytes;
        hasPatched = true;
        const activePreset = DISTRIBUTION_PRESETS.find((p) => p.id === snapshotPresetId);
        patchedBadge =
          activePreset && extraPatches.length === 0
            ? `${activePreset.shortLabel.replace(/^★\s*/, "").toUpperCase()}`
            : `PATCHED (${res.appliedPatches.length} MODS)`;
      }
    }
  } catch (err) {
    state.booting = false;
    state.lastFrameTs = performance.now();
    state.pendingSimMs = 0;
    syncControlButtons();
    setGlobalStatus(
      `Patch load/apply error: ${err.message} (Tip: if offline, try the "Lab Pack (Offline, 6)" preset.)`,
      "err"
    );
    return;
  }

  state.running = false;
  if (state.rafId !== null) {
    cancelAnimationFrame(state.rafId);
    state.rafId = null;
  }

  loadSlotFlash(0, stockMain, stockPanel);
  loadSlotFlash(1, patchedMain, patchedPanel);
  state.hasPatched = hasPatched;
  $("badge-1").textContent = patchedBadge;
  applyMetersToActiveSlots();

  try {
    await stepBootAnimated([0, 1], 6200);
  } catch (err) {
    state.booting = false;
    syncControlButtons();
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
      ? "Running Stock vs. Patched live in WebAssembly! Try the guided demo buttons below."
      : "Running Stock live on both slots — select a preset above to compare against patched firmware.",
    "ok"
  );
  setGuidedNote("Ready! Click any numbered demo button above to compare Stock vs. Patched side-by-side.", "ok");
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

        const actions = state.slots[s].scheduledActions;
        for (let i = actions.length - 1; i >= 0; i--) {
          if (curMs >= actions[i].atMs) {
            const act = actions[i];
            actions.splice(i, 1);
            act.run(s);
          }
        }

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

/* ── Guided Interactive Demo Macros ────────────────────────────────────── */

function runGuidedDemo(demoId) {
  if (!state.running || state.booting) return;
  if (state.paused) {
    state.paused = false;
    state.lastFrameTs = performance.now();
    state.pendingSimMs = 0;
    $("btn-pause").textContent = "Pause";
  }

  const activeSlots = [0, 1].filter((s) => state.slots[s].active);
  const scheduleHold = (slot, keyId, delayMs, durationMs) => {
    const baseMs = state.wasm.wasm_get_sim_ms(slot);
    if (delayMs <= 0) {
      state.slots[slot].scheduledReleases.push({ keyId, releaseAtMs: baseMs + durationMs });
      syncKeyState(slot, keyId);
    } else {
      state.slots[slot].scheduledActions.push({
        atMs: baseMs + delayMs,
        run: (s) => {
          const cur = state.wasm.wasm_get_sim_ms(s);
          state.slots[s].scheduledReleases.push({ keyId, releaseAtMs: cur + durationMs });
          syncKeyState(s, keyId);
        },
      });
    }
  };

  if (demoId === "shift-preview") {
    for (const s of activeSlots) {
      scheduleHold(s, 1, 0, 950);
    }
    setGuidedNote(
      "Holding [F] on both radios: Stock stays unchanged, while Patched illuminates KEY / PWR / BFO, PG2, and MLT:HF SSB PWR — then cancels cleanly on release.",
      "ok"
    );
  } else if (demoId === "dual-tx") {
    const nextPtt = !activeSlots.every((s) => state.slots[s].ptt);
    for (const s of activeSlots) {
      state.slots[s].ptt = nextPtt;
      state.wasm.wasm_set_ptt(s, nextPtt ? 1 : 0, 0);
    }
    refreshButtonHighlights();
    setGuidedNote(
      nextPtt
        ? "PTT TX keyed on both radios: watch Patched draw a live SWR bar right below PO! Try dragging the TX Forward / Reflected sliders."
        : "Returned to RX: Patched automatically restores VFO-B on the lower line.",
      "ok"
    );
  } else if (demoId === "band-up") {
    for (const s of activeSlots) {
      scheduleHold(s, 11, 0, 120);
    }
    setGuidedNote(
      "Tapped [BAND/MODE]: Stock opens the band-selector popup, while Patched steps one band up in a single press and keeps your filters intact!",
      "ok"
    );
  } else if (demoId === "multi-power") {
    for (const s of activeSlots) {
      scheduleHold(s, 1, 0, 750);
      const baseMs = state.wasm.wasm_get_sim_ms(s);
      state.slots[s].scheduledActions.push({
        atMs: baseMs + 360,
        run: (slot) => state.wasm.wasm_turn_multi(slot, 1),
      });
      state.slots[s].scheduledActions.push({
        atMs: baseMs + 520,
        run: (slot) => state.wasm.wasm_turn_multi(slot, 1),
      });
    }
    setGuidedNote(
      "Held [F] + turned MULTI: Patched dials HF SSB TX power live on screen and saves automatically — without ever opening the Menu!",
      "ok"
    );
  } else if (demoId === "softkey-flip") {
    for (const s of activeSlots) {
      scheduleHold(s, 1, 0, 700);
      scheduleHold(s, 4, 320, 140);
    }
    setGuidedNote(
      "Pressed [F] + [CLAR]: Patched flips [A]/[B]/[C] between Page 1 and Page 2 (WDH / DNR / MON) when 2-Page Soft Keys is enabled, while leaving plain [CLAR] normal.",
      "ok"
    );
  } else if (demoId === "volt-sag") {
    const cur = Number($("sl-vdd").value);
    const next = cur <= 115 ? 138 : 112;
    $("sl-vdd").value = String(next);
    applyMetersToActiveSlots();
    sendCatCommand("RM8;");
    setGuidedNote(
      `Set battery voltage to ${(next / 10).toFixed(1)} V and queried RM8; over CAT — Stock returns ?;, while Patched updates the top-right voltmeter and replies RM8${next};!`,
      "ok"
    );
  }
}

/* ── Firmware File Loading (.ZIP, .SFL, .bin) ──────────────────────────── */

function updateCacheBar(visible, text = "Saved locally in this browser — ready on future visits.") {
  state.hasCachedFirmware = visible;
  $("fw-cache-bar").classList.toggle("hidden", !visible);
  $("fw-cache-text").textContent = text;
}

function persistVerifiedFirmwareInBackground(payload, cacheSeq, successMsg) {
  saveCachedFirmware(payload).then((cached) => {
    if (cached && state.cacheSeq === cacheSeq) {
      updateCacheBar(true, successMsg);
    }
  });
}

async function loadFirmwareZipFile(file) {
  state.userTouchedFirmware = true;
  const mainSeq = ++state.firmwareSeq.main;
  const panelSeq = ++state.firmwareSeq.panel;
  const cacheSeq = ++state.cacheSeq;
  const isCurrent = () =>
    state.firmwareSeq.main === mainSeq && state.firmwareSeq.panel === panelSeq;
  const dz = $("zip-dropzone");
  try {
    setGlobalStatus(`Extracting & decoding ${file.name} locally in browser memory…`);
    const buf = new Uint8Array(await file.arrayBuffer());
    const extracted = await extractYaesuFirmwareZip(buf);
    if (!isCurrent()) return;
    state.stockMain = extracted.mainBytes;
    state.stockPanel = extracted.panelBytes;
    state.stockMainIsVerified = true;
    state.stockPanelIsVerified = true;
    state.stockMainName = extracted.mainName;
    state.stockPanelName = extracted.panelName;

    $("status-main").textContent = `Main 01-10: verified (${extracted.mainName})`;
    $("status-main").className = "fw-pill ok";
    $("status-panel").textContent = `Panel 01-01: verified (${extracted.panelName})`;
    $("status-panel").className = "fw-pill ok";
    dz.classList.add("loaded");

    const dspMsg = extracted.hasDspDat
      ? ` (DSP file ${extracted.dspName} also present — real-radio panadapter uses hardware DSP)`
      : "";
    setGlobalStatus(
      `Verified Main + Panel firmware from ${file.name}${dspMsg}. Click "Boot Stock vs. Patched"!`,
      "ok"
    );
    syncControlButtons();

    persistVerifiedFirmwareInBackground(
      {
        mainBytes: extracted.mainBytes,
        panelBytes: extracted.panelBytes,
        mainName: extracted.mainName,
        panelName: extracted.panelName,
      },
      cacheSeq,
      "Saved locally in this browser — no need to drop the .ZIP again next visit."
    );
  } catch (err) {
    if (!isCurrent()) return;
    state.stockMain = null;
    state.stockPanel = null;
    state.stockMainIsVerified = false;
    state.stockPanelIsVerified = false;
    $("status-main").textContent = "Main firmware: waiting";
    $("status-main").className = "fw-pill err";
    $("status-panel").textContent = "Panel firmware: waiting";
    $("status-panel").className = "fw-pill err";
    dz.classList.remove("loaded");
    if (state.hasCachedFirmware) {
      updateCacheBar(true, "Previously saved firmware is still in this browser’s cache (reload to restore, or click Forget).");
    }
    syncControlButtons();
    setGlobalStatus(`ZIP load failed: ${err.message}`, "err");
  }
}

async function handleStockImageFile(file, board) {
  state.userTouchedFirmware = true;
  const boardSeq = ++state.firmwareSeq[board];
  const statusEl = $(board === "main" ? "status-main" : "status-panel");
  if (!file) return;
  try {
    const raw = new Uint8Array(await file.arrayBuffer());
    const { bytes, format } = decodeFirmwareFile(raw, file.name);
    const info = await inspectFirmwareImage(bytes, board);
    if (state.firmwareSeq[board] !== boardSeq) return;
    statusEl.textContent = `${board.toUpperCase()}: ${info.label} (${format.toUpperCase()})`;
    statusEl.className = "fw-pill " + (info.isStock ? "ok" : info.isWrongBoard || info.size !== FLASH_SIZE ? "err" : "");
    if (info.size === FLASH_SIZE && !info.isWrongBoard) {
      if (board === "main") {
        state.stockMain = bytes;
        state.stockMainIsVerified = info.isStock;
        state.stockMainName = file.name;
      } else {
        state.stockPanel = bytes;
        state.stockPanelIsVerified = info.isStock;
        state.stockPanelName = file.name;
      }
      if (state.stockMain && state.stockPanel) {
        $("zip-dropzone").classList.add("loaded");
        setGlobalStatus(`Ready! Click "Boot Stock vs. Patched" to run live in WebAssembly.`, "ok");
        syncControlButtons();
        if (state.stockMainIsVerified && state.stockPanelIsVerified) {
          const cacheSeq = ++state.cacheSeq;
          persistVerifiedFirmwareInBackground(
            {
              mainBytes: state.stockMain,
              panelBytes: state.stockPanel,
              mainName: state.stockMainName,
              panelName: state.stockPanelName,
            },
            cacheSeq,
            "Saved locally in this browser — ready on future visits."
          );
        }
        return;
      }
    } else {
      if (board === "main") {
        state.stockMain = null;
        state.stockMainIsVerified = false;
      } else {
        state.stockPanel = null;
        state.stockPanelIsVerified = false;
      }
    }
    syncControlButtons();
  } catch (err) {
    if (state.firmwareSeq[board] !== boardSeq) return;
    statusEl.textContent = `${board.toUpperCase()}: ${err.message}`;
    statusEl.className = "fw-pill err";
    if (board === "main") {
      state.stockMain = null;
      state.stockMainIsVerified = false;
    } else {
      state.stockPanel = null;
      state.stockPanelIsVerified = false;
    }
    syncControlButtons();
  }
}

async function handlePrebuiltImageFile(file, board) {
  if (!file) {
    if (board === "main") state.prebuiltMain = null;
    else state.prebuiltPanel = null;
  } else {
    try {
      const raw = new Uint8Array(await file.arrayBuffer());
      const { bytes } = decodeFirmwareFile(raw, file.name);
      if (bytes.length !== FLASH_SIZE) {
        throw new Error(`Expected ${FLASH_SIZE} bytes, got ${bytes.length}`);
      }
      if (board === "main") state.prebuiltMain = bytes;
      else state.prebuiltPanel = bytes;
    } catch (err) {
      if (board === "main") state.prebuiltMain = null;
      else state.prebuiltPanel = null;
      $("status-prebuilt").textContent = `Pre-patched ${board.toUpperCase()} error: ${err.message}`;
      $("status-prebuilt").className = "status-line err";
      return;
    }
  }
  $("status-prebuilt").textContent =
    state.prebuiltMain || state.prebuiltPanel
      ? `Override MAIN: ${state.prebuiltMain ? state.prebuiltMain.length + " B" : "stock"} | PANEL: ${state.prebuiltPanel ? state.prebuiltPanel.length + " B" : "stock"}`
      : "None (using selected patches)";
  $("status-prebuilt").className = "status-line" + (state.prebuiltMain || state.prebuiltPanel ? " ok" : "");
}

/* ── Initialization ────────────────────────────────────────────────────── */

async function init() {
  renderHeroPreview("rx");
  for (const tab of document.querySelectorAll(".preview-tab")) {
    tab.addEventListener("click", () => renderHeroPreview(tab.dataset.scene));
  }

  renderCatalog("all");
  for (const pill of document.querySelectorAll(".filter-pill")) {
    pill.addEventListener("click", () => {
      for (const other of document.querySelectorAll(".filter-pill")) other.classList.remove("active");
      pill.classList.add("active");
      renderCatalog(pill.dataset.filter);
    });
  }

  renderPresetAndChecklist();

  $("btn-jump-rec-pages").addEventListener("click", () => {
    selectPreset("recommended");
    $("simulator").scrollIntoView({ behavior: "smooth" });
  });
  $("btn-jump-rec-mode").addEventListener("click", () => {
    selectPreset("recommended-modekeys");
    $("simulator").scrollIntoView({ behavior: "smooth" });
  });

  buildControlsForSlot(0);
  buildControlsForSlot(1);

  // Register firmware input & cache handlers before any await so user drops are never missed
  $("btn-fw-forget").addEventListener("click", async () => {
    if (state.booting) return;
    const forgetBtn = $("btn-fw-forget");
    forgetBtn.disabled = true;
    state.userTouchedFirmware = true;
    const mainSeq = ++state.firmwareSeq.main;
    const panelSeq = ++state.firmwareSeq.panel;
    const cacheSeq = ++state.cacheSeq;
    const cleared = await clearCachedFirmware();
    if (
      state.firmwareSeq.main !== mainSeq ||
      state.firmwareSeq.panel !== panelSeq ||
      state.cacheSeq !== cacheSeq
    ) {
      syncControlButtons();
      return;
    }
    if (!cleared) {
      updateCacheBar(true, "Could not clear cached firmware from IndexedDB — retry or clear site data in browser settings.");
      syncControlButtons();
      setGlobalStatus("Failed to delete locally cached firmware from this browser.", "err");
      return;
    }
    state.stockMain = null;
    state.stockPanel = null;
    state.stockMainIsVerified = false;
    state.stockPanelIsVerified = false;
    $("file-yaesu-zip").value = "";
    $("file-main").value = "";
    $("file-panel").value = "";
    $("status-main").textContent = "Main firmware: waiting";
    $("status-main").className = "fw-pill";
    $("status-panel").textContent = "Panel firmware: waiting";
    $("status-panel").className = "fw-pill";
    $("zip-dropzone").classList.remove("loaded");
    updateCacheBar(false);
    syncControlButtons();
    setGlobalStatus("Cleared locally cached firmware from this browser.", "ok");
  });

  // Primary .ZIP dropzone (click + drag-and-drop)
  const dz = $("zip-dropzone");
  $("file-yaesu-zip").addEventListener("change", (ev) => {
    const f = ev.target.files?.[0];
    if (f) loadFirmwareZipFile(f);
  });
  dz.addEventListener("dragover", (ev) => {
    ev.preventDefault();
    dz.classList.add("drag-over");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("drag-over"));
  dz.addEventListener("drop", (ev) => {
    ev.preventDefault();
    dz.classList.remove("drag-over");
    const f = ev.dataTransfer?.files?.[0];
    if (f) loadFirmwareZipFile(f);
  });

  // Power-user individual .SFL / .bin + extra .patch.json inputs
  $("file-main").addEventListener("change", (ev) => handleStockImageFile(ev.target.files?.[0], "main"));
  $("file-panel").addEventListener("change", (ev) => handleStockImageFile(ev.target.files?.[0], "panel"));
  $("file-patched-main").addEventListener("change", (ev) => handlePrebuiltImageFile(ev.target.files?.[0], "main"));
  $("file-patched-panel").addEventListener("change", (ev) => handlePrebuiltImageFile(ev.target.files?.[0], "panel"));

  $("file-patches").addEventListener("change", async (ev) => {
    const files = Array.from(ev.target.files || []);
    const parsed = [];
    try {
      for (const f of files) {
        parsed.push(JSON.parse(await f.text()));
      }
      state.extraPatchJsonFiles = parsed;
      $("status-patches").textContent =
        parsed.length > 0
          ? `${parsed.length} extra file(s): ${parsed.map((p) => p.id || p.name || "?").join(", ")}`
          : "None selected";
      $("status-patches").className = "status-line" + (parsed.length > 0 ? " ok" : "");
    } catch (err) {
      state.extraPatchJsonFiles = [];
      $("status-patches").textContent = `Invalid JSON: ${err.message}`;
      $("status-patches").className = "status-line err";
    }
  });

  // Runtime toolbar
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
      await stepBootAnimated(active, 6200);
      setGlobalStatus("Power-cycled both radios (saved settings preserved).", "ok");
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

  for (const btn of document.querySelectorAll(".btn-demo")) {
    btn.addEventListener("click", () => runGuidedDemo(btn.dataset.demo));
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
    a.download = "ft891-sim-settings.bin";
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
      await stepBootAnimated([1], 6200);
      setGlobalStatus("Copied Stock settings → Patched and rebooted Patched radio.", "ok");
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

  // Load WebAssembly engine & restore any locally cached firmware after all handlers are wired
  try {
    const resp = await fetch("./ft891sim.wasm");
    if (!resp.ok) throw new Error(`HTTP ${resp.status} loading ft891sim.wasm`);
    const bytes = await resp.arrayBuffer();
    const { instance } = await WebAssembly.instantiate(bytes, {});
    state.wasm = instance.exports;
    state.memory = instance.exports.memory;
    if (!state.userTouchedFirmware) {
      setGlobalStatus(
        "WebAssembly simulator ready. Drop Yaesu’s official FT-891 .ZIP above to boot both radios!",
        "ok"
      );
    }
    syncControlButtons();
  } catch (err) {
    setGlobalStatus(`Failed to load ft891sim.wasm: ${err.message}`, "err");
  }

  const cached = await loadCachedFirmware();
  if (cached && !state.userTouchedFirmware) {
    state.stockMain = cached.mainBytes;
    state.stockPanel = cached.panelBytes;
    state.stockMainIsVerified = true;
    state.stockPanelIsVerified = true;
    state.stockMainName = cached.mainName;
    state.stockPanelName = cached.panelName;
    $("status-main").textContent = `Main 01-10: cached (${cached.mainName})`;
    $("status-main").className = "fw-pill ok";
    $("status-panel").textContent = `Panel 01-01: cached (${cached.panelName})`;
    $("status-panel").className = "fw-pill ok";
    $("zip-dropzone").classList.add("loaded");
    updateCacheBar(true, "Restored from this browser’s local cache — click Boot to launch!");
    if (state.wasm) {
      setGlobalStatus(
        'Restored verified Main + Panel firmware from this browser’s local cache. Click "Boot Stock vs. Patched"!',
        "ok"
      );
    }
    syncControlButtons();
  }
}

init();
