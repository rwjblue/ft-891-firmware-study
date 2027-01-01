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
    // Selecting a DSP mod (scope) on a DSP V02-08 radio must escalate to red danger styling on the tile & banner,
    // label incompatible checkboxes in Customize, and offer in-place conflict actions in Step 2 and Step 3.
    $("flash-mode-patched").click();
    const scopeBox = win.document.querySelector('.flash-mod-checkbox[data-mod-id="scope"]');
    check(Boolean(scopeBox), "missing scope mod checkbox");
    check(scopeBox.closest(".flash-mod-item")?.classList.contains("is-incompatible"), "scope mod row not tagged incompatible for DSP V02-08");
    check(/DSP V02-08/.test(scopeBox.closest(".flash-mod-item")?.textContent || ""), "scope mod row missing detected DSP V02-08 note");
    if (!scopeBox.checked) scopeBox.click();
    $("target-dsp").click();
    check($("target-badge-dsp").textContent === "Downgrade blocked" && $("target-dsp").classList.contains("is-blocked"), "conflicting DSP mod did not escalate DSP tile to Downgrade blocked");
    check($("board-downgrade-banner").classList.contains("flash-alert-danger"), "conflicting DSP mod did not escalate downgrade banner to danger");
    check(visible($("radio-snapshot-conflict")) && visible($("btn-snapshot-remove-incompatible")) && visible($("btn-snapshot-use-recommended")),
      "Step 2 snapshot bar missing DSP-only conflict action buttons");
    check(visible($("board-downgrade-actions")) && visible($("btn-downgrade-remove-incompatible")) && visible($("btn-downgrade-use-recommended")),
      "Step 3 downgrade banner missing DSP-only conflict action buttons");
    // Selection-blocked companion board (MAIN) must also block single-board download.
    $("target-main").click();
    check($("btn-download-bin").disabled && /incompatible mod/i.test($("btn-download-bin").textContent),
      "selection-blocked MAIN single-board download was not blocked");
    // Clicking Switch to Recommended (MAIN + PANEL) in Step 2 clears the DSP conflict and unlocks MAIN + PANEL.
    $("btn-snapshot-use-recommended").click();
    check(!$("radio-snapshot-conflict"), "Switch to Recommended did not clear Step 2 conflict strip");
    check(!visible($("board-downgrade-actions")), "Switch to Recommended left Step 3 conflict actions visible");
    check($("flash-selected-count").textContent === "Recommended", "Switch to Recommended did not select Recommended");
    check($("target-badge-dsp").textContent === "Kept at V02-08" && !$("target-dsp").classList.contains("is-blocked"),
      "DSP tile did not return to calm Kept at V02-08 after switching to Recommended");
    // Adding DSP 02-05 mods (dsp-idle + cat-dvs-upload) on top of Recommended triggers partial removal (& continue)
    // in both Step 2 and Step 3 without offering Switch to Recommended.
    const dspIdleBox = win.document.querySelector('.flash-mod-checkbox[data-mod-id="dsp-idle"]');
    check(Boolean(dspIdleBox), "missing dsp-idle checkbox");
    dspIdleBox.click();
    const dvsUploadBox = win.document.querySelector('.flash-mod-checkbox[data-mod-id="cat-dvs-upload"]');
    check(Boolean(dvsUploadBox), "missing cat-dvs-upload checkbox");
    dvsUploadBox.click();
    check(visible($("radio-snapshot-conflict")) && visible($("btn-snapshot-remove-incompatible")) && !$("btn-snapshot-use-recommended"),
      "Step 2 conflict strip should offer partial removal without Switch to Recommended when MAIN/PANEL mods remain");
    check(/Remove 2 incompatible DSP mods & continue/.test($("btn-snapshot-remove-incompatible").textContent),
      `unexpected Step 2 removal button label: ${$("btn-snapshot-remove-incompatible").textContent}`);
    check(visible($("board-downgrade-actions")) && visible($("btn-downgrade-remove-incompatible")) && !visible($("btn-downgrade-use-recommended")),
      "Step 3 downgrade banner missing partial removal button");
    $("btn-downgrade-remove-incompatible").click();
    check(!$("radio-snapshot-conflict"), "Step 3 one-click removal did not clear Step 2 conflict strip");
    check($("flash-selected-count").textContent === "Recommended", "one-click DSP removal did not preserve Recommended MAIN+PANEL mods");
    check($("target-badge-dsp").textContent === "Kept at V02-08" && !$("target-dsp").classList.contains("is-blocked"),
      "one-click DSP removal did not restore calm Kept at V02-08 on DSP tile");
    check(!visible($("board-downgrade-banner")), "one-click DSP removal did not unblock MAIN in Step 3");
    // Also verify Step 2 removal button directly for a single incompatible mod.
    win.document.querySelector('.flash-mod-checkbox[data-mod-id="dsp-idle"]').click();
    check(visible($("btn-snapshot-remove-incompatible")) && /Remove DSP Idle Sleep \(02-05\) & continue/.test($("btn-snapshot-remove-incompatible").textContent),
      "Step 2 single-mod removal button missing expected label");
    $("btn-snapshot-remove-incompatible").click();
    check(!$("radio-snapshot-conflict") && $("flash-selected-count").textContent === "Recommended",
      "Step 2 one-click removal did not restore Recommended");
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
    check(/reset vector/.test($("flash-log").textContent) && /No erase or write command was sent/.test($("flash-log").textContent), "image check did not stop the attempt cleanly");
    check(opens === catOpens && dry.checked && !skip.checked && !erase.checked, "extra open or stale choices");
    check($("uncertain-write-banner").classList.contains("hidden"), "pre-send MAIN preflight error wrongly left uncertain-write warning armed");
    check(visible($("sync-failure")), "pre-send MAIN preflight error did not show safe no-write #sync-failure");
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
    check(visible($("dsp-safety-banner")) && visible($("cat-required")) && visible($("skip-cat-wrap")) && !visible($("board-version-gate")) && !visible($("live-write-danger")) && run.disabled,
      "Restore Stock DSP opt-in bypassed CAT/Menu 18-02/erase gates");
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
    // Outside Lab Mode (when no newer factory DSP notice is present), DSP strongly recommends CAT
    // and allows explicit Skip CAT + Menu 18-02 <= V02-05 confirmation + erase confirmation with a direct recovery guide link.
    check(visible($("cat-required")) && /Strongly recommended: verify CAT in normal mode before flashing DSP/.test($("cat-required-heading").textContent), "DSP CAT heading missing strong recommendation");
    check(visible($("skip-cat-wrap")) && !skip.disabled && !skip.checked && run.disabled, "uninspected DSP missing Skip CAT outside Lab Mode");
    check(!visible($("board-version-gate")) && !visible($("live-write-danger")) && run.disabled, "uninspected DSP exposed version or erase box before Skip CAT");
    skip.click();
    check(visible($("board-version-gate")) && /18-02 DSP VERSION/.test($("board-version-confirm-label").textContent) && !boardConfirm.checked && !visible($("live-write-danger")) && run.disabled,
      "DSP skip-CAT did not gate on Menu 18-02 confirmation");
    check(visible($("board-version-guide-link")) && $("board-version-guide-link").getAttribute("href") === "./recovery.html#do-not-downgrade-newer-factory-dsp-firmware",
      "DSP Menu 18-02 gate missing direct link to rev-5 recovery guide");
    boardConfirm.click();
    check(visible($("live-write-danger")) && !erase.checked && run.disabled, "DSP version confirmation supplied erase confirmation");
    erase.click();
    check(!run.disabled && /Erase & Flash DSP/.test(run.textContent), "confirmed manual Menu 18-02 DSP attempt unavailable");
    boardConfirm.click();
    check(!boardConfirm.checked && !erase.checked && !visible($("live-write-danger")) && run.disabled, "unchecking DSP version confirmation retained erase confirmation");
    // When this browser has an undismissed sticky newer-factory DSP notice (V02-08), manual DSP Skip CAT is locked
    // outside Lab Mode until the user explicitly dismisses "I'm connecting a different radio".
    storage.set("ft891-newer-factory-radio", JSON.stringify({ boards: { dsp: "02-08" }, seenAt: Date.now() }));
    win.dispatchEvent(new win.StorageEvent("storage", { key: "ft891-newer-factory-radio" }));
    check(visible($("newer-radio-sticky-banner")), "sticky newer-factory DSP banner did not show");
    check(!visible($("skip-cat-wrap")) && skip.disabled && !skip.checked && run.disabled && /CAT Verification Required \(DSP\)/.test(run.textContent),
      "undismissed sticky DSP V02-08 notice did not lock manual DSP Skip CAT");
    $("btn-dismiss-newer-radio").click();
    check(!visible($("newer-radio-sticky-banner")) && visible($("skip-cat-wrap")) && !skip.disabled,
      "dismissing sticky newer-radio reminder did not re-enable manual DSP Skip CAT");
    // On this DSP-only custom build in Open Firmware mode, untouched PANEL is blocked as unneeded with NO override.
    $("target-panel").click();
    check(visible($("board-unneeded-banner")) && /No Flash Needed \(PANEL\)/.test(run.textContent),
      "untouched PANEL not blocked as unneeded");
    check(!visible($("force-stock-reinstall-wrap")) && forceStock.disabled, "Open Firmware mode offered stock reinstall override on untouched PANEL");
    check(run.disabled && !visible($("board-setup")) && !visible($("cat-required")) && !visible($("live-write-danger")),
      "untouched PANEL exposed setup or write controls");

    // Live DSP 3-sector 196,608 B .dat size-budget check:
    // Clear the synthetic custom patch, select scope + dsp-idle + cat-dvs-upload (129,380 / 196,608 B),
    // then add a custom dat-l2 DSP patch (+67,296 B -> 196,676 B, +68 B over) and verify proactive UI blocking
    // and clean recovery when unchecking scope (192,948 / 196,608 B).
    $("custom-patch-list").querySelector(".flash-chip-remove")?.click();
    for (const id of ["scope", "dsp-idle", "cat-dvs-upload"]) {
      const box = win.document.querySelector(`.flash-mod-checkbox[data-mod-id="${id}"]`);
      check(Boolean(box), `missing ${id} checkbox for DSP budget test`);
      if (!box.checked) box.click();
    }
    check($("dsp-budget-pill")?.textContent === "DSP flash: 129,380 / 196,608 B",
      `unexpected under-budget DSP pill: ${$("dsp-budget-pill")?.textContent}`);
    check(!visible($("dsp-budget-banner")), "under-budget DSP stack showed overflow banner");
    const overDspPatch = JSON.stringify({
      id: "synthetic-dsp-over",
      name: "Synthetic DSP Over",
      targets: { dsp: { format: "dat-l2", sections: [{ address: "0x1183b000", hex: "aa".repeat(67288) }] } },
    });
    const overFiles = new win.DataTransfer();
    overFiles.items.add(new win.File([overDspPatch], "synthetic-dsp-over.patch.json", { type: "application/json" }));
    customInput.files = overFiles.files;
    customInput.dispatchEvent(new win.Event("change"));
    await until(() => visible($("dsp-budget-banner")), "over-budget DSP stack did not show overflow banner");
    check(/by 68 bytes over the 196,608 B 3-sector NOR limit/.test($("dsp-budget-msg").textContent),
      `unexpected DSP budget overflow message: ${$("dsp-budget-msg").textContent}`);
    check(!$("stack-error-banner").textContent, "over-budget DSP stack leaked opaque stack error");
    check($("target-badge-dsp").textContent === "Over 196,608 B" && $("target-dsp").classList.contains("is-blocked"),
      "DSP tile not marked Over 196,608 B");
    check($("target-badge-main").textContent === "DSP size limit" && $("target-main").classList.contains("is-blocked"),
      "companion MAIN tile not marked DSP size limit");
    $("target-dsp").click();
    check(visible($("board-dsp-budget-banner")) && !visible($("board-downgrade-banner")),
      "Step 3 DSP budget banner missing or collided with downgrade banner");
    check(run.disabled && /DSP Exceeds 196,608 B \(DSP\)/.test(run.textContent),
      `over-budget DSP button not blocked: ${run.textContent}`);
    check($("btn-download-bin").disabled && /196,608 B/.test($("btn-download-bin").textContent),
      `over-budget DSP download not blocked: ${$("btn-download-bin").textContent}`);
    // Unchecking scope immediately drops back under 196,608 B (192,948 / 196,608 B) and unblocks DSP + MAIN.
    win.document.querySelector('.flash-mod-checkbox[data-mod-id="scope"]').click();
    await until(() => !visible($("dsp-budget-banner")) && !visible($("board-dsp-budget-banner")),
      "unchecking scope did not clear DSP budget block");
    check($("dsp-budget-pill")?.textContent === "DSP flash: 192,948 / 196,608 B",
      `unexpected post-uncheck DSP pill: ${$("dsp-budget-pill")?.textContent}`);
    check(!$("target-dsp").classList.contains("is-blocked") && !$("target-main").classList.contains("is-blocked"),
      "unchecking scope left DSP or MAIN blocked");

    // Step 4 post-flash Verify & Upgrade Settings end-to-end flow over simulated Enhanced USB CAT:
    // tailored intro, build-code mismatch rejection, check -> baseline-mismatch rejection -> clean apply + Presets handoff.
    const upgradeUrl = "./flash.html?mods=smart-quick-dial,mode-select,softkey-pages,menu-favorites";
    await new Promise(resolve => { frame.onload = resolve; frame.src = upgradeUrl; });
    const uWin = frame.contentWindow, u$ = id => uWin.document.getElementById(id);
    const uVisible = el => el.getClientRects().length > 0;
    const uUntil = async (pred, label, maxSteps = 600) => {
      for (let i = 0; i < maxSteps; i++) {
        if (pred()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(label);
    };
    await uUntil(() => {
      const text = u$("build-code-display")?.textContent?.trim() || "";
      return text.length >= 8 && text !== "—";
    }, "upgrade build code not rendered");
    const expectedCode = u$("build-code-display").textContent.trim().split(/\s+/)[0];
    const importMap = JSON.parse(uWin.document.querySelector('script[type="importmap"]')?.textContent || "{}").imports || {};
    const { formatVsReply, BUILD_VERSION_SLOTS } = await import(new URL(importMap["./build_id.js"] || "./build_id.js", uWin.location.href).href);
    const { decodeVersionCode } = await import(new URL(importMap["./version_report.js"] || "./version_report.js", uWin.location.href).href);
    const decoded = decodeVersionCode(expectedCode);
    const validVsReply = formatVsReply({
      date: "2026-12-20",
      commit: "abcdef0",
      code: decoded.canonicalCode,
      modIds: decoded.modIds,
      maxLen: BUILD_VERSION_SLOTS.catVs.maxTextLen,
    });
    const uniformFk = {
      "FAV,A": "FUNC:08", "FAV,B": "FUNC:01", "FAV,C": "FUNC:10",
      "MODEKEYS,SSBA": "FUNC:05", "MODEKEYS,SSBB": "FUNC:02", "MODEKEYS,SSBC": "FUNC:04",
      "MODEKEYS,CWA": "FUNC:05", "MODEKEYS,CWB": "FUNC:02", "MODEKEYS,CWC": "FUNC:04",
      "MODEKEYS,DATAA": "FUNC:05", "MODEKEYS,DATAB": "FUNC:02", "MODEKEYS,DATAC": "FUNC:04",
      "MODEKEYS,FMA": "FUNC:05", "MODEKEYS,FMB": "FUNC:02", "MODEKEYS,FMC": "FUNC:04",
      "PAGES,P2A": "FUNC:10", "PAGES,P2B": "FUNC:08", "PAGES,P2C": "FUNC:03",
      "MULTI,SHIFT": "TOOL:PWR",
    };
    const fkCaps = [
      "FK01C,00,FAV,007,01;",
      "FK01C,01,MODEKEYS,FFF,02;",
      "FK01C,02,PAGES,038,03;",
      "FK01C,03,MULTI,002,04;",
      "FK01C,04,END;",
    ];
    const makeUpgradePort = (vsReply, menuState, { onCommand } = {}) => {
      const port = Object.assign(new uWin.EventTarget(), {
        opens: 0,
        closes: 0,
        commands: [],
        getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea70 }),
        open() {
          port.opens++;
          port.readable = new uWin.ReadableStream({ start: c => { port.controller = c; } });
          port.writable = new uWin.WritableStream({
            write: bytes => {
              const cmd = new TextDecoder().decode(bytes);
              port.commands.push(cmd);
              let reply = null;
              if (cmd === "AI;") reply = "AI0;";
              else if (cmd === "TX;") reply = "TX0;";
              else if (cmd === "ID;") reply = "ID0650;";
              else if (cmd === "VERAH065H;") reply = "VER MV01-10 DSP02-05 LCD01-01;";
              else if (cmd === "VS;") reply = vsReply;
              else if (cmd === "TS;") reply = "TS0;";
              else if (cmd === "BY;") reply = "BY10;";
              else if (cmd.startsWith("FK01C,")) reply = fkCaps[Number(cmd.slice(6, 8))] || "";
              else if (cmd.startsWith("FK01R,")) {
                const slotId = cmd.slice(6, -1);
                check(slotId in uniformFk, `unexpected FK read: ${cmd}`);
                reply = `FK01V,${slotId},${uniformFk[slotId]};`;
              } else if (cmd.startsWith("FK01Q,")) {
                reply = `${cmd.slice(0, -1)},Y;`;
              } else if (cmd.startsWith("FK01W,")) {
                const body = cmd.slice(6, -1);
                const lastComma = body.lastIndexOf(",");
                const slotId = body.slice(0, lastComma);
                const val = body.slice(lastComma + 1);
                uniformFk[slotId] = val;
                reply = `FK01V,${slotId},${val};`;
              } else if (cmd === "EX1900;") {
                reply = `EX1900${menuState["EX1900"] || "FFFFFFFFFFFFFFFFFFFFFFFF"};`;
              } else if (/^EX1900R\d{2};$/.test(cmd)) {
                reply = ""; // Silent EX1900R reset
              } else {
                const ex = /^EX(\d{2})(\d{2})([^;]*);$/.exec(cmd);
                check(Boolean(ex), `unexpected upgrade CAT command: ${cmd}`);
                const id = `${ex[1]}-${ex[2]}`;
                check(id in menuState, `unexpected EX menu: ${id}`);
                if (ex[3]) {
                  menuState[id] = ex[3];
                  reply = ""; // Silent EX Set
                } else {
                  reply = `EX${ex[1]}${ex[2]}${menuState[id]};`;
                }
              }
              if (onCommand) {
                const override = onCommand(cmd, reply);
                if (override !== undefined) reply = override;
              }
              if (reply) port.controller.enqueue(new uWin.TextEncoder().encode(reply));
            },
          });
        },
        close() {
          port.closes++;
        },
      });
      return port;
    };
    let activeUpgradePort = null;
    uWin.navigator.serial.requestPort = async () => activeUpgradePort;

    // 0. Pre-flash discovery: preset pill bar (shown when >1 preset exists) + read-only settings peek + Step 4 promoted above downloads.
    const presetButtons = u$("flash-preset-row").querySelectorAll("button").length;
    check(presetButtons >= 1 && u$("flash-preset-bar").classList.contains("hidden") === (presetButtons <= 1),
      "pre-flash preset pill bar visibility should match active preset count");
    check(!u$("preset-settings-cue").classList.contains("hidden") &&
      !u$("preset-settings-peek").classList.contains("hidden") &&
      u$("preset-settings-peek-summary").textContent.includes("Preview included settings"),
      "pre-flash read-only settings peek missing");
    check(Boolean(u$("result-upgrade-panel").compareDocumentPosition(u$("result-complete-links")) & Node.DOCUMENT_POSITION_FOLLOWING),
      "Step 4 upgrade panel should sit above result-complete-links");
    check(u$("result-upgrade-presets-link").getAttribute("href") === "./presets.html",
      "custom selection offline/skip reassurance link should point to ./presets.html");
    check(document.getElementById("result-upgrade-presets-link")?.getAttribute("href") === "./presets.html?preset=recommended",
      "default Recommended offline/skip reassurance link missing ?preset=recommended");

    // 0b. #820: Dedicated Step 4 Verify & Setup section is always visible and actionable on a fresh load
    //     without flashing in this tab, and the sticky walkthrough rail numbers align (1, 2, 3a, 3b, 4).
    check(u$("flash-result").classList.contains("hidden"),
      "fresh tab should keep #flash-result hidden before any board is flashed");
    check(uVisible(u$("verify-setup-card")) && uVisible(u$("result-upgrade-panel")) && uVisible(u$("btn-upgrade-check")) && !u$("btn-upgrade-check").disabled,
      "Step 4 #verify-setup-card and #btn-upgrade-check should be visible and enabled on a fresh load");
    const defaultRailNums = [...document.querySelectorAll("#flash-journey-rail .flash-journey-num")].map(el => el.textContent.trim());
    check(JSON.stringify(defaultRailNums) === JSON.stringify(["1", "2", "3a", "3b", "4"]),
      `default Recommended walkthrough rail numbering should match 1, 2, 3a, 3b, 4, saw: ${JSON.stringify(defaultRailNums)}`);
    const railNums = [...u$("flash-journey-rail").querySelectorAll(".flash-journey-num")].map(el => el.textContent.trim());
    check(JSON.stringify(railNums) === JSON.stringify(["1", "2", "3", "4"]),
      `single-board walkthrough rail numbering should match 1, 2, 3, 4, saw: ${JSON.stringify(railNums)}`);
    const verifyRailBtn = u$("flash-journey-rail").querySelector('button[data-stage-id="verify"]');
    check(Boolean(verifyRailBtn), "missing Verify & Setup rail button");
    let scrolledTargetId = "";
    const origVerifyScroll = u$("verify-setup-card").scrollIntoView.bind(u$("verify-setup-card"));
    const origConnectScroll = u$("connect-card").scrollIntoView.bind(u$("connect-card"));
    u$("verify-setup-card").scrollIntoView = (...args) => { scrolledTargetId = "verify-setup-card"; return origVerifyScroll(...args); };
    u$("connect-card").scrollIntoView = (...args) => { scrolledTargetId = "connect-card"; return origConnectScroll(...args); };
    verifyRailBtn.click();
    check(scrolledTargetId === "verify-setup-card",
      `clicking Verify & Setup rail node should scroll to #verify-setup-card, saw: ${scrolledTargetId}`);
    check(uWin.document.activeElement === u$("verify-setup-card"),
      "clicking Verify & Setup rail node should focus #verify-setup-card");
    check(u$("verify-setup-card").classList.contains("flash-section-pulse"),
      "clicking Verify & Setup rail node should pulse-highlight #verify-setup-card");
    u$("verify-setup-card").scrollIntoView = origVerifyScroll;
    u$("connect-card").scrollIntoView = origConnectScroll;

    // 1. Build-code mismatch (stock VS; -> ?;) fails closed with zero EX writes.
    const mismatchMenu = { "14-01": "2", "11-07": "0" };
    activeUpgradePort = makeUpgradePort("?;", mismatchMenu);
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("result-upgrade-error")) && /did not return an Open Firmware VS; build code/.test(u$("result-upgrade-error").textContent),
      "upgrade check did not reject missing VS; build code");
    const introText = u$("result-upgrade-intro").textContent;
    check(/Smart Quick Dial AUTO \(Menu 14-01\)/.test(introText) &&
      /SSB auto-sideband \(Menu 11-07\)/.test(introText) &&
      /per-mode soft-key layout tips/.test(introText),
      `tailored upgrade intro missing expected highlights: ${introText}`);
    check(activeUpgradePort.opens === 1 && activeUpgradePort.closes === 1 && !activeUpgradePort.commands.some(c => c.startsWith("EX")),
      "mismatch check left port open or sent EX commands");

    // 2. Valid check populates 14-01/11-07 + inline Per-Mode P1 bundle; mutating 14-01 before Apply fails closed with zero writes.
    const baselineMenu = { "14-01": "2", "11-07": "0" };
    activeUpgradePort = makeUpgradePort(validVsReply, baselineMenu);
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("result-upgrade-plan")) && !u$("btn-upgrade-apply").disabled,
      "valid upgrade check did not render plan");
    check(u$("result-upgrade-status").textContent.includes(`Verified build code ${decoded.canonicalCode}`),
      "upgrade status missing verified build code");
    check(u$("result-upgrade-verified-badge").textContent.includes(decoded.canonicalCode),
      "verified build code badge not updated");
    const checkedBoxes = [...u$("result-upgrade-plan").querySelectorAll('input[data-setup-menu]:checked')];
    check(checkedBoxes.length === 2, `expected 2 checked upgrade menus, saw ${checkedBoxes.length}`);
    const bundleBox = u$("result-upgrade-plan").querySelector('input[data-setup-bundle="per-mode-p1"]');
    check(Boolean(bundleBox) && !bundleBox.checked, "expected unchecked inline per-mode-p1 button bundle");
    const handoffLink = u$("result-upgrade-plan").querySelector('a[href="./presets.html?upgrade=per-mode-p1"]');
    check(Boolean(handoffLink), "missing secondary per-mode-p1 Presets customize link");
    baselineMenu["14-01"] = "3"; // Radio changed to 50 kHz after check
    u$("btn-upgrade-apply").click();
    await uUntil(() => uVisible(u$("result-upgrade-error")) && /Menu 14-01 changed on the radio since checking/.test(u$("result-upgrade-error").textContent),
      "baseline mismatch did not block apply");
    const baselineErr = u$("result-upgrade-error").textContent;
    check(baselineErr.includes("No settings were changed.") && !baselineErr.includes("No automatic retry or rollback"),
      `preflight baseline error should reassure no settings changed without rollback warning, saw: ${baselineErr}`);
    check(!activeUpgradePort.commands.includes("EX14016;") && !activeUpgradePort.commands.includes("EX11072;"),
      "baseline mismatch still sent EX write");
    check(activeUpgradePort.opens === 1 && activeUpgradePort.closes === 1, "baseline mismatch left port open");
    check(uVisible(u$("btn-upgrade-check")) && !u$("btn-upgrade-check").disabled && u$("btn-upgrade-check").textContent === "Re-check",
      "baseline mismatch should leave Re-check cleanly clickable");

    // 2b. CAT preflight guard failure (TS1; TX Watch on) reports actionable guidance + no-change copy without rollback text,
    //     closes port cleanly, and allows Re-check -> Apply recovery.
    const txwMenu = { "14-01": "2", "11-07": "0" };
    activeUpgradePort = makeUpgradePort(validVsReply, txwMenu, {
      onCommand: (cmd) => cmd === "TS;" ? "TS1;" : undefined,
    });
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("result-upgrade-plan")) && !u$("btn-upgrade-apply").disabled,
      "TXW preflight test: check did not render plan");
    u$("btn-upgrade-apply").click();
    await uUntil(() => uVisible(u$("result-upgrade-error")) && /TX Watch \(TXW\) is on/.test(u$("result-upgrade-error").textContent),
      "TXW preflight failure did not surface actionable TX Watch guidance");
    const txwErr = u$("result-upgrade-error").textContent;
    check(txwErr.includes("No settings were changed.") && txwErr.includes("Click Re-check to try again.") &&
      !txwErr.includes("No automatic retry or rollback"),
      `TXW preflight error copy unexpected: ${txwErr}`);
    check(!activeUpgradePort.commands.includes("EX14016;") && !activeUpgradePort.commands.includes("EX11072;"),
      "TXW preflight failure still sent EX write");
    check(activeUpgradePort.opens === 1 && activeUpgradePort.closes === 1, "TXW preflight failure left port open");
    check(uVisible(u$("btn-upgrade-check")) && !u$("btn-upgrade-check").disabled && u$("btn-upgrade-check").textContent === "Re-check",
      "TXW preflight failure should leave Re-check enabled");

    // 2c. Mid-write failure (after first EX write starts, read-back disagrees) DOES include rollback warning.
    const midWriteMenu = { "14-01": "2", "11-07": "0" };
    let sawExWrite = false;
    activeUpgradePort = makeUpgradePort(validVsReply, midWriteMenu, {
      onCommand: (cmd) => {
        if (cmd === "EX14016;") { sawExWrite = true; midWriteMenu["14-01"] = "2"; return ""; }
        if (sawExWrite && cmd === "EX1401;") return "EX14012;";
        return undefined;
      },
    });
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("result-upgrade-plan")) && !u$("btn-upgrade-apply").disabled,
      "mid-write test: check did not render plan");
    u$("btn-upgrade-apply").click();
    await uUntil(() => uVisible(u$("result-upgrade-error")) && /Menu 14-01 read-back did not match/.test(u$("result-upgrade-error").textContent),
      "mid-write read-back mismatch did not fail");
    const midWriteErr = u$("result-upgrade-error").textContent;
    check(midWriteErr.includes("No automatic retry or rollback. Re-check settings before trying again."),
      `mid-write failure must include rollback warning, saw: ${midWriteErr}`);

    // 3. Re-check, opt into the inline Per-Mode Page 1 button bundle, and apply menus + FK01 bundle on ONE open CAT session
    //    even with open squelch (BY10;) and without querying BY;!
    const applyMenu = { "14-01": "2", "11-07": "0" };
    activeUpgradePort = makeUpgradePort(validVsReply, applyMenu);
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("result-upgrade-plan")) && !u$("btn-upgrade-apply").disabled,
      "re-check did not re-enable apply");
    u$("result-upgrade-plan").querySelector('input[data-setup-bundle="per-mode-p1"]').click();
    check(u$("btn-upgrade-apply").textContent.includes("Apply 3 Selected"),
      `expected Apply 3 Selected after opting into button bundle, saw: ${u$("btn-upgrade-apply").textContent}`);
    u$("btn-upgrade-apply").click();
    await uUntil(() => u$("result-upgrade-status").textContent.includes("Applied and verified 3 settings"),
      "unified menu + FK01 bundle apply did not complete verification");
    check(!activeUpgradePort.commands.includes("BY;"),
      "Step 4 apply must not query BY; (open squelch BY10; is normal on HF)");
    check(activeUpgradePort.commands.includes("EX14016;") && activeUpgradePort.commands.includes("EX11072;"),
      "apply did not send expected EX14016; and EX11072; writes");
    check(activeUpgradePort.commands.includes("FK01Q,MODEKEYS,CWA,FUNC:30;") &&
      activeUpgradePort.commands.includes("FK01W,MODEKEYS,CWA,FUNC:30;"),
      "inline FK01 button bundle did not probe and write MODEKEYS slots on same CAT session");
    check(applyMenu["14-01"] === "6" && applyMenu["11-07"] === "2" && uniformFk["MODEKEYS,CWA"] === "FUNC:30",
      "mock radio state not updated to AUTO + per-mode Page 1");
    check(u$("result-upgrade-plan").textContent.includes("✓ AUTO") &&
      u$("result-upgrade-plan").textContent.includes("✓ 12 slots verified") &&
      u$("btn-upgrade-apply").classList.contains("hidden"),
      "applied menus and button bundle not marked verified in UI");
    check(uVisible(u$("result-complete-links")),
      "verified build should reveal #result-complete-links on Step 4 card");
    check(u$("flash-journey-rail").querySelector('button[data-stage-id="verify"]')?.closest("li")?.classList.contains("is-done"),
      "Verify & Setup rail stage should mark itself done after returning-user verification/setup");
    check(activeUpgradePort.opens === 1 && activeUpgradePort.closes === 1, "clean apply left port open");

    // 4. When menuUpdates is empty (already AUTO) but an optional button bundle remains, CAT port stays open!
    uniformFk["MODEKEYS,SSBA"] = uniformFk["MODEKEYS,CWA"] = uniformFk["MODEKEYS,DATAA"] = uniformFk["MODEKEYS,FMA"] = "FUNC:05";
    uniformFk["MODEKEYS,SSBB"] = uniformFk["MODEKEYS,CWB"] = uniformFk["MODEKEYS,DATAB"] = uniformFk["MODEKEYS,FMB"] = "FUNC:02";
    uniformFk["MODEKEYS,SSBC"] = uniformFk["MODEKEYS,CWC"] = uniformFk["MODEKEYS,DATAC"] = uniformFk["MODEKEYS,FMC"] = "FUNC:04";
    const alreadyAutoMenu = { "14-01": "6", "11-07": "2" };
    activeUpgradePort = makeUpgradePort(validVsReply, alreadyAutoMenu);
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("result-upgrade-plan")) && uVisible(u$("btn-upgrade-disconnect")),
      "port should remain open when optional button bundle remains even if menuUpdates is empty");
    check(activeUpgradePort.opens === 1 && activeUpgradePort.closes === 0,
      "port closed prematurely when optional button bundle remained");
    u$("btn-upgrade-disconnect").click();
    await uUntil(() => activeUpgradePort.closes === 1, "manual Disconnect CAT did not close port");

    // 4a. FK bundle preflight rejection (FK01E,BUSY on FK01Q probe) avoids rollback copy and clears "Applying…" status.
    activeUpgradePort = makeUpgradePort(validVsReply, alreadyAutoMenu, {
      onCommand: (cmd) => cmd.startsWith("FK01Q,") ? "FK01E,BUSY;" : undefined,
    });
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("btn-upgrade-disconnect")) &&
      Boolean(u$("result-upgrade-plan").querySelector('input[data-setup-bundle="per-mode-p1"]:not(:disabled)')),
      "bundle preflight test: check did not enable optional bundle");
    u$("result-upgrade-plan").querySelector('input[data-setup-bundle="per-mode-p1"]').click();
    await uUntil(() => !u$("btn-upgrade-apply").disabled, "bundle preflight test: apply button did not enable");
    u$("btn-upgrade-apply").click();
    await uUntil(() => uVisible(u$("result-upgrade-error")) && /FK01E,BUSY/.test(u$("result-upgrade-error").textContent),
      "bundle preflight FK01E,BUSY did not surface error");
    const bundleErr = u$("result-upgrade-error").textContent;
    check(bundleErr.includes("No settings were changed.") && !bundleErr.includes("No automatic retry or rollback"),
      `bundle preflight error should not show rollback warning, saw: ${bundleErr}`);
    check(!u$("result-upgrade-plan").textContent.includes("Applying…"),
      "bundle preflight failure left stale Applying… status in plan");
    check(!activeUpgradePort.commands.some(c => c.startsWith("FK01W,")),
      "bundle preflight failure still sent FK01W write");

    // 4b. Restore Stock mode Step 4 verification over CAT: rejects Open Firmware VS; and verifies stock radio cleanly.
    u$("flash-mode-stock").click();
    check(u$("btn-upgrade-check").textContent.includes("Verify Stock Firmware"),
      `stock mode should label Step 4 button Verify Stock Firmware, saw: ${u$("btn-upgrade-check").textContent}`);
    activeUpgradePort = makeUpgradePort(validVsReply, {});
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("result-upgrade-error")) && /still reports Open Firmware build code/.test(u$("result-upgrade-error").textContent),
      "stock mode verify did not reject radio still reporting Open Firmware build code");
    activeUpgradePort = makeUpgradePort("VS2026-12-30,dead,ZZZZ-UNKNOWN;", {});
    u$("btn-upgrade-check").click();
    await uUntil(() => uVisible(u$("result-upgrade-error")) && /unrecognized VS; reply/.test(u$("result-upgrade-error").textContent),
      "stock mode verify did not reject undecodable Open Firmware VS; reply");
    activeUpgradePort = makeUpgradePort("?;", {});
    u$("btn-upgrade-check").click();
    await uUntil(() => /Verified stock firmware over CAT/.test(u$("result-upgrade-status").textContent),
      "stock mode verify did not confirm stock radio over CAT");
    check(u$("result-upgrade-verified-badge").textContent.includes("Stock V01-10"),
      `stock mode verify badge missing Stock V01-10: ${u$("result-upgrade-verified-badge").textContent}`);

    // 5. #819: SerialPort.open() close-and-retry recovery, MAIN->PANEL disconnect/reconnect state preservation,
    //    actionable SerialPort.open() failure UI, and explicit "Different radio / Reset session" control.
    const sessionUrl = "./flash.html?preset=stock&target=main";
    await new Promise(resolve => { frame.onload = resolve; frame.src = sessionUrl; });
    const sWin = frame.contentWindow, s$ = id => sWin.document.getElementById(id);
    const sVisible = el => el.getClientRects().length > 0;
    const sUntil = async (pred, label, maxSteps = 800) => {
      for (let i = 0; i < maxSteps; i++) {
        if (pred()) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error(`${label} | log=${(s$("flash-log")?.textContent || "").slice(-400)}`);
    };
    const sStorage = new Map();
    Object.defineProperty(sWin, "localStorage", { value: {
      getItem: key => sStorage.get(key) ?? null,
      setItem: (key, value) => sStorage.set(key, value),
      removeItem: key => sStorage.delete(key),
    } });
    await sUntil(() => sWin.performance.getEntriesByType("resource").some(e => e.name.endsWith("/meta.json")),
      "session test: missing engine metadata");

    // Load synthetic stock MAIN (with a valid reset vector 0x00000100) + PANEL so Restore Stock updates both MAIN + PANEL
    // when the simulated radio reports older firmware (VER MV01-09 DSP02-05 LCD01-00;).
    const sScript = sWin.document.createElement("script");
    sScript.type = "module";
    sScript.textContent = `
      import { STOCK_FINGERPRINTS, FLASH_SIZE, sha256Hex } from './patcher.js';
      const mainBytes = new Uint8Array(FLASH_SIZE);
      new DataView(mainBytes.buffer).setUint32(0, 0x7c8);
      STOCK_FINGERPRINTS.main.sha256 = await sha256Hex(mainBytes);
      const panelBytes = new Uint8Array(FLASH_SIZE);
      new DataView(panelBytes.buffer).setUint32(0, 0x10f6);
      STOCK_FINGERPRINTS.panel.sha256 = await sha256Hex(panelBytes);
      const files = new DataTransfer();
      files.items.add(new File([mainBytes], 'synthetic-main.bin'));
      files.items.add(new File([panelBytes], 'synthetic-panel.bin'));
      const input = document.getElementById('fw-file-input');
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    `;
    sWin.document.body.append(sScript);
    await sUntil(() => !s$("btn-download-bin").disabled, "session test: synthetic images not prepared");

    // 5a. CAT verify with first SerialPort.open() throwing NetworkError -> single close-and-retry succeeds transparently.
    const packet = (...b) => sWin.Uint8Array.of(...b, (-b.reduce((a, v) => a + v, 0)) & 0xff);
    const makeCatRetryPort = (failFirst = 1) => {
      const p = Object.assign(new sWin.EventTarget(), {
        opens: 0,
        closes: 0,
        getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea70 }),
        open() {
          p.opens++;
          if (p.opens <= failFirst) {
            throw new sWin.DOMException("Failed to execute 'open' on 'SerialPort': Failed to open serial port.", "NetworkError");
          }
          p.readable = new sWin.ReadableStream({ start: c => { p.input = c; } });
          p.writable = new sWin.WritableStream({ write: bytes => {
            const cmd = new TextDecoder().decode(bytes);
            if (cmd === "ID;") p.input.enqueue(new sWin.TextEncoder().encode("ID0650;"));
            else if (cmd === "VERAH065H;") p.input.enqueue(new sWin.TextEncoder().encode("VER MV01-09 DSP02-05 LCD01-00;"));
            else if (cmd === "VS;") p.input.enqueue(new sWin.TextEncoder().encode("?;"));
          } });
        },
        close() { p.closes++; },
      });
      return p;
    };
    const makeMainFlashPort = () => {
      const flashMem = new Uint8Array(393216);
      const modelReply = packet(0x30, 15, 1, 13, ...new TextEncoder().encode("4C03R5F61653R"));
      const unitReply = packet(0x37, 2, 0, 128);
      const matReply = packet(0x35, 9, 1, 0, 0, 0, 0, 0, 5, 255, 255);
      const ranges = new Uint8Array(112), rv = new DataView(ranges.buffer);
      let start = 0;
      for (const [i, length] of [...Array(8).fill(4096), 32768, ...Array(5).fill(65536)].entries()) {
        rv.setUint32(i * 8, start);
        start += length;
        rv.setUint32(i * 8 + 4, start - 1);
      }
      const mapReply = packet(0x36, 0, 113, 14, ...ranges);
      const statusOk = packet(0x5f, 2, 0, 0);
      const p = Object.assign(new sWin.EventTarget(), {
        getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea70 }),
        open() {
          p.readable = new sWin.ReadableStream({ start: c => { p.input = c; } });
          p.writable = new sWin.WritableStream({ write: bytes => {
            const cmd = bytes[0];
            if (cmd === 0x00) p.input.enqueue(sWin.Uint8Array.of(0x00));
            else if (cmd === 0x55) p.input.enqueue(sWin.Uint8Array.of(0xe6));
            else if (cmd === 0x20) p.input.enqueue(modelReply);
            else if (cmd === 0x27) p.input.enqueue(unitReply);
            else if (cmd === 0x25) p.input.enqueue(matReply);
            else if (cmd === 0x26) p.input.enqueue(mapReply);
            else if (cmd === 0x4f) p.input.enqueue(statusOk);
            else if (cmd === 0x50) {
              const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
              const addr = dv.getUint32(1);
              if (addr !== 0xffffffff) flashMem.set(bytes.subarray(5, 133), addr);
              p.input.enqueue(sWin.Uint8Array.of(0x06));
            } else if (cmd === 0x4b) {
              let raw = 0;
              for (let i = 0; i < flashMem.length; i++) raw = (raw + flashMem[i]) >>> 0;
              const sum = (raw + 0x01fe0000) >>> 0;
              p.input.enqueue(packet(0x5b, 4, (sum >>> 24) & 0xff, (sum >>> 16) & 0xff, (sum >>> 8) & 0xff, sum & 0xff));
            } else if (cmd === 0x52) {
              const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
              const addr = dv.getUint32(3);
              const size = dv.getUint32(7);
              const resp = new sWin.Uint8Array(1 + 4 + size + 1);
              resp[0] = 0x52;
              new DataView(resp.buffer).setUint32(1, size);
              resp.set(flashMem.subarray(addr, addr + size), 5);
              let s = 0;
              for (let i = 0; i < resp.length - 1; i++) s = (s + resp[i]) & 0xff;
              resp[resp.length - 1] = (-s) & 0xff;
              p.input.enqueue(resp);
            } else {
              p.input.enqueue(sWin.Uint8Array.of(0x06));
            }
          } });
        },
        close() {},
      });
      return p;
    };
    const makeAlwaysFailOpenPort = () => {
      const p = Object.assign(new sWin.EventTarget(), {
        opens: 0,
        closes: 0,
        getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea70 }),
        open() {
          p.opens++;
          throw new sWin.DOMException("Failed to execute 'open' on 'SerialPort': Failed to open serial port.", "NetworkError");
        },
        close() { p.closes++; },
      });
      return p;
    };

    let sNextPort = makeCatRetryPort(1);
    let sPicks = 0;
    sWin.navigator.serial.requestPort = async () => { sPicks++; return sNextPort; };
    s$("btn-fram-verify").click();
    await sUntil(() => sVisible(s$("cat-verified")) && sVisible(s$("radio-snapshot-bar")),
      "session test: CAT verify did not recover after transient open NetworkError");
    check(sNextPort.opens === 2 && sNextPort.closes >= 1, "CAT verify did not perform single close-and-retry");
    check(s$("flash-log").textContent.includes("retrying once"), "missing retry note in flash log");

    // 5b. Flash MAIN using simulated bootloader (same CP2105 VID/PID re-selection keeps verified session).
    sNextPort = makeMainFlashPort();
    const picksBeforeMain = sPicks;
    s$("btn-select-port").click();
    await sUntil(() => sPicks > picksBeforeMain && !s$("btn-select-port").disabled, "session test: MAIN port select failed");
    s$("chk-dry-run").click();
    check(!sVisible(s$("cat-required")) && !sVisible(s$("board-version-gate")),
      "same-VID/PID re-select wrongly re-triggered CAT required or board version gate");
    check(sVisible(s$("live-write-danger")), "MAIN live erase box not visible after same-VID/PID re-select");
    s$("chk-confirm-erase").click();
    check(!s$("btn-run-flash").disabled, "MAIN flash button stayed disabled");
    s$("btn-run-flash").click();
    await sUntil(() => s$("target-badge-main").textContent === "Flashed ✓" && sVisible(s$("btn-next-board")),
      "session test: simulated MAIN live flash did not complete");

    // 5c. Continue to PANEL -> USB disconnect -> same-VID/PID CP2105 reconnect preserves MAIN progress & radio versions.
    s$("btn-next-board").click();
    await sUntil(() => s$("target-panel").classList.contains("active"), "did not switch to PANEL");
    const discEvt = new sWin.Event("disconnect");
    Object.defineProperty(discEvt, "target", { value: sNextPort });
    sWin.navigator.serial.dispatchEvent(discEvt);
    check(s$("target-badge-main").textContent === "Flashed ✓" && s$("target-main").classList.contains("is-done"),
      "USB disconnect wiped MAIN flashed progress");
    check(sVisible(s$("radio-snapshot-bar")), "USB disconnect wiped radio snapshot bar");
    check(!sVisible(s$("cat-required")) && !sVisible(s$("board-version-gate")),
      "USB disconnect between MAIN and PANEL pushed user back to normal-mode CAT / version gate");
    check(/preserved/i.test(s$("port-status").textContent), "port status missing preserved disconnect note");
    check(/Using verified radio info from this session/i.test(s$("setup-cat-state").textContent),
      "setup-cat missing verified session notice");

    // 5d. Re-select a CP2105 port whose open() fails twice -> actionable recovery notice + no uncertain-write lock.
    const failingPort = makeAlwaysFailOpenPort();
    sNextPort = failingPort;
    const picksBeforePanel = sPicks;
    s$("btn-select-port").click();
    await sUntil(() => sPicks > picksBeforePanel && !s$("btn-select-port").disabled && sVisible(s$("live-write-danger")),
      "PANEL erase box not shown after same-VID/PID reconnect");
    s$("chk-confirm-erase").click();
    s$("btn-run-flash").click();
    await sUntil(() => sVisible(s$("serial-open-error")), "repeated open NetworkError did not show #serial-open-error");
    check(failingPort.opens === 2 && failingPort.closes >= 1, "PANEL open failure did not retry exactly once");
    check(s$("uncertain-write-banner").classList.contains("hidden"),
      "pre-write SerialPort.open() failure wrongly left uncertain-write warning armed");
    check(/Enhanced USB port/.test(s$("serial-open-error").textContent) &&
      /WSJT-X/.test(s$("serial-open-error").textContent) &&
      /NetworkError/.test(s$("serial-open-error-detail").textContent),
      "serial-open-error missing actionable recovery guidance or original detail");

    // Clicking Re-select serial port inside #serial-open-error binds fresh CP2105 handle, clears notice, keeps MAIN Flashed ✓.
    sNextPort = makeMainFlashPort();
    const picksBeforeRecover = sPicks;
    s$("btn-reselect-port-error").click();
    await sUntil(() => sPicks > picksBeforeRecover && !s$("btn-select-port").disabled && !sVisible(s$("serial-open-error")),
      "Re-select serial port did not clear #serial-open-error");
    check(s$("target-badge-main").textContent === "Flashed ✓" && sVisible(s$("radio-snapshot-bar")),
      "Re-selecting port after open error lost MAIN progress or radio versions");

    // 5e. Explicit "Different radio / Reset session" clears radioVersions, boardWriteStatus, and verified state cleanly.
    check(sVisible(s$("btn-reset-session")), "Different radio / Reset session button not visible");
    s$("btn-reset-session").click();
    await sUntil(() => !sVisible(s$("radio-snapshot-bar")) && sVisible(s$("cat-required")),
      "Different radio / Reset session did not clear session state");
    check(s$("target-badge-main").textContent !== "Flashed ✓" && !s$("target-main").classList.contains("is-done"),
      "Different radio / Reset session did not clear MAIN flashed badge");

    // 5f. #826: Verified DSP V02-05 session survives pre-write port.open() error, dspSync (0x07) failure,
    //     and pre-send (!sent) DSP preflight error without wiping radioVersions or trapping the user in a CAT-verify loop.
    const dScript = sWin.document.createElement("script");
    dScript.type = "module";
    dScript.textContent = `
      import { STOCK_FINGERPRINTS, sha256Hex } from './patcher.js';
      const dspBytes = new Uint8Array(STOCK_FINGERPRINTS.dsp.size);
      // Build a minimal valid TI boot-table DSP .dat so parseDSP() passes and reaches dspSync (0x07):
      // [totalLen, byteSum(raw[8..]), entry=0x11815000, secSize, secAddr=0x11815000, ...zeros..., terminator=0].
      const dv = new DataView(dspBytes.buffer);
      const secSize = dspBytes.length - 24;
      dv.setUint32(0, dspBytes.length, true);
      dv.setUint32(8, 0x11815000, true);
      dv.setUint32(12, secSize, true);
      dv.setUint32(16, 0x11815000, true);
      dv.setUint32(dspBytes.length - 4, 0, true);
      let sum = 0;
      for (let i = 8; i < dspBytes.length; i++) sum = (sum + dspBytes[i]) >>> 0;
      dv.setUint32(4, sum, true);
      STOCK_FINGERPRINTS.dsp.sha256 = await sha256Hex(dspBytes);
      const files = new DataTransfer();
      files.items.add(new File([dspBytes], 'synthetic-dsp.dat'));
      const input = document.getElementById('fw-file-input');
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    `;
    sWin.document.body.append(dScript);
    await sUntil(() => s$("fw-pill-dsp").classList.contains("ok"), "DSP retry test: synthetic DSP not loaded");
    // Verify CAT returning DSP V02-05, switch to Open Firmware + synthetic DSP patch so DSP is required.
    const makeDspCatPort = () => {
      const p = Object.assign(new sWin.EventTarget(), {
        getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea70 }),
        open() {
          p.readable = new sWin.ReadableStream({ start: c => { p.input = c; } });
          p.writable = new sWin.WritableStream({ write: bytes => {
            const cmd = new TextDecoder().decode(bytes);
            if (cmd === "ID;") p.input.enqueue(new sWin.TextEncoder().encode("ID0650;"));
            else if (cmd === "VERAH065H;") p.input.enqueue(new sWin.TextEncoder().encode("VER MV01-10 DSP02-05 LCD01-01;"));
            else if (cmd === "VS;") p.input.enqueue(new sWin.TextEncoder().encode("?;"));
          } });
        },
        close() {},
      });
      return p;
    };
    const makeDspBadSyncPort = () => {
      const p = Object.assign(new sWin.EventTarget(), {
        syncs: 0,
        getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea70 }),
        open() {
          p.readable = new sWin.ReadableStream({ start: c => { p.input = c; } });
          p.writable = new sWin.WritableStream({ write: bytes => {
            if (bytes.length === 1 && bytes[0] === 0x07) {
              p.syncs++;
              p.input.enqueue(sWin.Uint8Array.of(0x15));
            }
          } });
        },
        close() {},
      });
      return p;
    };
    sNextPort = makeDspCatPort();
    s$("btn-fram-change-port").click();
    await sUntil(() => sVisible(s$("cat-verified")) && /DSP: V02-05/.test(s$("radio-snapshot-bar").textContent),
      "DSP retry test: CAT verify did not record DSP V02-05");
    s$("flash-mode-patched").click();
    for (const box of [...sWin.document.querySelectorAll(".flash-mod-checkbox:checked")]) box.click();
    const dspRetryPatch = JSON.stringify({
      id: "synthetic-dsp-retry",
      name: "Synthetic DSP Retry",
      targets: { dsp: { format: "dat-l2", sections: [{ address: "0x11834000", hex: "01000000" }] } },
    });
    const dspRetryFiles = new sWin.DataTransfer();
    dspRetryFiles.items.add(new sWin.File([dspRetryPatch], "synthetic-dsp-retry.patch.json", { type: "application/json" }));
    s$("custom-patch-input").files = dspRetryFiles.files;
    s$("custom-patch-input").dispatchEvent(new sWin.Event("change"));
    await sUntil(() => s$("target-badge-dsp").textContent === "Selected" || s$("target-badge-dsp").textContent === "Required",
      "DSP retry test: custom DSP patch did not enter plan");
    s$("target-dsp").click();
    await sUntil(() => !s$("btn-download-bin").disabled && sVisible(s$("live-write-danger")),
      "DSP retry test: DSP live write box not ready");

    // 5f-1. Pre-write SerialPort.open() failure on DSP keeps DSP V02-05 verified (no CAT loop, no uncertain-write lock).
    const dspFailOpen = makeAlwaysFailOpenPort();
    sNextPort = dspFailOpen;
    const picksBeforeDspOpen = sPicks;
    s$("btn-select-port").click();
    await sUntil(() => sPicks > picksBeforeDspOpen && !s$("btn-select-port").disabled && sVisible(s$("live-write-danger")),
      "DSP retry test: live write box not ready after selecting DSP open-fail port");
    s$("chk-confirm-erase").click();
    s$("btn-run-flash").click();
    await sUntil(() => sVisible(s$("serial-open-error")), "DSP retry test: open failure did not show #serial-open-error");
    check(s$("uncertain-write-banner").classList.contains("hidden"), "DSP open failure wrongly left uncertain-write lock");
    check(/DSP: V02-05/.test(s$("radio-snapshot-bar").textContent), "DSP open failure wiped verified DSP V02-05 from radioVersions");
    check(!sVisible(s$("cat-required")) && !sVisible(s$("board-version-gate")) && sVisible(s$("live-write-danger")),
      "DSP open failure pushed user back into CAT-verification or version-gate loop");

    // 5f-2. DSP 0x07 sync failure keeps DSP V02-05 verified and surfaces DSP-specific troubleshooting in #sync-failure.
    const dspBadSync = makeDspBadSyncPort();
    sNextPort = dspBadSync;
    const picksBeforeDspSync = sPicks;
    s$("btn-select-port").click();
    await sUntil(() => sPicks > picksBeforeDspSync && !s$("btn-select-port").disabled && sVisible(s$("live-write-danger")),
      "DSP retry test: live write box not ready after selecting DSP sync-fail port");
    s$("chk-confirm-erase").click();
    s$("btn-run-flash").click();
    await sUntil(() => sVisible(s$("sync-failure")), "DSP retry test: 0x07 sync failure did not show #sync-failure");
    check(dspBadSync.syncs === 3, `expected 3 DSP 0x07 sync attempts, saw ${dspBadSync.syncs}`);
    check(s$("uncertain-write-banner").classList.contains("hidden"), "DSP sync failure wrongly left uncertain-write lock");
    check(/DSP: V02-05/.test(s$("radio-snapshot-bar").textContent), "DSP sync failure wiped verified DSP V02-05 from radioVersions");
    check(!sVisible(s$("cat-required")) && !sVisible(s$("board-version-gate")) && sVisible(s$("live-write-danger")),
      "DSP sync failure pushed user back into CAT-verification or version-gate loop");
    check(sVisible(s$("dsp-sync-note")) && !sVisible(s$("main-sync-note")), "DSP sync failure did not show DSP-specific sync note");
    check(/steady.*DSP WRITE MODE.*PGM RIGHT.*F \+ C \+ PWR\/LOCK.*DSP V02-05/.test(s$("dsp-sync-note").textContent),
      `unexpected DSP sync note text: ${s$("dsp-sync-note").textContent}`);

    // 5f-3. Pre-send (!sent) DSP preflight error (corrupt checksum failing prepareImage before 0x07) stays safe no-write.
    s$("custom-patch-list").querySelector(".flash-chip-remove")?.click();
    const badChecksumPatch = JSON.stringify({
      id: "synthetic-dsp-bad-checksum",
      name: "Synthetic DSP Bad Checksum",
      targets: { dsp: { format: "dat", regions: [{ offset: 20, expect: "00", hex: "ff" }] } },
    });
    const badCsFiles = new sWin.DataTransfer();
    badCsFiles.items.add(new sWin.File([badChecksumPatch], "synthetic-dsp-bad-cs.patch.json", { type: "application/json" }));
    s$("custom-patch-input").files = badCsFiles.files;
    s$("custom-patch-input").dispatchEvent(new sWin.Event("change"));
    await sUntil(() => !s$("btn-download-bin").disabled && sVisible(s$("live-write-danger")),
      "DSP preflight test: bad-checksum DSP patch not prepared");
    const syncsBeforePreflight = dspBadSync.syncs;
    s$("chk-confirm-erase").click();
    s$("btn-run-flash").click();
    await sUntil(() => /DSP preflight stopped/.test(s$("flash-log").textContent),
      "DSP preflight test: pre-send validation error not classified as safe no-write");
    check(dspBadSync.syncs === syncsBeforePreflight, "DSP preflight validation error sent serial bytes");
    check(s$("uncertain-write-banner").classList.contains("hidden"), "DSP pre-send preflight error wrongly left uncertain-write lock");
    check(/DSP: V02-05/.test(s$("radio-snapshot-bar").textContent) && sVisible(s$("live-write-danger")),
      "DSP pre-send preflight error wiped verified DSP V02-05");

    return "CAT verification, port change, cancellation, retry, baud change, disconnect, reload, sticky newer-radio warning, downgrade blocking, unneeded-board blocking, Menu 18-01/18-02 gates, manual DSP Skip CAT + sticky lock, image check, post-flash settings upgrade panel, disconnect session preservation, SerialPort.open() retry/recovery, DSP retry loop preservation, and reset-session all passed";
  } finally {
    localStorage.removeItem("ft891-newer-factory-radio");
    frame.remove();
  }
})();
