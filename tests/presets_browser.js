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
  const layout = width => {
    check(frame.contentDocument.documentElement.scrollWidth <= width, `overflow: ${width}`);
    const keys = [...$("favorite-keys").children];
    check(keys.map(key => key.value).join("") === "ABC", "key order");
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
    const keys = { A: "FUNC:10", B: "MENU:1601", C: "FUNC:36" };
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
          const [op, , slot, value] = cmd.slice(0, -1).split(",");
          let reply = { "AI;": "AI0;", "TX;": "TX0;", "ID;": "ID0650;",
            "FK01C,00;": supported ? "FK01C,00,FAV,007,01;" : "?;", "FK01C,01;": "FK01C,01,END;" }[cmd];
          if (op === "FK01Q") reply = cmd.slice(0, -1) + ",Y;";
          if (op === "FK01W") keys[slot] = value;
          if (op === "FK01R" || op === "FK01W") reply = `FK01V,FAV,${slot},${keys[slot]};`;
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
    await until(() => $("radio-error").textContent.includes("other banks"), "unsupported bank");
    check($("radio-apply").disabled && writes().length === 1, "mixed file blocked");
    click("preset-new");
    const count = commands.length;
    click("radio-preview");
    await until(() => $("radio-error").textContent === "Enter a name of 1–80 characters.", "unnamed draft");
    set("preset-name", "New draft");
    click("radio-preview");
    await until(() => $("radio-error").textContent === "Choose at least one shortcut.", "empty draft");
    check(commands.length === count && $("radio-apply").disabled, "invalid drafts stay local");
    set("favorite-action", "menu:04-01");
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
    keys.B = "TOOL:NEW";
    click("radio-read");
    await until(() => !$("radio-warning").hidden, "unfamiliar current binding");
    check($("radio-copy").disabled && $("radio-keys").innerText.includes("TOOL:NEW"), "no lossy snapshot");
    click("radio-preview");
    await until(() => !$("radio-apply").disabled, "preview replacement");
    uncertain = true;
    click("radio-apply");
    await until(() => closed && $("radio-error").textContent.includes("Unconfirmed: F+B"), "interrupted write");
    check($("radio-connected").hidden && $("radio-apply").disabled && writes().length === 2, "no retry after uncertainty");
  };
  try {
    for (const width of [1280, 390, 320]) {
      await connected(width);
      await open(width);
      check(JSON.stringify(await exported()) === JSON.stringify(cw), "F+B only");
      check($("favorite-steps").textContent.includes("Hold B alone"), "Menu binding steps");
      check(["MOX", "TXW", "ATASUP", "ATASDOWN"].every(id =>
        $("favorite-action").querySelector(`[value="function:${id}"]`)?.disabled), "excluded actions");
      check(!$("favorite-action").querySelector('[value^="tool:"], [value^="page:"]'), "no simulated build choices");
      $("favorite-keys").firstElementChild.click();
      set("favorite-filter", "wdh");
      check($("favorite-count").textContent === "1 available", "F-LIST search");
      set("favorite-action", "function:WIDTH");
      check($("favorite-steps").textContent.includes("hold F and tap A"), "F-LIST binding steps");
      layout(width);
      click("favorite-omit");
      check(JSON.stringify(await exported()) === JSON.stringify(cw), "omission");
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
    check($("preset-error").textContent.includes("at least one"), "no empty saves");
    set("favorite-action", "menu:04-01");
    click("preset-save");
    await open(320);
    check($("preset-saved").length === 2, "two presets after reload");
    $("preset-saved").value = prefix + "Workshop 📻";
    click("preset-open");
    check($("favorite-action").value === "menu:04-01", "reopen saved draft");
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
    check($("other-bindings").textContent.includes("grid only") && $("other-bindings").children.length === 2, "preserved bank visibility");
    set("favorite-action", "menu:16-03");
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
    return "Presets: connection checks, wide and narrow layouts, F+B, editing, reload, invalid files, overwrite and blocked storage passed";
  } finally {
    frame.remove();
    for (const name of [cw.name, "Workshop 📻", "Radio snapshot"]) localStorage.removeItem(prefix + name);
  }
})();
