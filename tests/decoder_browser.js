// agent-browser eval --stdin < tests/decoder_browser.js on a disposable
// 127.0.0.1 decoder.html. No firmware, saved state or physical serial ports.
(async () => {
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  check(location.hostname === "127.0.0.1" && !localStorage.getItem("ft891-flash-uncertain-write"), "Use a clean loopback origin");
  const frame = document.createElement("iframe");
  frame.width = "360";
  const until = async (predicate, label) => {
    for (let i = 0; i < 300; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Timed out: ${label}`);
  };
  const $ = id => frame.contentDocument.getElementById(id);
  const visible = id => Boolean($(id)?.offsetHeight);
  const win = () => frame.contentWindow;
  const query = () => win().location.search;
  const open = async href => {
    await new Promise(resolve => {
      frame.onload = resolve;
      frame.src = href;
      if (!frame.isConnected) document.body.append(frame);
    });
  };
  const manual = value => {
    $("decode-input").value = value;
    $("decode-input").dispatchEvent(new Event("input"));
    $("decode-form").requestSubmit();
  };
  const example = "?code=0CC-000QW3";
  const base = "main=01-10&panel=01-01&dsp=02-05";
  const full = `?code=0CB-000003%2BF3CA&${base}`;
  const boardLabels = () => $("decode-lcd-panel").textContent === "V01-01" && $("decode-lcd-dsp").textContent === "V02-05";
  const fresh = async search => {
    await open(`./decoder.html${search}`);
    check(query() === search && visible("decode-result"), `fresh ${search}`);
    check($("decode-status").textContent.includes("Shared report"), "restored as live");
    check(!win().performance.getEntriesByType("resource").some(r => /vendor\/|fw_cache|flash_ui|patcher\.js|\.wasm/.test(r.name)), "loaded flasher");
  };
  const mock = requestPort => Object.defineProperty(win().navigator, "serial", { configurable: true, value: { requestPort } });
  const read = async (ver, vs) => {
    const commands = [];
    let closed = false;
    const responses = ["ID0650;", ver, vs];
    let input;
    mock(async () => ({
      open(options) { check(options.stopBits === 2, "CAT stop bits"); },
      readable: new ReadableStream({ start(c) { input = c; } }),
      writable: new WritableStream({ write(bytes) {
        commands.push(new TextDecoder().decode(bytes));
        input.enqueue(new TextEncoder().encode(responses.shift()));
      } }),
      close() { closed = true; },
    }));
    $("btn-decode-cat").click();
    await until(() => !$("btn-decode-cat").disabled, "CAT");
    check(closed && commands.join("") === "ID;VERAH065H;VS;", `CAT exchange: ${commands}`);
  };
  // Start the real page with a controlled index fetch. Only the loopback
  // page markup goes through document.write, never a report or a note.
  const page = await (await fetch("./decoder.html")).text();
  const recommended = () => $("decode-recommended")?.innerText;
  const updates = () => $("decode-whats-new");
  const status = () => updates().querySelector('[role="status"]')?.textContent;
  const fixture = async (fetchIndex, code = "0CC-000QW3") => {
    // Give Back a real document to return to, not the initial about:blank.
    const url = URL.createObjectURL(new Blob(["<!doctype html>"], { type: "text/html" }));
    try { await open(url); } finally { URL.revokeObjectURL(url); }
    const doc = frame.contentDocument;
    doc.open();
    let fetched = false;
    win().fetch = () => { fetched = true; return fetchIndex(); };
    doc.write(page);
    doc.close();
    await until(() => fetched && doc.readyState === "complete", "fixture loaded");
    manual(code);
  };
  const note = (summary, ...mods) => ({ date: "2026-12-12", source: "ft-891-patches", summary, mods });
  const general = note("All operators.", "*");
  const index = (...entries) => Response.json({ schemaVersion: 1, entries });
  try {
    let finish;
    await fixture(() => new Promise(resolve => { finish = resolve; }));
    check(status().includes("Loading") && !updates().innerText.includes("unavailable"), "premature failure");
    check(recommended().includes("Omits: WAIT Defer") && recommended().includes("Operating Profiles") && recommended().includes("Smart Quick Dial") && recommended().includes("Band Key Mode") && recommended().includes("Adds: Band Up/Down"), "comparison while loading");
    manual("0CB-000003");
    check(updates().innerText.includes("Added 2026-12-11 (build date)"), "loading hid discovery");
    win().history.back();
    await until(() => query() === example && status()?.includes("Loading"), "back while loading");
    const shared = note("Both controls.", "softkey-pages", "bandupdown");
    finish(index(general, shared, note("Page P1/P2.", "softkey-pages"), note("Numbered key.", "softkey-pages"),
      { ...note("Power <img src=x>.", "menu-favorites"), source: "ft-891-firmware-study" },
      { ...note("Voltage.", "voltmeter"), date: "2026-12-11" }));
    await until(() => updates().querySelector("summary"), "loaded changes");
    const titles = tag => Array.from(updates().querySelectorAll(`.decoder-updates > section ${tag}`), h => h.textContent);
    check(titles("h3").join() === "On the build date · 2026-12-12" && updates().innerText.includes("which changes"), "same-day caveat");
    check(titles("h4").join() === "Menu Favorites,Hybrid Soft Keys,Band Up/Down + Hybrid Soft Keys", "group order");
    const text = updates().innerText;
    check(text.includes("Power <img src=x>.") && !updates().querySelector("img") && text.includes("Study") && text.includes("Patches"), "safe sources");
    check(text.includes("Page P1/P2.") && text.includes("Numbered key.") && text.split("Both controls.").length === 2, "missing or repeated notes");
    const disclosure = updates().querySelector("details");
    check(!disclosure.open && !text.includes("All operators.") && disclosure.querySelector("summary").textContent === "General updates (1)", "general disclosure");
    win().history.forward();
    await until(() => query() === "?code=0CB-000003" && titles("h3").length === 2, "forward after loading");
    check(titles("h3")[0] === "After 2026-12-11" && titles("h4").join() === "Band Up/Down,Voltmeter", "later first / single match");
    check(updates().innerText.includes("2026-12-12 · Patches") && !updates().innerText.includes("Numbered key."), "stale notes");
    manual("0CD-000QW3");
    await until(() => status()?.includes("All up to date"), "up-to-date result");
    check(Boolean(updates().querySelector(".decoder-updates .decoder-uptodate")), "celebratory up-to-date card rendered");
    check(!updates().querySelector(".decoder-updates .decoder-period"), "no changelog sections when up to date");

    await fixture(async () => index(general, { ...general, date: "2026-12-11", summary: "Another general note." }), "0CB-000003");
    await until(() => updates().querySelector("summary"), "general only");
    check(!titles("h3").length && updates().querySelectorAll("details").length === 1, "empty mod section or repeated disclosure");
    check(updates().querySelector("summary").textContent === "General updates (2)" && updates().querySelectorAll("details h3").length === 2, "general dates");
    await fixture(async () => index(note("One change.", "voltmeter")));
    await until(() => titles("h4").length === 1, "one note");
    check(!updates().querySelector("details"), "empty disclosure");
    for (const fail of [async () => { throw new Error("offline"); }, async () => new Response(null, { status: 503 }), async () => Response.json({})]) {
      await fixture(fail, "0CB-000010");
      await until(() => status()?.includes("unavailable"), "failed index");
      check(updates().innerText.includes("Conflicts with IF-SHIFT Preserve (retired)") && visible("decode-actions"), "offline conflict / recipe");
    }
    await fixture(() => new Promise(resolve => { finish = resolve; }));
    $("decode-clear").click();
    finish(index(general));
    await new Promise(resolve => win().requestAnimationFrame(resolve));
    check(!updates().childElementCount && !query() && !recommended(), "late response after clear");
    frame.remove();
    await fresh("?code=0CF-004040");
    check($("decode-summary").textContent.includes("Manual SWR Plot (retired)") &&
      !$("decode-actions").querySelector("a"), "historical code decodes without any recipe-transfer links");
    check(recommended().includes("Adds: Manual SWR Plot (retired)") && !recommended().includes("[F]-Shift Layer"), "retired mod comparison");
    await fresh("?code=0CC-000010");
    check($("decode-summary").textContent.includes("IF-SHIFT Preserve (retired)") &&
      $("decode-summary").querySelector('.supersession a[href="./features.html?mod=band-filters"]') &&
      !$("decode-actions").querySelector("a") && $("decode-actions").textContent.includes("IF-SHIFT Preserve (retired)"),
      "retired IF-SHIFT Preserve code decodes with explicit migration link and no transfer links");
    check(recommended().includes("Adds: IF-SHIFT Preserve (retired)") && recommended().includes("Per-Band Filters"), "retired IF-SHIFT comparison");
    await fresh("?code=0CG-00HVWQ");
    check(recommended().includes("This recipe vs. today’s Recommended") && recommended().includes("Per-Mode Soft Keys") &&
      recommended().includes("Omits: WAIT Defer") && recommended().includes("Hybrid Soft Keys"), "recipe compared with current Recommended");
    const served = async pattern => {
      const resource = win().performance.getEntriesByType("resource").find(r => pattern.test(r.name));
      check(resource, `decoder did not load ${pattern}`);
      return import(resource.name);
    };
    const { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } = await served(/\/firmware_distribution\.js\?v=[a-f\d]{16}$/);
    const { encodeBuildCodeV2 } = await served(/\/build_code_v2\.js\?v=[a-f\d]{16}$/);
    const current = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
    manual(encodeBuildCodeV2(current, current.firmware.presets.recommended, true));
    check(recommended().includes("Same operator-facing catalog mods") && recommended().includes("Custom patches aren’t compared") &&
      !/Adds:|Omits:/.test(recommended()), "custom catalog match only");
    manual("0CG-40HZW7");
    check($("decode-summary").innerText.includes("VFO Dial Steps"), "bit-27 vfo-dial-steps decoded");
    manual("?preset=recommended");
    check(!recommended() && visible("decode-result"), "selection without a code");
    await fresh(example);
    check($("decode-input").value === "0CC-000QW3" && $("decode-summary").innerText.includes("9 catalog mods"), "preload");
    manual(" ocb000003+f3ca ");
    check(query() === "?code=0CB-000003%2BF3CA", "manual code");
    await fresh(query());
    const ver = "VER MV01-10 DSP02-05 LCD01-01;";
    await read(ver, "VS2026-12-11,f3ca8bd,0CB-000003,voltmeter,bandupdown;");
    check(query() === full && boardLabels() && $("decode-status").innerText.includes("Read via CAT"), "live report");
    check(recommended().includes("Menu Favorites") && !recommended().includes("Voltmeter"), "CAT comparison");
    await fresh(full);
    check(boardLabels() && $("decode-summary").innerText.includes("MAIN V01-10"), "restored base labels");
    manual("0cc000qw3");
    check(query() === example && !boardLabels(), "stale labels");
    win().history.back();
    await until(() => query() === full && boardLabels(), "back");
    check(recommended().includes("Menu Favorites"), "back restores comparison");
    win().history.forward();
    await until(() => query() === example && !boardLabels(), "forward");
    check(!recommended().includes("Menu Favorites"), "forward replaces comparison");
    await read(ver, "?;");
    check(query() === `?${base}` && !recommended() && !visible("decode-downgrade-warning"), "VER-only URL");
    await read("VER MV01-10 DSP02-08 LCD01-01;", "?;");
    check(visible("decode-downgrade-warning") && /DSP V02-08/.test($("decode-downgrade-warning").textContent), "decoder newer factory DSP warning missing");
    check(Boolean(localStorage.getItem("ft891-newer-factory-radio")), "decoder CAT read did not persist newer-radio warning");
    localStorage.removeItem("ft891-newer-factory-radio");
    await fresh(`?${base}`);
    check(boardLabels() && $("decode-summary").innerText.includes("Base versions only") && !$("decode-actions").children.length, "inferred recipe");
    await read("?;", "?;");
    check(!query() && visible("decode-error") && !visible("decode-result") && !boardLabels(), "failed CAT");
    manual("0CC-000QW3");
    await navigator.locks.request("ft891-flash-uncertain-write", async () => {
      let prompted = false;
      mock(() => { prompted = true; });
      $("btn-decode-cat").click();
      await until(() => visible("decode-error"), "lock contention");
      check(!prompted && !query(), "contended lock");
    });
    let reject;
    mock(() => new Promise((_, fail) => { reject = fail; }));
    $("btn-decode-cat").click();
    await until(() => reject, "deferred port picker");
    manual("0CC-000QW3");
    reject(new Error("late cancellation"));
    await until(() => !$("btn-decode-cat").disabled, "cancel");
    check(query() === example && !visible("decode-error"), "stale CAT");
    const manifest = { schemaVersion: 1, buildCode: "0CB-001040", radioBackup: "private-manifest-sentinel", mods: [
      { id: "key-bus", version: "1.0.0" }, { id: "quick-tune", version: "1.0.0" },
    ] };
    const file = $("decode-manifest-input");
    Object.defineProperty(file, "files", { value: [{ text: async () => JSON.stringify(manifest) }] });
    file.dispatchEvent(new Event("change"));
    await until(() => $("decode-whats-new").textContent.includes("external wattmeter"), "Quick Tune 1.0 manifest evidence");
    check(!query() && !$("decode-result").textContent.includes("private-manifest-sentinel"), "manifest data");
    check(recommended().includes("Omits: Voltmeter") && !recommended().includes("Quick Tune"), "manifest code comparison");
    file.dispatchEvent(new Event("change"));
    manual("?code=0CB-000001");
    await until(() => status() && !status().includes("Loading"), "manifest to link");
    check(query() === "?code=0CB-000001" && !$("decode-whats-new").textContent.includes("external wattmeter"), "stale file evidence");
    $("decode-clear").click();
    check(!query() && !visible("decode-result") && !$("decode-input").value, "clear");
    manual("0CC-000QW3");
    manual("<img src=x>");
    check(!query() && visible("decode-error") && !$("decode-error").querySelector("img") && !visible("decode-result") && !recommended(), "invalid input");
    for (const hash of ["#decode", "#decoder"]) {
      await open(`./flash.html${example}&target=panel&private=1${hash}`);
      await until(() => visible("decode-result"), hash);
      check(query() === example && !win().location.hash, "legacy query");
    }
    manual("0CB-000040");
    check($("decode-summary").textContent.includes("[F]-Shift Layer") &&
      !$("decode-actions").querySelector("a") && $("decode-actions").textContent.includes("Can’t rebuild"), "historical Key Bus identity without rebuild");
    manual("?mods=key-bus,menu-favorites");
    check($("decode-summary").textContent.includes("[F]-Shift Layer") &&
      $("decode-actions").querySelector('a[href^="./simulator.html"]').search === "?mods=menu-favorites", "legacy selection normalizes transfer");
    manual("?code=0CB-800003&target=panel&verified=1");
    const [flash, simulator] = $("decode-actions").children;
    check(simulator.search === "?mods=voltmeter%2Cbandupdown" && simulator.textContent.includes("only") &&
      simulator.textContent.includes("without custom patches"), "simulator subset names omitted custom patches");
    check(flash.search === "?code=0CB-800003&target=panel", "explicit handoff");
    await open(flash.href);
    check($("target-panel").getAttribute("aria-pressed") === "true" && $("chk-dry-run").checked, "flasher target");
    check($("stack-error-banner").textContent.includes("custom") && $("btn-fram-capture").disabled, "missing custom / verification");
    check(!$("chk-skip-cat").checked && !$("chk-confirm-erase").checked, "write choices from URL");
    mock(() => new Promise(() => {}));
    $("btn-fram-verify").click();
    win().location.hash = "#decoder";
    await new Promise(resolve => win().addEventListener("hashchange", resolve, { once: true }));
    check($("link-decode-build").inert && win().location.pathname.endsWith("/flash.html"), "busy redirect");
    await open("./flash.html?preset=stock&target=dsp#fram");
    check($("flash-mode-stock").getAttribute("aria-pressed") === "true", "stock selection");
    await until(() => win().scrollY > 0 && visible("fram-backup-card"), "#fram");
    win().scrollTo({ top: 0, behavior: "instant" });
    win().location.hash = "#backup";
    await until(() => win().scrollY > 0 && visible("fram-backup-card"), "#backup");
    // Auto-populate My Firmware from localStorage when opened without a query string (patched code & stock restore)
    localStorage.setItem("ft891-last-flashed", JSON.stringify({ code: "0CC-000QW3", date: "2026-12-12" }));
    try {
      await open("./decoder.html");
      await until(() => visible("decode-result") && $("decode-input").value === "0CC-000QW3", "last-flashed auto-populate");
      check($("decode-status").textContent.includes("last flash"), "last-flashed status note");
      localStorage.setItem("ft891-last-flashed", JSON.stringify({ versions: { main: "01-10" }, date: "2026-12-15" }));
      await open("./decoder.html");
      await until(() => visible("decode-result") && $("decode-input").value === "V01-10", "last-flashed stock auto-populate");
    } finally {
      localStorage.removeItem("ft891-last-flashed");
    }
    // Snapshot 1 reader fixtures only: no radio or prepared image uses these codes.
    const v2 = "000GG0008V";
    const v2custom = "008GG001GV";
    await fixture(async () => index(
      { ...note("Included revision.", "menu-favorites"), distributionRevision: 1 },
      { ...note("Later revision.", "menu-favorites"), distributionRevision: 2 },
      note("No inclusion revision.", "menu-favorites")), v2);
    await until(() => updates().textContent.includes("Distribution 2"), "v2 revision-tagged changelog");
    check(updates().textContent.includes("After distribution 1") && updates().textContent.includes("Later revision.") &&
      !/Included revision\.|No inclusion revision\.|On the build date/.test(updates().textContent), "v2 changelog treated revision as a date");
    check(!visible("decode-critical-advisory"), "normal later updates must not show critical banner");

    // Critical-fix advisory banner: shown for affected v2 builds (Dist 18 with cessb),
    // hidden for unaffected Dist 16 cessb build and builds without cessb; pill shown in What's new.
    const dist18Cessb = "08JMKFY2M1";
    const criticalNote = {
      date: "2026-12-25",
      section: "Fixed",
      source: "ft-891-patches",
      summary: "Fixed CESSB TX freeze introduced in Distributions 17-18.",
      mods: ["cessb"],
      distributionRevision: 19,
      severity: "critical",
      affectsDistributions: [17, 18],
    };
    await fixture(async () => index(criticalNote), dist18Cessb);
    await until(() => visible("decode-critical-advisory"), "critical advisory banner on Dist 18 cessb");
    const banner = $("decode-critical-advisory");
    check(banner.getAttribute("role") === "alert", "critical banner has role=alert");
    check(banner.textContent.includes("Critical firmware update recommended") &&
      banner.textContent.includes("CESSB") &&
      banner.textContent.includes("Fixed CESSB TX freeze introduced in Distributions 17-18."),
      "critical banner names affected mod and summary");
    check(banner.querySelector('a[href^="./flash.html"]') &&
      banner.querySelector('a[href="./changelog.html#dist-19"]'),
      "critical banner links to flasher and dist-19 changelog");
    check(Boolean(updates().querySelector(".decoder-notes .decoder-critical-pill")),
      "What's new renders Critical fix pill on critical note");

    // Dist 17 with cessb is affected and non-transferable -> banner links cleanly to ./flash.html.
    const dist16RegUrl = win().performance.getEntriesByType("resource").find(r => /\/firmware_distribution\.js\?v=[a-f\d]{16}$/.test(r.name));
    const dist16CodecUrl = win().performance.getEntriesByType("resource").find(r => /\/build_code_v2\.js\?v=[a-f\d]{16}$/.test(r.name));
    const { lookupFirmwareDistribution: lookupFixtureDist } = await import(dist16RegUrl.name);
    const { encodeBuildCodeV2: encodeFixtureV2 } = await import(dist16CodecUrl.name);
    const dist17CessbCode = encodeFixtureV2(lookupFixtureDist(17), ["cessb"]);
    manual(dist17CessbCode);
    await until(() => visible("decode-critical-advisory") && $("decode-critical-advisory").textContent.includes("Distribution 17"),
      "critical advisory banner on Dist 17 cessb");
    check(Boolean($("decode-critical-advisory").querySelector('a[href="./flash.html"]')),
      "non-transferable affected build banner links to ./flash.html");

    // Dist 16 with cessb is outside affectsDistributions [17, 18] -> no top banner.
    const dist16CessbCode = encodeFixtureV2(lookupFixtureDist(16), ["cessb"]);
    manual(dist16CessbCode);
    await until(() => updates().textContent.includes("Distribution 19"), "Dist 16 cessb loaded");
    check(!visible("decode-critical-advisory"), "Dist 16 cessb must not show critical banner");

    // Dist 18 without cessb -> no top banner.
    const dist18NoCessbCode = encodeFixtureV2(lookupFixtureDist(18), lookupFixtureDist(18).firmware.presets.recommended);
    manual(dist18NoCessbCode);
    await until(() => status() && !status().includes("Loading"), "Dist 18 without cessb loaded");
    check(!visible("decode-critical-advisory"), "Dist 18 without cessb must not show critical banner");

    // Clearing while a critical advisory fetch is in flight must never flash the banner.
    let resolveLateCritical;
    await fixture(() => new Promise(resolve => { resolveLateCritical = resolve; }), dist18Cessb);
    $("decode-clear").click();
    resolveLateCritical(index(criticalNote));
    await new Promise(resolve => win().requestAnimationFrame(resolve));
    check(!visible("decode-critical-advisory"), "stale critical fetch after clear must stay hidden");
    await fresh(`?code=${v2}%2BF3CA`);
    const summary = () => $("decode-summary").textContent;
    const decoderActions = () => $("decode-actions");
    check(summary().includes("Distribution 1 · Commit +F3CA") && summary().includes("Menu Favorites") &&
      !summary().includes("Built "), "v2 code invents a date or loses a choice");
    const registryUrl = win().performance.getEntriesByType("resource").find(r => /\/firmware_distribution\.js\?v=[a-f\d]{16}$/.test(r.name));
    check(registryUrl, "decoder did not load the keyed distribution registry");
    const realV2Date = "2026-12-16";
    await read(ver, `VS${realV2Date},f3ca8bd,${v2},key-bus,menu-favorites;`);
    check(summary().includes(`Built ${realV2Date}`) && query().includes(`code=${v2}%2BF3CA`) && !query().includes(realV2Date), "v2 CAT/share dates");
    manual(`VS${realV2Date},0000000,${v2custom},key-bus,...,custom;`);
    check(summary().includes("Panadapter") && summary().includes("Includes custom patches"), "v2 truncated CAT selection");
    check(!decoderActions().querySelector("a") && decoderActions().textContent.includes("readable, but automatic transfer is unavailable"), "old v2 still transfers");
    const currentCode = encodeBuildCodeV2(current, ["menu-favorites", "scope"], true);
    manual(encodeBuildCodeV2(current, current.firmware.presets.recommended, false));
    await until(() => status()?.includes("All up to date"), "latest v2 up-to-date result");
    check(Boolean(updates().querySelector(".decoder-updates .decoder-uptodate")), "latest v2 up-to-date card");
    check(updates().textContent.includes(`Distribution ${FIRMWARE_DISTRIBUTION.revision}`), "latest v2 distribution mention");
    const dist7ModeSelect = lookupFirmwareDistribution(7).versions["mode-select"];
    const currentModeSelect = current.versions["mode-select"];
    manual("032GG0000H");
    await until(() => updates().textContent.includes(`${dist7ModeSelect} → ${currentModeSelect}`), "dist 7 version diff");
    check(updates().textContent.includes("Shared framework updates"), "dist 7 collapsed shared framework updates");
    check(updates().textContent.includes("New mods since distribution 7") && updates().textContent.includes("Recommended"), "dist 7 new mods with summaries");
    manual(`VS${realV2Date},f3ca8bd,${currentCode},key-bus,...,custom;`);
    const action = decoderActions().querySelector('a[href^="./simulator.html"]');
    check(action.search === "?mods=menu-favorites" && action.textContent.includes("only") &&
      action.textContent.includes("DSP-FFT Panadapter") && action.textContent.includes("custom patches"),
      "v2 simulator subset names omitted Panadapter and custom patches");
    const handoff = decoderActions().querySelector('a[href^="./flash.html"]').href;
    await open(handoff);
    check($("build-code-display").dataset.buildCode === `${currentCode}+F3CA` &&
      $("stack-error-banner").textContent.includes("custom") && $("btn-download-bin").disabled,
      "v2 handoff failed to keep the source suffix or custom upload guard");
    await open(`./features.html?code=${currentCode}%2BF3CA&view=manual`);
    check($("pack-dock-flash").search === `?code=${currentCode}%2BF3CA` && $("pack-dock-sim").search === "?mods=menu-favorites",
      "v2 Features loses the recipe or its simulator handoff");
    await open("./decoder.html");
    const distribution = { revision: 1, snapshotSha256: lookupFirmwareDistribution(1).snapshotSha256 };
    const receipt = { schemaVersion: 1, buildCode: v2, buildDate: realV2Date, distribution,
      customPatchesIncluded: false, mods: ["key-bus", "menu-favorites"] };
    const load = manifest => {
      const { DataTransfer, Event, File } = win();
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify(manifest)], "synthetic-manifest.json"));
      $("decode-manifest-input").files = transfer.files;
      $("decode-manifest-input").dispatchEvent(new Event("change"));
    };
    load(receipt);
    await until(() => summary().includes(`Distribution 1 · Built ${realV2Date}`), "v2 manifest");
    check(!query(), "v2 manifest was shared");
    load({ ...receipt, distribution: { ...distribution, snapshotSha256: "a".repeat(64) } });
    await until(() => visible("decode-error") && $("decode-error").textContent.includes("digest"), "v2 manifest digest");
    manual("0R2GG0000F");
    check(visible("decode-error") && $("decode-error").textContent.includes("Missing firmware distribution 49") && !query(), "missing history");
    manual("000GG0008W");
    check(visible("decode-error") && $("decode-error").textContent.includes("checksum") && !query(), "corrupt word");
    return "Decoder v1 and v2 browser checks passed";
  } finally { frame.remove(); }
})();
