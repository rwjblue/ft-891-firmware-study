// agent-browser eval --stdin < tests/presets_browser.js on a disposable loopback origin.
(async () => {
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  const prefix = "ft891-button-preset-v1:";
  check(location.hostname === "127.0.0.1" && !Object.keys(localStorage).some(key => key.startsWith(prefix)),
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
  const open = async width => {
    frame.width = String(width);
    await new Promise(resolve => {
      frame.onload = resolve;
      frame.src = "./presets.html";
      if (!frame.isConnected) document.body.append(frame);
    });
    await frame.contentDocument.fonts.ready;
    check(win().innerWidth === width, `viewport: ${width}`);
    win().confirm = () => false;
  };
  const layout = (width, slots = "ABC") => {
    check(frame.contentDocument.documentElement.scrollWidth <= width, `overflow: ${width}`);
    const keys = [...$("layout-keys").children];
    check(keys.map(key => key.value).join("") === slots, "key order");
    for (const key of keys) {
      check(key.offsetTop === keys[0].offsetTop && key.offsetWidth >= 44 && key.offsetHeight >= 44 &&
        key.scrollWidth <= key.clientWidth, `clipped or small key: ${width}`);
    }
    check(keys.filter(k => k.getAttribute("aria-pressed") === "true").length === 1, "one editing target");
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
  const exported = async () => {
    let url;
    win().HTMLAnchorElement.prototype.click = function () { url = this.href; };
    click("preset-export");
    check(url?.startsWith("blob:"), "local JSON download");
    return (await fetch(url)).json();
  };
  const favorite = { type: "menu", id: "16-03" };
  const cw = { protocolVersion: 1, radio: "FT-891", name: "Quick access to CW power", configuration: { favorites: { B: favorite } } };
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
    check($("backup-use").disabled && $("backup-choices").children.length === 26, "all recovered, none selected");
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
    check($("layout-bindings").children.length === 2 && $("layout-bindings").innerText.includes("Quick Tune"), "ordinary JSON round trip");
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
  const connected = async width => {
    await open(width);
    if (!("serial" in win().navigator)) {
      check($("radio-connect").disabled && $("radio-status").textContent.includes("Web Serial"), "offline fallback");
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
    let mixed = false, deny = false, edit = false, switchKey = false, interrupt = false;
    const mods = ["PAGE:MODS,Y,001", "TOOL:QTUNE,Y,002", "TOOL:SWEEP,Y,003", "TOOL:PROFL,N,004", "TOOL:PLOT,N,005", "TOOL:NEW,Y,006", "END"];
    const choice = value => $("mods-actions").querySelector(`[value="${value}"]`);
    const writes = () => commands.filter(cmd => cmd.startsWith("FK01W"));
    let closed = false, requests = 0, supported = true, uncertain = false;
    const requestPort = async () => {
      requests++;
      let input;
      return Object.assign(new EventTarget(), {
        async open(options) { check(options.baudRate === 4800 && options.stopBits === 2, "CAT settings"); },
        readable: new ReadableStream({ start(c) { input = c; } }),
        writable: new WritableStream({ write(bytes) {
          const cmd = new TextDecoder().decode(bytes);
          commands.push(cmd);
          const [op, resource, slot, value] = cmd.slice(0, -1).split(",");
          const key = `${resource},${slot}`;
          let reply = { "AI;": "AI0;", "TX;": "TX0;", "ID;": "ID0650;",
            "FK01C,00;": supported ? "FK01C,00,FAV,007,01;" : "?;", "FK01C,01;": "FK01C,01,END;" }[cmd];
          if (mixed && op === "FK01C") reply = sparse[Number(resource)];
          if (op === "FK01A") {
            if (interrupt) return click("radio-disconnect");
            if (switchKey) {
              switchKey = false;
              $("layout-keys").firstElementChild.click();
            }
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
    await upload(JSON.stringify(cw));
    check(!requests, "offline until explicit connect");
    set("radio-baud", "4800");
    click("radio-connect");
    await until(() => !$("radio-connected").hidden, "connect");
    check(!writes().length && requests === 1 && $("radio-apply").disabled, "read-only discovery");
    check(!commands.some(cmd => cmd.startsWith("FK01A")), "no eager walks");
    click("mods-browse");
    await until(() => $("mods-status").textContent.includes("panel may still have tools"), "empty Favorites list");
    check(commands.at(-1) === "FK01A,FAV,B,000;" && !$("mods-actions").children.length, "empty at zero");
    const lock = "ft891-flash-uncertain-write";
    await navigator.locks.request(lock, { ifAvailable: true }, held => check(!held, "lock held through preview"));
    click("radio-copy");
    check(JSON.stringify(await exported()) === JSON.stringify(cw), "protect unsaved import from radio copy");
    click("radio-preview");
    await until(() => !$("radio-apply").disabled, "preview");
    const diff = $("radio-keys").innerText;
    check(["F+A · Leave alone", "F+B · Change", "Radio: Menu 16-01", "Preset: Menu 16-03", "F+C · Leave alone"]
      .every(label => diff.includes(label)), `CW preview: ${diff}`);
    layout(width);
    click("radio-apply");
    check(!writes().length && $("radio-status").textContent.includes("Cancelled"), "decline confirmation");
    const beforeBackup = commands.length;
    await inspect();
    check($("radio-apply").disabled, "opening a backup invalidates USB preview");
    option("FAV,B").click();
    win().confirm = () => true;
    click("backup-use");
    check($("radio-apply").disabled && commands.length === beforeBackup && requests === 1, "adoption does not contact connected peer");
    set("preset-name", "My CW preset");
    check($("radio-apply").disabled, "editing invalidates preview");
    click("radio-preview");
    await until(() => !$("radio-apply").disabled, "second preview");
    win().confirm = text => text.includes("F+B: MENU:1601 → MENU:1603");
    click("radio-apply");
    await until(() => $("radio-status").textContent.includes("Verified: F+B"), "verify");
    check(commands.at(-1) === "FK01R,FAV,B;", "fresh read-back");
    click("radio-preview");
    await until(() => $("radio-status").textContent.includes("already match"), "no-op");
    check($("radio-apply").disabled && writes().join() === "FK01W,FAV,B,MENU:1603;", "one write only");
    win().confirm = () => true;
    click("radio-copy");
    set("preset-name", "Radio snapshot");
    click("preset-save");
    const snapshot = await exported();
    check(snapshot.name === "Radio snapshot" && snapshot.configuration.favorites.A.id === "WIDTH" &&
      snapshot.configuration.favorites.B.id === "16-03" && snapshot.configuration.favorites.C.id === "TONEDCS" &&
      localStorage.getItem(prefix + snapshot.name), "named portable snapshot");
    localStorage.removeItem(prefix + snapshot.name);
    await upload(JSON.stringify({ ...cw, configuration: { ...cw.configuration, plain: { A: favorite } } }));
    click("radio-preview");
    await until(() => $("radio-error").textContent.includes("Global A"), "unsupported bank");
    check($("radio-apply").disabled && writes().length === 1, "mixed file blocked");
    click("preset-new");
    const count = commands.length;
    click("radio-preview");
    await until(() => $("radio-error").textContent === "Enter a name of 1–80 characters.", "unnamed draft");
    set("preset-name", "New draft");
    click("radio-preview");
    await until(() => $("radio-error").textContent === "Choose at least one shortcut.", "empty draft");
    check(commands.length === count && $("radio-apply").disabled, "invalid drafts stay local");
    set("layout-action", "menu:04-01");
    click("radio-preview");
    await until(() => !$("radio-apply").disabled, "completed draft");
    check(requests === 1 && !closed && writes().length === 1, "preview without reconnecting or writing");
    click("radio-disconnect");
    await until(() => closed && !$("radio-connect").disabled, "disconnect");
    await navigator.locks.request(lock, { ifAvailable: true }, held => check(held, "lock released"));
    supported = false;
    closed = false;
    click("radio-connect");
    await until(() => closed && $("radio-error").textContent.includes("Stock"), "unsupported firmware");
    check($("radio-connected").hidden && !$("radio-connect").disabled, "reconnect discards discovery");
    supported = true;
    closed = false;
    click("preset-example");
    click("radio-connect");
    await until(() => !$("radio-connected").hidden, "reconnect");
    keys["FAV,B"] = "TOOL:NEW";
    click("radio-read");
    await until(() => !$("radio-warning").hidden, "unfamiliar current binding");
    check($("radio-copy").disabled && $("radio-keys").innerText.includes("TOOL:NEW"), "no lossy snapshot");
    click("radio-preview");
    await until(() => !$("radio-apply").disabled, "preview replacement");
    win().confirm = text => text.includes("can’t recreate") && text.includes("TOOL:NEW");
    uncertain = true;
    click("radio-apply");
    await until(() => closed && $("radio-error").textContent.includes("Unconfirmed: F+B"), "interrupted write");
    check($("radio-connected").hidden && $("radio-apply").disabled && writes().length === 2, "no retry after uncertainty");

    mixed = true;
    uncertain = false;
    win().confirm = () => true;
    click("radio-connect");
    await until(() => !$("radio-connected").hidden, "sparse layout");
    check($("radio-keys").children.length === 4 && !$("radio-keys").textContent.includes("F+A"), "discard old masks");
    click("radio-copy");
    const copied = (await exported()).configuration;
    check(copied.pages.P2C.id === "MODS" && copied.multi.SHIFT.id === "16-01" && copied.modes.FMC.id === "TXW" &&
      copied.modes.DATAA.id === "TUNER" && !copied.favorites, "faithful sparse snapshot");
    set("layout-group", "MULTI dial");
    layout(width, "NORMALSHIFT");
    check($("layout-keys").lastElementChild.getAttribute("aria-pressed") === "true", "only Shift available");
    set("layout-action", "function:WIDTH");
    set("layout-group", "DATA / RTTY");
    layout(width, "DATAADATABDATAC");
    set("layout-action", "function:SHIFT");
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
    click("radio-preview");
    await until(() => !$("radio-apply").disabled, "mixed preview");
    const review = $("radio-keys").innerText;
    check(review.includes("Page 2 · C · Already matches") && review.includes("DATA / RTTY · A · Change") &&
      review.includes("F + turn MULTI · Change"), "review changes and matches");
    layout(width, "DATAADATABDATAC");
    click("radio-apply");
    await until(() => $("radio-status").textContent.includes("Verified: DATA"), "mixed applied");
    check(writes().slice(2).join("") === "FK01W,MODEKEYS,DATAA,FUNC:09;FK01W,MULTI,SHIFT,FUNC:10;", "only confirmed changes");
    set("layout-group", "Page 2");
    check(!$("layout-mods").hidden && !$("mods-browse").hidden, "available, unbrowsed P2C");
    const start = commands.length;
    switchKey = true;
    click("mods-browse");
    await until(() => $("radio-status").textContent.includes("MODS checked"), "finished MODS walk");
    check($("layout-mods").hidden && !$("mods-actions").children.length && $("layout-readout").textContent.includes("Page 2 · A"),
      "no choices for unavailable P2A after selection changes mid-walk");
    $("layout-keys").lastElementChild.click();
    check(choice("TOOL:NEW").disabled && choice("TOOL:PLOT").disabled && choice("TOOL:PROFL").disabled, "unknown and grid-only disabled");
    check(choice("PAGE:MODS").textContent.includes("grid") && choice("PAGE:MODS").getAttribute("aria-pressed") === "true", "page shortcut");
    for (const code of ["QTUNE", "SWEEP"]) check(choice(`TOOL:${code}`).textContent.includes("can transmit"), "later TX warning");
    layout(width, "P2AP2BP2C");
    choice("TOOL:QTUNE").click();
    check(frame.contentDocument.activeElement === choice("TOOL:QTUNE") && (await exported()).configuration.pages.P2C.id === "QTUNE",
      "select in draft and restore focus");
    check(commands.slice(start).join() === ["AI;", "TX;", ...mods.map((_, i) => `FK01A,PAGES,P2C,00${i};`)].join(), "browse and pick only read");
    click("radio-preview");
    await until(() => !$("radio-apply").disabled, "tool preview");
    check(commands.includes("FK01Q,PAGES,P2C,TOOL:QTUNE;") && writes().length === 4, "probe, no writes");
    win().confirm = text => text.includes("PAGE:MODS → TOOL:QTUNE");
    click("radio-apply");
    await until(() => $("radio-status").textContent.includes("Verified: Page 2"), "tool apply");
    check(commands.slice(-2).join() === "FK01W,PAGES,P2C,TOOL:QTUNE;,FK01R,PAGES,P2C;", "write and verify");
    const oldChoice = choice("PAGE:MODS");
    click("radio-disconnect");
    await until(() => !$("radio-connect").disabled, "mixed disconnect");
    check($("layout-mods").hidden && !choice("TOOL:QTUNE"), "discard on disconnect");
    click("radio-connect");
    await until(() => !$("radio-connected").hidden, "new session");
    oldChoice.click();
    check(!choice("TOOL:QTUNE") && !$("mods-browse").hidden && $("layout-readout").textContent.includes("QTUNE"), "no stale options or edits");
    interrupt = true;
    click("mods-browse");
    await until(() => !$("radio-connect").disabled, "interrupted browse");
    check($("layout-mods").hidden && !choice("TOOL:QTUNE") && writes().length === 5, "interrupted browse clears choices");
  };
  try {
    for (const width of [1280, 390, 320]) {
      await backup(width);
      await connected(width);
      await open(width);
      check(JSON.stringify(await exported()) === JSON.stringify(cw), "F+B only");
      check($("layout-steps").textContent.includes("Hold B alone"), "Menu binding steps");
      check(["MOX", "TXW", "ATASUP", "ATASDOWN"].every(id =>
        $("layout-action").querySelector(`[value="function:${id}"]`)?.disabled), "excluded actions");
      check(!$("layout-action").querySelector('[value^="tool:"], [value^="page:"]'), "no simulated build choices");
      $("layout-keys").firstElementChild.click();
      set("layout-filter", "wdh");
      check($("layout-count").textContent === "1 match", "F-LIST search");
      set("layout-action", "function:WIDTH");
      check($("layout-steps").textContent.includes("hold F and tap A"), "F-LIST binding steps");
      layout(width);
      click("layout-omit");
      check(JSON.stringify(await exported()) === JSON.stringify(cw), "omission");
      set("layout-group", "Global A/B/C");
      check($("layout-count").textContent === "43 matches" && !$("layout-action").querySelector('[value^="menu:"]'), "global F-LIST only");
      set("layout-action", "function:MOX");
      for (const title of ["Page 1", "Page 2", "SSB", "CW", "DATA / RTTY", "FM / AM"]) {
        set("layout-group", title);
        check($("layout-action").disabled && $("layout-warning").textContent.includes("Global"), "global conflict");
      }
      $("layout-bindings").lastElementChild.click();
      check(frame.contentDocument.activeElement.value === "A" && $("layout-group").value === "Global A/B/C", "overview restores focus");
      click("layout-omit");
      set("layout-group", "Page 1");
      set("layout-action", "menu:16-03");
      check($("layout-steps").textContent.includes("Tap A briefly"), "page-specific prompt");
      set("layout-group", "CW");
      check($("layout-action").disabled && $("layout-warning").textContent.includes("replace page 1"), "P1 conflict");
      set("layout-group", "Page 1");
      click("layout-omit");
      for (const title of ["Page 2", "SSB", "CW", "DATA / RTTY", "FM / AM"]) {
        set("layout-group", title);
        check(!$("layout-action").disabled, title);
        set("layout-action", "function:WIDTH");
      }
      set("layout-group", "MULTI dial");
      check($("layout-count").textContent === "172 matches" && !$("layout-action").querySelector('[value="menu:17-01"], [value="function:MOX"]'), "dial choices");
      set("layout-action", "function:DNR");
      $("layout-keys").lastElementChild.click();
      set("layout-action", "menu:16-01");
      layout(width, "NORMALSHIFT");
      const config = (await exported()).configuration;
      check(config.multi.SHIFT.id === "16-01" && config.multi.NORMAL.id === "DNR" && config.pages.P2A.id === "WIDTH" &&
        config.favorites.B.id === "16-03" && Object.keys(config.modes).join() === "SSBA,CWA,DATAA,FMA" &&
        !$("panel-hybrid").hidden && !config.plain, "hybrid, independent Favorites and dials");
    }
    await open(320);
    check($("preset-delete").disabled, "cannot delete with no saves");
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
      frame.contentDocument.activeElement === $("layout-action"), "empty save focuses action with inline guidance");
    set("layout-action", "menu:04-01");
    click("preset-save");
    await open(320);
    check($("preset-saved").length === 2, "two presets after reload");
    $("preset-saved").value = prefix + "Workshop 📻";
    click("preset-open");
    check($("layout-action").value === "menu:04-01", "reopen saved draft");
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
    check($("layout-bindings").textContent.includes("Operating profiles") && $("layout-bindings").children.length === 2, "preserved bank visibility");
    $("layout-bindings").firstElementChild.click();
    check($("layout-warning").textContent.includes("outside") && $("layout-readout").textContent.includes("PROFL"), "outside picker");
    set("layout-group", "Menu Favorites");
    $("layout-keys").children[1].click();
    set("layout-action", "menu:16-03");
    layout(320);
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
    return `Presets: 1280/390/320, private backup, all sets, conflicts, hybrid, reload, invalid files, overwrite, blocked storage and ${"serial" in win().navigator ? "FAV + sparse simulated USB with MODS" : "no USB"} passed`;
  } finally {
    frame.remove();
    for (const name of [cw.name, "Workshop 📻", "Radio snapshot"]) localStorage.removeItem(prefix + name);
  }
})();
