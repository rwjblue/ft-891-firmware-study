// agent-browser eval --stdin < tests/presets_browser.js on a disposable loopback origin.
(async () => {
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  const prefix = "ft891-button-preset-v1:";
  const portablePrefix = "ft891-portable-preset-v2:";
  check(location.hostname === "127.0.0.1" && !Object.keys(localStorage).some(key => key.startsWith(prefix) || key.startsWith(portablePrefix)),
    "Use a clean loopback origin");
  const frame = document.createElement("iframe");
  frame.style.border = "0";
  frame.height = "850";
  const win = () => frame.contentWindow;
  const $ = id => frame.contentDocument.getElementById(id);
  const click = id => $(id).click();
  const set = (id, value) => {
    const field = $(id);
    field.value = value;
    field.dispatchEvent(new Event(field.tagName === "SELECT" ? "change" : "input"));
  };
  const open = async (width, path = "./presets.html") => {
    frame.width = String(width);
    await new Promise(resolve => {
      frame.onload = resolve;
      frame.src = path;
      if (!frame.isConnected) document.body.append(frame);
    });
    await frame.contentDocument.fonts.ready;
    const failed = win().performance.getEntriesByType("resource")
      .filter(r => new URL(r.name).origin === location.origin && (r.responseStatus === 0 || r.responseStatus >= 400))
      .map(r => `${new URL(r.name).pathname} (${r.responseStatus})`);
    check(!failed.length, `presets.html resource load failed: ${failed.join(", ")}`);
    check($("draft-title").textContent, "presets.js did not initialize");
    check(win().innerWidth === width, `viewport: ${width}`);
    win().confirm = () => false;
  };
  const cells = () => [...$("layout-keys").querySelectorAll("button")];
  const cell = id => cells().find(button => button.value === id);
  const choice = value => $("picker-results").querySelector(`[value="${value}"]`);
  const panel = name => $("preset-panel").querySelector('[value="' + name + '"]');
  const page = () => $("preset-panel").querySelector('.preset-panel-pages:not([hidden]) [aria-current="true"]')?.textContent;
  const previewed = () => cells().filter(button => button.hasAttribute("data-preview")).map(button => button.value).join();
  const canBrowse = () => Boolean($("picker-category").querySelector('[value="browse"]'));
  const menuRow = id => $("menu-results").querySelector(`[data-menu-id="${id}"]`);
  const menuRead = id => menuRow(id)?.querySelector("button");
  const includeMenu = id => menuRow(id)?.querySelector('[type="checkbox"]');
  const assign = (id, value) => {
    cell(id).click();
    check($("shortcut-picker").open && choice(value), "available: " + value);
    choice(value).click();
    check(!$("shortcut-picker").open && frame.contentDocument.activeElement === cell(id), "focus returns after assignment");
  };
  const layout = (width, count) => {
    check(frame.contentDocument.documentElement.scrollWidth <= width, `overflow: ${width}`);
    check(cells().length === count, "expected " + count + " cells, saw " + cells().length);
    for (const key of cells()) {
      check(key.offsetWidth >= 44 && key.offsetHeight >= 44 && key.scrollWidth <= key.clientWidth, "clipped or small key: " + key.value);
    }
  };
  const upload = async content => {
    const files = new DataTransfer();
    files.items.add(new File([content], "fixture.json", { type: "application/json" }));
    $("preset-file").files = files.files;
    $("preset-error").textContent = $("preset-status").textContent = "";
    $("preset-file").dispatchEvent(new Event("change"));
    for (let n = 0; n < 100; n++) {
      if ($("preset-error").textContent || $("preset-status").textContent) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("Import did not finish");
  };
  const exported = async slug => {
    let url, filename;
    win().HTMLAnchorElement.prototype.click = function () { url = this.href; filename = this.download; };
    click("preset-export");
    check(url?.startsWith("blob:"), "local JSON download");
    if (slug) {
      const today = new Date().toLocaleDateString("sv-SE");
      check(filename === today + "-" + slug + ".json", "dated download: " + filename);
    }
    const response = await fetch(url);
    check(response.headers.get("Content-Type") === "application/json", "JSON download MIME type");
    const payload = await response.json();
    check(payload.$schema === schema(payload.protocolVersion), "every download has its version's canonical schema hint");
    return payload;
  };
  const schema = version => `https://ft891.n1rwj.com/schemas/ft-891-preset-v${version}.json`;
  const favorite = { type: "menu", id: "16-03" };
  const cw = { $schema: schema(1), protocolVersion: 1, radio: "FT-891", name: "Quick access to CW power", configuration: { favorites: { B: favorite } } };
  const v2 = { $schema: schema(2), protocolVersion: 2, radio: "FT-891", name: "Portable CW", configuration: {
    buttons: cw.configuration, menuSettings: { "16-03": 10 },
  } };
  const synthetic = () => {
    const bytes = new Uint8Array(32768).fill(255);
    bytes.set([165, 90, 165, 90], 2);
    bytes[10] = 1;
    bytes.set([10, 3, 36, 254], 0x16e);
    bytes.set([77, 255, 10, 3, 36, 1, 2, 3, 4, 5, 6, 7, 8, 9], 0x5600);
    bytes.set([70, 0, 134, 202, 77, 202, 154, 80, 1, 1, 2, 3, 4, 5, 6], 0x5800);
    bytes.set([77, 5, 161, 94], 0x5b94);
    bytes.set(new TextEncoder().encode("private-canary"), 0x200);
    return bytes;
  };
  const choose = (content, read) => {
    const files = new DataTransfer();
    files.items.add(new File([content], "private-canary.bin"));
    const input = $("backup-file");
    input.files = files.files;
    if (read) input.files[0].arrayBuffer = read;
    input.dispatchEvent(new Event("change"));
    check(!input.files.length, "release selected file");
  };
  const option = id => $("backup-choices").querySelector(`[value="${id}"]`);
  const inspect = async () => {
    choose(synthetic());
    for (let n = 0; n < 100; n++) {
      if (!$("backup-review").hidden) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error("No backup preview");
  };
  const backup = async width => {
    await open(width);
    let calls = 0;
    const blocked = () => { calls++; throw new Error("Unexpected I/O"); };
    win().fetch = win().XMLHttpRequest = win().WebSocket = win().navigator.sendBeacon = blocked;
    if ("serial" in win().navigator) Object.defineProperty(win().navigator, "serial", { value: { requestPort: blocked } });
    const before = JSON.stringify(localStorage);
    const resources = () => win().performance.getEntriesByType("resource").length;
    const count = resources();
    set("preset-name", "Do not discard");
    await inspect();
    check($("backup-use").disabled && $("backup-choices").querySelectorAll('input[type="checkbox"]').length === 25 &&
      $("backup-choices").querySelectorAll("fieldset.backup-group").length === 5 &&
      !option("MULTI,NORMAL") && option("MULTI,SHIFT"), "editable backup choices grouped by source");
    const pagesToggle = $("backup-choices").querySelector('[data-backup-owner="pages"] button');
    const modesToggle = $("backup-choices").querySelector('[data-backup-owner="modes"] button');
    pagesToggle.click();
    check(!$("backup-use").disabled && pagesToggle.textContent === "Clear group" &&
      pagesToggle.getAttribute("aria-label").startsWith("Clear ") && option("PAGES,P2C").checked, "Select all selects a backup source");
    modesToggle.click();
    check(!$("backup-use").disabled && pagesToggle.getAttribute("aria-label").startsWith("Select all ") &&
      modesToggle.getAttribute("aria-label").startsWith("Clear ") && !option("PAGES,P2C").checked && option("MODEKEYS,CWA").checked, "Selecting another A/B/C group switches cleanly");
    modesToggle.click();
    check($("backup-use").disabled && modesToggle.getAttribute("aria-label").startsWith("Select all ") && !option("MODEKEYS,CWA").checked, "Clear group unchecks the group");
    check($("backup-review").innerText.includes("can transmit") && !frame.contentDocument.body.innerText.includes("private-canary"), "safe labels");
    check(frame.contentDocument.documentElement.scrollWidth <= width, "backup preview fits");
    option("PAGES,P2C").click();
    for (const other of ["MODEKEYS,CWA", "KEYS,A"]) {
      option(other).click();
      check($("backup-use").disabled && $("backup-status").textContent.includes("only one"), "no mixed sources");
      option(other).click();
    }
    option("FAV,B").click();
    click("backup-use"); // Decline discard.
    check($("preset-name").value === "Do not discard" && option("FAV,B").checked, "protect unsaved edits");
    win().confirm = () => true;
    click("backup-use");
    check($("backup-review").hidden && $("draft-title").textContent.startsWith("Unsaved") &&
      frame.contentDocument.activeElement === $("preset-name"), "unsaved draft with name focus");
    const expected = { ...cw, name: "My button layout", configuration: { ...cw.configuration, pages: { P2C: { type: "tool", id: "QTUNE" } } } };
    check(JSON.stringify(await exported()) === JSON.stringify(expected), "only selected portable shortcuts");
    await upload(JSON.stringify(expected));
    check(cell("PAGES,P2C").innerText.includes("Quick Tune"), "ordinary JSON round trip");
    let release;
    const delayed = () => choose(synthetic(), () => new Promise(resolve => { release = resolve; }));
    delayed();
    set("preset-name", "New edit");
    release(synthetic().buffer);
    await Promise.resolve();
    check($("backup-review").hidden && $("preset-name").value === "New edit", "edit cancels pending read");
    delayed();
    click("backup-cancel");
    release(synthetic().buffer);
    await Promise.resolve();
    check($("backup-review").hidden && $("backup-status").textContent.includes("Cancelled"), "cancel during read");
    delayed();
    choose(new Uint8Array(32769), blocked);
    release(synthetic().buffer);
    await Promise.resolve();
    check($("backup-review").hidden && $("backup-status").textContent.includes("32 KiB"), "reject size before reading, ignore older result");
    await inspect();
    choose(synthetic(), async () => { throw new Error("private-canary"); });
    await new Promise(resolve => setTimeout(resolve, 0));
    check($("backup-review").hidden && $("backup-status").textContent.includes("unchanged") &&
      !$("backup-status").textContent.includes("private-canary"), "generic read error clears prior preview");
    await inspect();
    $("backup-file").dispatchEvent(new Event("cancel"));
    check($("backup-review").hidden && $("backup-use").disabled, "chooser cancel clears choices");
    check(!calls && count === resources() && JSON.stringify(localStorage) === before, "no backup requests, connections or storage");
  };
  const portable = async width => {
    await open(width);
    let calls = 0;
    const blocked = () => { calls++; throw new Error("Unexpected I/O"); };
    win().fetch = win().XMLHttpRequest = win().WebSocket = blocked;
    if ("serial" in win().navigator) Object.defineProperty(win().navigator, "serial", { value: { requestPort: blocked } });
    const before = JSON.stringify(localStorage);
    const resources = win().performance.getEntriesByType("resource").length;
    set("preset-name", v2.name);
    set("menu-filter", "0404");
    const beacon = $("menu-desired-04-04");
    check(beacon?.tagName === "SELECT" && beacon.getAttribute("aria-label").includes("(s)"), "indexed beacon offers allowed seconds");
    set("menu-desired-04-04", "241");
    check(beacon.value === "" && includeMenu("04-04").disabled, "indexed beacon has no option for the raw CAT index");
    set("menu-desired-04-04", "270");
    check(beacon.getAttribute("aria-invalid") === "false" && !includeMenu("04-04").disabled, "indexed beacon accepts displayed seconds");
    set("menu-filter", "keyer");
    const keyer = $("menu-desired-04-01");
    check(keyer?.tagName === "SELECT" && keyer.value === "" && includeMenu("04-01").disabled, "typed enum starts blank and excluded");
    set("menu-desired-04-01", "ELEKEY-B"); // Intentional edit, still excluded.
    set("menu-filter", "cw power");
    const power = $("menu-desired-16-03");
    check(power.type === "number" && power.min === "5" && power.max === "100" && power.step === "1" &&
      power.getAttribute("aria-label").includes("(W)") && power.value === "" && includeMenu("16-03").disabled,
      "power input offers watts and does not assume a value");
    set("menu-desired-16-03", "10");
    check(!includeMenu("16-03").checked && $("preset-format").textContent.includes("v1"), "typing does not include a row or change file version");
    includeMenu("16-03").click();
    check($("preset-format").textContent.includes("1 menu setting included"), "explicit inclusion updates sparse count and format");
    set("menu-filter", "");
    $("menu-only-included").click();
    check($("menu-count").textContent === "1 match" && Boolean(menuRow("16-03")) && !menuRow("04-01"), "Included only filter shows checked rows");
    $("menu-chip-mods").click();
    check($("menu-count").textContent === "29 matches" && Boolean(menuRow("19-05")) && Boolean(menuRow("19-20")) && Boolean(menuRow("19-27")) && !menuRow("16-03"), "19-xx MODS chip filters to Group 19 rows");
    $("menu-chip-all").click();
    check($("menu-count").textContent === "188 matches", "All chip restores all stock and Group 19 rows");
    $("menu-only-included").click();
    check($("menu-count").textContent === "1 match" && Boolean(menuRow("16-03")), "Included only chip toggles on");
    $("menu-only-included").click();
    check($("menu-count").textContent === "188 matches", "Clearing Included only restores all stock and Group 19 rows");
    set("menu-filter", "19-05");
    check($("menu-count").textContent === "1 match" && Boolean(menuRow("19-05")), "Group 19 MODS row is searchable offline");
    set("menu-filter", "");
    set("menu-filter", "cw power");
    const menuOnly = { ...v2, configuration: { menuSettings: v2.configuration.menuSettings } };
    check(JSON.stringify(await exported("portable-cw")) === JSON.stringify(menuOnly), "one selected menu row only, no buttons or excluded desired values");
    set("menu-filter", "04-04");
    includeMenu("04-04").click();
    check((await exported()).configuration.menuSettings["04-04"] === 270, "indexed setting exports numeric seconds, not CAT index or text");
    includeMenu("04-04").click();
    set("menu-filter", "cw power");
    set("menu-desired-16-03", "101");
    check($("menu-desired-16-03").getAttribute("aria-invalid") === "true" && includeMenu("16-03").checked, "invalid included value is flagged, not dropped");
    set("menu-filter", "keyer");
    check($("menu-desired-04-01").value === "ELEKEY-B" && !includeMenu("04-01").checked, "search preserves unchecked edits separately");
    click("preset-export");
    check($("preset-error").textContent.includes("16-03") && frame.contentDocument.activeElement === $("menu-desired-16-03"),
      "invalid included value blocks export and reveals the row even through a search filter");
    set("menu-desired-16-03", "10");
    assign("FAV,B", "menu:16-03");
    const mixed = await exported();
    check(JSON.stringify(mixed.configuration.buttons) === JSON.stringify(v2.configuration.buttons) &&
      JSON.stringify(mixed.configuration.menuSettings) === JSON.stringify(v2.configuration.menuSettings), "shortcut and desired value stay independent");
    win().confirm = () => true;
    await upload(JSON.stringify(menuOnly));
    check(frame.contentDocument.activeElement === $("menu-filter") && $("menu-desired-16-03").value === "10" && includeMenu("16-03").checked &&
      JSON.stringify(await exported()) === JSON.stringify(menuOnly), "menu-only round trip opens in menu search");
    await upload(JSON.stringify(mixed));
    const justButtons = () => exported().then(file => file.protocolVersion === 2 && !file.configuration.menuSettings &&
      JSON.stringify(file.configuration.buttons) === JSON.stringify(v2.configuration.buttons));
    includeMenu("16-03").click();
    check($("menu-desired-16-03").value === "10" && await justButtons(), "unchecking preserves desired value but exports only nested buttons");
    await upload(JSON.stringify(await exported()));
    check(await justButtons() && $("menu-desired-16-03").value === "", "v2 nested buttons-only round trip does not restore omitted rows");
    await upload(JSON.stringify(v2));
    for (const menuSettings of [{ "16-03": "010" }, { "04-01": "elekey-b" }, { "04-04": 241 }, { "05-06": 1 }, { "99-99": 1 }]) {
      await upload(JSON.stringify({ ...v2, configuration: { ...v2.configuration, menuSettings } }));
      check($("preset-error").textContent.includes("unchanged") && JSON.stringify(await exported()) === JSON.stringify(v2),
        "invalid menu setting rejects the whole file atomically");
    }
    check(!calls && resources === win().performance.getEntriesByType("resource").length && JSON.stringify(localStorage) === before &&
      frame.contentDocument.documentElement.scrollWidth <= width, "editing, import and export need no network, storage or radio and fit the viewport");
    click("preset-save");
    const key = portablePrefix + v2.name;
    check(JSON.stringify(JSON.parse(localStorage.getItem(key))) === JSON.stringify(v2), "v2 save stores complete canonical JSON");
    click("preset-new");
    $("preset-saved").value = key;
    click("preset-open");
    check(JSON.stringify(await exported()) === JSON.stringify(v2), "saved v2 reopens as v2");
    click("preset-delete");
    check($("layout-group").value === "hybrid", "portable drafts use the Hybrid layout default");
    assign("MODEKEYS,CWA", "menu:04-01");
    assign("PAGES,P2C", "function:WIDTH");
    const hybrid = (await exported()).configuration;
    check(hybrid.buttons.modes.CWA.id === "04-01" && hybrid.buttons.pages.P2C.id === "WIDTH" &&
      hybrid.menuSettings["16-03"] === 10, "Hybrid mode and Page 2 bindings coexist with portable settings");
    set("layout-group", "plain");
    check(JSON.stringify(await exported()) === JSON.stringify(v2), "changing the incompatible layout removes only A/B/C banks");
    const { $schema, ...legacy } = cw;
    legacy.configuration = { ...legacy.configuration, multi: { NORMAL: favorite } };
    await upload(JSON.stringify(legacy));
    check($("menu-desired-16-03").disabled && includeMenu("16-03").disabled && $("menu-inclusion-note").textContent.includes("plain MULTI"), "legacy loss is not offered");
    check(JSON.stringify(await exported()) === JSON.stringify({ $schema, ...legacy }), "v1 download adds its schema and keeps NORMAL");
  };
  const connected = async width => {
    await open(width);
    const reads = [...$("menu-results").querySelectorAll("button")];
    check($("menu-results").children.length === 188 && reads.length === 180 && reads.every(button => button.disabled),
      `188-row catalog has 180 eligible reads, disabled offline (saw ${$("menu-results").children.length} rows, ${reads.length} read buttons)`);
    set("menu-filter", "sideband");
    check(menuRow("11-07") && !menuRow("04-01") && frame.contentDocument.documentElement.scrollWidth <= width, "menu search by meaning fits");
    set("menu-filter", "17-01");
    check($("menu-count").textContent === "1 match" && menuRow("17-01").textContent.includes("Excluded") && !menuRead("17-01"),
      "destructive menu reference only");
    set("menu-filter", "1603");
    check($("menu-count").textContent === "1 match" && menuRead("16-03").disabled, "menu search by number");
    if (!("serial" in win().navigator)) {
      check($("radio-connect").disabled && $("radio-setup").hidden && $("usb-controls").hidden &&
        $("radio-connected").hidden && $("connect-intro").textContent.includes("Web Serial") &&
        $("menu-preview").disabled && $("menu-apply").disabled && $("menu-review").hidden, "offline fallback");
      return;
    }
    const until = async (test, label) => {
      for (let n = 0; n < 300; n++) {
        if (test()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(`${label}: ${$("radio-status").textContent} ${$("radio-error").textContent}`);
    };
    const commands = [];
    const keys = { "FAV,A": "FUNC:10", "FAV,B": "MENU:1601", "FAV,C": "FUNC:36",
      "MODEKEYS,DATAA": "FUNC:00", "MODEKEYS,FMC": "FUNC:19", "PAGES,P2C": "PAGE:MODS", "MULTI,SHIFT": "MENU:1601" };
    const sparse = ["FK01C,00,PAGES,020,01;", "FK01C,01,MODEKEYS,840,02;", "FK01C,02,MULTI,002,03;", "FK01C,03,END;"];
    const recommended = ["FK01C,00,FAV,007,01;", "FK01C,01,PAGES,03F,02;", "FK01C,02,MULTI,003,03;", "FK01C,03,END;"];
    Object.assign(keys, { "PAGES,P1A": "FUNC:07", "PAGES,P1B": "FUNC:08", "PAGES,P1C": "FUNC:13",
      "PAGES,P2A": "FUNC:10", "PAGES,P2B": "FUNC:15", "MULTI,NORMAL": "FUNC:10" });
    let full = false;
    let mixed = false, deny = false, edit = false, interrupt = false;
    const mods = ["PAGE:MODS,Y,001", "TOOL:QTUNE,Y,002", "TOOL:SWEEP,Y,003", "TOOL:PROFL,N,004", "TOOL:PLOT,N,005", "TOOL:NEW,Y,006", "END"];
    const writes = () => commands.filter(cmd => cmd.startsWith("FK01W"));
    let closed = false, requests = 0, stock = false, invalid = false, uncertain = false, port;
    let verReply = "VER MV01-10 DSP02-05 LCD01-01;", vsReply = "?;";
    let menuReply = "EX1603050;", bfoReply = "EX11072;", editMenuReview = false;
    const guards = ["ID;", "AI;", "TS;", "TX;"];
    const menuWrites = () => commands.filter(cmd => /^EX\d{4}[^;]+;$/.test(cmd));
    const requestPort = async () => {
      requests++;
      let input;
      return port = Object.assign(new EventTarget(), {
        async open(options) { check(options.baudRate === 4800 && options.stopBits === 2, "CAT settings"); },
        readable: new ReadableStream({ start(c) { input = c; } }),
        writable: new WritableStream({ write(bytes) {
          const cmd = new TextDecoder().decode(bytes);
          commands.push(cmd);
          const [op, resource, slot, value] = cmd.slice(0, -1).split(",");
          const key = `${resource},${slot}`;
          let reply = { "AI;": "AI0;", "TX;": "TX0;", "ID;": invalid ? "ID0651;" : "ID0650;", "VERAH065H;": verReply, "VS;": vsReply, "EX1603;": menuReply,
            "TS;": "TS0;", "EX1107;": bfoReply, "EX0401;": "EX04013;",
            "FK01C,00;": stock ? "?;" : "FK01C,00,FAV,007,01;", "FK01C,01;": "FK01C,01,END;" }[cmd];
          if (cmd === "EX1107;" && editMenuReview) set("preset-name", "Edited during Menu review");
          if (cmd === "EX11070;") { bfoReply = cmd; return; }
          if (cmd === "EX1603010;") { menuReply = cmd; return; }
          if (full && op === "FK01C") reply = recommended[Number(resource)];
          if (mixed && op === "FK01C") reply = sparse[Number(resource)];
          if (op === "FK01A") {
            if (interrupt) return click("radio-disconnect");
            reply = `${cmd.slice(0, -1)},${key === "PAGES,P2C" ? mods[Number(value)] : "END"};`;
          }
          if (op === "FK01Q") {
            reply = cmd.slice(0, -1) + (deny && resource === "MULTI" ? ",N;" : ",Y;");
            if (edit) set("preset-name", "Edited during preview");
          }
          if (op === "FK01W") keys[key] = value;
          if (op === "FK01R" || op === "FK01W") reply = `FK01V,${key},${keys[key]};`;
          if (uncertain && op === "FK01W") reply = "FK02V,INVALID;";
          check(reply, `unexpected command: ${cmd}`);
          input.enqueue(new TextEncoder().encode(reply));
        } }),
        async close() { closed = true; },
      });
    };
    Object.defineProperty(win().navigator, "serial", { configurable: true, value: { requestPort } });
    set("radio-baud", "4800");
    const connect = async (button = "compare-start") => {
      if ($("usb-options").hidden) click("radio-setup");
      check($("radio-baud").offsetWidth <= 140 && $("radio-baud").offsetHeight >= 44, "compact baud selector");
      click("radio-connect");
      await until(() => $("compare-dialog").open || !$("radio-connected").hidden, "connect");
      if ($("compare-dialog").open) click(button);
      await until(() => !$("radio-connected").hidden && !$("preset-editor").inert, "connected grid");
    };
    const disconnect = async () => {
      click("radio-disconnect");
      await until(() => !$("radio-connect").disabled, "disconnect");
    };
    const review = async () => {
      click("radio-preview");
      await until(() => !$("radio-apply").disabled, "verified preview");
    };
    await connect();
    layout(width, 3);
    check($("layout-layers").hidden && $("layout-help").textContent.includes("Shift Favorites"), "single-layer FAV radio hides layer bar and explains Hold [F]");
    check(!writes().length && requests === 1 && $("radio-apply").disabled && $("radio-preview").disabled, "no automatic writes or example");
    check(!commands.some(cmd => /^(FK01A|EX)/.test(cmd)) && $("layout-options").hidden, "no eager walks, menu reads or layout choices");
    check(cell("FAV,B").textContent.includes("16-01") && !cell("KEYS,A"), "reported shortcuts populate directly");
    const beforeRead = commands.length;
    menuRead("16-03").click();
    await until(() => menuRow("16-03").textContent.includes("Last read: 50 W"), "modified menu read");
    check(frame.contentDocument.activeElement === menuRead("16-03") && !$("radio-connected").hidden &&
      commands.slice(beforeRead).join() === "AI;,TX;,EX1603;", "read one menu value without disturbing FK session");
    const snapshot = await exported();
    check(snapshot.configuration.favorites.A.id === "WIDTH" && snapshot.configuration.favorites.B.id === "16-01" &&
      snapshot.configuration.favorites.C.id === "TONEDCS", "automatic full snapshot");
    cell("FAV,B").click();
    set("picker-category", "browse");
    await until(() => $("mods-status").textContent.includes("No MODS"), "empty Favorites list");
    check(commands.at(-1) === "FK01A,FAV,B,000;", "empty at zero");
    click("picker-close");
    const lock = "ft891-flash-uncertain-write";
    await navigator.locks.request(lock, { ifAvailable: true }, held => check(!held, "lock held through preview"));
    assign("FAV,B", "menu:16-03");
    cell("FAV,B").click();
    click("layout-omit");
    check($("radio-preview").disabled && !writes().length, "undo is local");
    assign("FAV,B", "menu:16-03");
    await review();
    const diff = $("radio-keys").innerText;
    check(["F+B", "Radio: 16-01", "Preset: 16-03"].every(label => diff.includes(label)) && !diff.includes("F+A"), "one diff: " + diff);
    click("radio-apply");
    check(!writes().length && $("radio-status").textContent.includes("Cancelled"), "decline confirmation");
    const beforeBackup = commands.length;
    await inspect();
    check($("radio-apply").disabled, "opening a backup invalidates preview");
    option("FAV,B").click();
    win().confirm = () => true;
    click("backup-use");
    check($("radio-apply").disabled && commands.length === beforeBackup && requests === 1, "adoption does not contact peer");
    await review();
    set("preset-name", "My CW preset");
    check($("radio-apply").disabled, "editing invalidates preview");
    keys["FAV,B"] = "MENU:0401";
    click("radio-preview");
    await until(() => $("radio-error").textContent.includes("conflict"), "stale panel edit");
    check(!writes().length && $("radio-apply").disabled, "conflict blocks write");
    keys["FAV,B"] = "MENU:1601";
    keys["FAV,A"] = "FUNC:09";
    await review();
    check((await exported()).configuration.favorites.A.id === "SHIFT", "fresh untouched slot retained");
    win().confirm = text => text.includes("F+B: 16-01") && text.includes("16-03");
    click("radio-apply");
    await until(() => $("radio-status").textContent.includes("Verified: F+B"), "verify");
    check(commands.at(-1) === "FK01R,FAV,B;" && $("radio-preview").disabled && writes().join() === "FK01W,FAV,B,MENU:1603;", "only one write, verified");
    win().confirm = () => true;
    set("preset-name", "Radio snapshot");
    click("preset-save");
    check(localStorage.getItem(prefix + "Radio snapshot"), "named portable snapshot");
    localStorage.removeItem(prefix + "Radio snapshot");
    await upload(JSON.stringify({ ...cw, configuration: { ...cw.configuration, plain: { A: favorite } } }));
    check($("preset-error").textContent.includes("Global A") && $("radio-apply").disabled && writes().length === 1, "incompatible button layout blocked");
    const beforePortableImport = commands.length;
    const beforePortableDraft = JSON.stringify(await exported());
    await upload(JSON.stringify(v2));
    check($("preset-error").textContent.includes("Disconnect") && commands.length === beforePortableImport &&
      JSON.stringify(await exported()) === beforePortableDraft && $("radio-apply").disabled, "mixed v2 import cannot partially enter a live FK session");
    await disconnect();
    check(menuRead("16-03").disabled && !menuRow("16-03").textContent.includes("Last read:"), "disconnect clears menu values");
    await navigator.locks.request(lock, { ifAvailable: true }, held => check(held, "lock released"));
    stock = true;
    closed = false;
    const beforeStock = commands.length;
    const offlinePreset = JSON.stringify(await exported());
    const offlineStorage = JSON.stringify(localStorage);
    click("radio-setup");
    click("radio-connect");
    await until(() => $("connection").textContent === "USB connected" && !$("preset-editor").inert, "stock CAT connected");
    check(!closed && !$("compare-dialog").open && !$("usb-controls").hidden && $("radio-read").hidden &&
      $("radio-connected").hidden && !$("layout-options").hidden && !$("preset-new").hidden &&
      !$("connect-menu-cue").hidden &&
      $("connect-intro").textContent.includes("separate USB sessions"), "stock CAT leaves button editing offline");
    layout(width, 19);
    cell("FAV,B").click();
    check(!canBrowse(), "stock can't browse FK choices");
    click("picker-close");
    check(commands.slice(beforeStock).join() === "AI;,TX;,ID;,VERAH065H;,VS;,FK01C,00;", "stock connects without an automatic menu read");
    set("menu-filter", "05-06");
    check(menuRow("05-06").textContent.includes("Excluded") && !menuRead("05-06"), "protected CAT setup cannot be read");
    set("menu-filter", "cw power");
    menuRead("16-03").click();
    await until(() => menuRow("16-03").textContent.includes("Last read: 50 W"), "stock menu read");
    menuReply = "EX1602050;";
    menuRead("16-03").click();
    await until(() => $("menu-status").textContent.includes("unavailable"), "unexpected menu reply");
    check(!menuRow("16-03").textContent.includes("Last read:") && $("connection").textContent === "USB connected", "bad reply never displays a value");
    menuReply = "EX1603050;";
    menuRead("16-03").click();
    await until(() => menuRow("16-03").textContent.includes("Last read: 50 W"), "new manual read");
    port.dispatchEvent(new Event("disconnect"));
    await until(() => closed && !$("radio-connect").disabled, "stock USB disconnect");
    check($("radio-error").textContent.includes("USB disconnected") && $("usb-controls").hidden &&
      menuRead("16-03").disabled && !menuRow("16-03").textContent.includes("Last read:") &&
      JSON.stringify(await exported()) === offlinePreset && JSON.stringify(localStorage) === offlineStorage, "stock values cleared and draft/storage unchanged");
    check(commands.slice(beforeStock).join("|") === ["AI;", "TX;", "ID;", "VERAH065H;", "VS;", "FK01C,00;", ...Array(3).fill(["AI;", "TX;", "EX1603;"]).flat()].join("|"),
      "stock connect, browse, manual reads and disconnect issue only the expected queries");
    // Newer factory DSP V02-08 triggers the downgrade warning on presets.html, persists sticky storage, and hides on disconnect.
    verReply = "VER MV01-10 DSP02-08 LCD01-01;";
    stock = true;
    click("radio-setup");
    click("radio-connect");
    await until(() => $("connection").textContent === "USB connected" && !$("preset-editor").inert, "newer DSP stock connect");
    check(!$("radio-downgrade-warning").hidden && /DSP V02-08/.test($("radio-downgrade-warning").textContent), "presets newer-DSP warning missing");
    check(Boolean(localStorage.getItem("ft891-newer-factory-radio")), "presets connect did not record newer-radio warning");
    await disconnect();
    check($("radio-downgrade-warning").hidden, "presets newer-DSP warning did not hide on disconnect");
    localStorage.removeItem("ft891-newer-factory-radio");
    verReply = "VER MV01-10 DSP02-05 LCD01-01;";
    stock = false;
    set("menu-filter", "");
    check(Boolean(menuRow("19-05")), "offline menu list includes Group 19 rows before connecting");
    await upload(JSON.stringify(v2));
    const beforePortable = commands.length;
    click("radio-setup");
    click("radio-connect");
    await until(() => $("connection").textContent === "USB connected" && !$("preset-editor").inert, "v2 menu-read connection");
    check($("radio-connected").hidden && $("radio-apply").disabled && !$("compare-dialog").open, "v2 never enters FK comparison or apply");
    check(!menuRow("19-05"), "connecting to stock firmware immediately filters out uninstalled Group 19 rows");
    click("preset-recommended-menus");
    check($("preset-error").textContent.includes("No Recommended Menu defaults apply") && JSON.stringify(await exported()) === JSON.stringify(v2),
      "stock connected radio rejects Recommended Menu defaults template cleanly without overwriting draft");
    check(!$('menu-preview').disabled && $("menu-apply").disabled && $("menu-review").hidden &&
      $("menu-scope").textContent.includes("button assignment in this preset will be left untouched") &&
      commands.slice(beforePortable).join() === "AI;,TX;,ID;,VERAH065H;,VS;", "mixed file has explicit Menu-only scope, no reads or writes on connection");
    menuRead("16-03").click();
    await until(() => menuRow("16-03").textContent.includes("Last read: 50 W"), "v2 stored read");
    check($("menu-desired-16-03").value === "10" && includeMenu("16-03").checked && JSON.stringify(await exported()) === JSON.stringify(v2),
      "reading a different stored value cannot change v2 inclusion or intent");
    await disconnect();
    check(Boolean(menuRow("19-05")), "disconnecting immediately restores offline Group 19 rows");
    check(commands.slice(beforePortable).join() === "AI;,TX;,ID;,VERAH065H;,VS;,AI;,TX;,EX1603;" && $("menu-desired-16-03").value === "10" &&
      !menuRow("16-03").textContent.includes("Last read:"), "v2 never enters FK; disconnect clears only the stored read");

    const menuDraft = { ...v2, name: "Synthetic Menu changes", configuration: { ...v2.configuration,
      menuSettings: { ...v2.configuration.menuSettings, "11-07": "USB", "04-01": "ELEKEY-B" } } };
    await upload(JSON.stringify(menuDraft));
    const beforeMenu = commands.length;
    const connectPortable = async () => {
      if ($("usb-options").hidden) click("radio-setup");
      click("radio-connect");
      await until(() => $("connection").textContent === "USB connected" && !$('preset-editor').inert, "Menu connected");
    };
    await connectPortable();
    check($("menu-review").hidden && $("menu-apply").disabled &&
      commands.slice(beforeMenu).join() === "AI;,TX;,ID;,VERAH065H;,VS;", "connection does not start Menu review or enable Apply");
    const reviewMenu = async () => {
      const start = commands.length;
      click("menu-preview");
      await until(() => !$("menu-review").hidden && !$("menu-apply").disabled, "Menu review");
      check(commands.slice(start).join() === [...guards, "EX0401;", "EX1107;", "EX1603;", ...guards].join(), "fresh strict reads only");
    };
    await reviewMenu();
    const menuDiff = $("menu-differences").textContent;
    check($("menu-differences").children.length === 2 && ["11-07", "Radio: AUTO", "Preset: USB", "16-03", "Radio: 50 W", "Preset: 10 W"]
      .every(text => menuDiff.includes(text)) && !menuDiff.includes("04-01") && frame.contentDocument.documentElement.scrollWidth <= width,
      "Menu-only before/after diff includes only changed rows and units");
    check(JSON.stringify(await exported()) === JSON.stringify(menuDraft) && JSON.stringify(localStorage) === offlineStorage,
      "review does not save or alter draft");
    let prompt = "";
    win().confirm = text => { prompt = text; return false; };
    click("menu-apply");
    await until(() => $("menu-review-status").textContent.includes("Cancelled"), "Menu confirmation cancelled");
    check(menuWrites().length === 0 && prompt.includes("AUTO → USB") && prompt.includes("50 W → 10 W") &&
      prompt.includes("Button assignments will be left untouched") && !prompt.includes("04-01"), "confirmation shows only exact changed rows");
    await reviewMenu();
    const beforeEdits = commands.length;
    set("menu-desired-16-03", "101");
    check($("menu-review").hidden && $("menu-apply").disabled && commands.length === beforeEdits, "edit invalidates review without CAT");
    click("menu-preview");
    await until(() => $("radio-error").textContent.includes("16-03"), "invalid entire file blocks preflight");
    check(commands.length === beforeEdits, "invalid included value sends no commands");
    set("menu-desired-16-03", "10");
    editMenuReview = true;
    click("menu-preview");
    await until(() => $("radio-error").textContent.includes("Preset changed"), "stale Menu review rejected");
    check($("menu-review").hidden && $("menu-apply").disabled, "nothing stale displayed");
    editMenuReview = false;
    await reviewMenu();
    win().confirm = text => text.includes("AUTO → USB") && text.includes("50 W → 10 W") && !text.includes("04-01");
    click("menu-apply");
    await until(() => $("menu-review-status").textContent.includes("Verified:"), "Menu apply verified");
    check(menuWrites().join() === "EX11070;,EX1603010;" && $("menu-review-status").textContent.includes("Button assignments left untouched"),
      "only changed included Menu settings written and verified");
    click("menu-preview");
    await until(() => $("menu-review-status").textContent.includes("already match"), "Menu no-op review");
    check($("menu-review").hidden && $("menu-apply").disabled && menuWrites().length === 2, "no-op cannot write");
    port.dispatchEvent(new Event("disconnect"));
    await until(() => !$('radio-connect').disabled, "Menu disconnected");
    check($("menu-review").hidden && $("menu-preview").disabled && $("menu-apply").disabled && !$('menu-differences').children.length,
      "disconnect clears Menu diff and disables apply");
    await connectPortable();
    check($("menu-apply").disabled && $("menu-review").hidden, "new session needs a fresh review");
    check(!commands.slice(beforeMenu).some(cmd => cmd.startsWith("FK")), "Menu session does not send FK");
    await disconnect();
    win().confirm = () => true;
    invalid = true;
    closed = false;
    const beforeInvalid = commands.length;
    click("radio-setup");
    click("radio-connect");
    await until(() => closed && !$("radio-connect").disabled, "invalid radio reply");
    check($("radio-error").textContent.includes("Expected an FT-891") && !$("radio-status").textContent && commands.slice(beforeInvalid).join() === "AI;,TX;,ID;",
      "wrong identity fails before FK and releases connection without stale Disconnected status");
    invalid = false;
    closed = false;
    await upload(JSON.stringify(cw));
    keys["FAV,B"] = "MENU:1601";
    if ($("usb-options").hidden) click("radio-setup");
    click("radio-connect");
    await until(() => $("compare-dialog").open, "explicit choice for existing preset");
    click("compare-cancel");
    await until(() => !$("radio-connect").disabled, "cancel and disconnect");
    check(JSON.stringify(await exported()) === JSON.stringify(cw) && writes().length === 1, "cancel keeps offline draft");
    await connect("compare-keep");
    check(cell("FAV,B").classList.contains("pending") && cell("FAV,A").textContent.includes("SFT"), "compare fills omissions");
    keys["FAV,B"] = "TOOL:NEW";
    click("radio-read");
    await until(() => !$("radio-warning").hidden, "unfamiliar current binding");
    check($("preset-export").disabled && cell("FAV,B").disabled && cell("FAV,B").textContent.includes("TOOL:NEW"), "no lossy snapshot");
    assign("FAV,A", "function:WIDTH");
    await review();
    uncertain = true;
    click("radio-apply");
    await until(() => closed && $("radio-error").textContent.includes("Unconfirmed: F+A"), "interrupted write");
    check($("radio-connected").hidden && $("radio-apply").disabled && writes().length === 2, "no retry after uncertainty");

    mixed = true;
    uncertain = false;
    await connect();
    layout(width, 4);
    check(page() === "Page 1" && panel("CLAR").tabIndex === 0, "sparse hybrid layout supports Page 1 and Page 2 toggle");
    const copied = (await exported()).configuration;
    check(copied.pages.P2C.id === "MODS" && copied.multi.SHIFT.id === "16-01" && copied.modes.FMC.id === "TXW" &&
      copied.modes.DATAA.id === "TUNER" && !copied.favorites, "faithful sparse snapshot");
    assign("MULTI,SHIFT", "function:WIDTH");
    assign("MODEKEYS,DATAA", "function:SHIFT");
    deny = true;
    click("radio-preview");
    await until(() => $("radio-error").textContent.includes("can’t accept"), "last probe denied");
    check($("radio-apply").disabled && writes().length === 2 && !$("radio-connected").hidden, "no partial writes");
    deny = false;
    edit = true;
    click("radio-preview");
    await until(() => $("radio-error").textContent.includes("Draft changed"), "edited in flight");
    check($("radio-apply").disabled, "stale preview not applicable");
    edit = false;
    await review();
    check($("radio-keys").children.length === 2, "only changed keys in review");
    click("radio-apply");
    await until(() => $("radio-status").textContent.includes("Verified: DATA"), "mixed applied");
    check(writes().slice(2).join("") === "FK01W,MODEKEYS,DATAA,FUNC:09;FK01W,MULTI,SHIFT,FUNC:10;", "only confirmed changes");
    cell("PAGES,P2C").click();
    check(!$("picker-mods").hidden && !$("picker-mods").disabled, "visible MODS check button when connected");
    set("layout-filter", "quick tune");
    check($("mods-status").textContent.includes("Check radio for MODS"), "helpful MODS hint before browsing");
    const start = commands.length;
    click("picker-mods");
    await until(() => choice("tool:QTUNE"), "finished MODS walk");
    check($("picker-category").value === "MODS" && !$("mods-status").textContent && !canBrowse() && $("picker-mods").hidden, "MODS joins the categories without extra copy");
    set("layout-filter", "");
    check(!choice("tool:NEW") && !choice("tool:PLOT") && !choice("tool:PROFL"), "unknown and grid-only excluded");
    for (const code of ["QTUNE", "SWEEP"]) check(choice("tool:" + code).textContent.includes("can transmit"), "later TX warning");
    const oldChoice = choice("page:MODS");
    choice("tool:QTUNE").click();
    check(frame.contentDocument.activeElement === cell("PAGES,P2C") && (await exported()).configuration.pages.P2C.id === "QTUNE", "select and restore focus");
    check(commands.slice(start).join() === ["AI;", "TX;", ...mods.map((_, i) => "FK01A,PAGES,P2C,00" + i + ";")].join(), "browse and pick only read");
    await review();
    check(commands.includes("FK01Q,PAGES,P2C,TOOL:QTUNE;") && writes().length === 4, "probe, no writes");
    click("radio-apply");
    await until(() => $("radio-status").textContent.includes("Verified: Page 2"), "tool apply");
    check(commands.slice(-2).join() === "FK01W,PAGES,P2C,TOOL:QTUNE;,FK01R,PAGES,P2C;", "write and verify");
    await disconnect();
    await connect();
    cell("PAGES,P2C").click();
    oldChoice?.click();
    check(!choice("tool:QTUNE") && canBrowse() && $("layout-readout").textContent.includes("Quick Tune"), "no stale options or edits");
    interrupt = true;
    set("picker-category", "browse");
    await until(() => !$("radio-connect").disabled, "interrupted browse");
    check(!$("shortcut-picker").open && writes().length === 5, "interrupted browse clears choices");

    full = true;
    interrupt = mixed = false;
    keys["FAV,B"] = "MENU:1601";
    keys["PAGES,P2C"] = "FUNC:03";
    await connect();
    layout(width, 10);
    check(!cell("KEYS,A") && !cell("MODEKEYS,CWA") && $("radio-preview").disabled, "Recommended shows only applicable rows");
    const beforeSwitch = commands.length;
    cell("PAGES,P1B").focus();
    panel("CLAR").focus();
    panel("CLAR").click();
    check(page() === "Page 2" && previewed() === "PAGES,P2B" && panel("B").getAttribute("aria-label").includes("DNR"), "CLAR updates the LCD and keeps the letter");
    check(frame.contentDocument.activeElement === panel("CLAR") && !$("shortcut-picker").open && $("radio-preview").disabled, "switching is navigation, not an edit");
    panel("B").click();
    check($("layout-label").textContent === "Change Page 2 · B" && commands.length === beforeSwitch, "panel opens Page 2 B without CAT traffic");
    choice("function:APF").click();
    check(page() === "Page 2" && previewed() === "PAGES,P2B", "edit preserves selected page");
    const all = (await exported()).configuration;
    check(Object.values(all).flatMap(Object.values).length === 10 && all.pages.P2B.id === "APF" && !all.multi.NORMAL, "export all ten editable assignments");
    const beforeReview = commands.length;
    await review();
    check(commands.slice(beforeReview).filter(cmd => cmd.startsWith("FK01Q")).join() === "FK01Q,PAGES,P2B,FUNC:32;", "only probe the edited cell");
    click("radio-apply");
    await until(() => $("radio-status").textContent.includes("Verified: Page 2"), "one of ten");
    check(writes().length === 6 && writes().at(-1) === "FK01W,PAGES,P2B,FUNC:32;", "only one write for full preset");
    await upload(JSON.stringify({ ...cw, configuration: { ...cw.configuration, multi: { NORMAL: favorite } } }));
    check(!$("legacy-multi").hidden && !cell("MULTI,NORMAL") && !$("layout-steps").textContent.includes("Turn MULTI"), "legacy slot is file-only");
    await review();
    check($("radio-keys").children.length === 1 && (await exported()).configuration.multi.NORMAL.id === favorite.id, "review preserves legacy JSON");
    keys["PAGES,P2A"] = "TOOL:NEW";
    click("radio-read");
    await until(() => cell("PAGES,P2A").disabled, "locked Page 2 A");
    cell("PAGES,P1A").focus();
    panel("CLAR").click();
    panel("A").click();
    check(page() === "Page 2" && panel("A").getAttribute("aria-disabled") === "true" && !$("shortcut-picker").open, "never substitute Page 1 A for locked Page 2 A");
    check(!commands.some(cmd => cmd.includes("MULTI,NORMAL")), "never read, probe or write plain MULTI");
    await disconnect();
  };
  try {
    for (const width of [1280, 390, 320]) {
      await backup(width);
      await portable(width);
      await connected(width);
      await open(width);
      layout(width, 19);
      check(!$("layout-steps").children.length && $("layout-group").value === "hybrid", "blank Hybrid Recommended by default");
      check(page() === "Page 1" && panel("CLAR").tabIndex === 0, "offline Hybrid starts on Page 1");
      const modeBadge = () => $("preset-panel").querySelector(".preset-panel-caption:not([hidden])")?.textContent;
      const layerPill = id => $("layout-layers").querySelector(`[data-layer="${id}"]`);
      check(!$("layout-layers").hidden && layerPill("page1")?.getAttribute("aria-pressed") === "true" &&
        Boolean(layerPill("page2")) && Boolean(layerPill("favorites")) && Boolean(layerPill("multi")), "Hybrid shows Page 1, Page 2, Shift Favorites, and Shift MULTI pills");
      check($("layout-help").textContent.includes("Page 1 (SSB)") && $("layout-help").textContent.includes("Hold [F]"), "Page 1 helper distinguishes plain tap from Hold [F]");
      check(modeBadge() === "SSB", "Hybrid Page 1 LCD shows active mode badge");
      cell("MODEKEYS,CWB").focus();
      check(modeBadge() === "CW" && $("preset-panel").querySelector(".preset-panel-lcd").scrollWidth <= $("preset-panel").querySelector(".preset-panel-lcd").clientWidth, "Hybrid CW mode badge fits LCD");
      layerPill("page2").click();
      check(page() === "Page 2" && previewed() === "PAGES,P2B" && layerPill("page2").getAttribute("aria-pressed") === "true" && $("layout-help").textContent.includes("F + CLAR"), "Page 2 pill switches preview keeping letter");
      layerPill("favorites").click();
      check(previewed() === "FAV,B" && layerPill("favorites").getAttribute("aria-pressed") === "true" && panel("F").hasAttribute("data-held") && $("layout-help").textContent.includes("Shift Favorites"), "Shift Favorites pill activates F HELD preview");
      panel("B").click();
      check($("shortcut-picker").open && $("layout-label").textContent.includes("F+B") && $("layout-gesture").textContent.includes("hold [F]"), "Shift Favorites pill routes panel B to F+B with Hold [F] gesture cue");
      click("picker-close");
      layerPill("page1").click();
      check(page() === "Page 1" && previewed() === "MODEKEYS,CWB" && modeBadge() === "CW" && layerPill("page1").getAttribute("aria-pressed") === "true", "Page 1 pill returns to active Page 1 mode");
      panel("B").click();
      check($("shortcut-picker").open && $("layout-label").textContent.includes("CW · B") && $("layout-gesture").textContent.includes("not Hold [F]"), "plain cell picker clarifies plain tap vs Hold [F]");
      click("picker-close");
      panel("CLAR").click();
      check(page() === "Page 2" && previewed() === "PAGES,P2B" && !modeBadge() && layerPill("page2").getAttribute("aria-pressed") === "true", "CLAR switches to Page 2 and syncs pill");
      panel("CLAR").click();
      check(page() === "Page 1" && previewed() === "MODEKEYS,CWB" && modeBadge() === "CW" && layerPill("page1").getAttribute("aria-pressed") === "true", "CLAR returns to active Page 1 mode and syncs pill");
      cell("MODEKEYS,SSBA").focus();
      panel("CLAR").click();
      check(page() === "Page 2" && previewed() === "PAGES,P2A", "CLAR switches to Page 2 keeping letter");
      panel("CLAR").click();
      check(page() === "Page 1" && previewed() === "MODEKEYS,SSBA", "CLAR returns to Page 1");
      cell("PAGES,P2A").focus();
      for (const [control, target] of [["C", "PAGES,P2C"], ["F", "FAV,A"], ["MULTI", "MULTI,SHIFT"]]) {
        panel(control).dispatchEvent(new PointerEvent("pointerenter"));
        const lcd = $("preset-panel").querySelector(".preset-panel-lcd");
        check(page() === "Page 2" && lcd.scrollWidth <= lcd.clientWidth, "page stays visible during " + control + " preview");
        if (control === "MULTI") check(!$("preset-panel").querySelector(".preset-panel-dial").hidden, "MULTI preview shows dial readout");
        check(previewed() === target && !$("shortcut-picker").open && frame.contentDocument.activeElement === cell("PAGES,P2A"), "preview only: " + target);
        panel(control).dispatchEvent(new PointerEvent("pointerleave"));
        check(previewed() === "PAGES,P2A", "restore active page");
      }
      panel("B").focus();
      check(previewed() === "PAGES,P2B", "panel focus previews the active page");
      panel("F").click();
      check(frame.contentDocument.activeElement === cell("FAV,A") && layerPill("favorites").getAttribute("aria-pressed") === "true", "panel jumps to shared F row and syncs Shift Favorites pill");
      panel("B").dispatchEvent(new PointerEvent("pointerenter"));
      check(previewed() === "FAV,B", "shifted preview");
      panel("B").focus();
      panel("B").click();
      check($("shortcut-picker").open && $("layout-label").textContent.includes("F+B"), "mapped button opens the active row");
      click("picker-close");
      panel("F").click();
      check(page() === "Page 2" && previewed() === "PAGES,P2B", "return from shared Favorites to the same page");
      click("preset-recommended");
      const rec = (await exported()).configuration;
      check(
        rec.modes?.SSBA?.id === "WIDTH" && rec.modes?.SSBB?.id === "SHIFT" && rec.modes?.SSBC?.id === "DNF" &&
        rec.modes?.CWA?.id === "SPEED" && rec.modes?.CWB?.id === "ZEROIN" && rec.modes?.CWC?.id === "APF" &&
        rec.modes?.DATAA?.id === "ATTENUATOR" && rec.modes?.DATAB?.id === "METER" && rec.modes?.DATAC?.id === "SHIFT" &&
        rec.modes?.FMA?.id === "REPEATERSHIFT" && rec.modes?.FMB?.id === "TONEDCS" && rec.modes?.FMC?.id === "CTCSS" &&
        rec.pages?.P2A?.id === "SPLIT" && rec.pages?.P2B?.id === "SCOPE" &&
        rec.pages?.P2C?.type === "page" && rec.pages?.P2C?.id === "MODS" &&
        rec.favorites?.A?.id === "DNR" && rec.favorites?.B?.id === "IPO" && rec.favorites?.C?.id === "WIDTH" &&
        rec.multi?.SHIFT?.type === "tool" && rec.multi?.SHIFT?.id === "PWR",
        "Recommended Open Firmware defaults template (all 19 slots)"
      );
      let copiedText = "";
      Object.defineProperty(win().navigator, "clipboard", { configurable: true, value: { writeText: async t => { copiedText = t; } } });
      click("preset-copy");
      await new Promise(resolve => setTimeout(resolve, 0));
      check(JSON.parse(copiedText).name === "Recommended Open Firmware defaults", "Copy JSON writes valid preset");
      click("preset-example");
      check(JSON.stringify(await exported()) === JSON.stringify(cw), "F+B only");
      check($("layout-steps").textContent.includes("Hold B alone"), "Menu binding steps");
      cell("FAV,A").click();
      check(["MOX", "TXW", "ATASUP", "ATASDOWN"].every(id => !choice("function:" + id)), "excluded actions");
      check(!choice("tool:QTUNE") && !canBrowse(), "no simulated build choices");
      const rows = [...$("picker-results").children];
      check(rows.slice(1).every((row, i) => row.getBoundingClientRect().top > rows[i].getBoundingClientRect().bottom), "wrapped results never overlap");
      set("layout-filter", "fil wid");
      check($("picker-results").firstElementChild.value === "function:WIDTH", "fuzzy F-LIST search");
      check($("shortcut-picker").scrollWidth <= $("shortcut-picker").clientWidth, "dialog fits");
      $("layout-filter").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      check($("layout-steps").textContent.includes("hold F and tap A"), "F-LIST binding steps");
      cell("FAV,A").click();
      click("layout-omit");
      check(JSON.stringify(await exported()) === JSON.stringify(cw), "omission");
      set("layout-group", "plain");
      layout(width, 7);
      panel("CLAR").click();
      check(!page() && panel("CLAR").tabIndex === -1 && !$("shortcut-picker").open, "no page switch for standard keys");
      cell("KEYS,A").focus();
      panel("F").click();
      check(frame.contentDocument.activeElement === cell("FAV,A"), "standard F jumps to Favorites");
      panel("F").click();
      check(previewed() === "KEYS,A", "second F returns to standard keys");
      cell("KEYS,A").click();
      check($("layout-count").textContent === "43 matches" && !choice("menu:16-01"), "standard F-LIST only");
      choice("function:MOX").click();
      set("layout-group", "modes");
      check(cell("KEYS,A") && $("layout-group").value === "plain", "guard layout change");
      win().confirm = () => true;
      set("layout-group", "pages");
      assign("PAGES,P2A", "menu:16-01");
      check($("layout-group").value === "pages" && Boolean(cell("PAGES,P1A")), "Page-2-only edit preserves legacy pages layout");
      assign("PAGES,P1A", "menu:16-03");
      check($("layout-steps").textContent.includes("Tap A briefly"), "page-specific prompt");
      set("layout-group", "modes");
      layout(width, 16);
      check(!page() && panel("CLAR").tabIndex === -1, "no page switch for mode keys");
      for (const slot of ["SSBA", "CWA", "DATAA", "FMA"]) assign("MODEKEYS," + slot, "function:WIDTH");
      check(!cell("MULTI,NORMAL"), "no unshifted dial");
      panel("MULTI").click();
      check($("layout-count").textContent === "227 matches" && choice("menu:17-01") && choice("menu:18-03") && choice("menu:19-05") && choice("menu:19-20") && choice("menu:19-27") && choice("function:TUNER") && !choice("function:MOX"), "dial choices");
      choice("menu:16-01").click();
      const config = (await exported()).configuration;
      check(config.multi.SHIFT.id === "16-01" && !config.multi.NORMAL && !config.pages &&
        config.favorites.B.id === "16-03" && Object.keys(config.modes).join() === "SSBA,CWA,DATAA,FMA" && !config.plain, "independent Favorites and shifted dial");
    }
    await open(320);
    check($("preset-delete").disabled, "cannot delete with no saves");
    click("preset-example");
    check($("draft-title").textContent.startsWith("Example ·"), "initial example");
    check(["CW", "FM", "05-10", "05-11"].every(term => $("panel-steps").textContent.includes(term)), "F-LIST prerequisites");
    click("preset-save");
    check($("draft-title").textContent === `Saved · ${cw.name}`, "unmodified example is saved");
    const original = localStorage.getItem(prefix + cw.name);
    check(!!original, "named save");
    click("preset-new");
    set("preset-name", "Workshop 📻");
    click("preset-save");
    check($("preset-error").textContent.includes("at least one") && !$("layout-required").hidden &&
      frame.contentDocument.activeElement === $("layout-keys"), "empty save focuses action with inline guidance");
    assign("FAV,B", "menu:04-01");
    set("preset-name", "  Field / Day: CW & SSB!  ");
    check((await exported("field-day-cw-ssb")).name === $("preset-name").value, "only sanitize the filename");
    set("preset-name", "📻");
    await exported("ft-891-preset");
    set("preset-name", "Workshop 📻");
    click("preset-save");
    await open(320);
    check($("preset-saved").length === 2, "two presets after reload");
    $("preset-saved").value = prefix + "Workshop 📻";
    click("preset-open");
    check(cell("FAV,B").textContent.includes("04-01"), "reopen saved draft");
    const before = JSON.stringify(await exported());
    for (const invalid of [JSON.stringify({ ...cw, configuration: { ...cw.configuration, plain: { A: null } } }),
      '{"protocolVersion":2,"configuration":null}', original.replace('"B":', '"B":null,"\\u0042":'),
      original.padEnd(16385), new Uint8Array([255])]) {
      await upload(invalid);
      check($("preset-error").textContent.includes("unchanged"), "import rejected");
      check(JSON.stringify(await exported()) === before, "atomic rejection");
    }
    click("preset-delete"); // Decline the prompt.
    check($("preset-saved").length === 2 && localStorage.getItem(prefix + "Workshop 📻"), "cancel deletion");
    win().confirm = message => message.includes("Workshop 📻");
    click("preset-delete");
    check(!localStorage.getItem(prefix + "Workshop 📻") && localStorage.getItem(prefix + cw.name) === original,
      "delete only the selected save");
    check($("draft-title").textContent === "Unsaved · Workshop 📻" && JSON.stringify(await exported()) === before,
      "deleting the open save keeps its draft");
    win().confirm = () => true;
    const hybrid = { ...cw, $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v1.json",
      configuration: { modes: { CWA: { type: "function", id: "SHIFT" } }, pages: { P2C: { type: "tool", id: "PROFL" } } } };
    await upload(JSON.stringify(hybrid));
    let prompts = 0;
    win().confirm = () => { prompts++; return false; };
    for (const id of ["preset-new", "preset-example", "preset-open"]) {
      click(id);
      check($("draft-title").textContent.startsWith("Unsaved ·") &&
        JSON.stringify(await exported()) === JSON.stringify(hybrid), `protect imported draft: ${id}`);
    }
    check(prompts === 3, "ask before discarding an unsaved import");
    check(cell("PAGES,P2C").textContent.includes("Operating profiles") && $("panel-hybrid").hidden && !$("layout-options").hidden && $("layout-group").value === "hybrid", "hybrid preset opens natively");
    assign("FAV,B", "menu:16-03");
    layout(320, 19);
    click("preset-save"); // confirm() declines replacement of the first named preset.
    check(localStorage.getItem(prefix + cw.name) === original, "no implicit overwrite");
    win().confirm = () => true;
    click("preset-delete");
    check(!localStorage.getItem(prefix + cw.name) && $("preset-delete").disabled && $("preset-open").disabled,
      "deleting the last save disables saved actions");
    Object.defineProperty(win(), "localStorage", { get() { throw new Error("blocked"); } });
    click("preset-save");
    check($("preset-error").textContent.includes("blocked"), "storage unavailable");
    check(JSON.stringify(await exported()) === JSON.stringify({ ...hybrid,
      configuration: { ...hybrid.configuration, favorites: { B: favorite } } }), "lossless export with blocked storage");
    cell("MODEKEYS,CWA").click();
    click("layout-omit");
    check(!$("layout-options").hidden && $("layout-group").value === "hybrid" && cell("MODEKEYS,CWA") &&
      cell("PAGES,P2C")?.textContent.includes("Operating profiles"), "clearing the last mode keeps hybrid layout and Page 2 visible");
    const remaining = (await exported()).configuration;
    check(!remaining.modes && remaining.pages.P2C.id === "PROFL" && remaining.favorites.B.id === "16-03", "visible assignments match the export");

    // Layered upgrade handoff (?upgrade=per-mode-p1): preserves Page 2, Favorites, and Shift MULTI from the radio.
    await open(1280, "./presets.html?upgrade=per-mode-p1");
    check(!$("upgrade-handoff-banner").hidden && $("upgrade-handoff-banner").textContent.includes("Per-Mode Page 1 Upgrade"),
      "per-mode-p1 handoff banner visible");
    if ("serial" in win().navigator) {
      check(!$("usb-options").hidden, "upgrade handoff expands USB options");
      const upgradeKeys = {
        "MODEKEYS,SSBA": "FUNC:05", "MODEKEYS,SSBB": "FUNC:02", "MODEKEYS,SSBC": "FUNC:04",
        "MODEKEYS,CWA": "FUNC:05", "MODEKEYS,CWB": "FUNC:02", "MODEKEYS,CWC": "FUNC:04",
        "MODEKEYS,DATAA": "FUNC:05", "MODEKEYS,DATAB": "FUNC:02", "MODEKEYS,DATAC": "FUNC:04",
        "MODEKEYS,FMA": "FUNC:05", "MODEKEYS,FMB": "FUNC:02", "MODEKEYS,FMC": "FUNC:04",
        "PAGES,P2A": "MENU:1603", "PAGES,P2B": "FUNC:08", "PAGES,P2C": "PAGE:MODS",
        "FAV,A": "FUNC:10", "FAV,B": "MENU:1601", "FAV,C": "FUNC:36",
        "MULTI,SHIFT": "TOOL:PWR",
      };
      const hybridResources = ["FK01C,00,FAV,007,01;", "FK01C,01,MODEKEYS,FFF,02;", "FK01C,02,PAGES,038,03;", "FK01C,03,MULTI,002,04;", "FK01C,04,END;"];
      let upClosed = false;
      Object.defineProperty(win().navigator, "serial", { configurable: true, value: Object.assign(new EventTarget(), {
        async requestPort() {
          let input;
          return Object.assign(new EventTarget(), {
            async open() {},
            readable: new ReadableStream({ start(c) { input = c; } }),
            writable: new WritableStream({ write(bytes) {
              const cmd = new TextDecoder().decode(bytes);
              const [op, resource, slot] = cmd.slice(0, -1).split(",");
              const key = `${resource},${slot}`;
              let reply = { "AI;": "AI0;", "TX;": "TX0;", "ID;": "ID0650;", "VERAH065H;": "VER MV01-10 DSP02-05 LCD01-01;", "VS;": "?;" }[cmd];
              if (op === "FK01C") reply = hybridResources[Number(resource)];
              if (op === "FK01R") reply = `FK01V,${key},${upgradeKeys[key]};`;
              if (reply) input.enqueue(new TextEncoder().encode(reply));
            } }),
            async close() { upClosed = true; },
          });
        },
      }) });
      set("radio-baud", "4800");
      click("radio-connect");
      for (let n = 0; n < 300; n++) {
        if ($("connection").textContent === "USB connected" && !$("preset-editor").inert) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const staged = (await exported()).configuration;
      check(staged.modes.CWA.id === "SPEED" && staged.modes.SSBA.id === "WIDTH" &&
        staged.pages.P2A.id === "16-03" && staged.favorites.B.id === "16-01" && staged.multi.SHIFT.id === "PWR",
        "layered per-mode-p1 upgrade updates Page 1 while preserving Page 2, Favorites, and Shift MULTI");
      click("radio-disconnect");
      for (let n = 0; n < 300; n++) {
        if (upClosed) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      check(upClosed, "layered upgrade port closed cleanly");
    }

    // ?preset=recommended Quick Setup card, EX1900 bitmap badges, and [CLAR] tip on 19-xx rows.
    await open(1280, "./presets.html?preset=recommended");
    check(!$("upgrade-handoff-banner").hidden && $("upgrade-handoff-banner").textContent.includes("Preset Quick Setup"),
      "?preset=recommended Quick Setup banner visible before connecting");
    if ("serial" in win().navigator) {
      check(!$("usb-options").hidden, "?preset=recommended expands USB options");
      const qsImportMap = JSON.parse(frame.contentDocument.querySelector('script[type="importmap"]')?.textContent || "{}").imports || {};
      const { encodeBuildCodeV2 } = await import(new URL(qsImportMap["./build_code_v2.js"] || "./build_code_v2.js", location.href).href);
      const { formatVsReply, BUILD_VERSION_SLOTS } = await import(new URL(qsImportMap["./build_id.js"] || "./build_id.js", location.href).href);
      const { decodeVersionCode } = await import(new URL(qsImportMap["./version_report.js"] || "./version_report.js", location.href).href);
      const { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } = await import(new URL(qsImportMap["./firmware_distribution.js"] || "./firmware_distribution.js", location.href).href);
      const dist = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
      const code = encodeBuildCodeV2(dist, [
        "band-key", "eco-dim", "data-wide-default", "smart-quick-dial", "mode-select",
      ]);
      const qsDecoded = decodeVersionCode(code);
      const qsVsReply = formatVsReply({
        date: "2026-12-27",
        commit: "abcdef0",
        code: qsDecoded.canonicalCode,
        modIds: qsDecoded.modIds,
        maxLen: BUILD_VERSION_SLOTS.catVs.maxTextLen,
      });
      // Mask: 19-07 (bit 6 = 0x40) user-pinned (0); all other bits accepting defaults (1) -> byte 0 = 0xBF
      const qsMenus = { "14-01": "2", "11-07": "0", "19-04": "0", "19-05": "0", "19-07": "6" };
      let qsClosed = false;
      Object.defineProperty(win().navigator, "serial", { configurable: true, value: Object.assign(new EventTarget(), {
        async requestPort() {
          let input;
          return Object.assign(new EventTarget(), {
            async open() {},
            readable: new ReadableStream({ start(c) { input = c; } }),
            writable: new WritableStream({ write(bytes) {
              const cmd = new TextDecoder().decode(bytes);
              let reply = {
                "AI;": "AI0;", "TX;": "TX0;", "TS;": "TS0;", "ID;": "ID0650;",
                "VERAH065H;": "VER MV01-10 DSP02-05 LCD01-01;", "VS;": qsVsReply,
                "FK01C,00;": "?;",
                "EX1900;": "EX1900BFFFFFFFFFFFFFFFFFFFFFFF;",
              }[cmd];
              if (reply === undefined) {
                const ex = /^EX(\d{2})(\d{2})([^;]*);$/.exec(cmd);
                if (ex) {
                  const id = `${ex[1]}-${ex[2]}`;
                  if (ex[3]) { qsMenus[id] = ex[3]; reply = ""; }
                  else reply = `EX${ex[1]}${ex[2]}${qsMenus[id]};`;
                }
              }
              if (reply) input.enqueue(new TextEncoder().encode(reply));
            } }),
            async close() { qsClosed = true; },
          });
        },
      }) });
      set("radio-baud", "4800");
      click("radio-connect");
      for (let n = 0; n < 300; n++) {
        if ($("connection").textContent === "USB connected" && !$("preset-editor").inert) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const checkBtn = [...$("upgrade-handoff-banner").querySelectorAll("button")]
        .find(b => b.textContent.includes("Check preset settings"));
      check(Boolean(checkBtn), `Quick Setup Check preset settings button missing (vs=${qsVsReply}, status=${$("radio-status").textContent}, err=${$("radio-error").textContent}, banner=${$("upgrade-handoff-banner").textContent})`);
      checkBtn.click();
      for (let n = 0; n < 300; n++) {
        if ($("upgrade-handoff-banner").querySelector(".preset-quick-setup-plan") && !$("preset-editor").inert) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const bannerText = $("upgrade-handoff-banner").textContent;
      check(bannerText.includes("19-07") && bannerText.includes("2400Hz") && bannerText.includes("[CLAR]"),
        "Quick Setup Kept as-is should show user-pinned 19-07 2400Hz with [CLAR] tip");
      $("menu-chip-mods").click();
      check(menuRow("19-05")?.textContent.includes("Following default"), "19-05 row should show Following default pill");
      check(menuRow("19-07")?.textContent.includes("Customized on radio") && menuRow("19-07")?.textContent.includes("[CLAR]"),
        "19-07 row should show Customized on radio pill and [CLAR] tip");
      click("radio-disconnect");
      for (let n = 0; n < 300; n++) {
        if (qsClosed) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      check(qsClosed, "Quick Setup port closed cleanly");

      // Applying an inline Quick Setup button bundle preserves unrelated unsaved edits in the button editor.
      await open(1280, "./presets.html?preset=recommended");
      const fkKeys = {
        "MODEKEYS,SSBA": "FUNC:05", "MODEKEYS,SSBB": "FUNC:02", "MODEKEYS,SSBC": "FUNC:04",
        "MODEKEYS,CWA": "FUNC:05", "MODEKEYS,CWB": "FUNC:02", "MODEKEYS,CWC": "FUNC:04",
        "MODEKEYS,DATAA": "FUNC:05", "MODEKEYS,DATAB": "FUNC:02", "MODEKEYS,DATAC": "FUNC:04",
        "MODEKEYS,FMA": "FUNC:05", "MODEKEYS,FMB": "FUNC:02", "MODEKEYS,FMC": "FUNC:04",
        "PAGES,P2A": "FUNC:10", "PAGES,P2B": "FUNC:08", "PAGES,P2C": "PAGE:MODS",
        "FAV,A": "FUNC:15", "FAV,B": "FUNC:05", "FAV,C": "FUNC:10",
        "MULTI,SHIFT": "TOOL:PWR",
      };
      const fkCaps = ["FK01C,00,FAV,007,01;", "FK01C,01,MODEKEYS,FFF,02;", "FK01C,02,PAGES,038,03;", "FK01C,03,MULTI,002,04;", "FK01C,04,END;"];
      let fkClosed = false;
      Object.defineProperty(win().navigator, "serial", { configurable: true, value: Object.assign(new EventTarget(), {
        async requestPort() {
          let input;
          return Object.assign(new EventTarget(), {
            async open() {},
            readable: new ReadableStream({ start(c) { input = c; } }),
            writable: new WritableStream({ write(bytes) {
              const cmd = new TextDecoder().decode(bytes);
              const [op, res, slot, val] = cmd.slice(0, -1).split(",");
              const key = `${res},${slot}`;
              let reply = { "AI;": "AI0;", "TX;": "TX0;", "ID;": "ID0650;", "VERAH065H;": "VER MV01-10 DSP02-05 LCD01-01;", "VS;": "?;" }[cmd];
              if (op === "FK01C") reply = fkCaps[Number(res)];
              if (op === "FK01Q") reply = `${cmd.slice(0, -1)},Y;`;
              if (op === "FK01W") { fkKeys[key] = val; reply = `FK01V,${key},${val};`; }
              if (op === "FK01R") reply = `FK01V,${key},${fkKeys[key]};`;
              if (reply) input.enqueue(new TextEncoder().encode(reply));
            } }),
            async close() { fkClosed = true; },
          });
        },
      }) });
      set("radio-baud", "4800");
      click("radio-connect");
      for (let n = 0; n < 300; n++) {
        if ($("connection").textContent === "USB connected" && !$("preset-editor").inert) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      // Make an unrelated unsaved Page 2 edit before applying Per-Mode Page 1 via Quick Setup.
      assign("PAGES,P2A", "menu:16-03");
      const bundleBox = $("upgrade-handoff-banner").querySelector('input[data-setup-bundle="per-mode-p1"]');
      check(Boolean(bundleBox), "Quick Setup per-mode-p1 bundle checkbox missing");
      bundleBox.click();
      win().confirm = () => true;
      const applyQsBtn = [...$("upgrade-handoff-banner").querySelectorAll("button")]
        .find(b => b.textContent.includes("Apply 1 Selected"));
      check(Boolean(applyQsBtn), "Quick Setup Apply button missing");
      applyQsBtn.click();
      for (let n = 0; n < 300; n++) {
        if ($("radio-status").textContent.includes("Verified 1 setting") && !$("preset-editor").inert) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      const afterBundle = (await exported()).configuration;
      check(afterBundle.modes.CWA.id === "SPEED" && afterBundle.pages.P2A.id === "16-03" &&
        $("draft-title").textContent.startsWith("Unsaved"),
        "applying Quick Setup button bundle must preserve unrelated unsaved Page 2 edits");
      click("radio-disconnect");
      for (let n = 0; n < 300; n++) {
        if (fkClosed) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      check(fkClosed, "Quick Setup FK bundle port closed cleanly");
    }
    return `Presets: 1280/390/320, private backup, v1/v2 downloads and reopen, selective Menu editing, invalid files, all sets, conflicts, hybrid, overwrite, blocked storage, layered upgrade, Quick Setup + EX1900 badges and ${"serial" in win().navigator ? "FAV, Recommended and sparse simulated USB with MODS" : "no USB"} passed`;
  } finally {
    frame.remove();
    for (const name of [cw.name, "Workshop 📻", "Radio snapshot"]) localStorage.removeItem(prefix + name);
    localStorage.removeItem(portablePrefix + v2.name);
    localStorage.removeItem("ft891-newer-factory-radio");
  }
})();
