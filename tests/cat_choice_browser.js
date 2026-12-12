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
    let opens = 0;
    const fakePort = () => ({
      getInfo: () => ({ usbVendorId: 0x10c4, usbProductId: 0xea70 }),
      open() {
        opens++;
        this.readable = new win.ReadableStream({ start: input => { this.input = input; } });
        this.writable = new win.WritableStream({ write: bytes => {
          check(new TextDecoder().decode(bytes) === "ID;", "unexpected command");
          this.input.enqueue(new win.TextEncoder().encode("ID0650;"));
        } });
      },
      close() {},
    });
    let selected = fakePort();
    const stub = () => Object.defineProperty(win.navigator, "serial", {
      value: { requestPort: async () => selected },
    });
    stub();
    $("btn-fram-verify").click();
    await until(() => !$("btn-fram-capture").disabled, "CAT verification failed");
    await new Promise(resolve => { frame.onload = resolve; win.location.reload(); });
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
    const dry = $("chk-dry-run"), skip = $("chk-skip-cat"), erase = $("chk-confirm-erase"), run = $("btn-run-flash");
    check(dry.checked && !skip.checked && !erase.checked && $("btn-fram-capture").disabled, "reload retained authorization");
    await until(() => win.performance.getEntriesByType("resource").some(e => e.name.endsWith("/meta.json")), "missing engine metadata");
    check($("btn-download-bin").disabled, "use a clean profile without cached images");
    // Load only MAIN so the synthetic input never enters the firmware cache.
    const script = win.document.createElement("script");
    script.type = "module";
    script.textContent = `
      import { STOCK_FINGERPRINTS, FLASH_SIZE, sha256Hex } from './patcher.js';
      const data = new Uint8Array(FLASH_SIZE);
      STOCK_FINGERPRINTS.main.sha256 = await sha256Hex(data);
      const files = new DataTransfer();
      files.items.add(new File([data], 'synthetic.bin'));
      const input = document.getElementById('fw-file-input');
      input.files = files.files;
      input.dispatchEvent(new Event('change'));
    `;
    win.document.body.append(script);
    await until(() => !$("btn-download-bin").disabled, "synthetic image not prepared");
    dry.click();
    check(skip.disabled && run.disabled, "allowed missing port");
    const choose = async () => {
      $("btn-select-port").click();
      await until(() => !skip.disabled, "port not selected");
      check(!skip.checked && !erase.checked && run.disabled, "choices survived a port change");
      skip.click();
      check(!erase.checked && run.disabled && $("btn-fram-capture").disabled, "skip supplied confirmation or CAT");
      erase.click();
      check(!run.disabled, "confirmed attempt unavailable");
    };
    await choose();
    selected = fakePort();
    await choose();
    run.click();
    await until(() => !dry.disabled, "attempt stuck");
    check(/reset vector/.test($("flash-log").textContent), "image check did not stop the attempt");
    check(opens === 1 && dry.checked && !skip.checked && !erase.checked, "extra open or stale choices");
    const stop = $("uncertain-write-banner");
    check(!stop.classList.contains("hidden") && run.disabled, "missing recovery stop");
    $("btn-dismiss-uncertain").click();
    await until(() => stop.classList.contains("hidden"), "test stop not dismissed");
    dry.click();
    check(run.disabled && !skip.checked && !skip.disabled, "retry armed or unavailable");
    return "CAT, reload, identical ports, explicit skip, independent image check and retry passed";
  } finally {
    frame.remove();
  }
})();
