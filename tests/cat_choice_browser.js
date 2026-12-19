// Run via agent-browser eval --stdin on a disposable loopback flash.html.
// Only the child frame uses the synthetic MAIN fingerprint. Its invalid vector
// must stop the pinned engine before it even opens the fake programming port.
(async () => {
  if (location.hostname !== "127.0.0.1" || localStorage.getItem("ft891-flash-uncertain-write")) {
    throw new Error("Use a clean loopback test origin");
  }
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  const until = async (pred, label) => {
    for (let i = 0; i < 300; i++) {
      if (pred()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(label);
  };
  const frame = document.createElement("iframe");
  try {
    frame.src = "./flash.html?preset=stock&target=main";
    await new Promise(resolve => { frame.onload = resolve; document.body.append(frame); });
    const win = frame.contentWindow, $ = id => win.document.getElementById(id);
    let opens = 0, picks = 0;
    const fakePort = (verReply = "VER MV01-10 DSP02-05 LCD01-01;") => ({
      reply: "ID0650;",
      verReply,
      vsReply: "?;",
      commands: [],
      getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea70 }),
      open({ baudRate }) {
        check(verify.disabled && verify.textContent === "Verifying…" && capture.disabled, "missing verification progress");
        check(baudRate === Number(baud.value), "checked the wrong CAT rate");
        opens++;
        this.readable = new win.ReadableStream({ start: input => { this.input = input; } });
        this.writable = new win.WritableStream({ write: bytes => {
          const cmd = new TextDecoder().decode(bytes);
          this.commands.push(cmd);
          if (cmd === "ID;") {
            this.input.enqueue(new win.TextEncoder().encode(this.reply));
          } else if (cmd === "VERAH065H;") {
            check(this.reply === "ID0650;", "queried versions after failed ID");
            this.input.enqueue(new win.TextEncoder().encode(this.verReply));
          } else if (cmd === "VS;") {
            check(this.reply === "ID0650;", "queried VS after failed ID");
            this.input.enqueue(new win.TextEncoder().encode(this.vsReply));
          } else {
            throw new Error(`unexpected command: ${cmd}`);
          }
        } });
      },
      close() {},
    });
    let selected = fakePort();
    const stub = () => {
      win.navigator.serial.requestPort = async () => {
        picks++;
        if (!selected) throw new win.DOMException("Cancelled", "NotFoundError");
        return selected;
      };
    };
    stub();
    const verify = $("btn-fram-verify"), change = $("btn-fram-change-port");
    const capture = $("btn-fram-capture"), baud = $("fram-baud");
    const visible = el => el.getClientRects().length > 0;
    const verified = () => !capture.disabled && !visible(verify) && visible(change) && visible($("cat-verified"));
    check(visible(verify) && !visible(change) && capture.disabled, "initial verification controls");
    verify.click();
    await until(verified, "CAT verification failed");
    verify.click(); // Even a stale click must not recheck a verified port.
    selected = null;
    change.click();
    await until(() => !change.disabled, "cancelled picker stuck");
    check(verified() && opens === 1 && picks === 2, "cancellation lost verification or repeated CAT");

    selected = fakePort();
    selected.reply = "ID0000;";
    change.click();
    await until(() => !verify.disabled && verify.textContent === "Retry", "replacement port not checked");
    check(visible(verify) && visible(change) && capture.disabled && !visible($("cat-verified")), "stale verification");
    selected.reply = "ID0650;";
    verify.click();
    await until(verified, "same-port retry failed");
    check(opens === 3 && picks === 3, "retry prompted for a port");
    baud.value = "9600";
    baud.dispatchEvent(new win.Event("change"));
    check(capture.disabled && visible(verify) && !visible($("cat-verified")), "baud change retained verification");
    selected = fakePort();
    change.click();
    await until(verified, "new port required a second click");
    const disconnect = new win.Event("disconnect");
    Object.defineProperty(disconnect, "target", { value: selected });
    win.navigator.serial.dispatchEvent(disconnect);
    check(capture.disabled && visible(verify) && !visible(change), "disconnect retained verification");
    selected = fakePort("VER MV01-10 DSP02-08 LCD01-01;");
    verify.click();
    await until(verified, "reconnect failed");
    // Factory DSP V02-08 must immediately hard-block DSP in Step 3 (with no stock-reinstall override),
    // while using calm non-alarmist styling when the current selection does not target DSP.
    $("target-dsp").click();
    check(visible($("board-downgrade-banner")), "missing DSP V02-08 downgrade block banner");
    check($("board-downgrade-banner").classList.contains("flash-alert-warn") && !$("board-downgrade-banner").classList.contains("flash-alert-danger"), "untouched DSP V02-08 banner should be calm warning, not danger");
    check(!visible($("board-unneeded-banner")), "downgrade-blocked DSP should not show unneeded banner");
    check($("chk-force-stock-reinstall").disabled && !visible($("force-stock-reinstall-wrap")), "downgrade-blocked DSP offered stock reinstall");
    check($("target-badge-dsp").textContent === "Kept at V02-08" && !$("target-dsp").classList.contains("is-blocked"), "untouched DSP tile should show calm Kept at V02-08 badge");
    check($("btn-run-flash").disabled && /Downgrade Prevented/i.test($("btn-run-flash").textContent), "DSP downgrade button not blocked");
    check($("btn-download-bin").disabled, "downgrade-blocked DSP single-board download was not disabled");
    check($("chk-confirm-erase").disabled && $("chk-confirm-board-version").disabled && $("chk-skip-cat").disabled, "downgrade checkboxes not disabled");
    check(!visible($("board-setup")) && !visible($("live-write-danger")), "downgrade setup or erase box still visible");
    // Sticky localStorage record must have been persisted after seeing factory DSP V02-08.
    check(Boolean(localStorage.getItem("ft891-newer-factory-radio")), "DSP V02-08 was not saved to sticky localStorage warning");
    // Selecting a DSP mod (scope) on a DSP V02-08 radio must escalate to red danger styling on the tile & banner.
    $("flash-mode-patched").click();
    const scopeBox = win.document.querySelector('.flash-mod-checkbox[data-mod-id="scope"]');
    check(Boolean(scopeBox), "missing scope mod checkbox");
    if (!scopeBox.checked) scopeBox.click();
    $("target-dsp").click();
    check($("target-badge-dsp").textContent === "Downgrade blocked" && $("target-dsp").classList.contains("is-blocked"), "conflicting DSP mod did not escalate DSP tile to Downgrade blocked");
    check($("board-downgrade-banner").classList.contains("flash-alert-danger"), "conflicting DSP mod did not escalate downgrade banner to danger");
    scopeBox.click();
    $("flash-mode-stock").click();
    // On an already-stock MAIN V01-10 radio in Restore Stock, MAIN is unneeded by default,
    // with an explicit same-version stock-reinstall opt-in (since VER alone cannot prove stock bytes).
    $("target-main").click();
    check(!visible($("board-downgrade-banner")), "MAIN wrongly downgrade-blocked on DSP V02-08 radio");
    check(visible($("board-unneeded-banner")), "already-stock MAIN should show unneeded banner");
    check(visible($("force-stock-reinstall-wrap")) && !$("chk-force-stock-reinstall").checked && !$("chk-force-stock-reinstall").disabled,
      "same-version Restore Stock MAIN missing explicit reinstall opt-in");
    check($("btn-run-flash").disabled && /No Flash Needed \(MAIN\)/.test($("btn-run-flash").textContent), "already-stock MAIN not blocked as unneeded");
    check(!visible($("board-setup")) && !visible($("cat-required")) && !visible($("live-write-danger")), "unneeded MAIN setup or controls still visible");
    // Checking the explicit stock reinstall opt-in unlocks MAIN setup (Dry Run) and clears on uncheck.
    $("chk-force-stock-reinstall").click();
    check(visible($("board-setup")) && !$("btn-run-flash").disabled, "explicit stock reinstall did not unlock MAIN");
    $("chk-force-stock-reinstall").click();
    check(!visible($("board-setup")) && $("btn-run-flash").disabled, "unchecking stock reinstall did not re-block MAIN");
    const catOpens = opens;
    await new Promise(resolve => { frame.onload = resolve; win.location.reload(); });
    // After reload without a fresh CAT read, the sticky newer-factory-radio banner must surface and dismiss cleanly.
    check(visible($("newer-radio-sticky-banner")) && /DSP V02-08/.test($("newer-radio-sticky-msg").textContent), "sticky newer-factory-radio banner missing after reload");
    $("btn-dismiss-newer-radio").click();
    check(!visible($("newer-radio-sticky-banner")) && !localStorage.getItem("ft891-newer-factory-radio"), "sticky newer-factory-radio banner did not dismiss");
    selected = fakePort(); // different handle, identical USB IDs
    stub();
    // The invalid image leaves a recovery stop. Keep it inside this frame,
    // never clear or replace a warning in the real origin's storage.
    const storage = new Map();
    Object.defineProperty(win, "localStorage", { value: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    } });
    const dry = $("chk-dry-run"), forceStock = $("chk-force-stock-reinstall"), skip = $("chk-skip-cat"), boardConfirm = $("chk-confirm-board-version"), erase = $("chk-confirm-erase"), run = $("btn-run-flash");
    check(dry.checked && !forceStock.checked && !skip.checked && !boardConfirm.checked && !erase.checked && $("btn-fram-capture").disabled, "reload retained authorization");
    await until(() => win.performance.getEntriesByType("resource").some(e => e.name.endsWith("/meta.json")), "missing engine metadata");
    check($("btn-download-bin").disabled, "use a clean profile without cached images");
    // Load synthetic MAIN + DSP so neither enters the firmware cache (PANEL stays missing).
    const script = win.document.createElement("script");
    script.type = "module";
    script.textContent = `
      import { STOCK_FINGERPRINTS, FLASH_SIZE, sha256Hex } from './patcher.js';
      const data = new Uint8Array(FLASH_SIZE);
      STOCK_FINGERPRINTS.main.sha256 = await sha256Hex(data);
      const dspData = new Uint8Array(STOCK_FINGERPRINTS.dsp.size);
      STOCK_FINGERPRINTS.dsp.sha256 = await sha256Hex(dspData);
      const files = new DataTransfer();
      files.items.add(new File([data], 'synthetic.bin'));
      files.items.add(new File([dspData], 'synthetic.dat'));
      const input = document.getElementById('fw-file-input');
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    `;
    win.document.body.append(script);
    await until(() => !$("btn-download-bin").disabled, "synthetic image not prepared");
    dry.click();
    check(skip.disabled && run.disabled, "allowed missing port");
    // Step 3 CAT prerequisite box explains why normal-mode CAT verification matters even before a port is picked.
    check(visible($("cat-required")), "missing CAT prerequisite box on live MAIN");
    check(/Recommended: verify CAT in normal mode first/.test($("cat-required-heading").textContent), "unexpected MAIN CAT heading");
    check(/Enhanced.*VERAH065H;.*automatically blocks firmware downgrades/s.test($("cat-required").textContent), "missing why-CAT explanation");
    const choose = async () => {
      $("btn-select-port").click();
      await until(() => !skip.disabled, "port not selected");
      check(!skip.checked && !boardConfirm.checked && !erase.checked && run.disabled, "choices survived a port change");
      skip.click();
      check(visible($("board-version-gate")) && /18-01 MAIN/.test($("board-version-gate").textContent) && !boardConfirm.checked && !visible($("live-write-danger")) && run.disabled && $("btn-fram-capture").disabled, "MAIN skip-CAT did not gate on Menu 18-01 confirmation");
      boardConfirm.click();
      check(visible($("live-write-danger")) && !erase.checked && run.disabled, "MAIN version confirmation supplied erase confirmation");
      erase.click();
      check(!run.disabled, "confirmed attempt unavailable");
    };
    await choose();
    selected = fakePort();
    await choose();
    run.click();
    await until(() => !dry.disabled, "attempt stuck");
    check(/reset vector/.test($("flash-log").textContent), "image check did not stop the attempt");
    check(opens === catOpens && dry.checked && !skip.checked && !erase.checked, "extra open or stale choices");
    const stop = $("uncertain-write-banner");
    check(!stop.classList.contains("hidden") && run.disabled, "missing recovery stop");
    $("btn-dismiss-uncertain").click();
    await until(() => stop.classList.contains("hidden"), "test stop not dismissed");
    dry.click();
    check(run.disabled && !skip.checked && !skip.disabled, "retry armed or unavailable");
    // Without any DSP mod or detected DSP update, DSP must be blocked as unneeded by default.
    // In Restore Stock mode, an explicit stock-reinstall opt-in is available and still preserves CAT + Menu 18-02 + erase gates.
    $("target-dsp").click();
    check(visible($("board-unneeded-banner")) && /no flash needed for DSP/i.test($("board-unneeded-heading").textContent), "unneeded DSP banner missing");
    check(/V02-08/.test($("board-unneeded-msg").textContent), "unneeded DSP banner missing factory V02-08 explanation");
    check(!visible($("board-setup")) && !visible($("flash-safety")) && !visible($("cat-required")) &&
      !visible($("dsp-safety-banner")) && !visible($("board-version-gate")) && !visible($("live-write-danger")), "unneeded DSP exposed setup or write controls");
    check(skip.disabled && boardConfirm.disabled && erase.disabled && run.disabled && /No Flash Needed \(DSP\)/.test(run.textContent), "unneeded DSP controls not disabled");
    check(visible($("force-stock-reinstall-wrap")) && !forceStock.checked && !forceStock.disabled, "Restore Stock DSP missing explicit reinstall opt-in");
    forceStock.click();
    check(visible($("dsp-safety-banner")) && visible($("cat-required")) && !visible($("skip-cat-wrap")) && !visible($("board-version-gate")) && !visible($("live-write-danger")) && run.disabled,
      "Restore Stock DSP opt-in bypassed CAT/Lab-Mode DSP gates");
    forceStock.click();
    check(!visible($("dsp-safety-banner")) && !visible($("cat-required")) && run.disabled, "unchecking Restore Stock DSP opt-in did not re-block DSP");
    // Adding a DSP mod (offline synthetic DSP custom patch in Open Firmware mode) unlocks the gated uninspected DSP flow
    // while blocking untouched PANEL as unneeded with NO stock-reinstall override in Open Firmware mode.
    $("flash-mode-patched").click();
    for (const box of [...win.document.querySelectorAll(".flash-mod-checkbox:checked")]) box.click();
    const dspPatch = JSON.stringify({
      id: "synthetic-dsp-test",
      name: "Synthetic DSP Test",
      targets: { dsp: { format: "dat", regions: [{ offset: 0, expect: "00", hex: "01" }] } },
    });
    const customFiles = new win.DataTransfer();
    customFiles.items.add(new win.File([dspPatch], "synthetic-dsp.patch.json", { type: "application/json" }));
    const customInput = $("custom-patch-input");
    customInput.files = customFiles.files;
    customInput.dispatchEvent(new win.Event("change"));
    await until(() => $("target-badge-dsp").textContent === "Required" || $("target-badge-dsp").textContent === "Selected",
      "DSP mod did not enter flashing plan");
    $("target-dsp").click();
    await until(() => !$("btn-download-bin").disabled && !visible($("board-unneeded-banner")) && visible($("dsp-safety-banner")),
      "DSP mod did not enable gated DSP flow");
    // Outside Lab Mode, DSP forbids Skip CAT entirely.
    check(visible($("cat-required")) && /Required: verify CAT in normal mode before flashing DSP/.test($("cat-required-heading").textContent), "DSP CAT heading did not require CAT outside Lab Mode");
    check(!visible($("skip-cat-wrap")) && skip.disabled && !skip.checked, "DSP exposed Skip CAT outside Lab Mode");
    check(!visible($("board-version-gate")) && !visible($("live-write-danger")) && run.disabled && /CAT Verification Required \(DSP\)/.test(run.textContent), "uninspected DSP outside Lab Mode not blocked");
    // Enabling Lab Mode reveals the Skip CAT recovery path, still gated on Menu 18-02 confirmation + erase confirmation.
    win.document.documentElement.setAttribute("data-ft891-lab", "1");
    win.dispatchEvent(new win.CustomEvent("ft891:lab-mode-change", { detail: { enabled: true } }));
    check(visible($("skip-cat-wrap")) && !skip.disabled && !skip.checked && run.disabled, "Lab Mode did not reveal DSP Skip CAT");
    skip.click();
    check(visible($("board-version-gate")) && /18-02 DSP/.test($("board-version-gate").textContent) && !boardConfirm.checked && !visible($("live-write-danger")) && run.disabled, "DSP skip-CAT did not gate on Menu 18-02 confirmation");
    boardConfirm.click();
    check(visible($("live-write-danger")) && !erase.checked && run.disabled, "DSP version confirmation supplied erase confirmation");
    erase.click();
    check(!run.disabled, "confirmed Lab-Mode uninspected DSP attempt unavailable");
    boardConfirm.click();
    check(!boardConfirm.checked && !erase.checked && !visible($("live-write-danger")) && run.disabled, "unchecking DSP version confirmation retained erase confirmation");
    win.document.documentElement.removeAttribute("data-ft891-lab");
    win.dispatchEvent(new win.CustomEvent("ft891:lab-mode-change", { detail: { enabled: false } }));
    check(!visible($("skip-cat-wrap")) && !skip.checked && skip.disabled && run.disabled, "disabling Lab Mode did not re-lock DSP Skip CAT");
    // On this DSP-only custom build in Open Firmware mode, untouched PANEL is blocked as unneeded with NO override.
    $("target-panel").click();
    check(visible($("board-unneeded-banner")) && /No Flash Needed \(PANEL\)/.test(run.textContent),
      "untouched PANEL not blocked as unneeded");
    check(!visible($("force-stock-reinstall-wrap")) && forceStock.disabled, "Open Firmware mode offered stock reinstall override on untouched PANEL");
    check(run.disabled && !visible($("board-setup")) && !visible($("cat-required")) && !visible($("live-write-danger")),
      "untouched PANEL exposed setup or write controls");
    return "CAT verification, port change, cancellation, retry, baud change, disconnect, reload, sticky newer-radio warning, downgrade blocking, unneeded-board blocking, Menu 18-01/18-02 gates, Lab-Mode DSP Skip CAT lock, and image check passed";
  } finally {
    localStorage.removeItem("ft891-newer-factory-radio");
    frame.remove();
  }
})();
