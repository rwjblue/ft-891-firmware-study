// agent-browser --session "$SESSION" eval --stdin < tests/superseded_browser.js
// Run on a disposable local site tab. No firmware, radio or ports.
(async () => {
  const retired = "ifshift_preserve";
  const replacement = "band-filters";
  const old = "modekeys";
  const current = "softkey-pages";
  const frame = document.createElement("iframe");
  frame.width = "390";
  frame.height = "844";
  const doc = () => frame.contentDocument;
  const $ = selector => doc().querySelector(selector);
  const check = (ok, label) => { if (!ok) throw new Error(`${frame.src}: ${label}`); };
  const until = async (fn, label) => {
    for (let i = 0; i < 300 && !fn(); i++) await new Promise(resolve => setTimeout(resolve, 30));
    check(fn(), label);
  };
  const load = async (href, ready) => {
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.src = href;
    if (!frame.isConnected) document.body.append(frame);
    await loaded;
    await until(() => $(ready), "not ready: " + ready);
  };
  const selection = () => [...doc().querySelectorAll("input[data-mod-id]:checked")].map(el => el.dataset.modId).sort().join();
  const input = id => $(`input[data-mod-id="${id}"]`);
  const fresh = host => check(
    !input(retired) && !input(old) && !input("eq") && !$(".supersession") &&
    !/IF.SHIFT Preserve|IF.SHIFT \/ WIDTH|Radio-tested mods/i.test($(host).textContent),
    "superseded or retired offer",
  );
  const notice = (scope = "body") => {
    const link = [...doc().querySelectorAll(`${scope} .supersession a`)].find(a => a.textContent === "Superseded by Hybrid Soft Keys");
    check(link && link.offsetHeight > 0, "replacement link");
    check(new URL(link.href).searchParams.get("mod") === current && link.closest("p").textContent.includes("Page 2"), "replacement explanation");
    return link;
  };
  const retiredNotice = (scope = "body") => {
    const link = [...doc().querySelectorAll(`${scope} .supersession a`)].find(a => a.textContent === "Review Per-Band Filters");
    check(link && link.offsetHeight > 0, "retired replacement link");
    check(new URL(link.href).searchParams.get("mod") === replacement && !new URL(link.href).searchParams.has("mods"), "retired review link");
    return link;
  };
  try {
    // 1. Fresh discovery excludes both superseded modekeys and retired ifshift_preserve.
    await load("./features.html", "#catalog-grid input");
    $("#cheat-scope-all").click();
    fresh("main");
    check(!$(`[data-cheat-mod-id=${retired}]`) && !$(`[data-cheat-mod-id=${old}]`) && $("[data-cheat-mod-id=data-wide-default]"), "all guide");
    $("#btn-view-catalog").click();
    $("#filter-4").click();
    fresh("#catalog-grid");
    $("#mod-band-filters .mod-preview-btn").click();
    fresh("#mod-detail-modal");
    check(/XIT/.test($("#modal-mod-guide").textContent), "replacement caveat");

    await load("./flash.html", ".flash-mod-checkbox:checked");
    fresh("#mods-card");
    check(selection() === "band-badge,band-filters,band-key,cat-atas-tune,cat-queue-sync,clar-xit,ctcss-lpf-sync,data-wide-default,dual-tx-meter,dynamic-power,eco-dim,menu-favorites,mode-select,profiles,quick-tune,s-meter-hold,scope-auto-level,scope-band-switch,shift-multi,smart-cw-bkin,smart-quick-dial,softkey-pages,swr-hold,swr-sweep,swr-tone,true-ipo,vfo-dial-steps,voice-memory-repeat,voltmeter,waitdefer", "bare Flash default");
    await load("./simulator.html", "#patch-checklist input");
    fresh("#setup-workbench");
    check(!$("#select-quick-pack option[value=franco-proven]") && input(replacement).checked && input(current).checked, "quick packs");

    // 2. Superseded modekeys remains selectable via explicit links and codes, with deliberate replacement.
    for (const suffix of [`?mod=${old}`, `#mod-${old}`]) {
      await load("./features.html" + suffix, "#modal-mod-preview .supersession a");
      check(!input(old)?.checked, "preview must not select legacy mod");
      notice("#modal-mod-preview").click();
      check(!input(old)?.checked && $("#modal-mod-title").textContent.includes("Hybrid"), "inspect before choosing");
    }
    await load(`./features.html?mods=${old}`, `#mod-${old} input:checked`);
    check($("#cheat-sheet-host").textContent.includes("Superseded by Hybrid Soft Keys"), "selected guide");
    $("#btn-mods-recommended").click();
    fresh("#catalog-grid");
    frame.contentWindow.history.back();
    await until(() => selection() === old, "Back restored old choice");
    notice();
    frame.contentWindow.history.forward();
    await until(() => input(current)?.checked && !input(old), "Forward restored active pack");

    await load("./flash.html?code=0CC-00044G", ".flash-mod-checkbox");
    check(!selection() && $("#stack-error-banner").textContent.includes("conflicts") &&
      !$("#build-code-display").textContent.includes("Stock"), "conflicting code is neither usable nor stock");
    await load("./decoder.html?code=0CC-00000K", "#decode-actions a");
    check($(".flash-decode-chips").textContent.includes("Per-Mode Soft Keys"), "installed chip");
    notice();
    const [flash, simulator] = [...doc().querySelectorAll("#decode-actions a")].map(a => a.href);
    const original = "bandupdown,modekeys,voltmeter";
    await load(simulator, "#patch-checklist input");
    check(selection() === original, "decoder -> simulator");
    notice();
    $("#btn-toggle-setup").click();
    const hasOldNotice = () => [...doc().querySelectorAll(".supersession a")].some(a => a.textContent === "Superseded by Hybrid Soft Keys");
    input(current).click();
    check(!input(old) && input(current).checked && !hasOldNotice(), "simulator swap");
    await load(flash, ".flash-mod-checkbox:checked");
    check(selection() === original, "decoder -> Flash");
    const inspect = notice().href;
    $("#quick-edit").open = true;
    input(old).click();
    check(!input(old) && !input(current).checked && !hasOldNotice(), "remove without replacing");
    await load(inspect, "#mod-detail-modal:not(.hidden)");
    check(selection() === original, "review keeps recipe");
    $("#btn-modal-toggle-pack").click();
    $("#btn-modal-close").click();
    check(selection() === "bandupdown,softkey-pages,voltmeter" && !input(old), "deliberate replacement");
    check(!$("#pack-dock-flash").href.includes(old) && !$("#pack-dock-sim").href.includes(old), "updated handoffs");

    // 3. Retired ifshift_preserve blocks rebuilds, explains retirement, and offers explicit migration to band-filters.
    for (const suffix of [`?mod=${retired}`, `#mod-${retired}`]) {
      await load("./features.html" + suffix, "#features-grid .feature-card");
      check($("#mod-detail-modal").classList.contains("hidden") &&
        $("#feature-share-status").textContent.includes("IF-SHIFT Preserve (retired)"), "retired detail link note");
    }
    for (const query of [`?mods=${retired}`, `?mods=voltmeter,${retired}`, "?preset=franco-proven"]) {
      await load("./simulator.html" + query, "#patch-selection-note");
      check(!selection() && $("#patch-selection-note").textContent.includes("IF-SHIFT Preserve (retired)") &&
        !$("#link-sim-to-flasher").hasAttribute("href"), `simulator blocks retired query: ${query}`);
    }
    await load("./decoder.html?code=0CC-000010", "#decode-summary .supersession a");
    check($(".flash-decode-chips").textContent.includes("IF-SHIFT Preserve (retired)") &&
      !$("#decode-actions a") && $("#decode-actions").textContent.includes("IF-SHIFT Preserve (retired)"),
      "decoder identifies retired 0CC-000010 without rebuild links");
    const migrateHref = retiredNotice("#decode-summary").href;
    await load(migrateHref, "#mod-detail-modal:not(.hidden)");
    check($("#modal-mod-title").textContent.includes("DSP") && !input(retired), "explicit migration review opens Per-Band Filters");

    await load("./decoder.html", "#decode-manifest-input");
    const file = $("#decode-manifest-input");
    const manifest = { schemaVersion: 1, buildCode: "0CC-000010", mods: [{ id: retired, version: "3.1" }] };
    Object.defineProperty(file, "files", { value: [{ text: async () => JSON.stringify(manifest) }] });
    file.dispatchEvent(new Event("change"));
    await until(() => $("#decode-summary .supersession a"), "retired manifest");
    check($(".flash-decode-chips").textContent.includes("IF-SHIFT Preserve (retired)") &&
      !$("#decode-actions a") && !frame.contentWindow.location.search, "local retired receipt only");
    return "Fresh discovery, legacy details, history, guide, code, manifest, retirement and explicit migration passed";
  } finally {
    frame.remove();
  }
})();
