// Run agent-browser --session "$SESSION" eval --stdin < tests/mods_browser.js
// on a fresh local mods.html served by mise run sim-web. No firmware or port needed.
(async () => {
  const radio = [
    "voltmeter", "bandupdown", "quickdial_fine", "key-bus", "menu-favorites",
    "idle-multi", "dual-tx-meter", "band-filters", "softkey-pages", "data-wide-default",
  ];
  const recommended = [...radio, "swr-sweep"];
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
    const onRadio = ids.filter(id => id !== "swr-sweep");
    check(guide.size === onRadio.length && onRadio.every(id => guide.has(id)), "selected guide");
    check($("#filter-selected").textContent === `Selected (${ids.length})`, "selected count");
    const query = ids.length ? `?mods=${encodeURIComponent(ids.join(","))}` : "?preset=stock";
    check(frame.contentWindow.location.search === query, "share URL");
    const radioQuery = onRadio.length ? `?mods=${encodeURIComponent(onRadio.join(","))}` : "?preset=stock";
    check($("#pack-dock-sim").search === query && $("#pack-dock-flash").search === radioQuery, "handoffs");
  };
  try {
    await load("./mods.html");
    const defaultChecked = [...frame.contentDocument.querySelectorAll("input[data-mod-id]:checked")];
    check(defaultChecked.length === recommended.length && defaultChecked.every(el => recommended.includes(el.dataset.modId)) && !frame.contentWindow.location.search, "recommended default on first visit");
    await load("./mods.html?mods=modekeys");
    selection(["modekeys"]);
    const button = $("#btn-mods-recommended");
    check(button.offsetHeight && !button.closest('details, [role="tablist"]'), "visible action");
    check(button.textContent === "Recommended · 11 mods", "action label");
    button.click();
    selection(recommended);
    check($("[data-filter=all]").getAttribute("aria-selected") === "true", "still browsing");
    check($("#pack-dock-boards").textContent.includes("simulator only") &&
      $("#pack-dock-flash").textContent.includes("10 without SWR Sweep") && $("#pack-dock-flash").offsetWidth,
      "Recommended separates the simulator from the ten radio mods");
    for (const id of recommended) {
      const card = $("#mod-" + id);
      check(!card.textContent.includes("0CC-000QC7"), "no unconfirmed caveat clutter: " + id);
    }
    for (const id of ["quickdial_fine", "idle-multi", "profiles", "swr-sweep"]) {
      $(`#mod-${id} .mod-preview-btn`).click();
      const badges = $("#modal-mod-badges").textContent;
      check(badges.includes("In Recommended") === (id !== "profiles"), "badge: " + id);
      check(Boolean($("#modal-mod-guide .fp-svg")), "front-panel diagram: " + id);
      if (id === "quickdial_fine") check(!badges.includes("Radio report") && badges.includes("Simulator tested") && $("#modal-mod-preview").textContent.includes("500 kHz"), "Quick Dial simulator evidence and menu");
      if (id === "swr-sweep") {
        const plot = $("#modal-mod-preview img");
        await plot.decode();
        check(badges.includes("Simulator only") && $("#modal-mod-preview svg") &&
          plot.getAttribute("src") === "./swr-sweep.svg", "SWR comparison");
        check($("#modal-mod-guide").textContent.includes("until SWEEP is highlighted") &&
          $("#modal-mod-guide").textContent.includes("Turning early cancels") &&
          $("#link-modal-sim").search === "?mods=key-bus%2Cswr-sweep", "SWR controls and launch");
      }
      if (id === "idle-multi") {
        check(badges.includes("Known issue"), "MULTI evidence");
        check($("#modal-mod-guide").textContent.includes("CW SPEED"), "programmable speed");
      }
      $("#btn-modal-close").click();
    }
    // Direct Operator Manual view toggle + URL sync + Print cover metadata
    $("#btn-view-manual").click();
    check($("#mods-main").classList.contains("is-manual-view"), "manual view active");
    check(new URLSearchParams(frame.contentWindow.location.search).get("view") === "manual", "manual view URL param");
    check(Boolean($(".manual-print-cover")), "print cover rendered");
    check($(".manual-cover-meta").textContent.includes("MAIN + PANEL"), "cover boards");
    // View PDF links stay synced to the shareable ?view=pdf URL
    const topPdfParams = new URLSearchParams(new URL($("#link-top-view-pdf").href).search);
    const manualPdfParams = new URLSearchParams(new URL($("#link-open-pdf").href).search);
    check(topPdfParams.get("view") === "pdf" && manualPdfParams.get("view") === "pdf", "view pdf links synced");
    check($("#link-open-pdf").target === "_blank", "view pdf opens raw PDF in new tab");
    $("#btn-manual-back").click();
    check(!$("#mods-main").classList.contains("is-manual-view"), "returned to catalog");
    check(!new URLSearchParams(frame.contentWindow.location.search).has("view"), "catalog URL clears view");
    // Direct deep links for manual tab, build code, and raw PDF redirect
    await load("./mods.html?mods=key-bus,profiles,quick-tune&view=manual");
    const entry = $("[data-cheat-mod-id=quick-tune]").closest(".manual-entry");
    check(entry.querySelector(".manual-entry-title").parentElement.textContent.includes("Simulator tested"), "printable evidence");
    check(entry.textContent.includes("50 Ω") && entry.textContent.includes("requests at most 5 W"), "Quick Tune limits");
    check($("#mods-main").textContent.includes("Tap F: MODS · Push / Turn MULTI"), "mixed F legend");
    await load("./mods.html?mods=voltmeter,dual-tx-meter&view=manual");
    check($("#mods-main").classList.contains("is-manual-view"), "direct manual deep link");
    check([...frame.contentDocument.querySelectorAll("[data-cheat-mod-id]")].length === 2, "manual deep link mods");
    check(new URL($("#link-open-pdf").href).search === "?mods=voltmeter%2Cdual-tx-meter&view=pdf", "manual pdf href");
    await load("./mods.html?code=0CC-000QW3&view=manual");
    check($("#mods-main").classList.contains("is-manual-view"), "build code manual deep link");
    check($(".manual-cover-meta").textContent.includes("0CC-000QW3"), "build code preserved on cover");
    check(new URL($("#link-open-pdf").href).search === "?code=0CC-000QW3&view=pdf", "build code pdf href");
    // Older dated build code surfaces date-aware changelog notice, clears when edited or scoped to all
    await load("./mods.html?code=0CB-000003&view=manual");
    for (let i = 0; i < 60 && !$(".manual-version-notice"); i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    check(Boolean($(".manual-version-notice")), "dated build-code version notice rendered");
    check($(".manual-version-notice").textContent.includes("2026-12-11"), "version notice mentions build date");
    check($(".manual-version-notice a").href.includes("decoder.html?code=0CB-000003"), "version notice links to decoder");
    $("#cheat-scope-all").click();
    check(!$(".manual-version-notice"), "all-mods scope hides build-date notice");
    $("#cheat-scope-selected").click();
    check(Boolean($(".manual-version-notice")), "selected scope restores build-date notice");
    await load("./mods.html?code=0CD-004000&view=manual");
    check($("#mods-main").classList.contains("is-manual-view") && $("#cheat-sheet-heading").textContent.includes("Unrecognized Bits"), "unknown-bit manual warning");
    // Direct ?view=pdf links redirect straight to the raw native browser PDF
    const checkRawPdfRedirect = async (href) => {
      frame.src = href;
      for (let i = 0; i < 100; i++) {
        try {
          if (frame.contentWindow.location.href.startsWith("blob:") && frame.contentDocument?.contentType === "application/pdf") {
            return;
          }
        } catch {
          /* navigating */
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      check(false, `raw pdf redirect: ${href} -> ${frame.contentWindow.location.href} (${frame.contentDocument?.contentType})`);
    };
    await checkRawPdfRedirect("./mods.html?mods=voltmeter,dual-tx-meter&view=pdf");
    await checkRawPdfRedirect("./mods.html?code=0CC-800000&view=pdf");
    await checkRawPdfRedirect("./mods.html?code=0CD-004000&view=pdf");
    await load("./mods.html");
    $("#btn-mods-recommended").click();
    selection(recommended);
    await load($("#pack-dock-flash").href, ".flash-mod-checkbox:checked");
    await load($("#link-open-sim").href, "#patch-checklist input:checked");
    await load($("#link-sim-to-flasher").href, ".flash-mod-checkbox:checked");
    await load($("#link-browse-mods").href);
    selection(radio);
    $('input[data-mod-id="idle-multi"]').click();
    const previous = radio.filter(id => id !== "idle-multi");
    selection(previous);
    await load(frame.contentWindow.location.href);
    selection(previous);
    $("#btn-mods-recommended").click();
    selection(recommended);
    $('input[data-mod-id="data-wide-default"]').click();
    $('input[data-mod-id="profiles"]').click();
    const edited = [...radio.filter(id => id !== "data-wide-default"), "profiles", "swr-sweep"];
    selection(edited);
    check(!$("[data-cheat-mod-id=data-wide-default]") && $("[data-cheat-mod-id=profiles]"), "edited guide");
    await load(frame.contentWindow.location.href);
    selection(edited);
    await load($("#pack-dock-sim").href, "#patch-checklist input:checked");
    check($('#patch-checklist input[data-mod-id="swr-sweep"]').checked, "Recommended reaches the simulator");
    await load("./mods.html");
    $("#btn-mods-clear").click();
    selection([]);
    $('input[data-mod-id="swr-sweep"]').click();
    check($("#pack-dock-flash").classList.contains("hidden") && !$("#pack-dock-flash").search,
      "no firmware handoff for a simulator-only selection");
    $('input[data-mod-id="profiles"]').click();
    check($("#pack-dock-flash").search === "?mods=key-bus%2Cprofiles", "no SWR in mixed radio handoff");
    await load(frame.contentWindow.location.href);
    check($('input[data-mod-id="swr-sweep"]').checked && $("#filter-selected").textContent === "Selected (3)",
      "shared SWR selection includes Key Bus and Profiles");
    await load($("#pack-dock-sim").href, "#patch-checklist input:checked");
    for (const id of ["swr-sweep", "key-bus", "profiles"]) {
      check($(`#patch-checklist input[data-mod-id="${id}"]`).checked, "simulator selection: " + id);
    }
    check($("#link-sim-to-flasher").classList.contains("hidden"), "simulator hides firmware handoff");
    $('#patch-checklist input[data-mod-id="key-bus"]').click();
    check(!$("#patch-checklist input:checked"), "removing Key Bus clears SWEEP and PROFL");
    return "Recommended, edits, share, simulator → flasher → Mods and Clear passed";
  } finally {
    frame.remove();
  }
})();
