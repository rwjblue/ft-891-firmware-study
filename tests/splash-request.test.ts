/** Negative controls for the stock request observer, with fictional scalar records. */

import assert from "node:assert/strict";
import { test } from "node:test";
import * as req from "../tools/splash/splashrequest.ts";

test("record requires deliberate exit and both markers", async t => {
  const payload = req.packRecord(
    Buffer.from("SREQ", "ascii"),
    1,
    165,
    0,
    32,
    0,
    5,
    0x7fffc,
    Buffer.from("OK", "ascii"),
  );
  const good = req.parse(37, payload);
  req.verify(0, 165, 257, good);
  for (const [rc, data] of [
    [0, payload],
    [37, payload.subarray(1)],
    [37, Buffer.concat([payload.subarray(0, payload.length - 1), Buffer.from("?")])],
  ] as const) {
    await t.test(`rc=${rc},len=${data.length}`, () => {
      assert.throws(() => req.parse(rc, data));
    });
  }
  const mutations: Array<Partial<req.Observation>> = [
    { initial: 0 },
    { tag: 165 },
    { stack: 0x80000 },
    { boundary: req.NO_ACTION },
    { ready: 0xa0 },
    { clock_visits: 0 },
    { countdown: 257 },
  ];
  for (const changes of mutations) {
    await t.test(JSON.stringify(changes), () => {
      assert.throws(() => req.verify(0, 165, 257, { ...good, ...changes }));
    });
  }
});

test("call head does not stand in for the message caller", () => {
  const obs: req.Observation = {
    boundary: req.DRAW,
    initial: 165,
    tag: 165,
    ready: 128,
    countdown: 257,
    clock_visits: 0,
    stack: 0x7fffc,
  };
  req.verify(3, 165, 257, obs);
  assert.throws(() => req.verify(1, 165, 257, obs), /request context/);
  req.verify(1, 165, 257, { ...obs, tag: 1 });
});

test("due action cannot self-certify as unarmed", async t => {
  const due: req.Observation = {
    boundary: req.ACTION,
    initial: 165,
    tag: 1,
    ready: 128,
    countdown: 0,
    clock_visits: 0,
    stack: 0x7fff8,
  };
  req.verify(2, 165, 1, due);
  for (const count of [0, 2]) {
    await t.test(`count=${count}`, () => {
      assert.throws(() => req.verify(2, 165, count, due));
    });
  }
  assert.throws(() => req.verify(2, 165, 1, { ...due, tag: 165 }));
});
