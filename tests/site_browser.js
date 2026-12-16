// Run via agent-browser on a clean loopback origin. See tests/site.md.
(async () => {
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  check(location.hostname === "127.0.0.1" && !localStorage.getItem("ft891-flash-uncertain-write"), "Use a clean loopback origin");
  const frame = document.createElement("iframe");
  frame.width = "320";
  frame.style.border = "0"; // The global border-box rule would subtract the iframe border.
  const win = () => frame.contentWindow;
  const $ = selector => frame.contentDocument.querySelector(selector);
  const until = async (predicate, label) => {
    for (let i = 0; i < 300; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out: ${label}`);
  };
  const open = async path => {
    await new Promise(resolve => {
      frame.onload = resolve;
      frame.src = `./${path}`;
      if (!frame.isConnected) document.body.append(frame);
    });
    check(win().location.pathname === `/${path.split(/[?#]/)[0]}`, `wrong route: ${path}`);
  };

  // On cold visits the Flash page reads metadata, not the writer. No images or
  // permission prompts should be necessary to open these routes and share URLs.
  const catalog = ["catalog.js", "patch_evidence.js", "sha256.js"];
  const picker = [...catalog, "mod_guides_data.js", "mod_previews.js", "supersession.js"];
  const build = [...picker, "build_id.js", "manual_pdf.js"];
  const files = [...build, "fram_backup.js", "fw_cache.js", "patcher.js", "sfl_zip.js"];
  const report = ["version_report.js", "radio_lock.js", "changelog_index.json"];
  const media = ["demo-walkthrough.mp4", "demo-walkthrough.webm", "demo-walkthrough-poster.jpg"];
  const routes = {
    "index.html": ["home.js", "walkthrough.js", "swr-sweep.svg", ...catalog],
    "mods.html": ["mods.js", "decoder_changes.js", "swr-sweep.svg", ...build],
    "simulator.html": ["app.js", "sim_helpers.js", "controls_meta.js", "walkthrough.js", "ft891sim.wasm", ...files],
    "flash.html": ["flash_ui.js", "vendor/891flash/meta.json", ...files, ...report],
    "presets.html": ["presets.css", "presets.js", "preset_backup.js", "fram_backup.js", "sha256.js", "preset_json.js", "preset_model.js", "preset_data.js", "preset_cat.js", "preset_radio.js", "radio_lock.js"],
    "decoder.html": ["decoder.js", "decoder_changes.js", "fram_backup.js", ...build, ...report],
    "recovery.html": [], "how-the-radio-works.html": [], "how-we-studied-it.html": [],
  };
  const resources = () => win().performance.getEntriesByType("resource");
  const mime = {
    html: ["text/html"], css: ["text/css"], js: ["text/javascript", "application/javascript"],
    wasm: ["application/wasm"], json: ["application/json"],
    webm: ["video/webm"], mp4: ["video/mp4"], jpg: ["image/jpeg"],
    svg: ["image/svg+xml"], png: ["image/png"],
  };
  const ogCards = [
    "og-card.png", "og-mods.png", "og-simulator.png", "og-flash.png",
    "og-decoder.png", "og-presets.png", "og-recovery.png", "og-how-the-radio-works.png", "og-how-we-studied-it.png",
  ];
  const probes = new Set(["", "favicon.svg", ...ogCards, ...media, ...Object.keys(routes)]);
  const checkType = async name => {
    const response = await fetch(`./${name}`, { method: "HEAD", redirect: "error" });
    const type = response.headers.get("Content-Type")?.split(";")[0];
    const suffix = name ? name.split("?")[0].split(".").at(-1) : "html";
    check(response.status === 200 && mime[suffix].includes(type), `${name}: ${response.status} ${type}`);
  };
  // Reuse the exact keyed module instances on the outer Flash page.
  const loaded = name => {
    const urls = performance.getEntriesByType("resource").filter(r => r.initiatorType === "script")
      .map(r => new URL(r.name)).filter(url => url.pathname === `/${name}`);
    check(location.pathname === "/flash.html" && urls.length === 1 && urls[0].origin === location.origin, `expected one ${name} on Flash: ${urls}`);
    return import(urls[0].href);
  };
  const checkLocalPatches = async () => {
    const { PATCH_CATALOG, GRID_PROVIDERS, fetchCatalogPatchEntry } = await loaded("catalog.js");
    const { automaticMainPatchUrl } = await loaded("patcher.js");
    const { bundledPatches } = await (await fetch("./changelog_index.json", { cache: "no-cache" })).json();
    const local = [...PATCH_CATALOG, ...GRID_PROVIDERS].filter(p => p.source.type === "local");
    check(local.length, "empty local catalog");
    for (const { id, source } of local) {
      const url = new URL(source.url, location.href);
      check(url.href === `${location.origin}/patches/${id}.patch.json`, `${id}: canonical local source`);
      check(bundledPatches[id]?.sha256 === source.sha256, `${id}: stale catalog or index`);
      // The real reader checks the digest of the response before parsing it.
      const { doc } = await fetchCatalogPatchEntry(id);
      check(doc.id === id && doc.version === bundledPatches[id].version, `${id}: served patch`);
      const requests = performance.getEntriesByType("resource").filter(r => new URL(r.name).pathname === url.pathname);
      check(requests.length === 1 && requests[0].name === `${url}?sha256=${source.sha256}`, `${id}: patch request`);
    }
    for (const id of ["build-version", "panel-relay"]) {
      const path = `patches/${id}.patch.json?sha256=${bundledPatches[id].sha256}`;
      check(automaticMainPatchUrl(id) === `./${path}`, `${id}: automatic patch key`);
      await checkType(path);
    }
  };
  const checkOverview = async () => {
    const { PATCH_BY_ID } = await loaded("catalog.js");
    const sweep = $(".bento-sweep");
    check(sweep.naturalWidth && sweep.closest("article").querySelector("a").search === "?mod=swr-sweep", "Overview SWR trace and details");
    for (const id of ["dual-tx-meter", "voltmeter", "softkey-pages", "swr-sweep", "band-filters", "data-wide-default"]) {
      const mod = PATCH_BY_ID[id];
      const badge = $(`[data-evidence="${id}"]`);
      const showBadge = mod.status !== "bench" && mod.status !== "reported";
      check(badge.hidden === !showBadge, `Overview evidence visibility: ${id}`);
      if (showBadge) check(badge.textContent === mod.statusLabel, `Overview evidence: ${id}`);
    }
    const video = $("#hero-video");
    check($('#hero-preview-tabs [role="tab"]').dataset.chapterId === "swr-sweep" &&
      video.getAttribute("aria-label").includes("automatic SWR Sweep"), "Overview SWR opening chapter");
    if (win().matchMedia("(prefers-reduced-motion: reduce)").matches) {
      check(video.paused && !video.autoplay, "Overview reduced motion");
    }
    const first = $("#hero-lcd-caption").textContent;
    const chapter = $('#hero-preview-tabs [role="tab"][aria-selected="false"]');
    chapter.click();
    await until(() => chapter.getAttribute("aria-selected") === "true" &&
      $("#hero-lcd-caption").textContent !== first && !video.paused, "Overview chapter");
    $("#btn-hero-play").click();
    await until(() => video.paused && $("#btn-hero-play").textContent === "Play", "Overview pause");
  };
  const checkSimulator = async () => {
    await open("simulator.html?mods=swr-plot,swr-sweep&demo=dual-tx");
    await until(() => $("#status-global").textContent.includes("ready"), "SWEEP setup");
    const shown = id => !$(`#sim-cheat-drawer [data-requires-mod="${id}"]`).classList.contains("hidden");
    check(!$("#onboarding-cue").textContent.includes("Auto-demo") && $("#guided-bar").classList.contains("hidden"),
      "no uninstalled demos from a URL or Key Bus alone");
    check(shown("swr-sweep") && !shown("quick-tune") && !shown("softkey-pages") && !shown("idle-multi"), "SWEEP only");
    check(!$("[data-mod-id=swr-plot], [data-requires-mod=swr-plot]") &&
      $("#onboarding-cue").textContent.includes("Skipped Manual SWR Plot (retired)"), "stale simulator URL retains only SWEEP");
    $('#patch-checklist input[data-mod-id="quick-tune"]').click();
    check(shown("quick-tune") && !shown("profiles") && !$('.btn-demo[data-demo="quick-tune"]').classList.contains("hidden"),
      "pre-boot checkbox updates shortcuts and demos");
    await open("simulator.html?mods=dual-tx-meter&view=both&theme=amber&demo=dual-tx");
    await until(() => $("#status-global").textContent.includes("ready"), "WASM startup");
    check($("#select-theme").value === "amber" && $('[data-view="both"]').getAttribute("aria-pressed") === "true", "simulator view");
    check($("#onboarding-cue").textContent.includes("Auto-demo"), "pending demo");
    check($("#link-sim-to-flasher").search === "?mods=dual-tx-meter", "simulator handoff");
    const pack = $("#select-quick-pack");
    check(!pack.querySelector('option[value^="sweep-"]') && !$("#select-sweep-trace") &&
      !$('#patch-checklist input[data-mod-id="swr-sweep"]').checked, "Explicit meter-only link excludes Sweep and has no trace picker");
    for (const name of ["setup", "cheat"]) {
      const toggle = $(`#btn-toggle-${name}`);
      const drawer = $(`#${toggle.getAttribute("aria-controls")}`);
      for (const expanded of [true, false]) {
        toggle.click();
        check(toggle.getAttribute("aria-expanded") === String(expanded) &&
          Boolean(drawer.offsetHeight) === expanded, `simulator drawer: ${name}`);
      }
    }

    const overlay = $("#page-drop-overlay");
    const { DataTransfer, DragEvent, File } = win();
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["not a ZIP"], "bad.zip"));
    win().dispatchEvent(new DragEvent("dragenter", { dataTransfer }));
    check(overlay.getAttribute("aria-hidden") === "false" && overlay.offsetHeight, "simulator drop target");
    win().dispatchEvent(new DragEvent("drop", { dataTransfer }));
    await until(() => $("#onboarding-status").textContent.includes("ZIP load failed"), "bad ZIP");
    check(overlay.getAttribute("aria-hidden") === "true" && !overlay.offsetHeight &&
      !$("#live-workbench").offsetHeight && $("#btn-setup-boot").disabled && $("#btn-cat-send").disabled,
      "bad ZIP must leave the simulator stopped");

    // Cold visits hide the workbench. Exercise its two-radio layout with
    // full-scale readings without loading firmware or starting either radio.
    $("#onboarding-stage").classList.add("hidden");
    $("#live-workbench").classList.remove("hidden");
    const panel = $(".signals-panel");
    const sliders = panel.querySelectorAll('input[type="range"]');
    check(sliders.length === 5, "signal controls");
    for (const slider of sliders) {
      const reading = slider.labels[0].querySelector("code");
      const before = reading.textContent;
      slider.value = slider.max;
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      check(reading.textContent && reading.textContent !== before, `stale reading: ${slider.id}`);
    }
    await frame.contentDocument.fonts.ready;
    for (const width of [320, 390, 1280]) {
      frame.width = String(width);
      await until(() => win().innerWidth === width, `meter viewport: ${width}`);
      const bounds = panel.getBoundingClientRect();
      check(frame.contentDocument.documentElement.scrollWidth <= width, `workbench overflow: ${width}`);
      for (const slider of sliders) {
        const label = slider.labels[0];
        for (const item of [label.querySelector("span"), slider, label.querySelector("code")]) {
          const box = item.getBoundingClientRect();
          check(box.width && box.left >= bounds.left && box.right <= bounds.right &&
            item.scrollWidth <= item.clientWidth, `clipped ${slider.id}: ${width}`);
        }
        const track = slider.getBoundingClientRect();
        check(track.width >= 120 && (width === 1280 || track.height >= 44), `small ${slider.id}: ${width}`);
      }
    }

    // Verify Compare mode keeps complete FT-891 faceplates on both radios with
    // top-edge keys above the LCD and synced-controls indication.
    check($("#controls-0 .fp-chassis") && $("#controls-1 .fp-chassis"), "both radios render complete FT-891 faceplates");
    check(!$("#sync-badge-0").classList.contains("hidden") && !$("#sync-badge-1").classList.contains("hidden"),
      "Compare mode shows SYNCED badge when Sync controls is checked");
    for (const unit of [0, 1]) {
      const topBox = $(`#controls-${unit} .fp-top-edge`).getBoundingClientRect();
      const uLcdBox = $(`#lcd-${unit}`).getBoundingClientRect();
      check(topBox.bottom <= uLcdBox.top, `Compare top-edge buttons stay above LCD (${unit})`);
    }

    // Verify authentic FT-891 faceplate geometry in single-radio mode (MULTI left,
    // centered top-edge keys over LCD, PWR/LOCK over MAIN DIAL, aligned soft keys, helpers separated).
    $('[data-view="patched"]').click();
    check($("#lcd-bezel-1").parentElement.classList.contains("fp-lcd-mount"), "single-mode LCD inside faceplate");
    check($("#controls-1 .fp-helper-rail") &&
      !$("#controls-1 .fp-chassis [data-control-id='menu']") &&
      !$("#controls-1 .fp-chassis [data-control-id='ptt']"),
      "simulator macros and PTT separated from FT-891 chassis");
    const multiBox = $("#controls-1 .rotary-multi").getBoundingClientRect();
    const vfoBox = $("#controls-1 .rotary-vfo").getBoundingClientRect();
    const lcdBox = $("#lcd-1").getBoundingClientRect();
    const topKeysBox = $("#controls-1 .fp-top-keys").getBoundingClientRect();
    const pwrBox = $('#controls-1 [data-control-id="power"]').getBoundingClientRect();
    const fBox = $('#controls-1 .fp-lcd-aligned-keys [data-control-id="f"]').getBoundingClientRect();
    const aBox = $('#controls-1 .fp-lcd-aligned-keys [data-control-id="a"]').getBoundingClientRect();
    const clarBox = $('#controls-1 .fp-lcd-aligned-keys [data-control-id="clar"]').getBoundingClientRect();
    check(multiBox.right < lcdBox.left && lcdBox.right < vfoBox.left, "FT-891 left-to-right order: MULTI | LCD | VFO");
    check(topKeysBox.left >= multiBox.right && topKeysBox.right <= vfoBox.left && pwrBox.left >= vfoBox.left,
      "top-edge keys align over center bay and PWR/LOCK over MAIN DIAL");
    check(Math.abs(fBox.left - lcdBox.left) <= 12 && Math.abs(clarBox.right - lcdBox.right) <= 12,
      "F..CLAR row spans LCD inner width");
    for (const id of ["a", "b", "c", "clar"]) {
      const hsBox = $(`#unit-1 .lcd-hotspot[data-control-id="${id}"]`).getBoundingClientRect();
      const btnBox = $(`#controls-1 .fp-lcd-aligned-keys [data-control-id="${id}"]`).getBoundingClientRect();
      const hsCenter = hsBox.left + hsBox.width / 2;
      const btnCenter = btnBox.left + btnBox.width / 2;
      check(Math.abs(btnCenter - hsCenter) <= 12, `button [${id}] aligned under LCD soft-key hotspot`);
    }
    check(aBox.left > lcdBox.left + lcdBox.width * 0.17, "A button sits under SFT box, not left P1/B zone");
    for (const width of [390, 320]) {
      frame.width = String(width);
      await until(() => win().innerWidth === width, `single-mode viewport: ${width}`);
      check(frame.contentDocument.documentElement.scrollWidth <= width, `single-mode overflow: ${width}`);
    }
  };
  const coldVisit = async (page, files) => {
    await open(page);
    const names = ["site_theme.js", "style.css", ...files];
    const allowed = new Set([...names, "favicon.svg"]);
    if (files.includes("walkthrough.js")) media.forEach(name => allowed.add(name));
    await until(() => {
      const paths = new Set(resources().map(r => new URL(r.name).pathname));
      return names.every(name => paths.has(`/${name}`));
    }, `requests: ${page}`);
    const imports = JSON.parse($('script[type="importmap"]')?.textContent || "{}").imports || {};
    const entry = $('script[type="module"]')?.src;
    const stylesheet = $('link[rel="stylesheet"][href^="./style.css"]').href;
    await frame.contentDocument.fonts.ready;
    if (page === "index.html") await checkOverview();
    for (const request of resources()) {
      const url = new URL(request.name);
      if (["https://fonts.googleapis.com", "https://fonts.gstatic.com"].includes(url.origin)) continue;
      const name = url.pathname.slice(1);
      check(url.origin === location.origin && allowed.has(name), `${page}: unexpected ${url}`);
      check(request.responseStatus >= 200 && request.responseStatus < 400, `${page}: HTTP ${request.responseStatus} ${url}`);
      const mapped = imports[`./${name}`] || `./${name}`;
      const target = name === "style.css" ? stylesheet :
        entry && url.pathname === new URL(entry).pathname ? entry : new URL(mapped, win().location).href;
      check(url.href === target, `${page}: stale ${url}`);
      probes.add(name + url.search);
    }
    check($(".nav-inner .site-theme")?.getAttribute("aria-label")?.startsWith("Theme:"), `${page}: theme`);
    for (const width of [1280, 390, 320]) {
      frame.width = String(width);
      await until(() => win().innerWidth === width, `resize ${page}: ${width}`);
      check(frame.contentDocument.documentElement.scrollWidth <= width, `${page}: overflow at ${width}`);
      if (!entry) continue; // Compact guide nav has no attribution badge.
      const options = [...frame.contentDocument.querySelectorAll(".site-footer #help h3")];
      const rows = new Set(options.map(el => el.getBoundingClientRect().top));
      check(options.length === 3 && rows.size === (width === 1280 ? 1 : 3), `${page}: footer layout at ${width}`);
      const badge = $(".site-nav .collab-badge");
      check(badge && Boolean(badge.offsetWidth) === (width === 1280), `${page}: badge at ${width}`);
      if (page === "index.html") {
        const author = $(".hero-byline a");
        const bounds = author.getBoundingClientRect();
        check(author.offsetHeight && bounds.left >= 0 && bounds.right <= width, `byline at ${width}`);
      }
    }
  };

  try {
    for (const [page, files] of Object.entries(routes)) await coldVisit(page, files);
    for (const asset of probes) await checkType(asset);
    for (const query of ["", "?code=0CC-000QW3"]) {
      await open(`decoder.html${query}#help`);
      check(win().location.search === query && win().location.hash === "#help", "preserve decoder help link");
    }

    for (const [link, id] of [["?mod=voltmeter", "voltmeter"], ["#mod-dual-tx-meter", "dual-tx-meter"]]) {
      await open(`mods.html${link}`);
      const doc = frame.contentDocument;
      check($(".site-nav").inert && $("#mod-detail-modal").offsetHeight, `open dialog: ${link}`);
      // Chromium can move focus back to body when following the legacy fragment.
      if (link.startsWith("?")) check(doc.activeElement === $("#btn-modal-close"), "initial modal focus");
      doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true }));
      check($("#mod-detail-modal").contains(doc.activeElement), "dialog focus trap");
      const wasChecked = $(`input[data-mod-id="${id}"]`).checked;
      $("#btn-modal-toggle-pack").click();
      doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      check(!$(".site-nav").inert, "modal closed after escape");
      const urlParams = new URLSearchParams(win().location.search);
      const simParams = new URLSearchParams($("#pack-dock-sim").search);
      check($(`input[data-mod-id="${id}"]`).checked === !wasChecked &&
        urlParams.get("mods") === simParams.get("mods") &&
        urlParams.get("view") === "features", "selection and view preserved after modal edit");
    }
    await open("mods.html?mods=voltmeter#controls-guide");
    Object.defineProperty(win().navigator, "clipboard", { value: { writeText: async () => { throw Error("denied"); } } });
    $("#btn-pack-copy").click();
    await until(() => $("#mods-selection-note").textContent === `${location.origin}/mods.html?mods=voltmeter&view=manual`, "copy fallback");
    check($("#manual-share-status").textContent === `${location.origin}/mods.html?mods=voltmeter&view=manual`, "visible manual copy fallback");
    let printed = false;
    win().print = () => { printed = true; };
    $("#btn-print-cheat").click();
    check(printed && $("[data-cheat-mod-id=voltmeter]"), "print selected guide");
    $("#btn-view-catalog").click();
    $('button[data-mod-id="voltmeter"][aria-haspopup="dialog"]').click();
    check($(".site-nav").inert, "open from catalog");
    win().history.back();
    await until(() => !$(".site-nav").inert, "Back closes modal");
    win().history.forward();
    await until(() => $(".site-nav").inert, "Forward restores modal");
    for (const query of ["mods=voltmeter&mods=scope", "mods=voltmeter&preset=stock", "mods=voltmeter,missing"]) {
      await open(`mods.html?${query}`);
      check($("#mods-selection-note").offsetHeight && !$("input[data-mod-id]:checked"), `ambiguous: ${query}`);
    }
    // Explicit old links and build codes describe different recipes. Neither
    // should start following the current Recommended button as it evolves.
    const previous = ["voltmeter", "bandupdown", "quickdial_fine", "key-bus", "menu-favorites",
      "dual-tx-meter", "band-filters", "softkey-pages", "data-wide-default"];
    const recommended = ["voltmeter", "bandupdown", "quickdial_fine", "key-bus", "menu-favorites",
      "idle-multi", "dual-tx-meter", "band-filters", "softkey-pages", "profiles", "data-wide-default", "quick-tune", "mode-select"];
    for (const recipe of [previous]) {
      const saved = `?mods=${encodeURIComponent(recipe.join(","))}`;
      await open(`mods.html${saved}`);
      check($("#pack-dock-flash").search === saved && $("#pack-dock-sim").search === saved, `saved links: ${saved}`);
      await open(`flash.html${saved}`);
      check($("#link-browse-mods").search === saved && $("#link-open-sim").search === saved, `saved Flash selection: ${saved}`);
    }
    // Reset to Recommended produces a clean history entry and canonical handoffs.
    await open(`mods.html?mods=${encodeURIComponent(previous.join(","))}`);
    $("#btn-mods-recommended").click();
    check($("#pack-dock-sim").search === "" && $("#pack-dock-flash").search === "", "Recommended clean handoffs");
    win().history.back();
    await until(() => $("#pack-dock-flash").search === `?mods=${encodeURIComponent(previous.join(","))}`, "Back before Recommended");
    win().history.forward();
    await until(() => $("#pack-dock-sim").search === "" && $("#pack-dock-flash").search === "", "Forward after Recommended");
    await open("mods.html?preset=recommended");
    check(!$('input[data-mod-id="swr-sweep"]').checked && $('input[data-mod-id="quick-tune"]').checked && $('input[data-mod-id="profiles"]').checked, "canonical recommended preset");
    for (const [query, expected] of [
      ["preset=none", "preset=stock"], ["preset=stock", "preset=stock"],
      ["mods=scope", null], ["mods=scope,voltmeter", "mods=voltmeter"],
      ["mods=softkey-pages,modekeys", "mods=modekeys%2Ckey-bus"],
      ["mods=modekeys,softkey-pages", "mods=key-bus%2Csoftkey-pages"],
    ]) {
      await open(`mods.html?${query}`);
      const action = $("#pack-dock-sim");
      check(expected ? action.search === `?${expected}` : !action.hasAttribute("href") && action.getAttribute("aria-disabled") === "true", `simulator projection: ${query}`);
      for (const section of [".site-nav", ".site-footer"]) {
        check($(`${section} a[href^='./flash.html']`).href === $("#pack-dock-flash").href, `${section}: ${query}`);
        check($(`${section} a[href^='./simulator.html']`).search === `?${expected || "preset=stock"}`, `${section}: ${query}`);
      }
    }
    await checkSimulator();
    // A fresh Flash visit defaults to the canonical Recommended firmware (with key-bus automatic).
    const named = ["voltmeter", "modekeys", "ifshift_preserve"];
    const recVisibleFlash = recommended.filter(id => id !== "key-bus");
    const previousFlash = recVisibleFlash.filter(id => id !== "mode-select");
    for (const [query, ids] of [
      ["", recVisibleFlash], ["?preset=franco-proven", named],
      ["?code=0CF-00HZW7", recVisibleFlash],
      ["?code=0CF-001ZW7", previousFlash],
      ["?code=0CF-009ZW7", [...previousFlash, "swr-sweep"]],
      ["?code=0CC-HG0000", ["voltmeter", "bandupdown", "modekeys", "ifshift_preserve"]],
      ["?code=0CC-JG0000", named],
    ]) {
      await open(`flash.html${query}`);
      const selected = [...frame.contentDocument.querySelectorAll(".flash-mod-checkbox:checked")];
      check(selected.length === ids.length && selected.every(el => ids.includes(el.dataset.modId)), `Flash selection: ${query}`);
      check(Boolean($(".supersession a")) === ids.includes("ifshift_preserve"), `legacy notice: ${query}`);
      check($("#selection-summary").textContent.includes("transmits automatically") === ids.includes("swr-sweep"),
        `Sweep warning: ${query}`);
    }
    await open("flash.html?code=0CF-008040");
    check($('input[data-mod-id="swr-sweep"]').checked && $("#selection-summary").textContent.includes("transmits automatically") &&
      $("#btn-run-flash").disabled, "Sweep code shows automatic TX warning without write intent");
    await open("flash.html?code=0CF-004040");
    check(!$(".flash-mod-checkbox:checked, [data-mod-id=swr-plot]") &&
      $("#build-code-display").textContent === "Invalid selection" &&
      $("#btn-download-bin").disabled && $("#btn-run-flash").disabled, "retired code does not build or write");
    for (const path of ["swr-plot.svg", "patches/swr-plot.patch.json", "sweep_fixture.js", "sweep_preview.js"]) {
      check((await fetch(`./${path}`, { method: "HEAD" })).status === 404, `removed asset ${path}`);
    }
    await open("flash.html?code=0CC-000QW3&embed=0&enable-experimental-flashing&target=panel");
    check($("#target-panel").getAttribute("aria-pressed") === "true" && $("#chk-dry-run").checked, "old URL target or mode");
    check($('input[data-mod-id="idle-multi"]').checked && !$('input[data-mod-id="quickdial_fine"]').checked, "0CC-000QW3 knob choices");
    check(!$("#chk-skip-cat").checked && !$("#chk-confirm-erase").checked && $("#btn-run-flash").disabled, "write intent from link");
    if (!("serial" in win().navigator)) {
      check($("#btn-fram-verify").disabled && $("#btn-select-port").disabled, "physical controls without Serial");
      await open("decoder.html?code=0CC-000QW3");
      check($("#btn-decode-cat").disabled && $("#decode-result").offsetHeight, "manual decode without Serial");
    }
    await checkLocalPatches();
    return "Routes, asset requests, focus, selection links, simulator startup, old Flash URL and local patch hashes passed";
  } finally { frame.remove(); }
})();
