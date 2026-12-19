// agent-browser --session "$SESSION" eval --stdin < tests/superseded_browser.js
// Run on a disposable local site tab. No firmware, radio or ports.
(async () => {
  const old = "ifshift_preserve";
  const current = "band-filters";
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
  const fresh = host => check(!input(old) && !$(".supersession") && !/IF.SHIFT Preserve|IF.SHIFT \/ WIDTH|Radio-tested mods/i.test($(host).textContent), "superseded offer");
  const notice = (scope = "body") => {
    const link = [...doc().querySelectorAll(`${scope} .supersession a`)].find(a => a.textContent === "Superseded by Per-Band Filters");
    check(link && link.offsetHeight > 0, "replacement link");
    check(new URL(link.href).searchParams.get("mod") === current && link.closest("p").textContent.includes("Clarifier"), "replacement explanation");
    return link;
  };
  try {
    await load("./mods.html", "#catalog-grid input");
    $("#cheat-scope-all").click();
    fresh("main");
    check(!$(`[data-cheat-mod-id=${old}]`) && $("[data-cheat-mod-id=data-wide-default]"), "all guide");
    $("#btn-view-catalog").click();
    $("#filter-4").click();
    fresh("#catalog-grid");
    $("#mod-band-filters .mod-preview-btn").click();
    fresh("#mod-detail-modal");
    check(/XIT/.test($("#modal-mod-guide").textContent), "replacement caveat");

    await load("./flash.html", ".flash-mod-checkbox:checked");
    fresh("#mods-card");
    check(selection() === "band-filters,bandupdown,clar-xit,data-wide-default,dual-tx-meter,dynamic-power,menu-favorites,mode-select,profiles,quick-tune,shift-multi,smart-quick-dial,softkey-pages,vfo-dial-steps,voice-memory-repeat,voltmeter", "bare Flash default");
    await load("./simulator.html", "#patch-checklist input");
    fresh("#setup-workbench");
    check(!$("#select-quick-pack option[value=franco-proven]") && input(current).checked, "quick packs");

    for (const suffix of [`?mod=${old}`, `#mod-${old}`]) {
      await load("./mods.html" + suffix, "#modal-mod-preview .supersession a");
      check(!input(old)?.checked, "preview must not select legacy mod");
      notice("#modal-mod-preview").click();
      check(!input(old)?.checked && $("#modal-mod-title").textContent.includes("DSP"), "inspect before choosing");
    }
    await load(`./mods.html?mods=${old}`, `#mod-${old} input:checked`);
    check($("#cheat-sheet-host").textContent.includes("Superseded by Per-Band Filters"), "selected guide");
    $("#btn-mods-recommended").click();
    fresh("#catalog-grid");
    frame.contentWindow.history.back();
    await until(() => selection() === old, "Back restored old choice");
    notice();
    frame.contentWindow.history.forward();
    await until(() => input(current)?.checked && !input(old), "Forward restored active pack");

    await load("./flash.html?code=0CC-000210", ".flash-mod-checkbox");
    check(!selection() && $("#stack-error-banner").textContent.includes("conflicts") &&
      !$("#build-code-display").textContent.includes("Stock"), "conflicting code is neither usable nor stock");
    await load("./decoder.html?code=0CC-00001K", "#decode-actions a");
    check($(".flash-decode-chips").textContent.includes("IF-SHIFT Preserve"), "installed chip");
    notice();
    const [flash, simulator] = [...doc().querySelectorAll("#decode-actions a")].map(a => a.href);
    const original = "bandupdown,ifshift_preserve,modekeys,voltmeter";
    await load(simulator, "#patch-checklist input");
    check(selection() === original, "decoder → simulator");
    notice();
    $("#btn-toggle-setup").click();
    input(current).click();
    input("softkey-pages").click();
    check(!input(old) && input(current).checked && !input("modekeys") && input("softkey-pages").checked && !$(".supersession"), "simulator swap");
    await load(flash, ".flash-mod-checkbox:checked");
    check(selection() === original, "decoder → Flash");
    const inspect = notice().href;
    $("#quick-edit").open = true;
    input(old).click();
    input("modekeys").click();
    check(!input(old) && !input(current).checked && !input("modekeys") && !$(".supersession"), "remove without replacing");
    await load(inspect, "#mod-detail-modal:not(.hidden)");
    check(selection() === original, "review keeps recipe");
    $("#btn-modal-toggle-pack").click();
    $("#btn-modal-close").click();
    check(selection() === "band-filters,bandupdown,modekeys,voltmeter" && !input(old), "deliberate replacement");
    check(!$("#pack-dock-flash").href.includes(old) && !$("#pack-dock-sim").href.includes(old), "updated handoffs");

    await load("./decoder.html", "#decode-manifest-input");
    const file = $("#decode-manifest-input");
    const manifest = { schemaVersion: 1, mods: [{ id: old }] };
    Object.defineProperty(file, "files", { value: [{ text: async () => JSON.stringify(manifest) }] });
    file.dispatchEvent(new Event("change"));
    await until(() => $("#decode-actions a"), "manifest");
    check(notice().search.includes(`mods=${old}`) && !frame.contentWindow.location.search, "local receipt only");
    return "Fresh discovery, legacy details, history, guide, code, manifest and handoffs passed";
  } finally {
    frame.remove();
  }
})();
