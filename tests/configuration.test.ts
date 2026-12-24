import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as fk from "../tools/configuration.ts";
import { parseToml } from "../tools/toml.ts";

interface Vectors {
  exchange: {
    preset: string;
    resources: string[];
    probe: [string, string];
    before: [string, string];
    change: [string, string];
    verify: [string, string];
  };
  bindings: Array<[string, string, string, string, string, string]>;
  presets: Array<[string, string]>;
  limits: { write: string; request: string; reply: string };
  transport: Array<[string, string]>;
  reject: Array<[string, string, string]>;
  badLists: Array<[string, string[]]>;
  blocked: {
    configuration: Record<string, unknown>;
    resources: string[];
    slots: Record<string, string[]>;
    probes: [string, string];
    reads: [string, string];
    request: string;
    error: string;
  };
}

const VECTORS: Vectors = JSON.parse(readFileSync(join(fk.DATA, "vectors.json"), "utf8"));
const POWER = readFileSync(join(fk.DATA, VECTORS.exchange.preset));
const CATALOG = fk.EXAMPLE;

function docBytes(config: unknown): Buffer {
  const base = JSON.parse(POWER.toString("utf8")) as Record<string, unknown>;
  return Buffer.from(JSON.stringify({ ...base, configuration: config }), "utf8");
}

function wire(strings: readonly string[]): Buffer[] {
  return strings.map(s => Buffer.from(s, "ascii"));
}

test("only change shift B", () => {
  const x = VECTORS.exchange;
  const desired = fk.preset(POWER, CATALOG);
  const dest = fk.destKey("FAV", "B");
  assert.deepEqual(desired, { [dest]: "MENU:1603" });
  const resources = fk.discover("C", wire(x.resources));
  const [probe, answer] = wire(x.probe);
  const probeRes = fk.match(probe, answer);
  assert.equal(probeRes[probeRes.length - 1], "Y");
  const [beforeReq, beforeRep] = wire(x.before);
  const before = fk.match(beforeReq, beforeRep);
  assert.deepEqual(before, ["V", "FAV", "B", "MENU:1601"]);

  const diff = (read: Buffer) =>
    fk.plan(desired, resources, { [dest]: answer }, { [dest]: read }, CATALOG);

  assert.deepEqual(diff(Buffer.from(x.before[1], "ascii")), wire(x.change.slice(0, 1)));
  const [changeReq, changeRep] = wire(x.change);
  const [verifyReq, verifyRep] = wire(x.verify);
  const effective = fk.match(changeReq, changeRep);
  assert.deepEqual(effective, fk.match(verifyReq, verifyRep));
  assert.deepEqual(effective, ["V", "FAV", "B", desired[dest]]);
  assert.deepEqual(diff(Buffer.from(x.verify[1], "ascii")), []);
});

test("each destination and action", async t => {
  for (const [bank, slot, kind, key, request, response] of VECTORS.bindings) {
    await t.test(request, () => {
      const desired = fk.preset(docBytes({ [bank]: { [slot]: { type: kind, id: key } } }), CATALOG);
      const [, resource, target, value] = fk.match(
        Buffer.from(request, "ascii"),
        Buffer.from(response, "ascii"),
      );
      const dest = fk.destKey(resource, target);
      assert.deepEqual(desired, { [dest]: value });
      const writes = fk.plan(
        desired,
        { [resource]: 0xfff },
        { [dest]: Buffer.from(`FK01Q,${resource},${slot},${value},Y;`, "ascii") },
        { [dest]: Buffer.from(`FK01V,${resource},${slot},TOOL:NEW;`, "ascii") },
        CATALOG,
      );
      assert.deepEqual(writes, [Buffer.from(request, "ascii")]);
    });
  }
});

test("unordered JSON before version-specific decoding", async t => {
  for (const [outcome, text] of VECTORS.presets) {
    await t.test(text, () => {
      const raw = Buffer.from(text, "utf8");
      if (outcome === "OK") {
        fk.preset(raw, CATALOG);
      } else if (outcome === "VERSION") {
        let called = false;
        assert.throws(
          () =>
            fk.preset(raw, CATALOG, {
              decodeV1() {
                called = true;
                return {};
              },
            }),
          fk.VersionError,
        );
        assert.equal(called, false);
      } else {
        assert.equal(outcome, "FORMAT");
        assert.throws(
          () => fk.preset(raw, CATALOG),
          err => err instanceof Error && !(err instanceof fk.VersionError),
        );
      }
    });
  }
  const padded = Buffer.concat([Buffer.alloc(16384 - POWER.length, 0x20), POWER]);
  assert.deepEqual(fk.preset(padded, CATALOG), fk.preset(POWER, CATALOG));
  const oversized = Buffer.concat([Buffer.alloc(16385 - POWER.length, 0x20), POWER]);
  for (const raw of [
    oversized,
    Buffer.concat([POWER, Buffer.from([0xff])]),
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), POWER]),
    Buffer.from(POWER.toString("utf8").replace('"name":', '"extra":'), "utf8"),
    Buffer.from(POWER.toString("utf8").replace('"FT-891"', "NaN"), "utf8"),
  ]) {
    assert.throws(() => fk.preset(raw, CATALOG));
  }
});

test("invalid or ambiguous target", async t => {
  const width = { type: "function", id: "WIDTH" };
  const badConfigs: unknown[] = [
    {},
    { favorites: {} },
    { favorites: { A: null } },
    { future: { B: width } },
    { favorites: { Z: width } },
    { plain: { A: width }, pages: { P2B: width } },
    { plain: { A: width }, modes: { SSBB: width } },
    ...[
      { ...width, extra: 1 },
      { ...width, id: "NEW" },
      { ...width, type: "other" },
      { type: "menu", id: "1603" },
      { type: "menu", id: "16-24" },
    ].map(action => ({ favorites: { A: width, B: action } })),
  ];
  for (const config of badConfigs) {
    await t.test(JSON.stringify(config), () => {
      assert.throws(() => fk.preset(docBytes(config), CATALOG));
    });
  }
});

test("frame rejections are distinct", async t => {
  for (const [direction, text, why] of VECTORS.reject) {
    await t.test(text || "<empty>", () => {
      let called = false;
      let caught: unknown;
      try {
        fk.frame(Buffer.from(text, "utf8"), {
          reply: direction === "reply",
          parsePayloadFn(raw, reply) {
            called = true;
            return fk.parsePayload(raw, reply);
          },
        });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof Error);
      if (why === "VERSION") {
        assert.equal(caught.constructor, fk.VersionError);
        assert.equal(called, false);
      } else if (why === "STOCK") {
        assert.equal(caught.constructor, fk.StockRejection);
      } else {
        assert.equal(why, "FORMAT");
        assert.equal(caught.constructor, Error);
      }
    });
  }
});

test("frame boundaries", () => {
  const limits = VECTORS.limits;
  const write = Buffer.from(limits.write, "ascii");
  assert.equal(write.length, 46);
  fk.match(write, Buffer.from(limits.write.replace("01W", "01V"), "ascii"));
  assert.equal(limits.reply.length, 56);
  fk.match(Buffer.from(limits.request, "ascii"), Buffer.from(limits.reply, "ascii"));

  // These are proposed ISR/handler vectors, not a simulation of stock dispatch.
  const [version, folded, atCap, overflow] = VECTORS.transport;
  assert.ok(version[0].endsWith(";"));
  assert.ok(version[0].length <= 54);
  assert.throws(
    () => fk.frame(Buffer.from(version[0], "ascii"), { reply: false }),
    fk.VersionError,
  );
  fk.match(Buffer.from(folded[0].toUpperCase(), "ascii"), Buffer.from(folded[1], "ascii"));
  assert.deepEqual([atCap[0].length, overflow[0].length], [54, 55]);
  assert.equal(overflow[1], "?;");
  for (const [request, response] of [version, atCap]) {
    assert.throws(() => fk.frame(Buffer.from(request, "ascii"), { reply: false }));
    assert.equal(fk.frame(Buffer.from(response, "ascii"), { reply: true })[0], "E");
  }
});

test("discovery must finish", async t => {
  assert.deepEqual(fk.discover("C", [Buffer.from("FK01C,00,END;", "ascii")]), {});
  assert.deepEqual(
    fk.discover("C", [
      Buffer.from("FK01C,00,NEW,001,01;", "ascii"),
      Buffer.from("FK01C,01,END;", "ascii"),
    ]),
    { NEW: 1 },
  );
  for (const [request, replies] of VECTORS.badLists) {
    await t.test(`${request}:${replies.join("|")}`, () => {
      assert.throws(() => fk.discover(request, wire(replies)));
    });
  }
});

test("one denial blocks whole plan but live policy beats cache", () => {
  const c = VECTORS.blocked;
  const desired = fk.preset(docBytes(c.configuration), CATALOG);
  const grid = fk.destKey("PAGES", "P1A");
  const tool = fk.destKey("PAGES", "P1B");
  const resources = fk.discover("C", wire(c.resources));
  for (const [dest, slot, allowed] of [
    [grid, "P1A", 1],
    [tool, "P1B", 0],
  ] as const) {
    const listing = fk.discover(`A,PAGES,${slot}`, wire(c.slots[slot]));
    assert.deepEqual(listing, { [desired[dest]]: allowed });
  }
  const probes: Record<string, Buffer> = {
    [grid]: Buffer.from(c.probes[0], "ascii"),
    [tool]: Buffer.from(c.probes[1], "ascii"),
  };
  const reads: Record<string, Buffer> = {
    [grid]: Buffer.from(c.reads[0], "ascii"),
    [tool]: Buffer.from(c.reads[1], "ascii"),
  };
  assert.throws(
    () => fk.plan(desired, resources, probes, reads, CATALOG),
    /cannot assign/,
  );
  assert.throws(
    () => fk.match(Buffer.from(c.request, "ascii"), Buffer.from(c.error, "ascii")),
    /VALUE/,
  );
  probes[tool] = Buffer.from(probes[tool].toString("ascii").replace(",N;", ",Y;"), "ascii");
  assert.equal(CATALOG.offlineAssignable["TOOL:PROFL"], false);
  assert.equal(fk.plan(desired, resources, probes, reads, CATALOG).length, 2);
  for (const bad of [
    Buffer.alloc(0),
    Buffer.from("?;", "ascii"),
    Buffer.from("FK01Q,PAGES,P1B,PAGE:MODS,Y;", "ascii"),
    Buffer.from("FK01Q,PAGES,P1A,TOOL:OTHER,Y;", "ascii"),
    Buffer.from("FK01Q,PAGES,P1A,PAGE:MODS,N;", "ascii"),
  ]) {
    assert.throws(() => fk.plan(desired, resources, { ...probes, [grid]: bad }, reads, CATALOG));
  }
  assert.throws(
    () => fk.plan(desired, { PAGES: 0x038 }, probes, reads, CATALOG),
    /missing destination/,
  );
});

test("full stock registry and momentary favorites", async t => {
  const stock = CATALOG.actions;
  const menuCount = [...stock.keys()].filter(k => k.startsWith("menu\0")).length;
  assert.equal(menuCount, 159);
  const funcs = [...stock.entries()]
    .filter(([k]) => k.startsWith("function\0"))
    .map(([, v]) => v)
    .sort();
  assert.deepEqual(
    funcs,
    Array.from({ length: 43 }, (_, i) => `FUNC:${String(i).padStart(2, "0")}`).sort(),
  );
  assert.deepEqual(
    CATALOG.favExcluded,
    new Set(["FUNC:18", "FUNC:19", "FUNC:41", "FUNC:42"]),
  );
  const dest = fk.destKey("FAV", "A");
  for (const key of ["MOX", "TXW", "ATASUP", "ATASDOWN"]) {
    await t.test(key, () => {
      const action = { type: "function", id: key };
      const value = stock.get(fk.actionKey("function", key))!;
      assert.throws(
        () => fk.preset(docBytes({ favorites: { A: action } }), CATALOG),
        /invalid binding/,
      );
      assert.deepEqual(fk.preset(docBytes({ plain: { A: action } }), CATALOG), {
        [fk.destKey("KEYS", "A")]: value,
      });
      assert.throws(
        () =>
          fk.plan(
            { [dest]: value },
            { FAV: 7 },
            { [dest]: Buffer.from(`FK01Q,FAV,A,${value},Y;`, "ascii") },
            { [dest]: Buffer.from("FK01V,FAV,A,FUNC:10;", "ascii") },
            CATALOG,
          ),
        /invalid binding/,
      );
    });
  }
});

test("injected registry", () => {
  const manifest = parseToml(
    readFileSync(join(fk.DATA, "actions.toml"), "utf8"),
  ) as unknown as fk.Manifest;
  const entry: fk.ManifestAction = { type: "tool", id: "EXAMPLE", label: "TEST" };
  manifest.actions = [...(manifest.actions ?? []), entry];
  const catalog = fk.registry(manifest);
  assert.equal(catalog.offlineAssignable["TOOL:EXAMPLE"], false);
  const raw = docBytes({ pages: { P2C: { type: "tool", id: "EXAMPLE" } } });
  assert.deepEqual(fk.preset(raw, catalog), {
    [fk.destKey("PAGES", "P2C")]: "TOOL:EXAMPLE",
  });
  manifest.actions.push({ ...entry, label: "OTHER" });
  assert.throws(() => fk.registry(manifest));
});
