/**
 * Landing page controller for FT-891 Open Firmware (index.html).
 * Drives the interactive hero faceplate preview with zero WebAssembly overhead.
 * Clean-room MIT implementation.
 */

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

function renderHeroPreview(sceneKey) {
  const scene = HERO_SCENES[sceneKey] || HERO_SCENES.rx;
  const screen = document.getElementById("hero-lcd-screen");
  const caption = document.getElementById("hero-lcd-caption");
  const txLed = document.getElementById("hero-tx-led");
  if (!screen || !caption || !txLed) return;

  screen.innerHTML = scene.html;
  caption.textContent = scene.caption;
  txLed.classList.toggle("tx-lit", scene.tx);
  for (const tab of document.querySelectorAll(".preview-tab")) {
    const active = tab.dataset.scene === sceneKey;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  }
}

renderHeroPreview("rx");
for (const tab of document.querySelectorAll(".preview-tab")) {
  tab.addEventListener("click", () => renderHeroPreview(tab.dataset.scene));
}
