/** Offline unit tests for the MIT H8SX ELF runner (`tools/elfsim.ts`). */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { buildElfSim, resolveSim } from "../tools/elfsim.ts";

function makeElf32H8300(entry: number, loadAddr: number, code: Buffer): Buffer {
  const ehdrSize = 52;
  const phdrSize = 32;
  const codeOff = ehdrSize + phdrSize;
  const ehdr = Buffer.alloc(ehdrSize, 0);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x01, 0x02, 0x01]).copy(ehdr, 0);
  ehdr.writeUInt16BE(2, 16); // ET_EXEC
  ehdr.writeUInt16BE(46, 18); // EM_H8_300
  ehdr.writeUInt32BE(1, 20); // EV_CURRENT
  ehdr.writeUInt32BE(entry, 24);
  ehdr.writeUInt32BE(ehdrSize, 28); // e_phoff
  ehdr.writeUInt32BE(0, 32); // e_shoff
  ehdr.writeUInt32BE(0, 36); // e_flags
  ehdr.writeUInt16BE(ehdrSize, 40);
  ehdr.writeUInt16BE(phdrSize, 42);
  ehdr.writeUInt16BE(1, 44); // e_phnum

  const phdr = Buffer.alloc(phdrSize, 0);
  phdr.writeUInt32BE(1, 0); // PT_LOAD
  phdr.writeUInt32BE(codeOff, 4);
  phdr.writeUInt32BE(loadAddr, 8);
  phdr.writeUInt32BE(loadAddr, 12);
  phdr.writeUInt32BE(code.length, 16);
  phdr.writeUInt32BE(code.length, 20);
  phdr.writeUInt32BE(5, 24); // PF_R | PF_X
  phdr.writeUInt32BE(2, 28);
  return Buffer.concat([ehdr, phdr, code]);
}

test("optional board guards enforce strict writes and stack floor", t => {
  const sim = buildElfSim();
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-elfsim-guard-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const elf = join(tmp, "guard.elf");
  const cases: ReadonlyArray<readonly [string, readonly string[], string]> = [
    ["6ba000001000", ["--strict"], "invalid write"],
    ["6ba000ff1ffe", ["--strict"], "invalid write"],
    ["7a0700ff3000", ["--stack-floor", "0xff3004"], "stack below"],
  ];
  for (const [code, options, expectedErr] of cases) {
    const program = Buffer.from(`${code}0180`, "hex");
    writeFileSync(elf, makeElf32H8300(0x1000, 0x1000, program));
    const ok = spawnSync(sim, [elf]);
    assert.ifError(ok.error);
    assert.equal(ok.status, 0);
    const result = spawnSync(sim, [...options, elf], { encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 99);
    assert.match(result.stderr, new RegExp(expectedErr));
  }
});

test("exit codes and watch options work on minimal H8SX ELFs", t => {
  const sim = buildElfSim();
  assert.ok(statSync(sim).isFile());

  // 0x1000: mov.w #0xdead, r1; mov.w #0xbeef, r2; mov.b #37, r0h; sleep
  const exit37Code = Buffer.from([
    0x79, 0x01, 0xde, 0xad, 0x79, 0x02, 0xbe, 0xef, 0xf0, 0x25, 0x01, 0x80,
  ]);
  // 0x1000: nop; bra -4
  const loopCode = Buffer.from([0x00, 0x00, 0x40, 0xfc]);

  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-elfsim-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const exit37Elf = join(tmp, "exit37.elf");
  writeFileSync(exit37Elf, makeElf32H8300(0x1000, 0x1000, exit37Code));
  const loopElf = join(tmp, "loop.elf");
  writeFileSync(loopElf, makeElf32H8300(0x1000, 0x1000, loopCode));

  const res = spawnSync(sim, ["--h8300sx", exit37Elf]);
  assert.equal(res.status, 37);

  const hit = spawnSync(sim, ["--h8300sx", "--watch-pc-int", "0x1008", exit37Elf], {
    encoding: "utf8",
  });
  assert.equal(hit.status, 5);
  assert.match(hit.stderr, /signal 5/);

  const miss = spawnSync(sim, ["--h8300sx", "--watch-pc-int", "0x91000", exit37Elf]);
  assert.equal(miss.status, 37);

  const cyc = spawnSync(sim, ["--h8300sx", "--watch-cycles-int", "100", loopElf], {
    encoding: "utf8",
  });
  assert.equal(cyc.status, 5);
  assert.match(cyc.stderr, /signal 5/);
});

test("resolveSim respects explicit override, H8_SIM, PATH, and relative local paths", t => {
  const tmp = mkdtempSync(join(tmpdir(), "ft891-test-elfsim-env-"));
  const origH8Sim = process.env.H8_SIM;
  const origPath = process.env.PATH;
  const origCwd = process.cwd();
  t.after(() => {
    process.chdir(origCwd);
    if (origH8Sim === undefined) delete process.env.H8_SIM;
    else process.env.H8_SIM = origH8Sim;
    if (origPath === undefined) delete process.env.PATH;
    else process.env.PATH = origPath;
    rmSync(tmp, { recursive: true, force: true });
  });

  const custom = join(tmp, "custom-sim");
  writeFileSync(custom, "#!/bin/sh\n", "utf8");
  chmodSync(custom, 0o755);
  const resolvedCustom = realpathSync.native(custom);

  assert.equal(resolveSim(custom), resolvedCustom);

  process.env.H8_SIM = custom;
  assert.equal(resolveSim(null), resolvedCustom);

  process.env.H8_SIM = "custom-sim";
  process.env.PATH = `${tmp}${delimiter}${origPath ?? ""}`;
  assert.equal(resolveSim(null), resolvedCustom);

  process.env.H8_SIM = "nonexistent-sim-bin";
  assert.equal(resolveSim(null), "nonexistent-sim-bin");

  process.env.PATH = origPath ?? "";
  process.chdir(tmp);
  assert.equal(resolveSim("./custom-sim"), resolvedCustom);
});
