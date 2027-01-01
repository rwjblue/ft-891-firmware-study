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
function peer(t: TestContext, timeout = 1200, setQuietMs = 10) {
  let held = false;
  let controller: ReadableStreamDefaultController<Uint8Array>;
  const keys: Record<string, string> = { "FAV,A": "MENU:0401", "FAV,B": exchange.before[1].split(",")[3].slice(0, -1), "FAV,C": "MENU:1107" };
  const commands: string[] = [];
  const failures: Error[] = [];
  const queries: Record<string, string> = { "AI;": "AI0;", "TX;": "TX0;", "ID;": "ID0650;", "VERAH065H;": "VER MV01-10 DSP02-05 LCD01-01;", "VS;": "?;", "TS;": "TS0;" };
  const menu: Record<string, string> = { "04-01": "3", "07-07": "0", "11-07": "2", "16-03": "050" };
  const state = {
    opens: 0, closes: 0, choices: 0, resources: [...exchange.resources], menu, jumper: "JP08910018FFE7;",
    storeMenu: (_id: string) => true,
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
      if (command === "JP0891;") reply = state.jumper;
      if (command === "EX1900;" || /^EX1900R\d{2};$/.test(command)) {
        reply = "?;";
      } else {
        const ex = /^EX(\d{2})(\d{2})([^;]*);$/.exec(command);
        if (ex) {
          const id = `${ex[1]}-${ex[2]}`;
          assert(id in menu, `Unexpected Menu ${id}`);
          if (ex[3] && state.storeMenu(id)) menu[id] = ex[3];
          reply = ex[3] ? "" : `EX${ex[1]}${ex[2]}${menu[id]};`;
        }
      }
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
  const serial = { requestPort() { state.choices++; return state.choose(); } };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: {
    serial: serial,
    locks: { async request(key: string, options: object, acquire: (lock: object | null) => Promise<void>) {
      assert.equal(key, "ft891-flash-uncertain-write");
      assert.deepEqual(options, { ifAvailable: true });
      if (held) return acquire(null);
      held = true;
      try { await acquire({}); } finally { held = false; }
    } },
  } });
  const radio = new PresetRadio((error: Error) => failures.push(error), timeout, setQuietMs);
  t.after(async () => {
    Object.defineProperty(globalThis, "navigator", original);
    await radio.close();
    assert(!held);
    assert.equal(state.opens, state.closes);
  });
  return { radio, state, keys, commands, port, failures, writes: () => commands.filter(c => c.startsWith("FK01W")), locked: () => held };
}

test("shared F+B exchange: connect only reads, preflight, write once, fresh verification and no-op repeat", async t => {
  assert.equal(new PresetRadio(() => {}).cat.setQuietMs, 500);
  const { radio, state, commands, keys, writes, locked } = peer(t);
  const current = await radio.connect(4800);
  assert.deepEqual(current, keys);
  assert.deepEqual(commands, ["AI;", "TX;", "ID;", "VERAH065H;", "VS;", "FK01C,00;", "FK01C,01;", "FK01R,FAV,A;", exchange.before[0], "FK01R,FAV,C;"]);
  assert.deepEqual(radio.versions, { main: "01-10", dsp: "02-05", panel: "01-01", raw: "VER MV01-10 DSP02-05 LCD01-01;" });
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
  assert.deepEqual(commands, ["AI;", "TX;", "ID;", "VERAH065H;", "VS;"]);
  assert.deepEqual(radio.versions, { main: "01-10", dsp: "02-05", panel: "01-01", raw: "VER MV01-10 DSP02-05 LCD01-01;" });
  await radio.close();
  assert(!locked());
  assert.deepEqual(commands, ["AI;", "TX;", "ID;", "VERAH065H;", "VS;"]);
});

test("CAT connection parses newer factory DSP versions and tolerates unsupported VER replies", async t => {
  {
    const { radio, state } = peer(t);
    state.reply = (cmd, normal) => cmd === "VERAH065H;" ? "VER MV01-10 DSP02-08 LCD01-01;" : normal;
    await radio.cat.connect(4800);
    assert.deepEqual(radio.versions, { main: "01-10", dsp: "02-08", panel: "01-01", raw: "VER MV01-10 DSP02-08 LCD01-01;" });
    await radio.close();
  }
  {
    const { radio, state } = peer(t);
    state.reply = (cmd, normal) => cmd === "VERAH065H;" ? "?;" : normal;
    await radio.cat.connect(4800);
    assert.equal(radio.versions, null);
    await radio.close();
  }
});

test("verified menu reads run one exact query without FK on both stock and modified sessions", async t => {
  for (const stock of [true, false]) await t.test(stock ? "stock CAT only" : "modified with FK", async t => {
    const { radio, state, commands, locked } = peer(t);
    await assert.rejects(radio.cat.readMenu("16-03"), /Connect/);
    if (stock) await radio.cat.connect(4800);
    else assert(await radio.connect(4800));
    const start = commands.length;
    for (const id of ["05-06", "05-07", "05-08", "05-17", "17-01", "18-01", "18-02", "18-03", "XX-YY", "16-03;TX1"]) {
      await assert.rejects(radio.cat.readMenu(id), /not available|Invalid menu/);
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

const menuPreset = { ...sample, $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json", protocolVersion: 2,
  configuration: { buttons: sample.configuration, menuSettings: { "11-07": "USB", "16-03": 10, "04-01": "BUG", "07-07": "USB" } } };
const menuGuards = ["ID;", "AI;", "TS;", "TX;"];
const menuSets = (commands: string[]) => commands.filter(command => /^EX\d{4}[^;]+;$/.test(command));
const onlyMenu = (id: string, value: string | number) => ({ ...menuPreset, configuration: { menuSettings: { [id]: value } } });

test("Menu apply uses the production Web Serial path: review, exact confirmation, multi-row diff and no-op", async t => {
  const { radio, state, commands } = peer(t);
  await radio.connect(4800, []);
  const reviewStart = commands.length;
  const declined = await radio.reviewMenus(menuPreset);
  assert.deepEqual(commands.slice(reviewStart), [...menuGuards, "EX0401;", "EX0707;", "EX1107;", "EX1603;", ...menuGuards]);
  assert.deepEqual(declined.current, { "04-01": "ELEKEY-B", "07-07": "USB", "11-07": "AUTO", "16-03": 50 });
  assert.deepEqual(declined.changed, ["04-01", "11-07", "16-03"]);
  assert.deepEqual(declined.buttons, ["F+B"]);
  assert.deepEqual(menuSets(commands), []);
  const beforeDecline = commands.length;
  assert.match(await radio.applyMenus(declined, () => menuPreset, () => false), /Cancelled.*Untouched: 04-01.*Button assignments left untouched: F\+B/);
  assert.equal(commands.length, beforeDecline);
  await assert.rejects(radio.applyMenus(declined, () => assert.fail(), () => assert.fail()), /Review/);
  const plan = await radio.reviewMenus(menuPreset);
  await assert.rejects(radio.applyMenus({ ...plan }, () => assert.fail(), () => assert.fail()), /Review/);
  const applying = radio.applyMenus(plan, () => menuPreset, (prompt: string) => {
    for (const text of ["04-01 · CW keyer type: ELEKEY-B → BUG", "11-07 · SSB BFO: AUTO → USB", "50 W → 10 W", "Button assignments will be left untouched."]) {
      assert(prompt.includes(text), prompt);
    }
    assert(!prompt.includes("07-07"));
    return true;
  });
  await assert.rejects(radio.cat.readMenu("16-03"), /in progress/);
  assert.match(await applying, /Verified: 04-01.*11-07.*16-03.*Uncertain: none.*Untouched: 07-07.*Button assignments left untouched: F\+B/);
  const expected = ["EX04011;", "EX11070;", "EX1603010;"];
  assert.deepEqual(menuSets(commands), expected);
  assert.deepEqual(state.menu, { "04-01": "1", "07-07": "0", "11-07": "0", "16-03": "010" });
  for (const set of expected) {
    const start = commands.indexOf(set);
    const read = set.slice(0, 6) + ";";
    assert.deepEqual(commands.slice(start + 1, start + 1 + menuGuards.length + 4), [...menuGuards, read, "ID;", read, "ID;"]);
  }
  const match = await radio.reviewMenus(menuPreset);
  assert.deepEqual(match.changed, []);
  const beforeNoOp = commands.length;
  assert.match(await radio.applyMenus(match, () => menuPreset, () => assert.fail()), /Already matches.*No writes sent/);
  assert.equal(commands.length, beforeNoOp);
  assert(!commands.some(cmd => /^(FK|JP)/.test(cmd)));
  assert.deepEqual(commands.filter(cmd => cmd.startsWith("VER")), ["VERAH065H;"]);
});

test("Menu diff and confirmation use semantic values for indexed and signed CAT settings", async t => {
  const { radio, state, commands } = peer(t);
  state.menu["04-04"] = "240";
  state.menu["08-03"] = "+0200";
  await radio.connect(4800, []);
  const preset = { ...menuPreset, configuration: { menuSettings: { "04-04": 270, "08-03": -1500 } } };
  const plan = await radio.reviewMenus(preset);
  assert.deepEqual(plan.current, { "04-04": 240, "08-03": 200 });
  assert.deepEqual(plan.changed, ["04-04", "08-03"]);
  assert.deepEqual(menuSets(commands), []);
  const result = await radio.applyMenus(plan, () => preset, (prompt: string) => {
    assert.match(prompt, /240 s → 270 s/);
    assert.match(prompt, /200 Hz → -1500 Hz/);
    return true;
  });
  assert.match(result, /Verified: 04-04.*08-03.*Uncertain: none/);
  assert.deepEqual(menuSets(commands), ["EX0404241;", "EX0803-1500;"]);
  assert.deepEqual((await radio.reviewMenus(preset)).current, preset.configuration.menuSettings);
});

test("Menu review validates the entire v2 preset and blocks all excluded or unvalidated Sets at the serial boundary", async t => {
  const { radio, commands } = peer(t);
  await radio.connect(4800, []);
  const start = commands.length;
  for (const configuration of [
    { ...menuPreset.configuration, menuSettings: { "11-07": "USB", "16-03": 101 } },
    { ...menuPreset.configuration, menuSettings: { "11-07": "bad" } },
    { buttons: { favorites: { B: { type: "function", id: "MOX" } } }, menuSettings: { "11-07": "USB" } },
    { buttons: sample.configuration },
  ]) await assert.rejects(radio.reviewMenus({ ...menuPreset, configuration }));
  for (const id of ["05-06", "05-07", "05-08", "05-17", "17-01", "18-01", "18-02", "18-03", "99-99", "11-07\n"]) {
    await assert.rejects(radio.reviewMenus(onlyMenu(id, 1)));
    await assert.rejects(radio.cat.applyMenus({ [id]: 0 }, { [id]: 1 }, () => assert.fail(), () => assert.fail()));
    await assert.rejects(radio.cat.request(`EX${id.replace("-", "")}1;`));
  }
  await assert.rejects(radio.cat.applyMenus({ "11-07": "AUTO" }, { "11-07": "USB;TX1" }, () => assert.fail(), () => assert.fail()));
  for (const raw of ["EX11070;", "ex11070;", "AI;EX11070;", "JP08910018FFE7;", "JP0891;"]) await assert.rejects(radio.cat.request(raw));
  assert.deepEqual(commands.slice(start), []);
});

test("Menu power preflight and confirmation use a fixed verified variant Read only above the common range", async t => {
  for (const [config, value, limit, id = "16-03"] of [["0018FFE7", 75, 100], ["0000FFFF", 50, 50], ["0008FFF7", 11, 10],
    ["0010FFEF", 11, 10], ["0000FFFF", 75, 50], ["0018FF00", 11, 0], ["0018ffe7", 11, 0], ["?;", 11, 0],
    ["0010FFEF", 21, 20, "16-05"], ["0018FFE7", 40, 40, "16-05"]] as const) {
    await t.test(`${id} ${config} ${value} W`, async t => {
      const { radio, state, commands } = peer(t);
      state.jumper = config === "?;" ? config : `JP0891${config};`;
      state.menu[id] = "005";
      await radio.connect(4800, []);
      const preset = onlyMenu(id, value);
      if (value > limit) {
        await assert.rejects(radio.reviewMenus(preset), new RegExp(limit ? `Menu ${id}.*${limit} W limit` : `Cannot determine.*${id}`));
        assert.deepEqual(menuSets(commands), []);
        assert.equal(commands.filter(cmd => cmd === "JP0891;").length, 1);
      } else {
        const plan = await radio.reviewMenus(preset);
        assert.match(await radio.applyMenus(plan, () => preset, () => true), new RegExp(`Verified: ${id}`));
        assert.deepEqual(menuSets(commands), [`EX${id.replace("-", "")}${String(value).padStart(3, "0")};`]);
        assert.equal(commands.filter(cmd => cmd === "JP0891;").length, 2);
      }
    });
  }
  const { radio, state, commands } = peer(t);
  await radio.connect(4800, []);
  const unchanged = await radio.reviewMenus(onlyMenu("16-03", 50));
  assert.deepEqual(unchanged.changed, []);
  assert(!commands.includes("JP0891;"));
  const preset = onlyMenu("16-03", 70);
  const plan = await radio.reviewMenus(preset);
  state.jumper = "JP08910000FFFF;"; // A stored value did not identify the variant.
  await assert.rejects(radio.applyMenus(plan, () => preset, () => true), /50 W limit.*No writes sent/);
  assert.deepEqual(menuSets(commands), []);
});

test("Menu review and apply succeed with open squelch (BY10;) without querying BY;", async t => {
  const { radio, state, commands } = peer(t);
  state.reply = (command, reply) => command === "BY;" ? "BY10;" : reply;
  await radio.connect(4800, []);
  const plan = await radio.reviewMenus(menuPreset);
  assert.deepEqual(plan.changed, ["04-01", "11-07", "16-03"]);
  assert.match(await radio.applyMenus(plan, () => menuPreset, () => true), /Verified: 04-01.*11-07.*16-03/);
  assert(!commands.includes("BY;"), "Menu review/apply must not gate on BY; open-squelch status");
});

test("Menu review fails closed on identity, AI, transmit, TX Watch and invalid readings", async t => {
  for (const [query, fault, reason] of [
    ["ID;", "ID0000;", /FT-891/],
    ["AI;", "AI1;", /CAT Auto Information \(AI\) is on.*power-cycle/],
    ["TS;", "TS1;", /TX Watch \(TXW\) is on.*Turn off TX Watch/],
    ["TX;", "TX2;", /Radio is transmitting.*Release PTT or turn off MOX.*idle receive/],
    ["EX1107;", "EX11073;", /Unexpected Menu 11-07/],
    ["EX1107;", "EX07072;", /Unexpected Menu 11-07/],
    ["EX1107;", "EX1107;", /Unexpected Menu 11-07/],
    ["EX1107;", "?;", /Unexpected Menu 11-07/],
  ] as const) {
    await t.test(fault, async t => {
      const { radio, state, commands, locked } = peer(t);
      await radio.connect(4800, []);
      state.reply = (command, reply) => command === query ? fault : reply;
      await assert.rejects(radio.reviewMenus(menuPreset), reason);
      assert.equal(commands.at(-1), query);
      assert.deepEqual(menuSets(commands), []);
      assert(!locked());
    });
  }
});

test("Menu confirmation rejects a changed baseline including no-op rows, draft, session or receive conditions", async t => {
  for (const fault of ["conflict", "now matches", "matching row changed", "txw", "tx", "AI", "edited", "invalidated", "disconnect", "old session"]) await t.test(fault, async t => {
    const { radio, state, commands, port } = peer(t);
    let preset = menuPreset;
    await radio.connect(4800, []);
    const plan = await radio.reviewMenus(preset);
    if (fault === "old session") {
      await radio.close();
      await assert.rejects(new PresetRadio(() => {}).applyMenus(plan, () => assert.fail(), () => assert.fail()), /Review/);
      assert.deepEqual(menuSets(commands), []);
      return;
    }
    if (fault === "conflict" || fault === "now matches") state.menu["11-07"] = fault === "conflict" ? "1" : "0";
    if (fault === "matching row changed") state.menu["07-07"] = "1";
    state.reply = (cmd, reply) => {
      if (cmd === "TS;" && fault === "txw") return "TS1;";
      if (cmd === "TX;" && fault === "tx") return "TX2;";
      if (cmd === "AI;" && fault === "AI") return "AI1;";
      if (cmd === "EX1107;") {
        if (fault === "edited") preset = { ...menuPreset, name: "Changed after review" };
        if (fault === "invalidated") radio.invalidate();
        if (fault === "disconnect") { port.dispatchEvent(new Event("disconnect")); return null; }
      }
      return reply;
    };
    await assert.rejects(radio.applyMenus(plan, () => preset, () => true), /Untouched: 04-01.*11-07.*No writes sent/);
    assert.deepEqual(menuSets(commands), []);
    assert(!commands.some(cmd => cmd.startsWith("FK")));
  });
});

test("Menu transaction stops after a partial batch on rejections, silence without saving, extra bytes, echo, timeout or disconnect", async t => {
  for (const fault of ["rejection", "echo", "late echo at fence", "late echo at read", "partial bytes", "extra reply", "mismatch", "txw", "timeout", "disconnect", "write error", "next baseline"]) {
    await t.test(fault, async t => {
      const { radio, state, commands, port, locked } = peer(t, 300);
      await radio.connect(4800, []);
      const plan = await radio.reviewMenus(menuPreset);
      const first = "EX04011;", second = "EX11070;";
      let attempted = false, firstRead = true;
      state.storeMenu = id => id !== "11-07" || !["mismatch", "late echo at read"].includes(fault);
      state.reply = (cmd, reply) => {
        if (cmd === first && fault === "next baseline") state.menu["11-07"] = "1";
        if (cmd === second) {
          attempted = true;
          if (fault === "rejection") return "?;";
          if (fault === "echo") return second;
          if (fault === "partial bytes") return "E";
          if (fault === "disconnect") port.dispatchEvent(new Event("disconnect"));
          if (fault === "write error") throw new Error("USB write failed");
        }
        if (attempted && cmd === "ID;" && fault === "late echo at fence") return second;
        if (attempted && cmd === "TS;" && fault === "txw") return "TS1;";
        if (attempted && cmd === "EX1107;") {
          if (fault === "extra reply") return reply + reply;
          if (fault === "timeout") return null;
          if (fault === "late echo at read" && firstRead) {
            firstRead = false;
            return second; // An apparently exact Read reply cannot also satisfy the second fenced Read.
          }
        }
        return reply;
      };
      await assert.rejects(radio.applyMenus(plan, () => menuPreset, () => true), fault === "next baseline"
        ? /11-07 changed since review.*Verified: 04-01.*Uncertain: none.*Untouched: 07-07.*11-07.*16-03/
        : /Verified: 04-01.*Uncertain: 11-07.*Untouched: 07-07.*16-03.*No retry or rollback/);
      assert.deepEqual(menuSets(commands), fault === "next baseline" ? [first] : [first, second]);
      assert(!locked());
      if (fault === "late echo at read") assert.deepEqual(commands.slice(-3), ["EX1107;", "ID;", "EX1107;"]);
      if (["rejection", "echo", "partial bytes", "disconnect", "write error"].includes(fault)) assert.equal(commands.at(-1), second);
    });
  }
});

test("Menu final read detects a later Set disturbing an earlier verified setting", async t => {
  const { radio, state, commands } = peer(t);
  await radio.connect(4800, []);
  const plan = await radio.reviewMenus(menuPreset);
  state.reply = (cmd, reply) => {
    if (cmd === "EX1603010;") state.menu["04-01"] = "3";
    return reply;
  };
  await assert.rejects(radio.applyMenus(plan, () => menuPreset, () => true), /04-01 changed during application.*Verified: 11-07.*16-03.*Uncertain: 04-01/);
  assert.deepEqual(menuSets(commands), ["EX04011;", "EX11070;", "EX1603010;"]);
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
    assert.deepEqual(commands, ["AI;", "TX;", "ID;", "VERAH065H;", "VS;", "FK01C,00;"]);
    port.dispatchEvent(new Event("disconnect"));
    await radio.close();
    assert.match(failures[0].message, /USB disconnected/);
    assert(radio.disconnected && !locked());
    assert.deepEqual(commands, ["AI;", "TX;", "ID;", "VERAH065H;", "VS;", "FK01C,00;"]);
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

test("PresetCat reads VS; up to 128 bytes and enables mod-aware EX reads and writes", async t => {
  // Distribution 10 Recommended code (04JGG0000G) includes smart-quick-dial & vfo-dial-steps.
  const { formatVsReply, BUILD_VERSION_SLOTS } = await import(new URL("../site/.check/build_id.js", import.meta.url).href);
  const { decodeVersionCode } = await import(new URL("../site/.check/version_report.js", import.meta.url).href);
  const decoded = decodeVersionCode("04JGG0000G");
  const longVs = formatVsReply({
    date: "2026-12-20",
    commit: "abcdef0",
    code: decoded.canonicalCode,
    modIds: decoded.modIds,
    maxLen: BUILD_VERSION_SLOTS.catVs.maxTextLen,
  });
  assert(longVs.length > 56 && longVs.length <= 128);
  const { radio, state, commands } = peer(t);
  state.menu["14-01"] = "2"; // 10 kHz under smart-quick-dial
  state.menu["14-03"] = "2"; // 50 Hz under vfo-dial-steps
  state.reply = (cmd, normal) => cmd === "VS;" ? longVs : normal;
  await radio.cat.connect(4800);
  assert.equal(radio.vsReply, longVs);
  assert.equal(radio.buildInfo?.decoded?.canonicalCode, "04JGG0000G");
  assert(radio.installedModIds.includes("smart-quick-dial"));
  assert(radio.installedModIds.includes("vfo-dial-steps"));

  assert.equal(await radio.cat.readMenu("14-01"), "10 kHz");
  assert.equal(await radio.cat.readMenu("14-03"), "50 Hz");

  const current = await radio.cat.reviewMenus({ "14-01": "AUTO", "14-03": "100 Hz" });
  assert.deepEqual(current, { "14-01": "10 kHz", "14-03": "50 Hz" });
  const states: Record<string, string> = {};
  await radio.cat.applyMenus(current, { "14-01": "AUTO", "14-03": "100 Hz" }, () => {}, (id: string, s: string) => { states[id] = s; });
  assert.deepEqual(states, { "14-01": "Verified", "14-03": "Verified" });
  assert(commands.includes("EX14016;"));
  assert(commands.includes("EX14031;"));
  assert.equal(state.menu["14-01"], "6");
  assert.equal(state.menu["14-03"], "1");
  await radio.close();

  // On stock (VS; -> ?;), AUTO is still rejected with a clear firmware requirement message
  const stockPeer = peer(t);
  stockPeer.state.menu["14-01"] = "1";
  await stockPeer.radio.cat.connect(4800);
  assert.equal(stockPeer.radio.buildInfo, null);
  assert.equal(await stockPeer.radio.cat.readMenu("14-01"), "100 kHz");
  await assert.rejects(
    stockPeer.radio.cat.reviewMenus({ "14-01": "AUTO" }),
    /Invalid value for Menu 14-01: "AUTO" requires Smart Quick Dial firmware/,
  );
  await stockPeer.radio.close();

  // Saved portable v2 presets with mod-extended menu values work on a matching VS; peer
  // and fail closed on a stock peer during PresetRadio.reviewMenus() before any writes.
  const v2Extended = {
    $schema: "https://ft891.n1rwj.com/schemas/ft-891-preset-v2.json",
    protocolVersion: 2,
    radio: "FT-891",
    name: "Mod-extended POTA",
    configuration: { menuSettings: { "14-01": "AUTO", "14-03": "50 Hz" } },
  };
  const modMenuPeer = peer(t);
  modMenuPeer.state.menu["14-01"] = "2";
  modMenuPeer.state.menu["14-03"] = "0";
  modMenuPeer.state.reply = (cmd, normal) => cmd === "VS;" ? longVs : normal;
  await modMenuPeer.radio.connect(4800, []);
  const modPlan = await modMenuPeer.radio.reviewMenus(v2Extended);
  assert.deepEqual(modPlan.current, { "14-01": "10 kHz", "14-03": "10 Hz" });
  assert.deepEqual(modPlan.changed, ["14-01", "14-03"]);
  await modMenuPeer.radio.close();

  const stockMenuPeer = peer(t);
  stockMenuPeer.state.menu["14-01"] = "1";
  stockMenuPeer.state.menu["14-03"] = "0";
  await stockMenuPeer.radio.connect(4800, []);
  const beforeStockReview = stockMenuPeer.commands.length;
  await assert.rejects(
    stockMenuPeer.radio.reviewMenus(v2Extended),
    /Invalid value for Menu 14-01: "AUTO" requires Smart Quick Dial firmware/,
  );
  assert.deepEqual(stockMenuPeer.commands.slice(beforeStockReview), []);
});

test("PresetCat supports Menu 19-xx read/write/double-readback, EX1900 bitmap, and EX1900R<NN> keepAcceptDefaults", async t => {
  const { formatVsReply, BUILD_VERSION_SLOTS, encodeFirmwareBuildCode } = await import(new URL("../site/.check/build_id.js", import.meta.url).href);
  const { FIRMWARE_DISTRIBUTION, lookupFirmwareDistribution } = await import(new URL("../site/.check/firmware_distribution.js", import.meta.url).href);
  const { RECOMMENDED_PATCH_IDS } = await import(new URL("../site/.check/catalog.js", import.meta.url).href);
  const { isMenuBusAcceptingDefault } = await import(new URL("../site/.check/preset_menu_values.js", import.meta.url).href);
  const encoded = encodeFirmwareBuildCode({
    date: "2026-12-27",
    modIds: RECOMMENDED_PATCH_IDS,
    distributionSnapshot: lookupFirmwareDistribution(FIRMWARE_DISTRIBUTION.revision),
  });
  const recVs = formatVsReply({
    date: "2026-12-27",
    commit: "abcdef0",
    code: encoded.code,
    modIds: RECOMMENDED_PATCH_IDS,
    maxLen: BUILD_VERSION_SLOTS.catVs.maxTextLen,
  });

  // 1. Live EX1900; supported: read mask, write 19-05 + 19-11 with keepAcceptDefaults on 19-05 only
  const { radio, state, commands } = peer(t);
  state.menu["19-05"] = "0"; // PICKER
  state.menu["19-11"] = "05"; // 5 W
  const maskBytes = new Uint8Array(12).fill(0xff);
  const formatMask = () => `EX1900${Array.from(maskBytes, b => b.toString(16).toUpperCase().padStart(2, "0")).join("")};`;
  state.reply = (cmd, normal) => {
    if (cmd === "VS;") return recVs;
    if (cmd === "EX1900;") return formatMask();
    const resetMatch = /^EX1900R(\d{2});$/.exec(cmd);
    if (resetMatch) {
      const slot = Number(resetMatch[1]) - 1;
      maskBytes[slot >> 3] |= 1 << (slot & 7);
      return "";
    }
    // Simulate firmware clearing bit on ordinary EX19NN set
    const set19 = /^EX19(\d{2})([^;]+);$/.exec(cmd);
    if (set19) {
      const slot = Number(set19[1]) - 1;
      maskBytes[slot >> 3] &= ~(1 << (slot & 7));
    }
    return normal;
  };
  await radio.cat.connect(4800);
  const initialMask = await radio.cat.readMenuBusDefaultMask();
  assert(initialMask instanceof Uint8Array);
  assert.equal(isMenuBusAcceptingDefault(initialMask, "19-05"), true);
  assert.equal(await radio.cat.readMenu("19-05"), "PICKER");
  assert.equal(await radio.cat.readMenu("19-11"), 5);

  const current = await radio.cat.reviewMenus({ "19-05": "UP-DN", "19-11": 8 });
  assert.deepEqual(current, { "19-05": "PICKER", "19-11": 5 });
  const states: Record<string, string> = {};
  await radio.cat.applyMenus(
    current,
    { "19-05": "UP-DN", "19-11": 8 },
    () => {},
    (id: string, s: string) => { states[id] = s; },
    { keepAcceptDefaults: ["19-05"] },
  );
  assert.deepEqual(states, { "19-05": "Verified", "19-11": "Verified" });
  assert(commands.includes("EX19051;"));
  assert(commands.includes("EX191108;"));
  assert(commands.includes("EX1900R05;"));
  assert(!commands.includes("EX1900R11;"));
  // 19-05 accept-defaults bit restored to 1; 19-11 remains user-pinned (0)
  const afterMask = await radio.cat.readMenuBusDefaultMask();
  assert.equal(isMenuBusAcceptingDefault(afterMask, "19-05"), true);
  assert.equal(isMenuBusAcceptingDefault(afterMask, "19-11"), false);
  // Standalone resetMenuBusAcceptDefault restores 19-11 back to 1
  const resetMask = await radio.cat.resetMenuBusAcceptDefault("19-11");
  assert.equal(isMenuBusAcceptingDefault(resetMask, "19-11"), true);
  assert(commands.includes("EX1900R11;"));
  await radio.close();

  // 2. Older firmware / stock returning ?; for EX1900; returns null cleanly and blocks 19-xx on stock
  const legacyPeer = peer(t);
  legacyPeer.state.reply = (cmd, normal) => cmd === "EX1900;" ? "?;" : normal;
  await legacyPeer.radio.cat.connect(4800);
  assert.equal(await legacyPeer.radio.cat.readMenuBusDefaultMask(), null);
  await assert.rejects(legacyPeer.radio.cat.readMenu("19-05"), /requires band-key firmware/);
  await assert.rejects(legacyPeer.radio.cat.reviewMenus({ "19-05": "UP-DN" }), /requires band-key/);
  await legacyPeer.radio.close();
});

test("PresetRadio formats FK01E,BUSY and other FK01E replies with actionable messages across C/A/R/Q/W", async t => {
  // 1. FK01E,BUSY; on FK01C,00; and FK01C,01;
  for (const targetCmd of ["FK01C,00;", "FK01C,01;", "FK01R,FAV,A;"]) {
    await t.test(`connect ${targetCmd}`, async t => {
      const { radio, state, locked } = peer(t);
      state.reply = (cmd, normal) => cmd === targetCmd ? "FK01E,BUSY;" : normal;
      await assert.rejects(
        radio.connect(4800),
        /Radio is busy \(FK01E,BUSY\).*Exit Menu, F-LIST, Scope.*idle receive/,
      );
      assert(radio.disconnected && !locked());
    });
  }

  // 2. FK01E,BUSY; on browse (FK01A) and preview (FK01Q)
  await t.test("browse FK01A busy", async t => {
    const { radio, state, locked } = peer(t);
    await radio.connect(4800);
    state.reply = (cmd, normal) => cmd.startsWith("FK01A") ? "FK01E,BUSY;" : normal;
    await assert.rejects(
      radio.browse(destination("FAV,A")),
      /Radio is busy \(FK01E,BUSY\).*Exit Menu/,
    );
    assert(radio.disconnected && !locked());
  });

  await t.test("preview FK01Q busy", async t => {
    const { radio, state, writes, locked } = peer(t);
    await radio.connect(4800);
    state.reply = (cmd, normal) => cmd.startsWith("FK01Q") ? "FK01E,BUSY;" : normal;
    await assert.rejects(
      radio.preview(sample),
      /Radio is busy \(FK01E,BUSY\).*Exit Menu/,
    );
    assert(radio.disconnected && !locked());
    assert.deepEqual(writes(), []);
  });

  // 3. FK01E,BUSY; on write (FK01W) reports actionable busy message and marks slot Rejected
  await t.test("apply FK01W busy marks Rejected", async t => {
    const { radio, state, locked } = peer(t);
    await radio.connect(4800);
    const plan = await radio.preview(sample);
    state.reply = (cmd, normal) => cmd.startsWith("FK01W") ? "FK01E,BUSY;" : normal;
    await assert.rejects(
      radio.apply(plan),
      /Radio is busy \(FK01E,BUSY\).*Exit Menu.*Rejected: F\+B/,
    );
    assert(radio.disconnected && !locked());
  });

  // 4. Other FK01E codes report the exact code cleanly
  for (const code of ["RESOURCE", "SLOT", "CURSOR", "FORMAT", "VERSION"]) {
    await t.test(`connect FK01E,${code}`, async t => {
      const { radio, state } = peer(t);
      state.reply = (cmd, normal) => cmd === "FK01C,00;" ? `FK01E,${code};` : normal;
      await assert.rejects(radio.connect(4800), new RegExp(`FK01E,${code}`));
    });
  }
});
