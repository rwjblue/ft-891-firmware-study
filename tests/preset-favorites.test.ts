import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";

const { FavoritesRadio, bindingFor } = await import(new URL("../site/.check/preset_favorites.js", import.meta.url).href);
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../data/configuration/v1/${name}`, import.meta.url), "utf8"));
const { exchange, bindings, badLists, blocked, reject } = fixture("vectors.json");
const sample = fixture(exchange.preset);
const all = { ...sample, configuration: { favorites: Object.fromEntries(bindings
  .filter(([bank]: string[]) => bank === "favorites").map(([, slot, type, id]: string[]) => [slot, { type, id }])) } };

// Real Web Streams, no hardware. Inject faults on either side of the save.
function peer(t: TestContext, timeout = 1200) {
  let held = false;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const keys: Record<string, string> = { A: "MENU:0401", B: exchange.before[1].split(",")[3].slice(0, -1), C: "MENU:1107" };
  const commands: string[] = [];
  const failures: Error[] = [];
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
      const stock: Record<string, string> = { "AI;": "AI0;", "TX;": "TX0;", "ID;": "ID0650;" };
      let reply = stock[command];
      const [op, resource, slot, value] = command.slice(0, -1).split(",");
      if (op === "FK01C") reply = state.resources[Number(resource)] ?? "";
      if (op === "FK01Q") reply = command.slice(0, -1) + ",Y;";
      if (op === "FK01W" || op === "FK01R") {
        assert.equal(resource, "FAV");
        reply = `FK01V,FAV,${slot},${value ?? keys[slot]};`;
      }
      assert.notEqual(reply, undefined, command);
      const actual = state.reply(command, reply);
      if (op === "FK01W" && actual === reply) keys[slot] = value;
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
  const radio = new FavoritesRadio((error: Error) => failures.push(error), timeout);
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
  await assert.rejects(new FavoritesRadio(() => {}).connect(4800), /Another tab/);
  assert.equal(state.choices, 1);
  const plan = await radio.preview(sample);
  assert.deepEqual(plan.changed, ["B"]);
  assert.deepEqual(commands.filter(cmd => cmd.startsWith("FK01Q")), [exchange.probe[0]]);
  assert.deepEqual(writes(), []);
  await assert.rejects(radio.apply({ ...plan }), /Preview/);
  const result = await radio.apply(plan);
  assert.match(result.message, /Verified: F\+B.*Untouched: F\+A, F\+C/);
  assert.deepEqual(commands.slice(-2), [exchange.change[0], exchange.verify[0]]);
  assert.deepEqual(keys, { ...current, B: "MENU:1603" });
  await assert.rejects(radio.apply(plan), /Preview/);
  const second = await radio.preview(sample);
  assert.deepEqual(second.changed, []);
  await radio.apply(second);
  assert.deepEqual(writes(), [exchange.change[0]]);
  await radio.close();
  assert(!locked());
});

test("whole draft validation, unknown resources and bits, unknown current binding, dynamic eligibility", async t => {
  const { radio, state, commands, writes, keys } = peer(t);
  state.resources = ["FK01C,00,FUTURE,FFF,01;", "FK01C,01,FAV,802,02;", "FK01C,02,END;"];
  keys.B = "TOOL:NEW";
  assert.deepEqual(await radio.connect(4800), { B: "TOOL:NEW" });
  assert.equal(bindingFor(keys.B), undefined);
  const count = commands.length;
  await assert.rejects(radio.preview({ ...sample, protocolVersion: 2, configuration: null }), /protocolVersion/);
  await assert.rejects(radio.preview({ ...sample, configuration: { ...sample.configuration, ...blocked.configuration } }), /other banks/);
  await assert.rejects(radio.preview(all), /isn’t available/);
  assert.equal(commands.length, count);
  const plan = await radio.preview({ ...sample, configuration: { favorites: { B: { type: "tool", id: "PROFL" } } } });
  assert.equal(plan.current.B, "TOOL:NEW");
  assert(commands.includes("FK01Q,FAV,B,TOOL:PROFL;"));
  await radio.apply(plan);
  assert.deepEqual(writes(), ["FK01W,FAV,B,TOOL:PROFL;"]);
});

test("AI, idle receive, identity, FK version and resource discovery fail closed without changing AI", async t => {
  for (const [command, reply, reason] of [
    ["AI;", "AI1;", /Auto Information/], ["TX;", "TX2;", /idle receive/], ["ID;", "ID0000;", /FT-891/],
    ["FK01C,00;", "?;", /Stock/], ["FK01C,00;", "FK01E,BUSY;", /BUSY/],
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
    if (direction !== "reply" || !reply) continue;
    await t.test(reply, async t => {
      const { radio, state } = peer(t);
      state.resources = [reply];
      await assert.rejects(radio.connect(4800), outcome === "VERSION" ? /version/ : /Stock|malformed|Oversized/);
    });
  }
  for (const [op, resources] of [...badLists, ["C", blocked.resources]]) {
    if (op !== "C") continue;
    await t.test(resources.join(""), async t => {
      const { radio, state, writes } = peer(t, 200);
      state.resources = resources;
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
  assert.deepEqual((await radio.preview(sample)).changed, ["B"]);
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
        keys.C = "MENU:1605";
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
          assert.deepEqual(bindingFor(reply.split(",")[3].slice(0, -1)), { type, id });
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
