// Run via agent-browser on a clean loopback origin. See tests/site.md.
(async () => {
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  check(location.hostname === "127.0.0.1" && !localStorage.getItem("ft891-flash-uncertain-write"), "Use a clean loopback origin");
  // Prevent Chromium's default 250-entry ResourceTiming buffer from dropping late probe/patch checks as the catalog grows.
  performance.setResourceTimingBufferSize?.(2000);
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
  const catalog = ["catalog.js", "patch_evidence.js", "preset_profiles.js", "sha256.js"];
  const picker = [...catalog, "menu_bus_data.js", "mod_guides_data.js", "mod_previews.js", "selection_links.js", "supersession.js"];
  const build = [...picker, "build_code_v2.js", "build_id.js", "distribution_recipe.js", "manual_pdf.js"];
  const files = [...build, "fram_backup.js", "fw_cache.js", "patcher.js", "sfl_zip.js"];
  const recipe = ["firmware_distribution.js", "version_report.js"];
  const report = [...recipe, "radio_lock.js", "changelog_index.json"];
  const media = ["demo-walkthrough.mp4", "demo-walkthrough.webm", "demo-walkthrough-poster.jpg", "dvs-ch1.mp3", "dvs-ch2.mp3"];
  const routes = {
    "index.html": ["home.js", "walkthrough.js", "swr-sweep.svg", ...catalog],
    "features.html": ["mods.js", "mod_audio_demo.js", "decoder_changes.js", "swr-sweep.svg", ...build, ...recipe],
    "manual.html": ["manual.css", "manual.js", "manual_chapters.js", "manual_cockpit.js", "manual_controls.js", "manual_playbooks.js", "decoder_changes.js", "preset_data.js", "preset_file.js", "preset_json.js", "preset_menu_registry.js", "preset_menu_values.js", "preset_model.js", "preset_search.js", "changelog_index.json", ...build.filter(n => n !== "supersession.js"), ...recipe],
    "simulator.html": ["app.js", "c674x_wasm_jit.js", "sim_helpers.js", "sim_runtime_helpers.js", "sim_worker.js", "controls_meta.js", "cw_input.js", "dvs_audio.js", "kiwisdr_client.js", "preset_menu_values.js", "walkthrough.js", "ft891sim.wasm", ...files],
    "flash.html": ["flash_ui.js", "fram_restore.js", "preset_cat.js", "preset_menu_values.js", "settings_setup_ui.js", "upgrade_rules.js", "vendor/891flash/meta.json", ...files, ...report],
    "presets.html": ["presets.css", "presets.js", "preset_backup.js", "fram_backup.js", "preset_json.js", "preset_file.js", "preset_model.js", "preset_grid.js", "preset_panel.js", "preset_search.js", "preset_data.js", "preset_cat.js", "preset_radio.js", "preset_menu_registry.js", "preset_menu_values.js", "radio_lock.js", "build_code_v2.js", "build_id.js", "distribution_recipe.js", "manual_pdf.js", "menu_bus_data.js", "mod_guides_data.js", "mod_previews.js", "selection_links.js", "settings_setup_ui.js", "upgrade_rules.js", ...catalog, ...recipe],
    "decoder.html": ["decoder.js", "decoder_changes.js", "fram_backup.js", ...build, ...report],
    "changelog.html": ["changelog.js", ...catalog],
    "sdk.html": [],
    "faq.html": [], "recovery.html": [], "how-the-radio-works.html": [], "how-we-studied-it.html": [],
  };
  const resources = () => win().performance.getEntriesByType("resource");
  const mime = {
    html: ["text/html"], css: ["text/css"], js: ["text/javascript", "application/javascript"],
    wasm: ["application/wasm"], json: ["application/json"], xml: ["application/atom+xml"],
    webm: ["video/webm"], mp4: ["video/mp4"], mp3: ["audio/mpeg"], jpg: ["image/jpeg"],
    svg: ["image/svg+xml"], png: ["image/png"],
  };
  const ogCards = [
    "og-card.png", "og/features.png", "og/manual.png", "og-simulator.png", "og-flash.png",
    "og-decoder.png", "og-presets.png", "og/changelog.png", "og-sdk.png", "og-faq.png", "og-recovery.png", "og-how-the-radio-works.png", "og-how-we-studied-it.png",
    "og/mods/spectral-dnr.png", "og/changelog/dist-30.png",
  ];
  const probes = new Set(["", "favicon.svg", "changelog.xml", "firmware.xml", ...ogCards, ...media, ...Object.keys(routes), "mods.html"]);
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
    performance.clearResourceTimings();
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
    for (const query of ["mods=swr-plot,swr-sweep", "mods=scope,voltmeter", "mods=key-bus",
      "mods=voltmeter,key-bus", "mods=key-bus,softkey-pages,modekeys", "mods=voltmeter,missing", "mods=voltmeter&preset=stock",
      "code=000GG0008V", "code=000GG0008V&mods=menu-favorites", "code=000GG0008V&preset=stock"]) {
      await open(`simulator.html?${query}&demo=dual-tx`);
      check($("#onboarding-cue").textContent.includes("Choose mods or a preset") &&
        !$("#onboarding-cue").textContent.includes("Auto-demo") && $("#btn-boot").disabled &&
        !$("#patch-checklist input:checked") && !$("#link-sim-to-flasher").hasAttribute("href"), `invalid simulator recipe: ${query}`);
    }
    await open("simulator.html?preset=recommended");
    await until(() => $("#status-global").textContent.includes("ready"), "prebuilt override setup");
    const install = $("#link-sim-to-flasher");
    check(install.search === "?preset=recommended", "named preset passes ?preset=recommended to Flasher");
    const installHref = install.href;
    const quickPack = $("#select-quick-pack");
    const prebuilt = $("#status-prebuilt");
    const uploadOverride = (board, bytes) => {
      const { DataTransfer, Event, File } = win();
      const files = new DataTransfer();
      files.items.add(new File([bytes], `synthetic-${board}.bin`));
      const input = $(`#file-patched-${board}`);
      input.files = files.files;
      input.dispatchEvent(new Event("change"));
    };
    const synthetic = new Uint8Array(384 * 1024);
    uploadOverride("main", synthetic);
    await until(() => prebuilt.textContent.includes("PANEL: stock") && prebuilt.classList.contains("ok"), "synthetic MAIN override");
    uploadOverride("panel", synthetic);
    await until(() => prebuilt.textContent.includes("PANEL: 393216 B"), "synthetic PANEL override");
    const checkOverrideActive = () => check(!install.hasAttribute("href") && install.getAttribute("aria-disabled") === "true" &&
      quickPack.value === "custom" && $("#setup-summary").textContent.includes("Custom .bin/.SFL"), "remaining override blocks Install");
    checkOverrideActive();
    uploadOverride("main", "too short");
    await until(() => prebuilt.classList.contains("err") && prebuilt.textContent.startsWith("Pre-patched MAIN error:"), "reject MAIN replacement");
    checkOverrideActive();
    uploadOverride("panel", "too short");
    await until(() => prebuilt.classList.contains("err") && prebuilt.textContent.startsWith("Pre-patched PANEL error:"), "reject PANEL replacement");
    check(installHref && install.href === installHref && !install.hasAttribute("aria-disabled") && quickPack.value === "recommended" &&
      $("#setup-summary").textContent.endsWith("Pack: Recommended") && $("#onboarding-pack-summary").textContent === "Selected pack: Recommended",
      "rejecting the last override restores the selected pack and Install link without clearing the error");

    await open("simulator.html?mods=key-bus,swr-sweep&demo=dual-tx");
    await until(() => $("#status-global").textContent.includes("ready"), "SWEEP setup");
    const shown = id => !$(`#sim-cheat-drawer [data-requires-mod="${id}"]`).classList.contains("hidden");
    check(!$("#onboarding-cue").textContent.includes("Auto-demo") && $("#guided-bar").classList.contains("hidden"), "no uninstalled demos");
    check(shown("swr-sweep") && !shown("quick-tune") && !shown("softkey-pages") && !shown("shift-multi"), "SWEEP only");
    check($("#link-sim-to-flasher").search === "?mods=swr-sweep", "old required Key Bus normalized");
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
      const uMultiBox = $(`#controls-${unit} .rotary-multi`).getBoundingClientRect();
      const uVfoBox = $(`#controls-${unit} .rotary-vfo`).getBoundingClientRect();
      check(topBox.bottom <= uLcdBox.top, `Compare top-edge buttons stay above LCD (${unit})`);
      check(uMultiBox.right < uLcdBox.left && uLcdBox.right < uVfoBox.left,
        `Compare keeps FT-891 left-to-right order: MULTI | LCD | VFO (${unit})`);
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

    // Verify 3rd Preset Settings (19-xx) tab renders active controls and stays responsive across widths.
    await open("simulator.html?preset=recommended");
    await until(() => $("#status-global").textContent.includes("ready"), "recommended preset settings setup");
    $("#onboarding-stage").classList.add("hidden");
    $("#live-workbench").classList.remove("hidden");
    const settingsTab = $("#tab-guided-settings");
    const settingsPanel = $("#panel-preset-settings");
    check(settingsTab && settingsTab.getAttribute("role") === "tab" &&
      settingsTab.getAttribute("aria-controls") === "panel-preset-settings" &&
      settingsPanel?.getAttribute("role") === "tabpanel", "Preset Settings tab ARIA contract");
    settingsTab.click();
    check(settingsTab.getAttribute("aria-selected") === "true" && !settingsPanel.classList.contains("hidden") &&
      $("#panel-demos").classList.contains("hidden") &&
      Boolean(settingsPanel.querySelector('[data-menu-id="19-05"] .sim-setting-pill')) &&
      Boolean(settingsPanel.querySelector('[data-menu-id="14-01"] select.sim-setting-select')) &&
      Boolean($("#btn-sim-reset-defaults")), "Preset Settings renders active 19-xx and profile controls");
    for (const width of [1280, 390, 320]) {
      frame.width = String(width);
      await until(() => win().innerWidth === width, `preset-settings viewport: ${width}`);
      check(frame.contentDocument.documentElement.scrollWidth <= width, `preset-settings overflow: ${width}`);
    }
  };
  const coldVisit = async (page, files) => {
    await open(page);
    const names = ["site_theme.js", "tokens.css", "style.css", ...files];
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
      if (width <= 640) {
        for (const menu of frame.contentDocument.querySelectorAll(".nav-menu")) {
          menu.open = true;
          const dropdown = menu.querySelector(".nav-dropdown");
          const bounds = dropdown.getBoundingClientRect();
          check(
            frame.contentDocument.documentElement.scrollWidth <= width && bounds.left >= 0 && bounds.right <= width,
            `${page}: open nav dropdown overflow at ${width}`,
          );
          menu.open = false;
        }
      }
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
      if (page === "flash.html") {
        const fwCard = $("#fw-card");
        const yaesuLink = fwCard?.querySelector("#link-yaesu-firmware");
        const dropzone = fwCard?.querySelector("#fw-dropzone");
        const steps = fwCard?.querySelector(".flash-fw-source-steps");
        check(
          yaesuLink && dropzone &&
          yaesuLink.getAttribute("href") === "https://www.yaesu.com/product-detail.aspx?Model=FT-891&CatName=HF%20Transceivers%2FAmplifiers" &&
          yaesuLink.getAttribute("target") === "_blank" &&
          yaesuLink.getAttribute("rel") === "noopener",
          `flash Step 1 Yaesu link attributes at ${width}`,
        );
        const linkBox = yaesuLink.getBoundingClientRect();
        const dzBox = dropzone.getBoundingClientRect();
        check(
          yaesuLink.offsetHeight > 0 && steps?.offsetHeight > 0 &&
          linkBox.left >= 0 && linkBox.right <= width &&
          linkBox.bottom <= dzBox.top + 1,
          `flash Step 1 Yaesu link visible above dropzone at ${width}`,
        );
        // Verify de-emphasized loaded state keeps the official link accessible when core stock files hide the dropzone.
        dropzone.classList.add("hidden");
        try {
          check(
            yaesuLink.offsetHeight > 0 && steps?.offsetHeight === 0,
            `flash Step 1 Yaesu callout compacts when dropzone hidden at ${width}`,
          );
        } finally {
          dropzone.classList.remove("hidden");
        }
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

    // Legacy mods.html redirects to features.html preserving query parameters and hash fragments
    // (and mod deep links normalize cleanly to /features/<id>/).
    for (const [legacy, expectedPath, expectedSearch, expectedHash, readyCheck] of [
      ["mods.html?mod=voltmeter#controls-guide", "/features/voltmeter/", "?view=manual", "",
        () => $("#mods-main")?.classList.contains("is-manual-view") && $("#mod-detail-modal")?.offsetHeight],
      ["mods.html#mod-dual-tx-meter", "/features/dual-tx-meter/", "", "",
        () => $("#mod-detail-modal")?.offsetHeight && $("#modal-mod-title")?.textContent.includes("Dual TX")],
      ["mods.html?code=0CC-000QW3&view=manual", "/features.html", "?code=0CC-000QW3&view=manual", "",
        () => Boolean($(".manual-print-cover"))],
    ]) {
      const prev = frame.contentDocument;
      frame.onload = null;
      frame.src = `./${legacy}`;
      if (!frame.isConnected) document.body.append(frame);
      await until(() => {
        try {
          return frame.contentDocument !== prev && win().location.pathname === expectedPath && readyCheck();
        } catch {
          return false;
        }
      }, `redirect ${legacy}`);
      check(win().location.search === expectedSearch && win().location.hash === expectedHash,
        `redirect preserved query/hash: ${legacy} -> ${win().location.href}`);
    }

    // Verify dedicated per-mod and per-changelog static routes load cleanly across viewports.
    for (const [subpath, selector] of [
      ["features/spectral-dnr/", "#modal-mod-demo .mod-audio-demo"],
      ["changelog/dist-30/", ".changelog-permalink-bar"],
    ]) {
      await open(subpath);
      await until(() => Boolean($(selector)), `subpage ready: ${subpath}`);
      for (const width of [1280, 390, 320]) {
        frame.width = String(width);
        await until(() => win().innerWidth === width, `resize ${subpath}: ${width}`);
        check(frame.contentDocument.documentElement.scrollWidth <= width, `${subpath}: overflow at ${width}`);
      }
    }

    for (const [link, id] of [["?mod=voltmeter", "voltmeter"], ["#mod-dual-tx-meter", "dual-tx-meter"]]) {
      await new Promise(resolve => {
        frame.onload = resolve;
        frame.src = `./features.html${link}`;
        if (!frame.isConnected) document.body.append(frame);
      });
      await until(() => win().location.pathname === `/features/${id}/`, `normalized route: ${link}`);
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
    await open("features.html?mods=voltmeter#controls-guide");
    Object.defineProperty(win().navigator, "clipboard", { value: { writeText: async () => { throw Error("denied"); } } });
    $("#btn-pack-copy").click();
    await until(() => $("#mods-selection-note").textContent === `${location.origin}/features.html?mods=voltmeter&view=manual`, "copy fallback");
    check($("#manual-share-status").textContent === `${location.origin}/features.html?mods=voltmeter&view=manual`, "visible manual copy fallback");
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
    for (const query of ["mods=voltmeter&mods=scope", "mods=voltmeter&preset=stock", "mods=voltmeter,missing", "mods=key-bus", "mods=voltmeter,key-bus"]) {
      await open(`features.html?${query}`);
      check($("#mods-selection-note").offsetHeight && !$("input[data-mod-id]:checked") &&
        !$("#pack-dock-flash").hasAttribute("href") && !$("#pack-dock-sim").hasAttribute("href"), `invalid: ${query}`);
    }
    // Explicit old links and build codes describe different recipes. Neither
    // should start following the current Recommended button as it evolves.
    const { RECOMMENDED_PATCH_IDS, catalogChoiceIds } = await loaded("catalog.js");
    const { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } = await loaded("firmware_distribution.js");
    const currentDist = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
    const previous = ["voltmeter", "bandupdown", "quickdial_fine", "key-bus", "menu-favorites",
      "dual-tx-meter", "band-filters", "softkey-pages", "data-wide-default"];
    const recVisibleFlash = catalogChoiceIds(RECOMMENDED_PATCH_IDS);
    check(
      recVisibleFlash.length === currentDist.firmware.presets.recommended.length &&
        recVisibleFlash.every((id, i) => id === currentDist.firmware.presets.recommended[i]),
      "catalog Recommended matches current distribution snapshot",
    );
    const saved = `?mods=${encodeURIComponent(previous.join(","))}`;
    const normalized = `?mods=${encodeURIComponent(previous.filter(id => id !== "key-bus").join(","))}`;
    await open(`features.html${saved}`);
    check($("#pack-dock-flash").search === normalized && $("#pack-dock-sim").search === normalized, `saved links: ${saved}`);
    await open(`flash.html${saved}`);
    check($("#link-browse-mods").search === normalized && $("#link-open-sim").search === normalized, `saved Flash selection: ${saved}`);
    // Reset to Recommended produces a clean history entry and canonical handoffs.
    await open(`features.html?mods=${encodeURIComponent(previous.join(","))}`);
    $("#btn-mods-recommended").click();
    check($("#pack-dock-sim").search === "" && $("#pack-dock-flash").search === "", "Recommended clean handoffs");
    win().history.back();
    await until(() => $("#pack-dock-flash").search === normalized, "Back before Recommended");
    win().history.forward();
    await until(() => $("#pack-dock-sim").search === "" && $("#pack-dock-flash").search === "", "Forward after Recommended");
    await open("features.html?preset=recommended");
    const recChecked = [...frame.contentDocument.querySelectorAll('input[data-mod-id]:checked')].map(el => el.dataset.modId);
    check(
      recChecked.length === recVisibleFlash.length && recVisibleFlash.every(id => recChecked.includes(id)),
      "canonical recommended preset",
    );
    for (const [query, expected] of [
      ["preset=none", "preset=stock"], ["preset=stock", "preset=stock"],
      ["mods=scope", null], ["mods=scope,voltmeter", "mods=voltmeter"],
      ["mods=softkey-pages,modekeys", "mods=modekeys"],
      ["mods=modekeys,softkey-pages", "mods=softkey-pages"],
    ]) {
      await open(`features.html?${query}`);
      const action = $("#pack-dock-sim");
      check(expected ? action.search === `?${expected}` : !action.hasAttribute("href") && action.getAttribute("aria-disabled") === "true", `simulator projection: ${query}`);
      for (const section of [".site-nav", ".site-footer"]) {
        check($(`${section} a[href^='./flash.html']`).href === $("#pack-dock-flash").href, `${section}: ${query}`);
        check($(`${section} a[href^='./simulator.html']`).search === (query.includes("scope") ? $("#pack-dock-flash").search : `?${expected}`), `${section}: ${query}`);
      }
    }
    const isDisabled = link => !link.hasAttribute("href") && link.getAttribute("aria-disabled") === "true";
    const hasRecipeHref = (link, href) => link.getAttribute("href") === href && !link.hasAttribute("aria-disabled");
    const checkFlashNav = (query, context, recommended = false) => {
      for (const section of [".site-nav", ".site-footer"]) {
        const links = [...frame.contentDocument.querySelectorAll(`${section} a`)];
        for (const [label, page] of [["Features", "features"], ["Live Simulator", "simulator"], ["Install", "flash"]]) {
          const link = links.find(link => link.textContent.trim() === label);
          const href = `./${page}.html${recommended && page !== "features" ? "" : query}`;
          check(link && (query === null ? isDisabled(link) : hasRecipeHref(link, href)), `${context}: ${section} ${label}`);
        }
        for (const page of ["index", "presets", "decoder"]) {
          const href = `./${page}.html`;
          check(links.some(link => hasRecipeHref(link, href)), `${context}: ${section} keeps ${page} navigation`);
        }
      }
    };
    await open("flash.html?mods=modekeys");
    $('.flash-mod-checkbox[data-mod-id="softkey-pages"]').click();
    check($("#link-browse-mods").search === "?mods=softkey-pages", "Flash conflict swap replaces superseded modekeys");
    for (const query of ["mods=key-bus", "mods=voltmeter,key-bus", "code=0CB-000040", "code=0CB-000080"]) {
      await open(`flash.html?${query}`);
      checkFlashNav(null, `blocked rebuild: ${query}`);
      check($("#stack-error-banner").textContent && isDisabled($("#link-open-sim")) && isDisabled($("#link-browse-mods")),
        `blocked preparation handoffs: ${query}`);
      $("#quick-edit summary").click();
      const previews = [...frame.contentDocument.querySelectorAll("#flash-mod-list .flash-mod-link")]
        .filter(link => link.textContent === "Preview");
      check(previews.length && previews.every(isDisabled), `blocked row previews: ${query}`);
      if (query === "mods=key-bus") {
        const voltmeterChoice = () => $('.flash-mod-checkbox[data-mod-id="voltmeter"]');
        const voltmeterPreview = () => voltmeterChoice().closest(".flash-mod-item").querySelector(".flash-mod-link");
        voltmeterChoice().click();
        checkFlashNav("?mods=voltmeter", "explicit valid Voltmeter selection");
        check(hasRecipeHref($("#link-browse-mods"), "./features.html?mods=voltmeter"),
          "explicit valid selection restores the contextual Features link");
        const preview = voltmeterPreview();
        const hasExplicitPreview = () => hasRecipeHref(preview, "./features.html?mods=voltmeter&mod=voltmeter");
        check(hasExplicitPreview(), "explicit valid selection restores the Voltmeter Preview");
        $("#target-panel").click();
        checkFlashNav("?mods=voltmeter", "preparation update preserves the explicit recipe");
        check($("#target-panel").getAttribute("aria-pressed") === "true" && voltmeterPreview() === preview && hasExplicitPreview(),
          "preparation updates preserve the explicit Preview without rebuilding rows");
        $("#flash-mode-stock").click();
        checkFlashNav("?preset=stock", "explicit Stock choice");
        $("#flash-mode-patched").click();
        checkFlashNav("?mods=voltmeter", "switching back to the Voltmeter recipe");
      }
    }
    await open("flash.html?mods=scope,voltmeter");
    checkFlashNav("?mods=voltmeter%2Cscope", "Panadapter recipe is not silently reduced");
    check(hasRecipeHref($("#link-open-sim"), "./simulator.html?mods=voltmeter") &&
      $("#link-open-sim").textContent === "Try without panadapter", "labeled simulator Panadapter omission");
    await open("flash.html?code=0CB-800003");
    const customRecipe = new URLSearchParams({ code: $("#build-code-display").dataset.buildCode });
    checkFlashNav(`?${customRecipe}`, "custom build code handoff");
    check(hasRecipeHref($("#link-browse-mods"), `./features.html?${customRecipe}`) &&
      hasRecipeHref($('#flash-mod-list a[data-preview-mod-id="voltmeter"]'), `./features.html?${customRecipe}&mod=voltmeter`),
      "contextual Features and row Preview retain the custom build code");
    check($("#stack-error-banner").textContent.includes("custom local patch(es)") &&
      hasRecipeHref($("#link-open-sim"), "./simulator.html?mods=voltmeter%2Cbandupdown") &&
      $("#link-open-sim").textContent === "Simulate supported catalog mods only", "custom patch is omitted only by labeled action");
    await checkSimulator();
    // A fresh Flash visit defaults to the canonical Recommended firmware (with key-bus automatic).
    const dist5Flash = ["voltmeter", "bandupdown", "quickdial_fine", "menu-favorites",
      "shift-multi", "dual-tx-meter", "band-filters", "softkey-pages", "profiles", "data-wide-default", "quick-tune", "mode-select"];
    const previousFlash = dist5Flash.filter(id => id !== "mode-select");
    for (const [query, ids] of [
      ["", recVisibleFlash],
      ["?code=0CF-00HZW7", dist5Flash],
      ["?code=0CF-001ZW7", previousFlash],
      ["?code=0CF-009ZW7", [...previousFlash, "swr-sweep"]],
      ["?code=0CC-00000K", ["voltmeter", "bandupdown", "modekeys"]],
    ]) {
      await open(`flash.html${query}`);
      const selected = [...frame.contentDocument.querySelectorAll(".flash-mod-checkbox:checked")];
      check(selected.length === ids.length && selected.every(el => ids.includes(el.dataset.modId)), `Flash selection: ${query}`);
      if (!query) checkFlashNav(`?mods=${encodeURIComponent(recVisibleFlash.join(","))}`, "canonical Recommended", true);
      check(Boolean($(".supersession a")) === ids.some(id => id === "quickdial_fine" || id === "modekeys"), `legacy notice: ${query}`);
      check($("#selection-summary").textContent.includes("transmits automatically") === ids.includes("swr-sweep"),
        `Sweep warning: ${query}`);
      check($("#selection-behavior-warning").classList.contains("hidden") !== ids.includes("bandupdown"),
        `Band Up/Down behavior warning: ${query}`);
    }
    await open("flash.html?mods=voltmeter,mode-select,eq");
    check(!$("#selection-behavior-warning").classList.contains("hidden") &&
      $("#selection-behavior-warning").textContent.includes("holding [BAND]/MODE no longer opens Mode Select") &&
      $("#selection-behavior-warning").textContent.includes("when a MODS page tool is also selected"),
      "EQ + mode-select without a MODS page warns that a MODS tool is needed");
    await open("flash.html?mods=voltmeter,mode-select,profiles,softkey-pages,eq");
    check(!$("#selection-behavior-warning").classList.contains("hidden") &&
      $("#selection-behavior-warning").textContent.includes("Switch modes via [F] → MODS → MODE, bind MODE to a soft key ([A]/[B]/[C])"),
      "EQ + mode-select + MODS page surfaces [F] -> MODS -> MODE and soft-key guidance");
    $("#flash-mode-stock").click();
    check($("#selection-behavior-warning").classList.contains("hidden"),
      "Stock mode hides pre-flash [BAND]/MODE warning");
    for (const [query, expectedName] of [
      ["?code=0CF-004040", "Manual SWR Plot (retired)"],
      ["?code=0CC-000010", "IF-SHIFT Preserve (retired)"],
      ["?code=0CC-00001K", "IF-SHIFT Preserve (retired)"],
      ["?preset=franco-proven", "IF-SHIFT Preserve (retired)"],
    ]) {
      await open(`flash.html${query}`);
      check(!$(".flash-mod-checkbox:checked, [data-mod-id=swr-plot], [data-mod-id=ifshift_preserve]") &&
        $("#stack-error-banner").textContent.includes(expectedName) &&
        $("#build-code-display").textContent === "Invalid selection" &&
        $("#btn-download-bin").disabled && $("#btn-run-flash").disabled, `retired query does not build or write: ${query}`);
    }
    await open("flash.html?code=0CF-008040");
    check($('input[data-mod-id="swr-sweep"]').checked && $("#selection-summary").textContent.includes("transmits automatically") &&
      $("#btn-run-flash").disabled, "Sweep code shows automatic TX warning without write intent");
    for (const path of ["swr-plot.svg", "patches/swr-plot.patch.json", "sweep_fixture.js", "sweep_preview.js"]) {
      check((await fetch(`./${path}`, { method: "HEAD" })).status === 404, `removed asset ${path}`);
    }
    await open("flash.html?code=0CC-000QW3&embed=0&enable-experimental-flashing&target=panel");
    check($("#target-panel").getAttribute("aria-pressed") === "true" && $("#chk-dry-run").checked, "old URL target or mode");
    check($('input[data-mod-id="shift-multi"]').checked && !$('input[data-mod-id="quickdial_fine"]')?.checked, "0CC-000QW3 knob choices");
    check(!$("#chk-skip-cat").checked && !$("#chk-confirm-erase").checked && $("#btn-run-flash").disabled, "write intent from link");
    if (!("serial" in win().navigator)) {
      check($("#btn-fram-verify").disabled && $("#btn-select-port").disabled, "physical controls without Serial");
      await open("decoder.html?code=0CC-000QW3");
      check($("#btn-decode-cat").disabled && $("#decode-result").offsetHeight, "manual decode without Serial");
    }
    const checkChangelog = async () => {
      await open("changelog.html");
      const allCards = () => [...frame.contentDocument.querySelectorAll(".changelog-entry")];
      const visibleCards = () => allCards().filter(el => !el.hidden);
      check(visibleCards().length > 0, "Changelog renders entries");

      // Fixes filter hides non-fixed items inside visible cards and adds a per-card toggle.
      $('button[data-filter="fixed"]').click();
      await until(() => win().location.search.includes("filter=fixed"), "Changelog URL sync for Fixes");
      const visibleFixed = visibleCards();
      check(visibleFixed.length > 0, "Changelog Fixes filter matches cards");
      check(
        visibleFixed.every(card =>
          [...card.querySelectorAll(".changelog-item:not([hidden])")].every(li => li.dataset.section === "fixed")
        ),
        "Changelog Fixes filter hides non-fixed bullets",
      );
      const toggleBtn = visibleFixed.find(card => card.querySelector(".changelog-show-other"))?.querySelector(".changelog-show-other");
      check(Boolean(toggleBtn), "Changelog Fixes card exposes Show other items toggle");
      toggleBtn.click();
      check(toggleBtn.getAttribute("aria-expanded") === "true", "Changelog Show other items expands");

      // Combined Fixes + keyword matches only cards whose Fixed items match (not hidden non-fix items).
      const search = $("#changelog-search");
      search.value = "swr";
      search.dispatchEvent(new (win().Event)("input", { bubbles: true }));
      const fixedSwrIds = visibleCards().map(el => el.id);
      check(fixedSwrIds.includes("dist-11") && !fixedSwrIds.includes("dist-3"), "Changelog Fixes + search excludes non-fix-only matches");

      // Search inside a non-all pill auto-opens archive and clearing search collapses it back.
      search.value = "";
      $('button[data-filter="firmware"]').click();
      const archive = $("#changelog-archive");
      check(archive && !archive.open, "Changelog archive starts collapsed under Firmware pill");
      search.value = "early";
      search.dispatchEvent(new (win().Event)("input", { bubbles: true }));
      check(archive.open && $("#changelog-archive-label").textContent.includes("matching"), "Changelog archive auto-opens with match count");

      // Clearing search while staying on Firmware collapses the auto-opened archive.
      search.value = "";
      search.dispatchEvent(new (win().Event)("input", { bubbles: true }));
      check(!archive.open && win().location.search === "?filter=firmware", "Changelog clearing search restores archive under active pill");

      // Returning to All clears URL params.
      $('button[data-filter="all"]').click();
      check(!win().location.search, "Changelog All filter clears URL params");

      // Deep-linking to a filtered-out archived card clears filters and opens the archive.
      await open("changelog.html?filter=fixed#2026-12-15-early-firmware-mods");
      const archivedTarget = frame.contentDocument.getElementById("2026-12-15-early-firmware-mods");
      check(archivedTarget && !archivedTarget.hidden && $("#changelog-archive").open, "Changelog hash reveals filtered archived entry");
    };
    await checkChangelog();
    await checkLocalPatches();
    return "Routes, asset requests, focus, selection links, simulator startup, old Flash URL, changelog UI and local patch hashes passed";
  } finally { frame.remove(); }
})();
