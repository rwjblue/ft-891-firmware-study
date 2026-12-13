// Run agent-browser --session "$SESSION" eval --stdin < tests/mods_browser.js
// on a fresh local mods.html served by mise run sim-web. No firmware or port needed.
(async () => {
  const recommended = [
    "voltmeter", "bandupdown", "quickdial_fine", "key-bus", "menu-favorites",
    "idle-multi", "dual-tx-meter", "band-filters", "softkey-pages", "data-wide-default",
  ];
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
    const tags = [...frame.contentDocument.querySelectorAll("[data-cheat-mod-id]")];
    const guide = new Set(tags.map(tag => tag.dataset.cheatModId));
    check(guide.size === ids.length && ids.every(id => guide.has(id)), "selected guide");
    check($("#filter-selected").textContent === `Selected (${ids.length})`, "selected count");
    const query = ids.length ? `?mods=${encodeURIComponent(ids.join(","))}` : "?preset=stock";
    check(frame.contentWindow.location.search === query, "share URL");
    check($("#pack-dock-sim").search === query && $("#pack-dock-flash").search === query, "handoffs");
  };
  try {
    await load("./mods.html");
    const defaultChecked = [...frame.contentDocument.querySelectorAll("input[data-mod-id]:checked")];
    check(defaultChecked.length === recommended.length && defaultChecked.every(el => recommended.includes(el.dataset.modId)) && !frame.contentWindow.location.search, "recommended default on first visit");
    await load("./mods.html?mods=modekeys");
    selection(["modekeys"]);
    const button = $("#btn-mods-recommended");
    check(button.offsetHeight && !button.closest('details, [role="tablist"]'), "visible action");
    check(button.textContent === "Recommended · 10 mods", "action label");
    button.click();
    selection(recommended);
    check($("[data-filter=all]").getAttribute("aria-selected") === "true", "still browsing");
    check($("#pack-dock-boards").textContent === "Affects MAIN + PANEL", "boards");
    for (const id of recommended) {
      const card = $("#mod-" + id);
      check(!card.textContent.includes("0CC-000QC7"), "no unconfirmed caveat clutter: " + id);
    }
    for (const id of ["quickdial_fine", "idle-multi", "profiles"]) {
      $(`#mod-${id} .mod-preview-btn`).click();
      const badges = $("#modal-mod-badges").textContent;
      check(badges.includes("In Recommended") === (id !== "profiles"), "badge: " + id);
      check(Boolean($("#modal-mod-guide .fp-svg")), "front-panel diagram: " + id);
      if (id === "quickdial_fine") check(!badges.includes("Radio report") && !badges.includes("Simulator tested") && $("#modal-mod-preview").textContent.includes("500 kHz"), "menu only");
      if (id === "idle-multi") {
        check(badges.includes("Simulator tested"), "MULTI evidence");
        check($("#modal-mod-guide").textContent.includes("CW SPEED"), "programmable speed");
      }
      $("#btn-modal-close").click();
    }
    // Direct Operator Manual view toggle + Print cover metadata
    $("#btn-view-manual").click();
    check($("#mods-main").classList.contains("is-manual-view"), "manual view active");
    check(Boolean($(".manual-print-cover")), "print cover rendered");
    check($(".manual-cover-meta").textContent.includes("MAIN + PANEL"), "cover boards");
    $("#btn-manual-back").click();
    check(!$("#mods-main").classList.contains("is-manual-view"), "returned to catalog");
    await load($("#pack-dock-flash").href, ".flash-mod-checkbox:checked");
    await load($("#link-open-sim").href, "#patch-checklist input:checked");
    await load($("#link-sim-to-flasher").href, ".flash-mod-checkbox:checked");
    await load($("#link-browse-mods").href);
    selection(recommended);
    $('input[data-mod-id="idle-multi"]').click();
    const previous = recommended.filter(id => id !== "idle-multi");
    selection(previous);
    await load(frame.contentWindow.location.href);
    selection(previous);
    $("#btn-mods-recommended").click();
    selection(recommended);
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
