// Run on a clean loopback flash.html (tests/site.md). Keep the synthetic
// catalog and MAIN fingerprint inside the disposable frame. Never load PANEL.
(async () => {
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  check(location.hostname === "127.0.0.1", "Use a disposable loopback origin");
  const frame = document.createElement("iframe");
  const $ = id => frame.contentDocument.getElementById(id);
  const toggle = id => frame.contentDocument.querySelector(`input[data-mod-id="${id}"]`).click();
  const open = async query => {
    frame.src = `./flash.html${query}`;
    await new Promise(resolve => {
      frame.onload = resolve;
      if (!frame.isConnected) document.body.append(frame);
    });
  };
  const isDisabled = link => link && !link.hasAttribute("href") && link.getAttribute("aria-disabled") === "true";
  const blocked = () => {
    check(!$("build-code-display").dataset.buildCode && !$("link-decode-build").hasAttribute("href"), "partial code");
    check(isDisabled($("link-open-sim")) && isDisabled($("link-browse-mods")), "partial recipe handoff");
    const doc = frame.contentDocument;
    for (const section of [".site-nav", ".site-footer"]) {
      const links = [...doc.querySelectorAll(`${section} a`)];
      for (const label of ["Features", "Install", "Live Simulator"]) {
        check(isDisabled(links.find(link => link.textContent.trim() === label)), `${section} ${label} offers a fallback`);
      }
    }
    const previews = [...doc.querySelectorAll("#flash-mod-list a[data-preview-mod-id]")];
    check(previews.length > 0 && previews.every(isDisabled), "row previews offer a fallback");
    for (const id of ["btn-copy-link", "btn-download-bin", "btn-download-manifest", "btn-download-manual-pdf", "btn-run-flash"]) {
      check($(id).disabled, `${id} enabled with no code`);
    }
  };
  const selection = () => [...frame.contentDocument.querySelectorAll("input[data-mod-id]:checked")].map(input => input.dataset.modId);
  const supersession = () => $("selection-summary").querySelector(".supersession a");
  const blockedSupersession = () => {
    blocked();
    check(isDisabled(supersession()), "blocked supersession link exposes a partial recipe");
  };
  const recovered = (recipe = "?mods=voltmeter", expectedMod = null) => {
    const code = $("build-code-display").dataset.buildCode;
    check(code && !$("stack-error-banner").textContent && !$("btn-copy-link").disabled &&
      new URLSearchParams($("link-decode-build").search).get("code") === code && $("link-open-sim").search === recipe &&
      $("link-browse-mods").search === recipe && (!expectedMod || supersession()?.search === `${recipe}&mod=${expectedMod}`),
      "valid recipe handoffs did not recover");
  };
  const until = async (ready, label) => {
    for (let i = 0; i < 300 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    check(ready(), label);
  };
  const upload = (...files) => {
    const win = frame.contentWindow;
    const transfer = new win.DataTransfer();
    for (const [name, json] of files) transfer.items.add(new win.File([json], name));
    const input = $("custom-patch-input");
    input.files = transfer.files;
    input.dispatchEvent(new win.Event("change"));
  };
  const customName = "local.patch.json";
  const customFile = [customName, '{"targets":{"main":{"regions":[{"offset":0,"hex":"00"}]}}}'];
  const removeCustom = () => $("custom-patch-list").querySelector(`[aria-label="Remove ${customName}"]`);
  const customVisible = () => removeCustom()?.getClientRects().length && $("custom-patch-list").innerText.includes(customName);
  const stageSyntheticMain = async ({ prepare = false } = {}) => {
    const script = frame.contentDocument.createElement("script");
    script.type = "module";
    script.textContent = `
      import { STOCK_FINGERPRINTS, FLASH_SIZE, sha256Hex } from './patcher.js';
      const data = new Uint8Array(FLASH_SIZE);
      if (${prepare}) {
        // Stand in for the stock input only; template and result hashes are real.
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        const hash = Uint8Array.from(STOCK_FINGERPRINTS.main.sha256.match(/../g), hex => parseInt(hex, 16));
        crypto.subtle.digest = (algorithm, bytes) => bytes instanceof Uint8Array &&
          bytes.length === FLASH_SIZE && bytes.every(n => n === 0) ? Promise.resolve(hash.buffer) : digest(algorithm, bytes);
      } else {
        STOCK_FINGERPRINTS.main.sha256 = await sha256Hex(data);
      }
      const files = new DataTransfer();
      files.items.add(new File([data], 'synthetic.bin'));
      document.getElementById('fw-file-input').files = files.files;
    `;
    frame.contentDocument.body.append(script);
    await until(() => $("fw-file-input").files.length &&
      frame.contentWindow.performance.getEntriesByType("resource").some(e => e.name.endsWith("/meta.json")), "fixture initialization");
    check(!$("fw-storage").textContent, "Use a fresh profile without cached firmware");
  };
  const loadSyntheticMain = async () => {
    const win = frame.contentWindow;
    $("fw-file-input").dispatchEvent(new win.Event("change"));
    await until(() => $("fw-pill-main").textContent.includes("synthetic.bin"), "synthetic MAIN");
    await new Promise(resolve => win.requestAnimationFrame(resolve));
  };
  try {
    // All 28 v1 bits (0..27) are now assigned; exercise blocked retired-mod recovery, custom upload preservation, and Stock round-trip.
    await open("?code=0CB-004010"); // retired IF-SHIFT Preserve (bit 5) plus retired swr-plot (bit 17)
    blocked();
    const retired = $("stack-error-banner").innerText;
    check(retired.includes("IF-SHIFT Preserve (retired)") && retired.includes("Manual SWR Plot (retired)"), "retired mod error");
    $("flash-mode-patched").click();
    blocked();
    check($("stack-error-banner").innerText === retired, "active mode click cleared the query error");
    $("flash-mode-stock").click();
    check($("build-code-display").dataset.buildCode === "V01-10" && !$("stack-error-banner").textContent &&
      $("link-open-sim").search === "?preset=stock" && !$("btn-copy-link").disabled, "invalid patched selection blocked Stock");
    upload(customFile);
    await until(customVisible, "accepted custom upload is hidden in Stock");
    check($("build-code-display").dataset.buildCode === "V01-10", "custom upload changed the Stock recipe");
    $("flash-mode-patched").click();
    blocked();
    check($("stack-error-banner").innerText === retired && !selection().length && customVisible(),
      "Stock round trip did not preserve the invalid patched selection and visible upload");
    upload(["bad.patch.json", "{}"]);
    await until(() => $("stack-error-banner").innerText.includes('bad.patch.json: missing "targets" object'), "upload error is hidden");
    check(customVisible() && $("stack-error-banner").innerText.includes(retired), "upload error hid the accepted file or selection error");
    blocked();
    $("flash-mode-stock").click();
    check(customVisible(), "returning to Stock hid the accepted file");
    removeCustom().click();
    check(!removeCustom(), "removed upload still appears in Stock");
    $("flash-mode-patched").click();
    blocked();
    check(!removeCustom() && $("stack-error-banner").innerText === retired, "removal did not persist or cleared the selection error");
    $("quick-edit").open = true;
    toggle("voltmeter");
    recovered();
    check(!$("selection-summary").textContent.includes(customName) && !removeCustom(), "recovery carried a removed upload into the recipe");

    await open("?code=0CB-00044G"); // conflicting Per-Mode Soft Keys (bit 4) and Hybrid Soft Keys (bit 12 + key-bus bit 7)
    blocked();
    const conflict = $("stack-error-banner").innerText;
    check(conflict.includes("Per-Mode Soft Keys conflicts with Hybrid Soft Keys"), "conflict error");
    await stageSyntheticMain();
    let conflictRequests = 0;
    frame.contentWindow.fetch = async () => { conflictRequests++; throw new Error("unexpected patch request"); };
    await loadSyntheticMain();
    check(!conflictRequests && $("stack-error-banner").innerText === conflict &&
      $("build-board-summary").textContent.includes("MAIN: not prepared"), "preparation ignored the conflict");
    blocked();
    $("flash-mode-stock").click();
    await until(() => $("build-board-summary").textContent.includes("MAIN: Stock (unchanged)"), "Stock image preparation");
    check(!conflictRequests && !$("btn-download-bin").disabled, "invalid patched selection blocked Stock preparation");
    $("flash-mode-patched").click();
    blocked();
    $("btn-fw-clear").click();
    $("quick-edit").open = true;
    toggle("voltmeter");
    recovered();

    for (const [code, reason] of [["0R2GG0000F", "Missing firmware distribution 49"], ["000GG0008W", "checksum"],
      ["000GG0008V", "readable, but automatic transfer is unavailable"]]) {
      await open(`?code=${code}&target=panel`);
      blocked();
      check(!selection().length && $("target-panel").getAttribute("aria-pressed") === "true" &&
        $("stack-error-banner").innerText.includes(reason), "invalid v2 transfer fell back to another recipe or target");
    }
    await open("?code=0CBGH0000");
    blocked();
    check($("stack-error-banner").innerText.includes("Unsupported build-code format"), "experimental shorthand");
    $("flash-preset-row").firstElementChild.click();
    check($("build-code-display").dataset.buildCode && !$("stack-error-banner").textContent &&
      !$("btn-copy-link").disabled, "preset replacement did not recover");
    const served = async name => {
      const resource = frame.contentWindow.performance.getEntriesByType("resource").find(r => new URL(r.name).pathname === `/${name}`);
      check(resource, `missing served module ${name}`);
      // Import in the frame's realm so the fixture can exercise its loaded registry.
      return frame.contentWindow.Function("url", "return import(url)")(resource.name);
    };
    await open("?preset=recommended");
    const { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } = await served("firmware_distribution.js");
    const current = lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision);
    const digest = current.snapshotSha256;
    await stageSyntheticMain();
    upload(customFile);
    await until(customVisible, "synthetic custom upload");
    toggle("waitdefer");
    const codeBefore = $("build-code-display").dataset.buildCode;
    const { PATCH_BY_ID } = await served("catalog.js");
    PATCH_BY_ID["s-meter-hold"].bitIndex = 30; // The writer must not use the flat v1 mask.
    toggle("s-meter-hold");
    const choices = selection();
    const code = $("build-code-display").dataset.buildCode;
    check(code && code !== codeBefore && $("build-code-display").innerText.includes("(v2)"), "v1 mask blocked the v2 writer");
    current.snapshotSha256 = "f".repeat(64);
    let requests = 0;
    const win = frame.contentWindow;
    win.fetch = async () => { requests++; throw new Error("unexpected patch request"); };
    await loadSyntheticMain();
    check(!requests && $("stack-error-banner").innerText.includes("Stale firmware distribution") &&
      $("build-board-summary").textContent.includes("MAIN: not prepared") && choices.join() === selection().join() &&
      customVisible(), "stale v2 input changed the recipe or started preparation");
    blocked();
    current.snapshotSha256 = digest;

    await open("?mods=data-wide-default");
    await stageSyntheticMain({ prepare: true });
    const ordinary = $("build-code-display").dataset.buildCode;
    await loadSyntheticMain();
    await until(() => !$("btn-download-manifest").disabled, "synthetic ordinary prepared MAIN");
    check($("build-code-display").dataset.buildCode === ordinary, "preparation changed the preview word");
    upload(customFile);
    await until(() => customVisible() && !$("btn-download-manifest").disabled, "synthetic custom prepared MAIN");
    const customCode = $("build-code-display").dataset.buildCode;
    check(customCode && customCode !== ordinary, "actual custom upload did not change the word");
    const preparedWin = frame.contentWindow;
    const downloads = new Map();
    const blobs = new Map();
    preparedWin.URL.createObjectURL = blob => {
      const url = `blob:fixture-${blobs.size}`;
      blobs.set(url, blob);
      return url;
    };
    preparedWin.HTMLAnchorElement.prototype.click = function () { downloads.set(this.download, blobs.get(this.href)); };
    $("btn-download-bin").click();
    $("btn-download-manifest").click();
    $("btn-download-bundle").click();
    const binary = await downloads.get(`ft891-main-${customCode}.bin`).arrayBuffer();
    const manifest = JSON.parse(await downloads.get(`ft891-build-${customCode}.manifest.json`).text());
    const { extractZipEntries } = await served("sfl_zip.js");
    const zip = [...downloads].find(([name]) => name.endsWith(".zip"));
    const zipBytes = new preparedWin.Uint8Array(await zip[1].arrayBuffer());
    const entries = await extractZipEntries(zipBytes);
    // The bundle writes manifest.json first and uses ZIP method 0 (Stored).
    const header = new DataView(zipBytes.buffer);
    const decoder = new TextDecoder();
    const nameEnd = 30 + header.getUint16(26, true);
    const dataStart = nameEnd + header.getUint16(28, true);
    check(header.getUint32(0, true) === 0x04034b50 && header.getUint16(8, true) === 0 &&
      decoder.decode(zipBytes.subarray(30, nameEnd)) === "manifest.json", "unexpected bundle header");
    const inside = JSON.parse(decoder.decode(zipBytes.subarray(dataStart, dataStart + header.getUint32(18, true))));
    const { manifestReport, parseVersionVsReply } = await served("version_report.js");
    const { sha256Hex } = await served("patcher.js");
    const report = manifestReport(manifest);
    const reply = decoder.decode(new Uint8Array(binary, 0x43020, 128)).split("\0")[0];
    const cat = parseVersionVsReply(reply);
    const share = new URL(manifest.shareUrl);
    const shareCode = share.searchParams.get("code");
    check(report.decoded.revision === current.revision && report.custom && report.date === cat.date && cat.custom &&
      cat.modIds.join() === "data-wide-default" && cat.code === customCode &&
      decoder.decode(new Uint8Array(binary, 0x43000, 10)) === customCode &&
      decoder.decode(new Uint8Array(binary, 0x43011, 15)) === customCode.padEnd(15) &&
      inside.buildCode === customCode && inside.distribution.snapshotSha256 === digest &&
      manifest.boards.main.resultSha256 === await sha256Hex(new preparedWin.Uint8Array(binary)) &&
      inside.boards.main.resultSha256 === await sha256Hex(entries.get(inside.boards.main.file)) &&
      shareCode === customCode && !share.searchParams.has("date"), "v2 prepared image, CAT, receipt or share link differs");
    await open(share.search);
    check($("build-code-display").dataset.buildCode === customCode && $("stack-error-banner").textContent.includes("custom local patch(es)") &&
      $("btn-download-manifest").disabled && $("btn-download-manual-pdf").disabled && !customVisible(),
      "a shared source link pretended to include the uploaded patch");

    // Trigger v2 build-code overflow in the live Flash UI and verify operator-friendly guidance + recovery.
    await open("?preset=recommended");
    $("quick-edit").open = true;
    const recPreset = current.firmware.presets.recommended;
    const recSet = new Set(recPreset);
    const byId = new Map(current.firmware.catalog.map(m => [m.id, m]));
    const uncheckedRec = [];
    for (const id of recPreset) {
      if (uncheckedRec.length >= 7) break;
      const box = frame.contentDocument.querySelector(`input[data-mod-id="${id}"]`);
      if (box?.checked) {
        box.click();
        uncheckedRec.push(id);
      }
    }
    const optInOrder = [
      ...(current.firmware.choices.includes("swr-sweep") && !recSet.has("swr-sweep") ? ["swr-sweep"] : []),
      ...[...current.firmware.choices].reverse().filter(id => !recSet.has(id) && id !== "swr-sweep"),
    ];
    let addedForOverflow = 0;
    for (const id of optInOrder) {
      if (!$("build-code-display").dataset.buildCode) break;
      const box = frame.contentDocument.querySelector(`input[data-mod-id="${id}"]`);
      if (!box || box.checked || box.disabled) continue;
      const conflicts = byId.get(id)?.conflicts || [];
      const currentChecked = selection();
      if (currentChecked.some(existing => conflicts.includes(existing) || (byId.get(existing)?.conflicts || []).includes(id))) {
        continue;
      }
      box.click();
      addedForOverflow++;
    }
    check(uncheckedRec.length === 7 && addedForOverflow > 0 && !$("build-code-display").dataset.buildCode,
      "failed to trigger v2 build-code overflow in Flash UI");
    blocked();
    const overflowBanner = $("stack-error-banner").innerText;
    check(overflowBanner.includes("not out of flash or RAM memory") &&
      overflowBanner.includes("10-character Menu 18-01 firmware build code") &&
      overflowBanner.includes("Recommended") &&
      overflowBanner.includes("over the guaranteed limit of") &&
      !overflowBanner.includes("from any available base") &&
      $("build-code-label").innerText.includes("Menu 18-01"),
      `unexpected overflow banner: ${overflowBanner}`);
    // Re-checking one Recommended mod reduces the difference count back within the guaranteed limit.
    toggle(uncheckedRec[0]);
    const recoveredCode = $("build-code-display").dataset.buildCode;
    check(recoveredCode && !$("stack-error-banner").textContent && !$("btn-copy-link").disabled,
      "re-checking one Recommended mod did not recover from build-code overflow");
    return "v1 compatibility, v2 stale/invalid/overflow guards, stock, links, and synthetic MAIN/manifest/ZIP passed";
  } finally {
    frame.remove();
  }
})();
