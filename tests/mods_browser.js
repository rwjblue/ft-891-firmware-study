// Run agent-browser --session "$SESSION" eval --stdin < tests/mods_browser.js
// on a fresh local features.html served by mise run sim-web. No firmware or port needed.
(async () => {
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  const frame = document.createElement("iframe");
  let recommendedVisible = [];
  const load = async (href, ready = "#features-grid .feature-card, #catalog-grid input") => {
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.src = href;
    if (!frame.isConnected) document.body.append(frame);
    await loaded;
    for (let i = 0; i < 100 && !$(ready); i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    check($(ready), `Not ready: ${href}`);
  };
  const served = async name => {
    const resource = frame.contentWindow.performance.getEntriesByType("resource").find(r => new URL(r.name).pathname === `/${name}`);
    check(resource, `missing served module ${name}`);
    return import(resource.name);
  };
  const $ = selector => frame.contentDocument.querySelector(selector);
  const selection = visibleIds => {
    const checked = [...frame.contentDocument.querySelectorAll("input[data-mod-id]:checked")];
    check(checked.length === visibleIds.length && checked.every(el => visibleIds.includes(el.dataset.modId)), "checkboxes");
    const tags = [...frame.contentDocument.querySelectorAll("[data-cheat-mod-id]")];
    const guide = new Set(tags.map(tag => tag.dataset.cheatModId));
    check(guide.size === visibleIds.length && visibleIds.every(id => guide.has(id)), "selected guide");
    check($("#filter-selected").textContent === `Selected (${visibleIds.length})`, "selected count");
    const isRec = visibleIds.length === recommendedVisible.length && recommendedVisible.every(id => visibleIds.includes(id));
    const expected = isRec ? "" : (visibleIds.length ? `?mods=${encodeURIComponent(visibleIds.join(","))}` : "?preset=stock");
    check($("#pack-dock-sim").search === expected && $("#pack-dock-flash").search === expected, "handoffs");
  };
  try {
    // 1. Default visit opens the product Features view with Recommended selected and searchable capabilities
    await load("./features.html", "#features-grid .feature-card");
    const { PATCH_CATALOG, RECOMMENDED_PATCH_IDS, catalogChoiceIds, isPlumbingPatch } = await served("catalog.js");
    recommendedVisible = catalogChoiceIds(RECOMMENDED_PATCH_IDS);
    const visibleMods = PATCH_CATALOG.filter(m => !isPlumbingPatch(m) && !m.supersededBy);
    const sweepInRecommended = recommendedVisible.includes("swr-sweep");
    check($("#mods-main").classList.contains("is-features-view"), "features view default on first visit");
    check(!frame.contentWindow.location.search, "clean URL on first visit");
    check(Boolean($("#feature-programmable-shortcuts")), "Programmable quick shortcuts card visible");
    check(!$("#mod-key-bus"), "internal key-bus plumbing hidden from user cards");

    // Clicking any feature card title opens the same mod detail modal as Details & LCD / Listen & Details
    const allFeatureCards = [...frame.contentDocument.querySelectorAll("#features-grid .feature-card")];
    check(
      allFeatureCards.length > 0 &&
        allFeatureCards.every((card) => {
          const btn = card.querySelector(".feature-card-title > button.feature-card-title-btn");
          return Boolean(btn) && btn.getAttribute("aria-haspopup") === "dialog" && btn.textContent.trim().length > 0;
        }),
      "every feature card title is a dialog-trigger button"
    );
    const shortcutTitleBtn = $("#feature-programmable-shortcuts .feature-card-title-btn");
    shortcutTitleBtn.click();
    check(
      !$("#mod-detail-modal").classList.contains("hidden") &&
        frame.contentWindow.location.pathname === "/features/menu-favorites/" &&
        $("#modal-mod-title").textContent === PATCH_CATALOG.find((m) => m.id === "menu-favorites").name,
      "clicking feature card title opens matching mod detail modal and updates URL to /features/<id>/"
    );
    $("#btn-modal-close").click();
    check(
      $("#mod-detail-modal").classList.contains("hidden") &&
        frame.contentWindow.location.pathname === "/features.html",
      "modal closed and URL returned to /features.html after title click"
    );
    check(
      frame.contentDocument.activeElement === $("#feature-programmable-shortcuts .feature-card-title-btn"),
      "closing modal restores focus to feature card title button"
    );

    const dnrTitleBtn = $("#feature-spectral-dnr .feature-card-title-btn");
    check(Boolean(dnrTitleBtn), "Spectral DNR feature card title button present");
    dnrTitleBtn.click();
    check(
      !$("#mod-detail-modal").classList.contains("hidden") &&
        frame.contentWindow.location.pathname === "/features/spectral-dnr/" &&
        !$("#modal-mod-demo").classList.contains("hidden") &&
        Boolean($("#modal-mod-demo .mod-audio-demo")),
      "clicking Spectral DNR feature card title opens modal with interactive audio demo"
    );
    // Toggling an optional mod inside the modal re-renders #features-grid; closing still restores focus to its title button
    $("#btn-modal-toggle-pack").click();
    $("#btn-modal-close").click();
    check(
      frame.contentDocument.activeElement === $("#feature-spectral-dnr .feature-card-title-btn"),
      "closing modal after re-render restores focus to feature card title button"
    );
    // Toggle Spectral DNR back off to restore Recommended baseline
    $("#feature-spectral-dnr .feature-card-title-btn").click();
    $("#btn-modal-toggle-pack").click();
    $("#btn-modal-close").click();

    // Direct per-mod share route (/features/spectral-dnr/) opens modal + audio demo + copy link + close back to /features.html
    await load("./features/spectral-dnr/", "#modal-mod-demo .mod-audio-demo");
    check(
      !$("#mod-detail-modal").classList.contains("hidden") &&
        frame.contentWindow.location.pathname === "/features/spectral-dnr/" &&
        $("#modal-mod-title").textContent === PATCH_CATALOG.find((m) => m.id === "spectral-dnr").name,
      "direct /features/spectral-dnr/ route opens modal and interactive audio demo"
    );
    let copiedModLink = "";
    Object.defineProperty(frame.contentWindow.navigator, "clipboard", {
      value: { writeText: async (url) => { copiedModLink = url; } },
      configurable: true,
    });
    $("#btn-modal-copy-link").click();
    await new Promise(resolve => setTimeout(resolve, 20));
    check(copiedModLink === `${location.origin}/features/spectral-dnr/`, `copy link copies permalink: ${copiedModLink}`);
    $("#btn-modal-close").click();
    check(
      $("#mod-detail-modal").classList.contains("hidden") &&
        frame.contentWindow.location.pathname === "/features.html",
      "closing direct /features/spectral-dnr/ modal returns URL to /features.html"
    );

    // Legacy ?mod=spectral-dnr still opens modal and normalizes URL to /features/spectral-dnr/
    await load("./features.html?mod=spectral-dnr", "#modal-mod-demo .mod-audio-demo");
    check(
      !$("#mod-detail-modal").classList.contains("hidden") &&
        frame.contentWindow.location.pathname === "/features/spectral-dnr/" &&
        !frame.contentWindow.location.search,
      "legacy ?mod=spectral-dnr opens modal and normalizes URL to /features/spectral-dnr/"
    );
    $("#btn-modal-close").click();
    await load("./features.html", "#features-grid .feature-card");

    // Search discovers USB/LSB switching directly (Jacco's discoverability case)
    const search = $("#feature-search");
    search.value = "USB LSB";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const hits = [...frame.contentDocument.querySelectorAll("#features-grid .feature-card")];
    check(hits[0]?.id === "feature-mode-select", "USB/LSB search leads with MODE SELECT");
    check(hits.length >= 1 && hits.some(c => c.id === "feature-programmable-shortcuts"), "USB/LSB search finds programmable-shortcuts");
    search.value = "";
    search.dispatchEvent(new Event("input", { bubbles: true }));

    // Legacy ?feature=quick-sideband share link resolves and highlights programmable-shortcuts
    await load("./features.html?feature=quick-sideband", "#feature-programmable-shortcuts.is-highlighted");
    check($("#mods-main").classList.contains("is-features-view"), "feature link opens features view");

    await load("./features.html?mods=mode-select&view=manual", "[data-cheat-mod-id=mode-select]");
    const picker = $("[data-cheat-mod-id=mode-select]").closest(".manual-entry");
    check(picker.textContent.includes("MODE SELECT") && picker.textContent.includes("11-07") &&
      picker.textContent.includes("per band"), "standalone picker instructions");
    const manualTitleBtn = picker.querySelector(".manual-entry-title > button.manual-entry-title-btn");
    check(Boolean(manualTitleBtn) && manualTitleBtn.getAttribute("aria-haspopup") === "dialog", "manual entry title is a dialog-trigger button");
    manualTitleBtn.click();
    check(
      !$("#mod-detail-modal").classList.contains("hidden") &&
        frame.contentWindow.location.pathname === "/features/mode-select/",
      "clicking Per-Mod Reference title opens matching mod detail modal"
    );
    $("#btn-modal-close").click();
    check(
      frame.contentDocument.activeElement === picker.querySelector(".manual-entry-title-btn"),
      "closing modal restores focus to manual entry title button"
    );

    // 2. Customize view with preferences & Reset to Recommended
    await load("./features.html?mods=modekeys", "#catalog-grid input");
    check($("#mods-main").classList.contains("is-customize-view"), "explicit mods opens customize view");
    selection(["modekeys"]);
    check(!$("#pref-softkey-modekeys"), "superseded modekeys preference button removed");
    const button = $("#btn-mods-recommended");
    check(button.offsetHeight && !button.closest('details, [role="tablist"]'), "visible Reset to Recommended action");
    button.click();
    selection(recommendedVisible);
    check($("[data-filter=all]").getAttribute("aria-selected") === "true", "still browsing customize");
    check($("#pack-dock-count").textContent === "Recommended firmware", "Recommended dock title");
    check($("#pref-addon-sweep").checked === sweepInRecommended, "Sweep checkbox matches Recommended");
    check($("#pack-dock-boards").textContent.includes("transmits automatically") === sweepInRecommended, "Sweep warning matches Recommended");
    $("#pref-addon-sweep").click();
    const toggledSweepIds = sweepInRecommended
      ? recommendedVisible.filter(id => id !== "swr-sweep")
      : catalogChoiceIds([...RECOMMENDED_PATCH_IDS, "swr-sweep"]);
    selection(toggledSweepIds);
    check($("#pack-dock-boards").textContent.includes("transmits automatically") !== sweepInRecommended, "toggling Sweep flips warning");
    button.click();
    selection(recommendedVisible);
    check($("#pref-addon-sweep").checked === sweepInRecommended, "reset restores Sweep");

    for (const mod of visibleMods) {
      const id = mod.id;
      $(`#mod-${id} .mod-preview-btn`).click();
      const badges = $("#modal-mod-badges").textContent;
      check(badges.includes("In Recommended") === recommendedVisible.includes(id), "badge: " + id);
      const showEvidenceBadge = mod.status !== "bench" && mod.status !== "reported";
      if (showEvidenceBadge) {
        check(badges.includes(mod.statusLabel), "evidence badge: " + id);
      } else {
        check(!badges.includes("Simulator tested") && !badges.includes("Untested"), "clean bench badge: " + id);
      }
      check(Boolean($("#modal-mod-guide .fp-svg")), "front-panel diagram: " + id);
      if (id === "smart-quick-dial") check($("#modal-mod-preview").textContent.includes("AUTO"), "Smart Quick Dial menu");
      if (id === "menu-favorites") {
        check($("#modal-mod-guide").textContent.includes("FK01C,00;") &&
          $("#link-modal-sim").search === "?mods=menu-favorites&demo=shift-preview", "Favorites CAT setup and Shift preview launch");
      }
      if (id === "softkey-pages") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("BIND MODS: A B C") &&
          guide.includes("PAGES") && guide.includes("QTUNE can transmit immediately") &&
          $("#link-modal-sim").search === "?mods=softkey-pages&demo=softkey-flip", "page bindings, TX warning and standalone demo");
      }
      if (id === "quick-tune") check($("#modal-mod-guide").textContent.includes("Do not press to preview"), "Quick Tune shortcut warning");
      if (id === "cat-dvs-upload") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("18-02") && guide.includes("02-05") && guide.includes("upload erases"), "DVS hardware and overwrite warnings");
      }
      if (id === "cessb") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("18-02") && guide.includes("02-05") && guide.includes("19-13"), "CESSB DSP warning and live A/B toggle");
      }
      if (id === "spectral-dnr") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("18-02") && guide.includes("02-05") && guide.includes("19-16") && guide.includes("EX1916"), "Spectral DNR DSP warning and live A/B toggle");
        check(!$("#modal-mod-demo").classList.contains("hidden") && Boolean($("#modal-mod-demo .mod-audio-demo")), "Spectral DNR interactive audio demo mounted");
      }
      if (id === "rx-eq") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("18-02") && guide.includes("02-05") && guide.includes("19-31") && guide.includes("EX1931") && guide.includes("MODS → EQ"), "RX Parametric EQ DSP warning, Menu 19-31, and MODS -> EQ guide");
      }
      if (id === "fm-smeter") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("19-32") && guide.includes("EX1932") && guide.includes("STOCK") && guide.includes("DSP"), "FM DSP S-Meter Menu 19-32 and STOCK/DSP controls");
      }
      if (id === "cw-wpm-badge") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("19-33") && guide.includes("EX1933") && guide.includes("WPM"), "CW WPM Badge Menu 19-33 and WPM display guide");
      }
      if (id === "true-ipo") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("RL1001") && guide.includes("VFO-A") && guide.includes("VFO-B"), "True IPO RFAMP1 bypass and VFO A/B comparison");
      }
      if (id === "scope-band-switch") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("13.9") && guide.includes("33.0 MHz"), "Scope Band Switch Fix boundaries");
      }
      if (id === "ctcss-lpf-sync") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("127.3") && guide.includes("PD2"), "CTCSS/DCS LPF Sync Fix controls");
      }
      if (id === "cat-queue-sync") {
        check($("#modal-mod-guide").textContent.includes("SCI4"), "CAT RX Queue Sync guide");
      }
      if (id === "smart-cw-bkin") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("07-09") && guide.includes("EX0709") && guide.includes("AUTO 8d"), "Smart CW Break-In controls");
      }
      if (id === "meter-avg") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("19-17") && guide.includes("EX1917"), "Rolling Average Meter controls");
      }
      if (id === "vfo-accel") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("19-15") && guide.includes("EX1915"), "VFO Dial Acceleration controls");
      }
      if (id === "cw-decode") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("19-10") && guide.includes("CWDEC"), "CW Send Decoder controls");
      }
      if (id === "wspr-beacon") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("19-20") && guide.includes("WSPR") && guide.includes("dummy-load"), "WSPR Beacon controls");
      }
      if (id === "sotamat") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("19-27") && guide.includes("SMAT") && guide.includes("dummy-load"), "SOTAmāt FT8 Spotter controls");
      }
      if (id === "voice-memory-repeat") {
        const guide = $("#modal-mod-guide").textContent;
        check(guide.includes("FH-2") && guide.includes("19-18") && guide.includes("19-19"), "Voice CQ Repeat FH-2 controls");
      }
      if (id === "mode-select") {
        const grid = $("#modal-mod-preview .is-patched svg").getAttribute("aria-label");
        check(grid.includes("LSB, AUTO (selected), USB"), "sideband picker preview");
        check($("#modal-mod-guide").textContent.includes("click MULTI twice") &&
          $("#link-modal-sim").search === "?mods=mode-select", "picker controls and launch without Favorites");
      }
      if (id.endsWith("-hold")) {
        const pair = id === "swr-hold" ? "SWR over 1.5" : "+10";
        check($("#modal-mod-preview .is-patched svg").getAttribute("aria-label").includes(pair), "side badge: " + id);
        check($("#link-modal-sim").search === "?mods=" + id, "standalone launch: " + id);
      }
      if (id === "swr-sweep") {
        const plot = $("#modal-mod-preview img");
        await plot.decode();
        check($("#modal-mod-preview svg") && new URL(plot.src, frame.contentWindow.location.href).pathname === "/swr-sweep.svg", "SWR comparison");
        check($("#modal-mod-guide").textContent.includes("until SWEEP is highlighted") &&
          $("#modal-mod-guide").textContent.includes("transmits automatically") &&
          $("#modal-mod-guide").textContent.includes("repeat until stopped") &&
          $("#link-modal-sim").search === "?mods=swr-sweep", "SWR controls and launch");
      }
      if (id === "shift-multi") {
        check(!badges.includes("Known issue"), "unconfirmed idle-multi issue warning removed");
        check($("#modal-mod-guide").textContent.includes("CW SPEED"), "programmable speed");
      }
      $("#btn-modal-close").click();
    }

    // Power & Battery filter pills in both Customize and Features views
    const expectedPowerIds = visibleMods.filter(m => m.category === "Power & Battery").map(m => m.id);
    check(expectedPowerIds.length >= 3, "expected Power & Battery mods in catalog");
    $("#filter-power").click();
    const powerCards = [...frame.contentDocument.querySelectorAll("#catalog-grid .mod-card")].map(c => c.id);
    check(powerCards.length === expectedPowerIds.length && expectedPowerIds.every(id => powerCards.includes(`mod-${id}`)), "Customize Power & Battery filter");
    $("#filter-0").click();
    $("#btn-view-features").click();
    $("#task-filter-power").click();
    const powerFeats = [...frame.contentDocument.querySelectorAll("#features-grid .feature-card")].map(c => c.id);
    check(powerFeats.length === expectedPowerIds.length && expectedPowerIds.every(id => powerFeats.includes(`feature-${id}`)), "Features Power & Battery filter");
    $("#task-filter-all").click();
    $("#btn-view-catalog").click();

    await load("./features.html?mod=swr-plot&feature=manual-swr-plot", "#features-grid .feature-card");
    check(!$("#mod-swr-plot, #feature-manual-swr-plot") && !$("#link-modal-sim").search.includes("swr-plot"), "retired details link does not open a feature or mod");
    await load("./features.html?mod=ifshift_preserve", "#features-grid .feature-card");
    check(!$("#mod-ifshift_preserve") && $("#mod-detail-modal").classList.contains("hidden") &&
      $("#feature-share-status").textContent.includes("IF-SHIFT Preserve (retired)") &&
      $("#feature-share-status").textContent.includes("Per-Band Filters"),
      "retired IF-SHIFT details link explains retirement without opening a modal");
    for (const staleQuery of ["?mods=swr-plot,swr-sweep", "?mods=ifshift_preserve", "?mods=voltmeter,ifshift_preserve", "?preset=franco-proven", "?code=0CC-000010"]) {
      await load(`./features.html${staleQuery}`, "#catalog-grid input");
      check(!$("input[data-mod-id]:checked") && !$("#pack-dock-flash").hasAttribute("href") &&
        !$("#pack-dock-sim").hasAttribute("href") && $("#mods-selection-note").textContent.includes("retired"),
        `stale selection is not accepted as stock or as a partial recipe: ${staleQuery}`);
    }
    $("#btn-mods-recommended").click();

    // 3. Operator's Manual view toggle + First 5 Minutes card + URL sync + Print cover metadata
    $("#btn-view-manual").click();
    check($("#mods-main").classList.contains("is-manual-view"), "manual view active");
    check(new URLSearchParams(frame.contentWindow.location.search).get("view") === "manual", "manual view URL param");
    check(Boolean($(".manual-first-five")), "First 5 minutes card rendered");
    check(Boolean($(".manual-print-cover")), "print cover rendered");
    check($(".manual-cover-meta").textContent.includes("MAIN + PANEL"), "cover boards");
    const topPdfParams = new URLSearchParams(new URL($("#link-top-view-pdf").href).search);
    const manualPdfParams = new URLSearchParams(new URL($("#link-open-pdf").href).search);
    check(topPdfParams.get("view") === "pdf" && manualPdfParams.get("view") === "pdf", "view pdf links synced");
    check($("#link-open-pdf").target === "_blank", "view pdf opens raw PDF in new tab");
    $("#btn-manual-back").click();
    check($("#mods-main").classList.contains("is-features-view"), "returned to features");
    check(!new URLSearchParams(frame.contentWindow.location.search).has("view"), "features URL clears view");

    // 4. Direct deep links for manual tab, build code, and raw PDF redirect
    await load("./features.html?mods=key-bus,profiles,quick-tune&view=manual", "[data-cheat-mod-id]");
    const entry = $("[data-cheat-mod-id=quick-tune]").closest(".manual-entry");
    check(entry.querySelector(".manual-entry-title").parentElement.textContent.includes("Simulator tested"), "printable evidence");
    check(entry.textContent.includes("50 Ω") && entry.textContent.includes("19-11") && entry.textContent.includes("19-12") && entry.textContent.includes("AUTO"), "Quick Tune limits");
    check(entry.textContent.includes("TUNE 7s") && entry.textContent.includes("INTERRUPT"), "Quick Tune countdown and stop reasons");
    check($("#mods-main").textContent.includes("Tap F: MODS · Push / Turn MULTI"), "mixed F legend");
    await load("./features.html?mods=voltmeter,dual-tx-meter&view=manual", "[data-cheat-mod-id]");
    check($("#mods-main").classList.contains("is-manual-view"), "direct manual deep link");
    check([...frame.contentDocument.querySelectorAll("[data-cheat-mod-id]")].length === 2, "manual deep link mods");
    check(new URL($("#link-open-pdf").href).search === "?mods=voltmeter%2Cdual-tx-meter&view=pdf", "manual pdf href");
    await load("./features.html?code=0CC-000QW3&view=manual", ".manual-print-cover");
    check($("#mods-main").classList.contains("is-manual-view"), "build code manual deep link");
    check($(".manual-cover-meta").textContent.includes("0CC-000QW3"), "build code preserved on cover");
    check(new URL($("#link-open-pdf").href).search === "?code=0CC-000QW3&view=pdf", "build code pdf href");
    await load("./features.html?code=0CB-800003&view=manual", ".manual-print-cover");
    check($("#pack-dock-flash").search === "?code=0CB-800003" &&
      $("#pack-dock-sim").search === "?mods=voltmeter%2Cbandupdown" && $("#pack-dock-sim").textContent.includes("only"),
      "manual handoff preserves the custom flag and labels the simulator subset");
    await load("./features.html?code=0CB-800000&scope=all", "#catalog-grid input");
    let copiedUrl;
    Object.defineProperty(frame.contentWindow.navigator, "clipboard", {
      value: { writeText: async url => { copiedUrl = new URL(url); } },
    });
    $("#btn-pack-copy").click();
    check(copiedUrl?.search === "?code=0CB-800000&view=customize", "dock copy keeps the custom-only pack with all-mods scope");
    $("#btn-view-manual").click();
    $("#btn-pack-copy").click();
    check(copiedUrl?.search === "?code=0CB-800000&view=manual&scope=all", "manual dock copy keeps pack code and scope");
    $("#btn-copy-manual-link").click();
    check(copiedUrl?.search === "?preset=stock&view=manual&scope=all", "standalone all-mods manual link does not carry custom build code");
    $("#cheat-scope-selected").click();
    $("#btn-copy-manual-link").click();
    check(copiedUrl?.search === "?code=0CB-800000&view=manual", "standalone current-build manual link keeps build code");
    await load("./features.html?code=0CB-000003&view=manual", ".manual-print-cover");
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
    await load("./features.html?code=0CD-100000&view=manual", "#cheat-sheet-heading");
    check($("#mods-main").classList.contains("is-manual-view") && $("[data-cheat-mod-id=us-60m-vfo]"), "bit-25 US 60 m VFO manual");
    await load("./features.html?code=0CF-004040&view=manual", "#mods-selection-note");
    check($("#mods-selection-note").textContent.includes("Manual SWR Plot (retired)"), "retired-mod manual warning");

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
    await checkRawPdfRedirect("./features.html?mods=voltmeter,dual-tx-meter&view=pdf");
    await checkRawPdfRedirect("./features.html?code=0CC-800000&view=pdf");
    await checkRawPdfRedirect("./features.html?code=0CD-040000&view=pdf");

    // 5. Cross-tool Recommended round-trip: Features -> Install -> Simulator -> Install -> Features
    await load("./features.html", "#features-grid .feature-card");
    await load($("#pack-dock-flash").href, ".flash-mod-checkbox:checked");
    check($("#flash-selected-count").textContent === "Recommended", "Install defaults to Recommended");
    check($("#lab-mod-warning").classList.contains("hidden"), "lab warning removed on Install");
    await load($("#link-open-sim").href, "#patch-checklist input:checked");
    await load($("#link-sim-to-flasher").href, ".flash-mod-checkbox:checked");
    await load($("#link-browse-mods").href, "#catalog-grid input");
    selection(recommendedVisible);

    // 6. Stock clear and identical SWR Sweep handoffs
    $("#btn-mods-clear").click();
    selection([]);
    $('input[data-mod-id="swr-sweep"]').click();
    selection(["swr-sweep"]);
    check($("#pack-dock-boards").textContent.includes("transmits automatically"), "automatic TX warning");
    $('input[data-mod-id="profiles"]').click();
    selection(["profiles", "swr-sweep"]);
    await load(frame.contentWindow.location.href, "#catalog-grid input");
    check($('input[data-mod-id="swr-sweep"]').checked && $("#filter-selected").textContent === "Selected (2)",
      "shared SWR selection shows 2 visible items (Profiles + SWR Sweep) with Key Bus automatic");
    await load($("#pack-dock-sim").href, "#patch-checklist input:checked");
    for (const id of ["swr-sweep", "profiles"]) {
      check($(`#patch-checklist input[data-mod-id="${id}"]`).checked, "simulator selection: " + id);
    }
    check(!$('#patch-checklist [data-mod-id="key-bus"]'), "internal dependency is not selectable");
    check($("#link-sim-to-flasher").search === "?mods=profiles%2Cswr-sweep", "simulator shares only independent choices");
    const shown = id => !$(`#sim-cheat-drawer [data-requires-mod="${id}"]`).classList.contains("hidden");
    check(shown("swr-sweep"), "implicit provider supports the Sweep guide");
    await load("./simulator.html?mods=modekeys", '#patch-checklist [data-mod-id="modekeys"]:checked');
    $('#patch-checklist [data-mod-id="softkey-pages"]').click();
    check($("#link-sim-to-flasher").search === "?mods=softkey-pages" && shown("softkey-pages") && !$('#patch-checklist [data-mod-id="modekeys"]'), "conflict swap replaces superseded modekeys");
    $('#patch-checklist [data-mod-id="softkey-pages"]').click();
    check($("#link-sim-to-flasher").search === "?preset=stock" && !shown("softkey-pages"), "unchecking last consumer drops orphan provider");
    return "Features search, Customize preferences, First 5 Minutes manual, Recommended cross-tool handoff, and Clear passed";
  } finally {
    frame.remove();
  }
})();
