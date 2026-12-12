// Run with agent-browser eval --stdin on a disposable localhost flash.html.
// No real port, firmware, or setup. Each case loads a fresh page.
(async () => {
  if (location.hostname !== "127.0.0.1" || localStorage.getItem("ft891-flash-uncertain-write")) {
    throw new Error("Use a clean loopback test origin");
  }
  const check = (ok, label) => { if (!ok) throw new Error(label); };
  const packet = (...b) => Uint8Array.of(...b, -b.reduce((a, v) => a + v, 0));
  const ranges = new Uint8Array(112), view = new DataView(ranges.buffer);
  let start = 0;
  for (const [i, length] of [...Array(8).fill(4096), 32768, ...Array(5).fill(65536)].entries()) {
    view.setUint32(i * 8, start);
    start += length;
    view.setUint32(i * 8 + 4, start - 1);
  }
  const map = packet(0x36, 0, 113, 14, ...ranges);
  const replies = {
    0: [0], 0x55: [0xe6],
    0x20: packet(0x30, 15, 1, 13, ...new TextEncoder().encode("4C03R5F61653R")),
    0x27: packet(0x37, 2, 0, 128), 0x25: packet(0x35, 9, 1, 0, 0, 0, 0, 0, 5, 255, 255),
  };
  const results = [];
  for (const mode of ["dry", "complete", "partial", "gap", "mixed", "locked"]) {
    const frame = document.createElement("iframe");
    try {
      frame.src = "./flash.html?target=panel";
      await new Promise(resolve => { frame.onload = resolve; document.body.append(frame); });
      const win = frame.contentWindow, $ = id => win.document.getElementById(id);
      const commands = [];
      const port = new win.EventTarget();
      port.open = () => {
        port.readable = new win.ReadableStream({ start(c) { port.input = c; } });
        port.writable = new win.WritableStream({ write(b) {
          commands.push(b[0]);
          check(b.length === 1, "not a single inquiry");
          const reply = b[0] !== 0x26 ? replies[b[0]] : mode === "partial" ? map.slice(0, 32)
            : mode === "gap" ? packet(0x36, 0, 113, 14, ...ranges.slice(0, -1), 254) : map;
          check(reply, "unexpected command");
          port.input.enqueue(win.Uint8Array.from(reply));
        } });
      };
      port.close = () => {};
      Object.defineProperty(win.navigator, "serial", { value: { requestPort: async () => port } });
      const until = async pred => {
        for (let i = 0; i < 300; i++) {
          if (pred()) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`${mode}: timed out. ${$("flash-log").textContent}`);
      };
      await until(() => win.performance.getEntriesByType("resource").some(e => e.name.endsWith("/meta.json")));
      $("btn-select-port").click();
      await until(() => !$("btn-panel-map").disabled);
      if (mode === "mixed") $("panel-verification").dataset.ref = "old";
      const run = async () => {
        if (mode === "dry") {
          $("btn-run-flash").click();
          await until(() => !$("dry-next").classList.contains("hidden"));
          check($("btn-panel-map").disabled, "offered map after dry run");
        } else {
          $("btn-panel-map").click();
          await until(() => !$("panel-map-stop").classList.contains("hidden"));
          const summary = $("panel-map-stop").textContent;
          check(/14 ranges matched/.test(summary) === (mode === "complete"), summary);
          if (mode === "partial") check(summary.includes("32/117"), summary);
          check($("btn-panel-map").disabled && $("btn-run-flash").disabled, "offered continuation");
          check($("flash-result").classList.contains("hidden"), "unexpected write badge");
        }
      };
      if (mode === "locked") await navigator.locks.request("ft891-flash-uncertain-write", run);
      else await run();
      const expected = ["locked", "mixed"].includes(mode) ? [] : [0, 85, 32, 39, 37];
      if (mode !== "dry" && expected.length) expected.push(38);
      check(commands.join() === expected.join(), `${mode}: ${commands}`);
      results.push(mode);
    } finally { frame.remove(); }
  }
  return results;
})();
