import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";

const { PresetRadio, bindingFor, copyConfiguration } = await import(new URL("../site/.check/preset_radio.js", import.meta.url).href);
const { destinations, setBinding } = await import(new URL("../site/.check/preset_model.js", import.meta.url).href);
const destination = (id: string) => destinations.find((key: { id: string }) => key.id === id);
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../data/configuration/v1/${name}`, import.meta.url), "utf8"));
const { exchange, bindings, badLists, blocked, reject } = fixture("vectors.json");
const sample = fixture(exchange.preset);
const all = { ...sample, configuration: { favorites: Object.fromEntries(bindings
  .filter(([bank]: string[]) => bank === "favorites").map(([, slot, type, id]: string[]) => [slot, { type, id }])) } };

// Real Web Streams, no hardware. Inject faults on either side of the save.
function peer(t: TestContext, timeout = 1200) {
  let held = false;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const keys: Record<string, string> = { "FAV,A": "MENU:0401", "FAV,B": exchange.before[1].split(",")[3].slice(0, -1), "FAV,C": "MENU:1107" };
  const commands: string[] = [];
  const failures: Error[] = [];
  const queries: Record<string, string> = { "AI;": "AI0;", "TX;": "TX0;", "ID;": "ID0650;",
    "EX0401;": "EX04013;", "EX0707;": "EX07070;", "EX1107;": "EX11072;", "EX1603;": "EX1603050;" };
  const state = {
    opens: 0, closes: 0, choices: 0, resources: [...exchange.resources],
    reply: (command: string, reply: string): string | null => reply,
    send: (text: string) => controller.enqueue(new TextEncoder().encode(text)),
    choose: async () => port,
  };
  const port: EventTarget & { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } = Object.assign(new EventTarget(), {
    async open(options: object) {
      assert.deepEqual(options, { baudRate: 4800, dataBits: 8, stopBits: 2, parity: "none", flowControl: "none" });
      state.opens++;
    },
    readable: new ReadableStream<Uint8Array>({ start(c) { controller = c; } }),
    writable: new WritableStream<Uint8Array>({ write(bytes) {
      assert(held, "exclusive radio lock");
      const command = new TextDecoder().decode(bytes);
      commands.push(command);
      let reply = queries[command];
      const [op, resource, slot, value] = command.slice(0, -1).split(",");
      const id = `${resource},${slot}`;
      if (op === "FK01C") reply = state.resources[Number(resource)] ?? "";
      if (op === "FK01A") reply = command.slice(0, -1) + ",END;";
      if (op === "FK01Q") reply = command.slice(0, -1) + ",Y;";
      if (op === "FK01W" || op === "FK01R") {
        assert(id in keys, `Unexpected destination ${id}`);
        reply = `FK01V,${id},${value ?? keys[id]};`;
      }
      assert.notEqual(reply, undefined, command);
      const actual = state.reply(command, reply);
      if (op === "FK01W" && actual === reply) keys[id] = value;
      if (actual) {
        state.send(actual.slice(0, 3));
        if (actual.length > 3) state.send(actual.slice(3));
      }
    } }),
    async close() {
      assert(held && !port.readable.locked && !port.writable.locked);
      state.closes++;
    },
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    serial: { requestPort() { state.choices++; return state.choose(); } },
    locks: { async request(key: string, options: object, acquire: (lock: object | null) => Promise<void>) {
      assert.equal(key, "ft891-flash-uncertain-write");
      assert.deepEqual(options, { ifAvailable: true });
      if (held) return acquire(null);
      held = true;
      try { await acquire({}); } finally { held = false; }
    } },
  } });
  const radio = new PresetRadio((error: Error) => failures.push(error), timeout);
  t.after(async () => {
    Object.defineProperty(globalThis, "navigator", original);
    await radio.close();
    assert(!held);
    assert.equal(state.opens, state.closes);
  });
  return { radio, state, keys, commands, port, failures, writes: () => commands.filter(c => c.startsWith("FK01W")), locked: () => held };
}

test("shared F+B exchange: connect only reads, preflight, write once, fresh verification and no-op repeat", async t => {
  const { radio, state, commands, keys, writes, locked } = peer(t);
  const current = await radio.connect(4800);
  assert.deepEqual(current, keys);
  assert.deepEqual(commands, ["AI;", "TX;", "ID;", "FK01C,00;", "FK01C,01;", "FK01R,FAV,A;", exchange.before[0], "FK01R,FAV,C;"]);
  assert(locked());
  await assert.rejects(new PresetRadio(() => {}).connect(4800), /Another tab/);
  assert.equal(state.choices, 1);
  const plan = await radio.preview(sample);
  assert.deepEqual(plan.changed, ["FAV,B"]);
  assert.deepEqual(commands.filter(cmd => cmd.startsWith("FK01Q")), [exchange.probe[0]]);
  assert.deepEqual(writes(), []);
  await assert.rejects(radio.apply({ ...plan }), /Preview/);
  const result = await radio.apply(plan);
  assert.match(result.message, /Verified: F\+B.*Untouched: F\+A, F\+C/);
  assert.deepEqual(commands.slice(-2), [exchange.change[0], exchange.verify[0]]);
  assert.deepEqual(keys, { ...current, "FAV,B": "MENU:1603" });
  await assert.rejects(radio.apply(plan), /Preview/);
  const second = await radio.preview(sample);
  assert.deepEqual(second.changed, []);
  await radio.apply(second);
  assert.deepEqual(writes(), [exchange.change[0]]);
  await radio.close();
  assert(!locked());
});

test("the FK preview gate rejects v2 files as a whole before sending any command", async t => {
  const { radio, commands } = peer(t);
  const current = await radio.connect(4800);
  const start = commands.length;
  const v2 = { ...sample, protocolVersion: 2, $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json" };
  for (const configuration of [{ buttons: sample.configuration }, { buttons: sample.configuration, menuSettings: { "16-03": 10 } }]) {
    await assert.rejects(radio.preview({ ...v2, configuration }, current), /unsupported protocolVersion/);
    assert.equal(radio.plan, null);
  }
  assert.deepEqual(commands.slice(start), []);
});

const readFavorites = ["AI;", "TX;", "FK01R,FAV,A;", "FK01R,FAV,B;", "FK01R,FAV,C;"];
const intentWithMatchingC = { ...sample, configuration: { favorites: {
  ...sample.configuration.favorites, C: { type: "menu", id: "11-07" },
} } };

test("connected preview doesn't probe or write a matching assignment, even if the panel changed it", async t => {
  for (const matches of ["at baseline", "since baseline"]) await t.test(matches, async t => {
    const { radio, keys, commands, writes } = peer(t);
    if (matches === "at baseline") keys["FAV,B"] = "MENU:1603";
    const baseline = await radio.connect(4800);
    keys["FAV,B"] = "MENU:1603";
    const start = commands.length;
    const plan = await radio.preview(sample, baseline);
    assert.deepEqual(commands.slice(start), readFavorites);
    assert.deepEqual(plan.current, keys);
    assert.deepEqual(plan.desired, { "FAV,B": "MENU:1603" });
    assert.deepEqual(plan.changed, []);
    await radio.apply(plan);
    assert.deepEqual(writes(), []);
  });
});

test("connected preview refuses a panel conflict on any intended destination before probing", async t => {
  const { radio, keys, state, commands, writes, locked } = peer(t);
  const baseline = await radio.connect(4800);
  const previous = await radio.preview(sample, baseline);
  keys["FAV,C"] = "MENU:1605";
  const start = commands.length;
  // Setting C back to the baseline value is explicit intent, not an omission.
  await assert.rejects(radio.preview(intentWithMatchingC, baseline), /Radio conflict: F\+C \(MENU:1107 → MENU:1605\).*Read again/);
  assert.deepEqual(commands.slice(start), readFavorites);
  assert.equal(radio.plan, null);
  await assert.rejects(radio.apply(previous), /Preview/);
  assert.deepEqual(writes(), []);
  assert(locked() && !radio.disconnected);
  const reread = await radio.read();
  assert.deepEqual((await radio.preview(intentWithMatchingC, reread)).changed, ["FAV,B", "FAV,C"]);
  assert.equal(state.choices, 1);
  assert.deepEqual(writes(), []);
});

test("connected preview refuses to overwrite shortcuts it can't represent, even after reading them", async t => {
  for (const unfamiliar of ["TOOL:NEW", "FUNC:18"]) await t.test(unfamiliar, async t => {
    const { radio, keys, commands, writes, locked } = peer(t);
    keys["FAV,C"] = unfamiliar;
    const baseline = await radio.connect(4800);
    const start = commands.length;
    await assert.rejects(radio.preview(intentWithMatchingC, baseline), {
      message: `Can’t replace unfamiliar shortcuts: F+C (${unfamiliar}). Choose Leave alone for those keys. No writes sent.`,
    });
    assert.deepEqual(commands.slice(start), readFavorites);
    assert.equal(radio.plan, null);
    assert(locked() && !radio.disconnected);
    assert.deepEqual(writes(), []);
  });
});

test("connected preview probes and writes only a changed intended assignment, not an omitted panel edit", async t => {
  const { radio, keys, commands, writes } = peer(t);
  const baseline = await radio.connect(4800);
  keys["FAV,A"] = "TOOL:NEW";
  const start = commands.length;
  const plan = await radio.preview(intentWithMatchingC, baseline);
  assert.deepEqual(commands.slice(start), [...readFavorites, exchange.probe[0]]);
  assert.deepEqual(plan.current, keys);
  assert.deepEqual(plan.desired, { "FAV,B": "MENU:1603", "FAV,C": "MENU:1107" });
  assert.deepEqual(plan.changed, ["FAV,B"]);
  assert.deepEqual(writes(), []);
  const applyStart = commands.length;
  const result = await radio.apply(plan);
  assert.deepEqual(commands.slice(applyStart), ["AI;", "TX;", "FK01R,FAV,C;", exchange.before[0], exchange.change[0], exchange.verify[0]]);
  assert.deepEqual(result.current, { ...baseline, "FAV,A": "TOOL:NEW", "FAV,B": "MENU:1603" });
});

test("connected preview discards a draft invalidated during preflight without ending the session", async t => {
  const { radio, state, writes, locked } = peer(t);
  const baseline = await radio.connect(4800);
  const previous = await radio.preview(sample, baseline);
  state.reply = (command, normal) => {
    if (command === exchange.probe[0]) radio.invalidate();
    return normal;
  };
  await assert.rejects(radio.preview(sample, baseline), /Draft changed/);
  assert.equal(radio.plan, null);
  await assert.rejects(radio.apply(previous), /Preview/);
  assert(locked() && !radio.disconnected);
  assert.deepEqual(writes(), []);
});

test("connected apply rechecks requested matches before any write", async t => {
  const { radio, keys, commands, writes } = peer(t);
  const baseline = await radio.connect(4800);
  const plan = await radio.preview(intentWithMatchingC, baseline);
  keys["FAV,C"] = "FUNC:10";
  const start = commands.length;
  await assert.rejects(radio.apply(plan), /F\+C changed since preview.*Untouched: F\+A, F\+B, F\+C/);
  assert.deepEqual(commands.slice(start), ["AI;", "TX;", "FK01R,FAV,C;"]);
  assert.deepEqual(writes(), []);
  await assert.rejects(radio.apply(plan), /Preview/);
});

test("connected apply reports partial progress and stops on a later panel edit or unconfirmed save", async t => {
  for (const fault of ["panel edit", "save"]) await t.test(fault, async t => {
    const { radio, state, keys, commands, writes, locked } = peer(t);
    const baseline = await radio.connect(4800);
    const plan = await radio.preview(all, baseline);
    const writeA = bindings[1][4];
    const writeB = exchange.change[0];
    const readB = exchange.before[0];
    state.reply = (command, normal) => {
      if (fault === "panel edit" && command === writeA) keys["FAV,B"] = "MENU:1605";
      return fault === "save" && command === writeB ? "FK01E,SAVE;" : normal;
    };
    const start = commands.length;
    await assert.rejects(radio.apply(plan), fault === "panel edit"
      ? /F\+B changed since preview.*Verified: F\+A.*Untouched: F\+B, F\+C/
      : /Verified: F\+A.*Unconfirmed: F\+B.*Untouched: F\+C/);
    assert.deepEqual(commands.slice(start), ["AI;", "TX;", readB, "FK01R,FAV,C;", "FK01R,FAV,A;", writeA, "FK01R,FAV,A;",
      readB, ...(fault === "save" ? [writeB] : [])]);
    assert.deepEqual(writes(), fault === "save" ? [writeA, writeB] : [writeA]);
    assert(radio.disconnected && !locked());
    await assert.rejects(radio.apply(plan), /Preview/);
  });
});

test("whole draft validation, unknown resources and bits, unknown current binding, dynamic eligibility", async t => {
  const { radio, state, commands, writes, keys } = peer(t);
  state.resources = ["FK01C,00,FUTURE,FFF,01;", "FK01C,01,FAV,802,02;", "FK01C,02,END;"];
  keys["FAV,B"] = "TOOL:NEW";
  assert.deepEqual(await radio.connect(4800), { "FAV,B": "TOOL:NEW" });
  assert.equal(bindingFor("FAV,B", keys["FAV,B"]), undefined);
  const count = commands.length;
  await assert.rejects(radio.preview({ ...sample, protocolVersion: 2, configuration: null }), /protocolVersion/);
  await assert.rejects(radio.preview({ ...sample, configuration: { ...sample.configuration, ...blocked.configuration } }), /Not available.*Page 1/);
  await assert.rejects(radio.preview(all), /Not available.*F\+A, F\+C/);
  assert.equal(commands.length, count);
  const plan = await radio.preview({ ...sample, configuration: { favorites: { B: { type: "tool", id: "PROFL" } } } });
  assert.equal(plan.current["FAV,B"], "TOOL:NEW");
  assert(commands.includes("FK01Q,FAV,B,TOOL:PROFL;"));
  await radio.apply(plan);
  assert.deepEqual(writes(), ["FK01W,FAV,B,TOOL:PROFL;"]);
});

test("CAT-only connection identifies an FT-891 without requesting FK or writing settings", async t => {
  const { radio, commands, locked } = peer(t);
  await radio.cat.connect(4800);
  assert(locked());
  assert.deepEqual(commands, ["AI;", "TX;", "ID;"]);
  await radio.close();
  assert(!locked());
  assert.deepEqual(commands, ["AI;", "TX;", "ID;"]);
});

test("verified menu reads run one exact query without FK on both stock and modified sessions", async t => {
  for (const stock of [true, false]) await t.test(stock ? "stock CAT only" : "modified with FK", async t => {
    const { radio, state, commands, locked } = peer(t);
    await assert.rejects(radio.cat.readMenu("16-03"), /Connect/);
    if (stock) await radio.cat.connect(4800);
    else assert(await radio.connect(4800));
    const start = commands.length;
    for (const id of ["05-06", "05-17", "17-01", "18-01", "XX-YY", "16-03;TX1"]) {
      await assert.rejects(radio.cat.readMenu(id), /not verified|Invalid menu/);
    }
    assert.equal(commands.length, start);
    assert.equal(await radio.cat.readMenu("04-01"), "ELEKEY-B");
    assert.equal(await radio.cat.readMenu("07-07"), "USB");
    assert.equal(await radio.cat.readMenu("11-07"), "AUTO");
    assert.equal(await radio.cat.readMenu("16-03"), 50);
    for (const reply of ["?;", "EX1602050;", "EX16035;", "EX1603000;"]) {
      state.reply = (cmd, normal) => cmd === "EX1603;" ? reply : normal;
      assert.equal(await radio.cat.readMenu("16-03"), null);
    }
    assert(locked() && !radio.disconnected);
    await radio.close();
    assert(!locked());
    const reads = ["EX0401;", "EX0707;", "EX1107;", ...Array<string>(5).fill("EX1603;")];
    assert.deepEqual(commands.slice(start), reads.flatMap(command => ["AI;", "TX;", command]));
  });
});

test("a menu read shares the FK session lock and is interrupted by USB disconnect", async t => {
  const { radio, state, commands, port, failures, locked } = peer(t);
  await radio.connect(4800);
  const start = commands.length;
  const { promise: sent, resolve } = Promise.withResolvers<void>();
  state.reply = (cmd, normal) => {
    if (cmd !== "EX1603;") return normal;
    resolve();
    return null;
  };
  const pending = radio.cat.readMenu("16-03");
  await sent;
  await assert.rejects(radio.read(), /in progress/);
  port.dispatchEvent(new Event("disconnect"));
  await assert.rejects(pending, /USB disconnected/);
  assert.equal(failures.length, 1);
  assert(!locked());
  assert.deepEqual(commands.slice(start), ["AI;", "TX;", "EX1603;"]);
});

test("stock and builds without editable FK keys stay connected without enabling shortcut reads or writes", async t => {
  for (const reply of ["?;", "FK01C,00,END;"]) await t.test(reply, async t => {
    const { radio, state, commands, port, failures, locked } = peer(t);
    state.resources = [reply];
    assert.equal(await radio.connect(4800), null);
    assert(locked() && !radio.disconnected);
    await assert.rejects(radio.read(), /compatible button layout/);
    await assert.rejects(radio.preview(sample), /compatible button layout/);
    await assert.rejects(radio.browse(destination("FAV,B")), /Unavailable destination/);
    await assert.rejects(radio.apply(null), /Preview/);
    assert.deepEqual(commands, ["AI;", "TX;", "ID;", "FK01C,00;"]);
    port.dispatchEvent(new Event("disconnect"));
    await radio.close();
    assert.match(failures[0].message, /USB disconnected/);
    assert(radio.disconnected && !locked());
    assert.deepEqual(commands, ["AI;", "TX;", "ID;", "FK01C,00;"]);
  });
});

test("AI, idle receive, identity, FK version and resource discovery fail closed without changing AI", async t => {
  for (const [command, reply, reason] of [
    ["AI;", "AI1;", /Auto Information/], ["TX;", "TX2;", /idle receive/], ["ID;", "ID0000;", /FT-891/],
    ["FK01C,00;", "FK01E,BUSY;", /BUSY/],
    ["FK01C,00;", "FK02", /version/], ["FK01C,00;", "FK01" + "X".repeat(52) + ";", /Oversized/],
    ["FK01C,00;", exchange.resources.join(""), /Unsolicited/], ["FK01R,FAV,A;", "FK01V,FAV,A,MENU:01;", /malformed/],
  ] as const) await t.test(reply, async t => {
    const { radio, state, commands, locked } = peer(t);
    state.reply = (cmd, normal) => cmd === command ? reply : normal;
    await assert.rejects(radio.connect(4800), reason);
    assert.equal(commands.at(-1), command);
    assert(!locked());
  });
  for (const [direction, reply, outcome] of reject) {
    if (direction !== "reply" || !reply || outcome === "STOCK") continue;
    await t.test(reply, async t => {
      const { radio, state } = peer(t);
      state.resources = [reply];
      await assert.rejects(radio.connect(4800), outcome === "VERSION" ? /version/ : /malformed|Oversized/);
    });
  }
  for (const [op, resources] of badLists) {
    if (op !== "C") continue;
    await t.test(resources.join(""), async t => {
      const { radio, state, writes } = peer(t, 200);
      // A lone END is valid; a second END must arrive unsolicited, not await a query.
      state.resources = resources[0] === "FK01C,00,END;" ? [resources.join("")] : resources;
      await assert.rejects(radio.connect(4800));
      assert.deepEqual(writes(), []);
    });
  }
});

test("a matching probe denial discards the previous plan but keeps the session for a revised draft", async t => {
  const { radio, state, commands, writes, locked } = peer(t);
  await radio.connect(4800);
  const previous = await radio.preview(sample);
  state.reply = (cmd, normal) => cmd === "FK01Q,FAV,C,FUNC:36;" ? "FK01Q,FAV,C,FUNC:36,N;" : normal;
  await assert.rejects(radio.preview(all), /F\+C can’t accept FUNC:36/);
  assert.equal(commands.at(-1), "FK01Q,FAV,C,FUNC:36;");
  assert.equal(radio.plan, null);
  await assert.rejects(radio.apply(previous), /Preview/);
  assert(locked() && !radio.disconnected);
  assert.deepEqual((await radio.preview(sample)).changed, ["FAV,B"]);
  assert.equal(state.choices, 1);
  assert.deepEqual(writes(), []);
});

test("probe errors, mismatches and observed panel edits stop the session before any write", async t => {
  for (const response of ["FK01Q,FAV,C,FUNC:35,N;", "FK01Q,FAV,A,FUNC:36,Y;", "FK01Q,FAV,C,FUNC:36,X;",
    "FK01E,BUSY;", "?;", "timeout", "panel"]) {
    await t.test(response, async t => {
      const { radio, state, writes, keys, locked } = peer(t, response === "timeout" ? 200 : 1200);
      await radio.connect(4800);
      if (response === "panel") {
        const plan = await radio.preview(all);
        keys["FAV,C"] = "MENU:1605";
        await assert.rejects(radio.apply(plan), /changed since preview/);
      } else {
        state.reply = (cmd, normal) => cmd.startsWith("FK01Q,FAV,C") ? (response === "timeout" ? null : response) : normal;
        await assert.rejects(radio.preview(all));
      }
      assert(radio.disconnected && !locked());
      assert.deepEqual(writes(), []);
    });
  }
});

test("write and verify in A/B/C order; stop on first rejection, uncertainty or disconnect", async t => {
  for (const fault of ["ok", "FK01E,VALUE;", "FK01E,SAVE;", "?;", "FK02V,INVALID;", "FK01V,FAV,C,MENU:1603;", "verify", "timeout", "unplug"]) {
    await t.test(fault, async t => {
      const { radio, state, writes, commands, port, locked } = peer(t, fault === "timeout" ? 200 : 1200);
      await radio.connect(4800);
      const plan = await radio.preview(all);
      state.reply = (cmd, normal) => {
        if (cmd === exchange.change[0]) {
          if (fault === "unplug") port.dispatchEvent(new Event("disconnect"));
          if (fault === "timeout" || fault === "unplug") return null;
          if (fault !== "verify" && fault !== "ok") return fault;
        }
        if (fault === "verify" && cmd === exchange.verify[0] && writes().includes(exchange.change[0])) return exchange.before[1];
        return normal;
      };
      if (fault === "ok") {
        await radio.apply(plan);
        assert.deepEqual(writes(), [bindings[1][4], bindings[0][4], bindings[2][4]]);
        for (const [, slot, type, id, write, reply] of bindings.slice(0, 3)) {
          assert.equal(commands[commands.indexOf(write) + 1], `FK01R,FAV,${slot};`);
          assert.deepEqual(bindingFor(`FAV,${slot}`, reply.split(",")[3].slice(0, -1)), { type, id });
        }
      } else {
        const status = fault === "FK01E,VALUE;" ? /Rejected: F\+B/ : /Unconfirmed: F\+B/;
        await assert.rejects(radio.apply(plan), (error: Error) => {
          assert.match(error.message, /Verified: F\+A.*Untouched: F\+C/);
          assert.match(error.message, status);
          return true;
        });
        assert.deepEqual(writes(), [bindings[1][4], exchange.change[0]]);
        assert(!locked());
      }
    });
  }
});

test("picker cancellation, idle bytes and explicit disconnect release streams and lock", async t => {
  for (const scenario of ["cancel", "idle", "disconnect"]) await t.test(scenario, async t => {
    const { radio, state, failures, locked, writes } = peer(t);
    if (scenario === "cancel") {
      state.choose = async () => { throw new Error("cancel"); };
      await assert.rejects(radio.connect(4800), /cancel/);
    } else {
      await radio.connect(4800);
      if (scenario === "idle") {
        state.send("ID0650;");
        await new Promise(resolve => setImmediate(resolve));
        assert.match(failures[0].message, /Unsolicited/);
      } else {
        state.reply = () => null;
        const pending = radio.preview(sample);
        await radio.close();
        await assert.rejects(pending, /Disconnected/);
      }
    }
    assert.deepEqual(writes(), []);
    assert(!locked());
  });
});

function resources(...rows: string[]) {
  const cursor = (n: number) => String(n).padStart(2, "0");
  return [...rows.map((row, i) => `FK01C,${cursor(i)},${row},${cursor(i + 1)};`), `FK01C,${cursor(rows.length)},END;`];
}

test("every shared binding round-trips on its own advertised destination", async t => {
  for (const [bank, slot, type, id, write, effective] of bindings) await t.test(write, async t => {
    const { state, keys, radio, writes, commands } = peer(t);
    const resource = write.split(",")[1];
    const mask = { FAV: "007", KEYS: "007", PAGES: "03F", MODEKEYS: "FFF", MULTI: "003" }[resource as string];
    state.resources = resources(`${resource},${mask}`);
    const slots = { KEYS: "A B C", PAGES: "P1A P1B P1C P2A P2B P2C",
      MODEKEYS: "SSBA SSBB SSBC CWA CWB CWC DATAA DATAB DATAC FMA FMB FMC", MULTI: "NORMAL SHIFT" }[resource as string];
    for (const name of slots?.split(" ") ?? []) keys[`${resource},${name}`] = "FUNC:03";
    await radio.connect(4800);
    const plan = await radio.preview({ ...sample, configuration: { [bank]: { [slot]: { type, id } } } });
    assert.deepEqual(commands.filter(cmd => cmd.startsWith("FK01Q")), [write.replace("FK01W", "FK01Q")]);
    assert.deepEqual(writes(), []);
    const { current } = await radio.apply(plan);
    assert.deepEqual(writes(), [write]);
    assert.equal(current[`${resource},${slot}`], effective.split(",")[3].slice(0, -1));
    assert.deepEqual(copyConfiguration(current)[bank][slot], { type, id });
  });
});

test("sparse hybrid: bit order, unchanged probe, ASCII writes, matching read-backs and no-op", async t => {
  const { radio, state, keys, commands, writes } = peer(t);
  state.resources = resources("PAGES,828", "KEYS,800", "MULTI,003", "MODEKEYS,A49", "FAV,002", "NEXT,FFF");
  const initial = { "FAV,B": "MENU:1601", "PAGES,P2A": "PAGE:MODS", "PAGES,P2C": "TOOL:SWEEP",
    "MODEKEYS,SSBA": "FUNC:01", "MODEKEYS,CWA": "FUNC:02", "MODEKEYS,DATAA": "FUNC:03", "MODEKEYS,FMA": "FUNC:04",
    "MODEKEYS,FMC": "FUNC:05", "MULTI,NORMAL": "FUNC:10", "MULTI,SHIFT": "MENU:1601" };
  Object.assign(keys, initial);
  assert.deepEqual(await radio.connect(4800), initial);
  const configuration = copyConfiguration(initial);
  assert.equal(configuration.pages.P2C.id, "SWEEP");
  assert.equal(configuration.modes.FMC.id, "IPO");
  const width = { type: "function", id: "WIDTH" };
  const draft = { ...sample, configuration: { pages: { P2C: width }, multi: { NORMAL: width, SHIFT: width },
    modes: { SSBA: width, FMA: width, CWA: width, DATAA: width }, ...sample.configuration } };
  const plan = await radio.preview(draft);
  assert(commands.includes("FK01Q,MULTI,NORMAL,FUNC:10;"));
  const expected = ["FAV,B", "MODEKEYS,CWA", "MODEKEYS,DATAA", "MODEKEYS,FMA", "MODEKEYS,SSBA", "MULTI,SHIFT", "PAGES,P2C"];
  assert.deepEqual(plan.changed, expected);
  assert.deepEqual(writes(), []);
  const result = await radio.apply(plan);
  assert.equal(result.current["PAGES,P2A"], "PAGE:MODS");
  assert.deepEqual(writes(), expected.map(key => `FK01W,${key},${key === "FAV,B" ? "MENU:1603" : "FUNC:10"};`));
  writes().forEach((write, i) => assert.equal(commands[commands.indexOf(write) + 1], `FK01R,${expected[i]};`));
  assert.deepEqual((await radio.preview(draft)).changed, []);
  assert.equal(writes().length, expected.length);
});

test("contradictory known masks fail discovery before any reads or writes", async t => {
  for (const rows of [["KEYS,001", "PAGES,020"], ["MODEKEYS,010", "KEYS,002"], ["MODEKEYS,004", "PAGES,024"]]) {
    await t.test(rows.join(" "), async t => {
      const { radio, state, commands } = peer(t);
      state.resources = resources("FAV,007", ...rows);
      await assert.rejects(radio.connect(4800), /Conflicting layout/);
      assert(!commands.some(cmd => /^FK01[QRW]/.test(cmd)));
    });
  }
});

test("shared blocked probes and a static value outside the picker both require exact permission", async t => {
  const { radio, state, keys, commands, writes } = peer(t);
  state.resources = blocked.resources;
  for (const slot of ["P1A", "P1B", "P1C", "P2A", "P2B", "P2C"]) keys[`PAGES,${slot}`] = "FUNC:10";
  await radio.connect(4800);
  const replies = [...blocked.probes];
  state.reply = (cmd, normal) => cmd.startsWith("FK01Q") ? replies.shift() : normal;
  await assert.rejects(radio.preview({ ...sample, configuration: blocked.configuration }), /Page 1 · B can’t accept TOOL:PROFL/);
  assert.equal(replies.length, 0);
  assert(!radio.disconnected && !radio.plan);
  assert.equal(commands.at(-1), "FK01Q,PAGES,P1B,TOOL:PROFL;");
  assert.deepEqual(writes(), []);
  await radio.close();
  await t.test("global menu", async t => {
    const { radio, state, keys, writes } = peer(t);
    state.resources = resources("KEYS,001");
    keys["KEYS,A"] = "FUNC:18";
    assert.equal(copyConfiguration(await radio.connect(4800)).plain.A.id, "MOX");
    const draft = { ...sample, configuration: { plain: { A: sample.configuration.favorites.B } } };
    state.reply = (cmd, normal) => cmd.startsWith("FK01Q") ? "FK01Q,KEYS,A,MENU:1603,N;" : normal;
    await assert.rejects(radio.preview(draft), /Global A can’t accept/);
    assert.deepEqual(writes(), []);
    state.reply = (_, normal) => normal;
    await radio.apply(await radio.preview(draft));
    assert.deepEqual(writes(), ["FK01W,KEYS,A,MENU:1603;"]);
  });
});

test("mixed requests: late denial, mismatches, stale draft, panel changes and interrupted writes", async t => {
  for (const fault of ["missing", "denied", "wrong probe", "wrong read", "edit preview", "edit apply", "edit after write", "panel", "SAVE"]) {
    await t.test(fault, async t => {
      const { radio, state, keys, writes, commands } = peer(t);
      state.resources = resources("FAV,002", "KEYS,002", `MULTI,${fault === "missing" ? "001" : "003"}`);
      Object.assign(keys, { "KEYS,B": "FUNC:00", "MULTI,NORMAL": "FUNC:99", "MULTI,SHIFT": "MENU:1601" });
      const current = await radio.connect(4800);
      assert.throws(() => copyConfiguration(current), /FUNC:99/);
      const width = { type: "function", id: "WIDTH" };
      const draft = { ...sample, configuration: { ...sample.configuration, plain: { B: width }, multi: { SHIFT: width } } };
      const start = commands.length;
      state.reply = (cmd, normal) => {
        if (cmd === "FK01Q,MULTI,SHIFT,FUNC:10;") {
          if (fault === "edit preview") radio.invalidate();
          if (fault === "denied") return normal.replace(",Y;", ",N;");
          if (fault === "wrong probe") return normal.replace("MULTI", "KEYS");
        }
        if (fault === "wrong read" && cmd === "FK01R,KEYS,B;") return "FK01V,FAV,B,FUNC:00;";
        return normal;
      };
      if (["missing", "denied", "wrong probe", "wrong read", "edit preview"].includes(fault)) {
        await assert.rejects(radio.preview(draft));
        assert.equal(radio.plan, null);
        assert.equal(radio.disconnected, fault.startsWith("wrong"));
        if (fault === "missing") assert.equal(commands.length, start);
        assert.deepEqual(writes(), []);
        return;
      }
      const plan = await radio.preview(draft);
      state.reply = (cmd, normal) => {
        if (fault === "edit apply" && cmd === "TX;") radio.invalidate();
        if (cmd === exchange.change[0]) {
          if (fault === "edit after write") radio.invalidate();
          if (fault === "panel") keys["KEYS,B"] = "FUNC:05";
        }
        if (fault === "SAVE" && cmd.startsWith("FK01W,KEYS")) return "FK01E,SAVE;";
        return normal;
      };
      await assert.rejects(radio.apply(plan), fault === "SAVE" ? /Verified: F\+B.*Unconfirmed: Global B.*Untouched: .*F \+ turn MULTI/
        : fault === "panel" ? /Global B changed/ : /Draft changed/);
      assert.equal(writes().length, fault === "SAVE" ? 2 : fault === "edit apply" ? 0 : 1);
      assert(radio.disconnected);
    });
  }
});

test("walk only requested, advertised keys; picker is session-local and never substitutes for Q", async t => {
  const { radio, state, commands, writes, keys } = peer(t);
  state.resources = resources("PAGES,011");
  const first = destination("PAGES,P1A"), second = destination("PAGES,P2B");
  keys[first.id] = "FUNC:00";
  keys[second.id] = "TOOL:PLOT";
  const draft = { ...sample, configuration: {} };
  const bind = (target: object, key: string) => setBinding(draft, target, key, radio);
  await radio.connect(4800);
  assert.throws(() => bind(first, "page:MODS"));
  await assert.rejects(radio.browse(destination("PAGES,P2A")), /Unavailable/);
  assert(!commands.some(cmd => cmd.startsWith("FK01A")));
  const list = ["PAGE:MODS,Y,001", "TOOL:NEW,Y,002", "TOOL:PROFL,N,003", "TOOL:PLOT,N,004", "END"];
  state.reply = (cmd, normal) => cmd.startsWith("FK01A,PAGES,P1A,")
    ? `${cmd.slice(0, -1)},${list[Number(cmd.slice(-4, -1))]};`
    : cmd === "FK01A,PAGES,P2B,000;" ? "FK01A,PAGES,P2B,000,TOOL:PROFL,Y,001;" : normal;
  const start = commands.length;
  await radio.browse(first);
  assert.deepEqual(commands.slice(start), ["AI;", "TX;", ...list.map((_, i) => `FK01A,PAGES,P1A,00${i};`)]);
  assert.equal(radio.choicesFor(first).length, 4);
  assert.equal(radio.choicesFor(second), undefined);
  for (const id of ["NEW", "PROFL", "PLOT"]) assert.throws(() => bind(first, `tool:${id}`));
  await radio.browse(second);
  assert.throws(() => bind(second, "page:MODS"));
  const preset = setBinding(bind(first, "page:MODS"), second, "tool:PROFL", radio);
  assert.deepEqual(writes(), []);
  const probes = ["FK01Q,PAGES,P1A,PAGE:MODS;", "FK01Q,PAGES,P2B,TOOL:PROFL;"];
  const plan = await radio.preview(preset);
  assert.deepEqual(commands.filter(cmd => cmd.startsWith("FK01Q")), probes);
  assert.deepEqual(writes(), []);
  await radio.apply(plan);
  assert.deepEqual(writes(), probes.map(cmd => cmd.replace("FK01Q", "FK01W")));
  assert.deepEqual(writes().map(cmd => commands[commands.indexOf(cmd) + 1]), ["FK01R,PAGES,P1A;", "FK01R,PAGES,P2B;"]);
  assert.deepEqual((await radio.preview(preset)).changed, []);
  assert.deepEqual(commands.filter(cmd => cmd.startsWith("FK01Q")), [...probes, ...probes]);
  await radio.close();
  assert.equal(radio.choicesFor(first), undefined);
  assert.throws(() => bind(first, "page:MODS"));
});

test("empty list and matching N leave the session usable, including on a FAV-only build", async t => {
  const { radio, state, writes, locked } = peer(t);
  const target = destination("FAV,B");
  await radio.connect(4800);
  const oldPlan = await radio.preview(sample);
  await radio.browse(target);
  await assert.rejects(radio.apply(oldPlan), /Preview/);
  assert.deepEqual(radio.choicesFor(target), []);
  state.reply = (cmd, normal) => cmd.includes("TOOL:QTUNE") ? normal.replace(",Y;", ",N;") : normal;
  await assert.rejects(radio.preview({ ...sample, configuration: { favorites: { B: { type: "tool", id: "QTUNE" } } } }), /can’t accept/);
  assert(locked() && !radio.disconnected);
  await radio.preview(sample);
  assert.deepEqual(writes(), []);
});

test("the shared grid-only denial agrees with the live list", async t => {
  const { state, keys, radio, writes } = peer(t);
  state.resources = resources("PAGES,003");
  keys["PAGES,P1A"] = keys["PAGES,P1B"] = "FUNC:10";
  await radio.connect(4800);
  const replies = [...blocked.slots.P1A, ...blocked.slots.P1B, ...blocked.probes];
  state.reply = (cmd, normal) => /^FK01[AQ]/.test(cmd) ? replies.shift() : normal;
  for (const slot of ["P1A", "P1B"]) await radio.browse(destination(`PAGES,${slot}`));
  await assert.rejects(radio.preview({ ...sample, configuration: blocked.configuration }), /can’t accept/);
  assert(!radio.disconnected && !radio.plan);
  assert.deepEqual(writes(), []);
  assert.deepEqual(replies, []);
});

test("listing/probe disagreement in either order invalidates discovery, including omitted tools", async t => {
  for (const [row, probe] of [["END", "Y"], ["PAGE:MODS,Y,001", "Y"], ["TOOL:PROFL,N,001", "Y"], ["TOOL:PROFL,Y,001", "N"]]) {
    for (const first of ["browse", "preview"]) await t.test(`${first} ${row} vs ${probe}`, async t => {
      const { state, radio, writes, locked } = peer(t);
      const target = destination("FAV,B");
      await radio.connect(4800);
      state.reply = (cmd, normal) => cmd === "FK01A,FAV,B,000;" ? `FK01A,FAV,B,000,${row};`
        : cmd.startsWith("FK01Q") ? normal.replace(",Y;", `,${probe};`) : normal;
      const preview = () => radio.preview({ ...sample, configuration: { favorites: { B: { type: "tool", id: "PROFL" } } } });
      if (first === "browse") {
        await radio.browse(target);
        await assert.rejects(preview(), /disagree/);
      } else {
        if (probe === "N") await assert.rejects(preview(), /can’t accept/);
        else await preview();
        await assert.rejects(radio.browse(target), /disagree/);
      }
      assert(!radio.plan && radio.disconnected && !locked());
      assert.equal(radio.choicesFor(target), undefined);
      assert.deepEqual(writes(), []);
    });
  }
});

test("malformed, incomplete and interrupted MODS lists never publish partial choices", async t => {
  const first = "FK01A,FAV,A,000,TOOL:X,Y,001;";
  for (const replies of [
    ...badLists.filter(([op]: string[]) => op === "A,FAV,A").map(([, rows]: [string, string[]]) => rows),
    ...["KEYS,A,000,END", "FAV,A,001,END", "FAV,A,000,MENU:1603,Y,001", "FAV,A,000,TOOL:1,Y,001",
      "FAV,A,000,PAGE:MODS,Y,002", "FAV,A,000,TOOL:PLOT,X,001", "FAV,A,000,TOOL:PLOT,Y,01"].map(row => [`FK01A,${row};`]),
    ...["FK01A,FAV,A,001,TOOL:X,N,002;", "FK01A,FAV,B,001,END;", "FK01E,BUSY;", "FK02", "?;", "unplug", "timeout"].map(end => [first, end]),
  ]) await t.test(replies.join(""), async t => {
    const { radio, state, port, writes, locked } = peer(t, 250);
    const target = destination("FAV,A");
    await radio.connect(4800);
    state.reply = (cmd, normal) => {
      if (!cmd.startsWith("FK01A")) return normal;
      const reply = replies[Number(cmd.slice(-4, -1))];
      if (reply === "unplug") port.dispatchEvent(new Event("disconnect"));
      return reply === "timeout" || reply === "unplug" ? null : reply;
    };
    await assert.rejects(radio.browse(target));
    assert(radio.disconnected && !locked());
    assert.equal(radio.choicesFor(target), undefined);
    assert.deepEqual(writes(), []);
  });
});
