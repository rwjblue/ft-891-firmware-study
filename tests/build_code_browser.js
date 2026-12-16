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
  const recovered = () => {
    const recipe = "?mods=voltmeter%2Cifshift_preserve";
    const code = $("build-code-display").dataset.buildCode;
    check(code && !$("stack-error-banner").textContent && !$("btn-copy-link").disabled &&
      new URLSearchParams($("link-decode-build").search).get("code") === code && $("link-open-sim").search === recipe &&
      $("link-browse-mods").search === recipe && supersession()?.search === `${recipe}&mod=band-filters`,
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
  const stageSyntheticMain = async ({ overflow = false } = {}) => {
    const script = frame.contentDocument.createElement("script");
    script.type = "module";
    script.textContent = `
      import { PATCH_BY_ID } from './catalog.js';
      import { STOCK_FINGERPRINTS, FLASH_SIZE, sha256Hex } from './patcher.js';
      // Stand in for a future feature outside the flat mask.
      if (${overflow}) PATCH_BY_ID['s-meter-hold'].bitIndex = 28;
      const data = new Uint8Array(FLASH_SIZE);
      STOCK_FINGERPRINTS.main.sha256 = await sha256Hex(data);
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
    await open("?code=0CB-400010"); // IF-SHIFT Preserve plus unknown v1 bit 27
    blockedSupersession();
    const unknown = $("stack-error-banner").innerText;
    check(unknown.includes("unrecognized mod bit"), "unknown bit");
    $("flash-mode-patched").click();
    blockedSupersession();
    check($("stack-error-banner").innerText === unknown, "active mode click cleared the query error");
    $("flash-mode-stock").click();
    check($("build-code-display").dataset.buildCode === "V01-10" && !$("stack-error-banner").textContent &&
      $("link-open-sim").search === "?preset=stock" && !$("btn-copy-link").disabled, "invalid patched selection blocked Stock");
    upload(customFile);
    await until(customVisible, "accepted custom upload is hidden in Stock");
    check($("build-code-display").dataset.buildCode === "V01-10", "custom upload changed the Stock recipe");
    $("flash-mode-patched").click();
    blockedSupersession();
    check($("stack-error-banner").innerText === unknown && selection().join() === "ifshift_preserve" && customVisible(),
      "Stock round trip did not preserve the invalid patched selection and visible upload");
    upload(["bad.patch.json", "{}"]);
    await until(() => $("stack-error-banner").innerText.includes('bad.patch.json: missing "targets" object'), "upload error is hidden");
    check(customVisible() && $("stack-error-banner").innerText.includes(unknown), "upload error hid the accepted file or selection error");
    blockedSupersession();
    $("flash-mode-stock").click();
    check(customVisible(), "returning to Stock hid the accepted file");
    removeCustom().click();
    check(!removeCustom(), "removed upload still appears in Stock");
    $("flash-mode-patched").click();
    blockedSupersession();
    check(!removeCustom() && $("stack-error-banner").innerText === unknown, "removal did not persist or cleared the selection error");
    $("quick-edit").open = true;
    toggle("voltmeter");
    recovered();
    check(!$("selection-summary").textContent.includes(customName) && !removeCustom(), "recovery carried a removed upload into the recipe");

    await open("?code=0CB-400210"); // unknown bit plus both IF-SHIFT Preserve and Per-Band Filters
    blockedSupersession();
    $("quick-edit").open = true;
    toggle("voltmeter");
    blockedSupersession();
    const conflict = $("stack-error-banner").innerText;
    check(conflict.includes("IF-SHIFT Preserve conflicts with Per-Band Filters") &&
      selection().length === 3 && ["voltmeter", "ifshift_preserve", "band-filters"].every(id => selection().includes(id)),
      "unrelated edit hid the conflict or dropped a choice");
    await stageSyntheticMain();
    let conflictRequests = 0;
    frame.contentWindow.fetch = async () => { conflictRequests++; throw new Error("unexpected patch request"); };
    await loadSyntheticMain();
    check(!conflictRequests && $("stack-error-banner").innerText === conflict &&
      $("build-board-summary").textContent.includes("MAIN: not prepared"), "preparation ignored the conflict");
    blockedSupersession();
    $("flash-mode-stock").click();
    await until(() => $("build-board-summary").textContent.includes("MAIN: Stock (unchanged)"), "Stock image preparation");
    check(!conflictRequests && !$("btn-download-bin").disabled, "invalid patched selection blocked Stock preparation");
    $("flash-mode-patched").click();
    blockedSupersession();
    $("btn-fw-clear").click();
    toggle("band-filters");
    recovered();

    for (const [code, reason] of [["0R2GG0000F", "Missing firmware distribution 49"], ["000GG0008W", "checksum"]]) {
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
    await open("?preset=recommended");
    await stageSyntheticMain({ overflow: true });
    const win = frame.contentWindow;
    upload(customFile);
    await until(customVisible, "synthetic custom upload");
    toggle("waitdefer");
    const before = selection();
    const beforeCode = $("build-code-display").dataset.buildCode;
    toggle("s-meter-hold");
    const reason = $("stack-error-banner").innerText;
    check(reason.includes("S-Meter Hold") && reason.includes("Customize what’s included") && reason.includes("turn them off"), "missing recovery steps");
    check(selection().includes("s-meter-hold") && before.every(id => selection().includes(id)) &&
      customVisible(), "blocking dropped a choice or custom file");
    blocked();
    toggle("s-meter-hold");
    check($("build-code-display").dataset.buildCode === beforeCode && $("build-code-display").innerText.includes("(v1)") &&
      !$("btn-copy-link").disabled && $("link-decode-build").search.includes("code=") &&
      !$("stack-error-banner").textContent && selection().join() === before.join() &&
      customVisible(), "remove only the unsupported feature to recover");
    toggle("s-meter-hold");
    let requests = 0;
    win.fetch = async () => { requests++; throw new Error("unexpected patch request"); };
    await loadSyntheticMain();
    check(!requests && $("stack-error-banner").innerText === reason &&
      $("build-board-summary").textContent.includes("MAIN: not prepared"), "preparation ignored code error");
    blocked();
    return "Unknown bit, Stock round trip, custom upload removal, conflict recovery, supersession, experimental shorthand, v1 overflow and preparation gates passed";
  } finally {
    frame.remove();
  }
})();
