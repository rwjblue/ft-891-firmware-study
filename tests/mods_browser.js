// Run agent-browser --session "$SESSION" eval --stdin < tests/mods_browser.js
// on a fresh local mods.html served by mise run sim-web. No firmware or port needed.
(async () => {
  const { MODS_RECOMMENDED_IDS: recommended } = await import(document.querySelector('script[src*="mods.js"]').src);
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  const frame = document.createElement("iframe");
  const load = async (href, ready = "#catalog-grid input") => {
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.src = href;
    if (!frame.isConnected) document.body.append(frame);
    await loaded;
    // Wait for the page to populate its controls before following a static fallback link.
    for (let i = 0; i < 100 && !$(ready); i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    check($(ready), `Not ready: ${href}`);
  };
  const $ = selector => frame.contentDocument.querySelector(selector);
  const selection = ids => {
    const checked = [...frame.contentDocument.querySelectorAll("input[data-mod-id]:checked")];
    check(checked.length === ids.length && checked.every(el => ids.includes(el.dataset.modId)), "checkboxes");
    check($("#filter-selected").textContent === `Selected (${ids.length})`, "selected count");
    const query = ids.length ? `?mods=${encodeURIComponent(ids.join(","))}` : "?preset=stock";
    check(frame.contentWindow.location.search === query, "share URL");
    check($("#pack-dock-sim").search === query && $("#pack-dock-flash").search === query, "handoffs");
  };
  try {
    await load("./mods.html?mods=modekeys");
    selection(["modekeys"]);
    const button = $("#btn-mods-recommended");
    check(button.offsetHeight && !button.closest('details, [role="tablist"]'), "visible action");
    button.click();
    selection(recommended);
    check($("[data-filter=all]").getAttribute("aria-selected") === "true", "still browsing");
    check($("#pack-dock-boards").textContent === "Affects MAIN + PANEL", "boards");
    $('input[data-mod-id="data-wide-default"]').click();
    $('input[data-mod-id="profiles"]').click();
    const edited = [...recommended.filter(id => id !== "data-wide-default"), "profiles"];
    selection(edited);
    check(!$("[data-cheat-mod-id=data-wide-default]") && $("[data-cheat-mod-id=profiles]"), "edited guide");
    await load(frame.contentWindow.location.href);
    selection(edited);
    await load($("#pack-dock-sim").href, "#patch-checklist input:checked");
    await load($("#link-sim-to-flasher").href, ".flash-mod-checkbox:checked");
    await load($("#link-browse-mods").href);
    selection(edited);
    $("#btn-mods-clear").click();
    selection([]);
    return "Recommended, edits, share, simulator → flasher → Mods and Clear passed";
  } finally {
    frame.remove();
  }
})();
