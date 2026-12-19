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
    selected = fakePort("VER MV01-10 DSP02-06 LCD01-01;");
    verify.click();
    await until(verified, "reconnect failed");
    // Factory DSP V02-06 must immediately hard-block DSP in Step 3.
    $("target-dsp").click();
    check(visible($("board-downgrade-banner")), "missing DSP V02-06 downgrade block banner");
    check($("target-badge-dsp").textContent === "Downgrade blocked", "missing Downgrade blocked badge");
    check($("btn-run-flash").disabled && /Downgrade Prevented/i.test($("btn-run-flash").textContent), "DSP downgrade button not blocked");
    check($("chk-confirm-erase").disabled && $("chk-confirm-dsp-version").disabled && $("chk-skip-cat").disabled, "downgrade checkboxes not disabled");
    check(!visible($("board-setup")) && !visible($("live-write-danger")), "downgrade setup or erase box still visible");
    $("target-main").click();
    check(!visible($("board-downgrade-banner")), "MAIN wrongly blocked on DSP V02-06 radio");
    const catOpens = opens;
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
    const dry = $("chk-dry-run"), skip = $("chk-skip-cat"), dspConfirm = $("chk-confirm-dsp-version"), erase = $("chk-confirm-erase"), run = $("btn-run-flash");
    check(dry.checked && !skip.checked && !dspConfirm.checked && !erase.checked && $("btn-fram-capture").disabled, "reload retained authorization");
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
    check(opens === catOpens && dry.checked && !skip.checked && !erase.checked, "extra open or stale choices");
    const stop = $("uncertain-write-banner");
    check(!stop.classList.contains("hidden") && run.disabled, "missing recovery stop");
    $("btn-dismiss-uncertain").click();
    await until(() => stop.classList.contains("hidden"), "test stop not dismissed");
    dry.click();
    check(run.disabled && !skip.checked && !skip.disabled, "retry armed or unavailable");
    // Verify uninspected DSP requires explicit Menu 18-02 confirmation after skip-CAT before erase confirmation unlocks.
    $("target-dsp").click();
    check(visible($("dsp-safety-banner")) && !visible($("dsp-version-gate")) && !visible($("live-write-danger")), "uninspected DSP initial gate");
    check(!skip.disabled && !skip.checked && run.disabled, "DSP skip-CAT initial state");
    skip.click();
    check(visible($("dsp-version-gate")) && !dspConfirm.checked && !visible($("live-write-danger")) && run.disabled, "DSP skip-CAT did not gate on version confirmation");
    dspConfirm.click();
    check(visible($("live-write-danger")) && !erase.checked && run.disabled, "DSP version confirmation supplied erase confirmation");
    erase.click();
    check(!run.disabled, "confirmed uninspected DSP attempt unavailable");
    dspConfirm.click();
    check(!dspConfirm.checked && !erase.checked && !visible($("live-write-danger")) && run.disabled, "unchecking DSP version confirmation retained erase confirmation");
    return "CAT verification, port change, cancellation, retry, baud change, disconnect, reload, downgrade blocking, uninspected DSP gate, explicit skip and image check passed";
  } finally {
    frame.remove();
  }
})();
