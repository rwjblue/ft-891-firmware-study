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
  try {
    for (const width of [1280, 390, 320]) {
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
    return "Presets: wide and narrow layouts, F+B, editing, reload, invalid files, overwrite and blocked storage passed";
  } finally {
    frame.remove();
    for (const name of [cw.name, "Workshop 📻"]) localStorage.removeItem(prefix + name);
  }
})();
