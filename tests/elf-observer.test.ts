/** Offline unit tests for the opt-in H8SX ELF execution observer. */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { buildElfSim } from "../tools/elfsim.ts";

interface ObserverHeader {
  type: "header";
  version: number;
  board: string;
  entry: number;
  rule_count: number;
  limits: {
    max_events: number;
  };
}

interface ObserverEvent {
  type: "event";
  seq: number;
  insn: number;
  board: string;
  kind: string;
  pc: number;
  delay_slot: boolean;
  addr?: number;
  width?: number;
  value?: number;
  to_pc?: number;
  ret_pc?: number;
  delay_pc?: number;
  vector?: number;
  sp?: number;
  er?: number[];
  ccr?: number;
}

interface ObserverSummary {
  type: "summary";
  completed: boolean;
  stop_reason: string;
  exit_code: number;
  dropped: number;
  overflow: boolean;
  events_emitted: number;
  events_matched: number;
  insns: number;
  final_pc: number;
}

function makeElf32H8300Segments(
  entry: number,
  segments: ReadonlyArray<readonly [number, Buffer]>,
): Buffer {
  const ehdrSize = 52;
  const phdrSize = 32;
  const phnum = segments.length;
  const dataOff = ehdrSize + phdrSize * phnum;

  const ehdr = Buffer.alloc(ehdrSize, 0);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x01, 0x02, 0x01]).copy(ehdr, 0);
  ehdr.writeUInt16BE(2, 16); // ET_EXEC
  ehdr.writeUInt16BE(46, 18); // EM_H8_300
  ehdr.writeUInt32BE(1, 20); // EV_CURRENT
  ehdr.writeUInt32BE(entry >>> 0, 24);
  ehdr.writeUInt32BE(ehdrSize, 28); // e_phoff
  ehdr.writeUInt32BE(0, 32); // e_shoff
  ehdr.writeUInt32BE(0, 36); // e_flags
  ehdr.writeUInt16BE(ehdrSize, 40);
  ehdr.writeUInt16BE(phdrSize, 42);
  ehdr.writeUInt16BE(phnum, 44);

  const phdrs: Buffer[] = [];
  const payloads: Buffer[] = [];
  let offset = dataOff;
  for (const [addr, blob] of segments) {
    const phdr = Buffer.alloc(phdrSize, 0);
    phdr.writeUInt32BE(1, 0); // PT_LOAD
    phdr.writeUInt32BE(offset >>> 0, 4);
    phdr.writeUInt32BE(addr >>> 0, 8);
    phdr.writeUInt32BE(addr >>> 0, 12);
    phdr.writeUInt32BE(blob.length >>> 0, 16);
    phdr.writeUInt32BE(blob.length >>> 0, 20);
    phdr.writeUInt32BE(5, 24); // PF_R | PF_X
    phdr.writeUInt32BE(2, 28);
    phdrs.push(phdr);
    payloads.push(blob);
    offset += blob.length;
  }
  return Buffer.concat([ehdr, ...phdrs, ...payloads]);
}

function movLImm(reg: number, val: number): Buffer {
  const buf = Buffer.alloc(6);
  buf.writeUInt16BE(0x7a00 | (reg & 7), 0);
  buf.writeUInt32BE(val >>> 0, 2);
  return buf;
}

function movWImm(reg: number, val: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt16BE(0x7900 | (reg & 0xf), 0);
  buf.writeUInt16BE(val & 0xffff, 2);
  return buf;
}

function movBImm(reg: number, val: number): Buffer {
  return Buffer.from([0xf0 | (reg & 0xf), val & 0xff]);
}

function movBLoad32(addr: number, reg: number): Buffer {
  const buf = Buffer.alloc(6);
  buf.writeUInt16BE(0x6a20 | (reg & 0xf), 0);
  buf.writeUInt32BE(addr & 0x00ffffff, 2);
  return buf;
}

function movBStore32(reg: number, addr: number): Buffer {
  const buf = Buffer.alloc(6);
  buf.writeUInt16BE(0x6aa0 | (reg & 0xf), 0);
  buf.writeUInt32BE(addr & 0x00ffffff, 2);
  return buf;
}

function movWStore32(reg: number, addr: number): Buffer {
  const buf = Buffer.alloc(6);
  buf.writeUInt16BE(0x6ba0 | (reg & 0xf), 0);
  buf.writeUInt32BE(addr & 0x00ffffff, 2);
  return buf;
}

function movLLoad32(addr: number, reg: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeUInt16BE(0x0100, 0);
  buf.writeUInt16BE(0x6b20 | (reg & 7), 2);
  buf.writeUInt32BE(addr & 0x00ffffff, 4);
  return buf;
}

function movLStore32(reg: number, addr: number): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeUInt16BE(0x0100, 0);
  buf.writeUInt16BE(0x6ba0 | (reg & 7), 2);
  buf.writeUInt32BE(addr & 0x00ffffff, 4);
  return buf;
}

function jsr24(addr: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE((0x5e000000 | (addr & 0x00ffffff)) >>> 0, 0);
  return buf;
}

function bsr8(disp: number): Buffer {
  const buf = Buffer.alloc(2);
  buf.writeUInt8(0x55, 0);
  buf.writeInt8(disp, 1);
  return buf;
}

function rts(): Buffer {
  return Buffer.from([0x54, 0x70]);
}

function exitCodeSeq(code: number): Buffer {
  return Buffer.concat([
    movWImm(1, 0xdead),
    movWImm(2, 0xbeef),
    movBImm(0, code), // r0h = exit code
    Buffer.from([0x01, 0x80]), // sleep
  ]);
}

function parseNdjson(path: string): [ObserverHeader, ObserverEvent[], ObserverSummary] {
  const lines = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as ObserverHeader | ObserverEvent | ObserverSummary);

  assert.ok(lines.length >= 2, `expected header + summary, got ${JSON.stringify(lines)}`);
  const header = lines[0];
  const summary = lines[lines.length - 1];
  const events = lines.slice(1, -1);
  assert.equal(header.type, "header");
  assert.equal(summary.type, "summary");
  for (const ev of events) {
    assert.equal(ev.type, "event");
  }
  return [header, events as ObserverEvent[], summary];
}

function hex(n: number): string {
  return `0x${n.toString(16)}`;
}

describe("H8SX ELF execution observer", () => {
  const sim = buildElfSim();

  test("catches discarded OOB read and restored OOB write with exact PC and order", (t) => {
    const mainAddr = 0x001000;
    const msgAddr = 0x001200;
    const borrowerAddr = 0x048600;
    const helperAddr = 0x048640;
    const leaseBase = 0xff909c;
    const guardAddr = leaseBase + 4; // 0xFF90A0, one byte past 4-byte lease
    const msg = Buffer.from("ok\n", "ascii");

    // Borrower at 0x048600:
    //   +0x00: mov.b #0x55, r0l               (2B)
    //   +0x02: mov.b r0l, @0xff909c:32        (6B) -> legal write inside lease
    //   +0x08: bsr helper                     (2B) -> ret_pc = 0x04860a, disp = 0x36
    //   +0x0a: mov.b @0xff90a0:32, r1l        (6B) -> OOB read original 0xaa
    //   +0x10: mov.b #0xee, r0l               (2B)
    //   +0x12: mov.b r0l, @0xff90a0:32        (6B) -> transient OOB write 0xee
    //   +0x18: mov.b r1l, @0xff90a0:32        (6B) -> restores OOB byte to 0xaa!
    //   +0x1e: rts                            (2B)
    const borrowerValidWritePc = borrowerAddr + 0x02;
    const borrowerBsrPc = borrowerAddr + 0x08;
    const borrowerBsrRetPc = borrowerAddr + 0x0a;
    const borrowerReadPc = borrowerAddr + 0x0a;
    const borrowerTransientWritePc = borrowerAddr + 0x12;
    const borrowerRestoreWritePc = borrowerAddr + 0x18;
    const borrowerRtsPc = borrowerAddr + 0x1e;
    const borrowerCode = Buffer.concat([
      movBImm(8, 0x55),
      movBStore32(8, leaseBase),
      bsr8(helperAddr - borrowerBsrRetPc),
      movBLoad32(guardAddr, 9),
      movBImm(8, 0xee),
      movBStore32(8, guardAddr),
      movBStore32(9, guardAddr),
      rts(),
    ]);
    const borrowerEnd = borrowerAddr + borrowerCode.length;

    // Nested helper at 0x048640:
    //   +0x00: mov.b @0xff90a0:32, r0l        (6B) -> discarded OOB read!
    //   +0x06: mov.b #0x00, r0l               (2B) -> discards read value
    //   +0x08: rts                            (2B)
    const helperOobReadPc = helperAddr;
    const helperRtsPc = helperAddr + 0x08;
    const helperCode = Buffer.concat([movBLoad32(guardAddr, 8), movBImm(8, 0x00), rts()]);
    const helperEnd = helperAddr + helperCode.length;

    // Main at 0x001000:
    //   Setup SP=0xffc000, seed guard byte 0xaa, set callee-saved ER4..6,
    //   call borrower, verify guard byte is STILL 0xaa (proving restore!),
    //   write "ok\n" via magic 0xc7 syscall, exit 0 (or 1 if guard changed).
    const mainParts: Buffer[] = [
      movLImm(7, 0x00ffc000), // SP = 0xffc000
      movBImm(8, 0xaa),
      movBStore32(8, guardAddr), // seed guard byte = 0xaa
      movLImm(4, 0x44444444),
      movLImm(5, 0x55555555),
      movLImm(6, 0x66666666),
    ];
    const mainSeedWritePc = mainAddr + mainParts[0].length + mainParts[1].length;
    const mainJsrBorrowerPc = mainAddr + mainParts.reduce((sum, p) => sum + p.length, 0);
    mainParts.push(jsr24(borrowerAddr));
    const mainAfterBorrowerPc = mainAddr + mainParts.reduce((sum, p) => sum + p.length, 0);

    // Verify final RAM at guard_addr == 0xaa (branch to fail if not)
    const okBody = Buffer.concat([
      // Magic write syscall (fd=1, buf=msg_addr, len=3)
      movLImm(0, 1),
      movLImm(1, msgAddr),
      movLImm(2, msg.length),
      jsr24(0x0000c7),
      exitCodeSeq(0),
    ]);
    mainParts.push(
      movBLoad32(guardAddr, 8),
      Buffer.from([0xa8, 0xaa]), // cmp.b #0xaa, r0l
      Buffer.from([0x46, okBody.length]), // bne -> fail
      okBody,
      exitCodeSeq(1),
    );
    const mainCode = Buffer.concat(mainParts);

    const elfBytes = makeElf32H8300Segments(mainAddr, [
      [mainAddr, mainCode],
      [msgAddr, msg],
      [borrowerAddr, borrowerCode],
      [helperAddr, helperCode],
    ]);

    const tmpDir = mkdtempSync(join(tmpdir(), "ft891-elf-observer-"));
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
    const elf = join(tmpDir, "contract.elf");
    const watches = join(tmpDir, "watches.txt");
    const eventsPath = join(tmpDir, "events.ndjson");
    writeFileSync(elf, elfBytes);
    writeFileSync(
      watches,
      [
        "# Observe borrower/helper writes, guard byte from ANY code, and control edges",
        "version 1",
        "board main",
        "max_events 1024",
        `watch origin write ${hex(borrowerAddr)} ${hex(helperEnd)}`,
        `watch dest rw ${hex(guardAddr)} ${hex(guardAddr + 1)}`,
        `watch control range ${hex(borrowerAddr)} ${hex(helperEnd)}`,
      ].join("\n") + "\n",
      "utf8",
    );

    // Unobserved baseline
    const resOff = spawnSync(sim, ["--h8300sx", "--strict", "--stack-floor", "0xffbf00", elf]);
    // Observed run
    const resOn = spawnSync(sim, [
      "--h8300sx",
      "--strict",
      "--stack-floor",
      "0xffbf00",
      "--observe",
      watches,
      "--events",
      eventsPath,
      elf,
    ]);

    assert.equal(resOff.status, 0, resOff.stderr.toString("utf8"));
    assert.equal(resOn.status, 0, resOn.stderr.toString("utf8"));
    assert.deepEqual(resOff.stdout, msg);
    assert.deepEqual(resOn.stdout, msg);
    assert.equal(resOff.stderr.length, 0);
    assert.equal(resOn.stderr.length, 0);

    const [header, events, summary] = parseNdjson(eventsPath);
    assert.equal(header.version, 1);
    assert.equal(header.board, "main");
    assert.equal(header.entry, mainAddr);
    assert.equal(header.rule_count, 3);
    assert.equal(header.limits.max_events, 1024);

    assert.equal(summary.completed, true);
    assert.equal(summary.stop_reason, "sleep");
    assert.equal(summary.exit_code, 0);
    assert.equal(summary.dropped, 0);
    assert.equal(summary.overflow, false);
    assert.equal(summary.events_emitted, events.length);
    assert.equal(summary.events_matched, events.length);

    // Verify exact event sequence and monotonic seq / insn
    assert.deepEqual(
      events.map((e) => e.seq),
      Array.from({ length: events.length }, (_, i) => i),
    );
    const insns = events.map((e) => e.insn);
    assert.deepEqual(
      insns,
      [...insns].sort((a, b) => a - b),
    );

    const expectedSummary: ReadonlyArray<
      readonly [string, number, number, number | null, number | null]
    > = [
      ["data_write", mainSeedWritePc, guardAddr, 1, 0xaa],
      ["call", mainJsrBorrowerPc, borrowerAddr, null, null],
      ["data_write", borrowerValidWritePc, leaseBase, 1, 0x55],
      ["data_write", borrowerBsrPc, 0x00ffbff8, 4, borrowerBsrRetPc],
      ["call", borrowerBsrPc, helperAddr, null, null],
      ["data_read", helperOobReadPc, guardAddr, 1, 0xaa],
      ["return", helperRtsPc, borrowerBsrRetPc, null, null],
      ["data_read", borrowerReadPc, guardAddr, 1, 0xaa],
      ["data_write", borrowerTransientWritePc, guardAddr, 1, 0xee],
      ["data_write", borrowerRestoreWritePc, guardAddr, 1, 0xaa],
      ["return", borrowerRtsPc, mainAfterBorrowerPc, null, null],
      ["data_read", mainAfterBorrowerPc, guardAddr, 1, 0xaa],
    ];
    assert.equal(events.length, expectedSummary.length);
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const [kind, pc, target, width, value] = expectedSummary[i];
      assert.equal(ev.board, "main");
      assert.equal(ev.kind, kind);
      assert.equal(ev.pc, pc);
      assert.equal(ev.delay_slot, false);
      if (width !== null) {
        assert.equal(ev.addr, target);
        assert.equal(ev.width, width);
        assert.equal(ev.value, value);
      } else {
        assert.equal(ev.to_pc, target);
      }
    }

    // Verify register & SP preservation at borrower call/return boundary
    const callEv = events[1];
    const retEv = events[10];
    assert.equal(callEv.ret_pc, mainAfterBorrowerPc);
    assert.equal(callEv.sp, 0x00ffbffc);
    assert.equal(retEv.sp, 0x00ffc000);
    assert.deepEqual(callEv.er?.slice(4, 7), [0x44444444, 0x55555555, 0x66666666]);
    assert.deepEqual(retEv.er?.slice(4, 7), callEv.er?.slice(4, 7));
    assert.equal(callEv.ccr, 0x80);
    assert.equal(borrowerEnd, borrowerAddr + 0x20);
  });

  test("covers long/word boundary crossings, RMW, BRA/S delay slot, and TRAPA/RTE", (t) => {
    const entry = 0x001000;
    const handler = 0x001400;
    const watchLo = 0xff9102;
    const watchHi = 0xff9106;

    // Program at 0x001000:
    //   0x1000: mov.l #0x00ffc000, er7               (6B)
    //   0x1006: mov.l #0x12345678, er0               (6B)
    //   0x100c: mov.l er0, @0xff9100:32              (8B) -> 32-bit write crossing watch_lo
    //   0x1014: mov.l @0xff9104:32, er1              (8B) -> 32-bit read crossing watch_hi
    //   0x101c: mov.w #0xbeef, r2                    (4B)
    //   0x1020: mov.w r2, @0xff9105:32               (6B) -> 16-bit write crossing watch_hi
    //   0x1026: mov.l #0x00ff9103, er3               (6B)
    //   0x102c: bset #0, @er3                        (4B) -> RMW (0x78 -> 0x79)
    //   0x1030: bra/s +6 (-> 0x1038)                 (2B)
    //   0x1032: mov.b r2l, @0xff9102:32              (6B) -> delay slot!
    //   0x1038: trapa #0                             (2B)
    //   0x103a: exit(0)
    const prog = Buffer.concat([
      movLImm(7, 0x00ffc000),
      movLImm(0, 0x12345678),
      movLStore32(0, 0xff9100),
      movLLoad32(0xff9104, 1),
      movWImm(2, 0xbeef),
      movWStore32(2, 0xff9105),
      movLImm(3, 0x00ff9103),
      Buffer.from([0x7d, 0x30, 0x70, 0x00]), // bset #0, @er3
      Buffer.from([0x40, 0x07]), // bra/s +6 (delay_pc=0x1032 -> target=0x1038)
      movBStore32(10, 0xff9102), // r2l = 0xef
      Buffer.from([0x57, 0x00]), // trapa #0
      exitCodeSeq(0),
    ]);
    // TRAPA #0 handler at 0x001400: write 0x33 to 0xff9104, then rte
    const handlerCode = Buffer.concat([
      movBImm(8, 0x33),
      movBStore32(8, 0xff9104),
      Buffer.from([0x56, 0x70]), // rte
    ]);
    // Vector table: TRAPA #0 is vector 8 (address 0x20)
    const vecTable = Buffer.alloc(4);
    vecTable.writeUInt32BE(handler, 0);

    const elfBytes = makeElf32H8300Segments(entry, [
      [0x000020, vecTable],
      [entry, prog],
      [handler, handlerCode],
    ]);

    const tmpDir = mkdtempSync(join(tmpdir(), "ft891-elf-observer-"));
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
    const elf = join(tmpDir, "ops.elf");
    const watchesData = join(tmpDir, "watches_data.txt");
    const eventsData = join(tmpDir, "events_data.ndjson");
    const watchesSys = join(tmpDir, "watches_sys.txt");
    const eventsSys = join(tmpDir, "events_sys.ndjson");
    writeFileSync(elf, elfBytes);

    // 1) Data-only + control watches: vectors & exception frames must NOT appear as data
    writeFileSync(
      watchesData,
      [
        "version 1",
        `watch dest rw ${hex(watchLo)} ${hex(watchHi)}`,
        "watch dest rw 0x000000 0x000100",
        "watch dest rw 0xffbf00 0xffc000",
        "watch control all",
      ].join("\n") + "\n",
      "utf8",
    );
    const res = spawnSync(sim, [
      "--h8300sx",
      "--observe",
      watchesData,
      "--events",
      eventsData,
      elf,
    ]);
    assert.equal(res.status, 0, res.stderr.toString("utf8"));
    const [, evs, summary] = parseNdjson(eventsData);
    assert.equal(summary.completed, true);
    assert.equal(summary.dropped, 0);

    // Ensure no vector_read or exc_read/exc_write leaked into data watches
    assert.deepEqual(
      evs.map((e) => e.kind),
      [
        "data_write", // 32-bit crossing lo (no fallback splits!)
        "data_read", // 32-bit crossing hi
        "data_write", // 16-bit crossing hi
        "data_read", // RMW bset read
        "data_write", // RMW bset write
        "data_write", // BRA/S delay-slot write
        "bra_s", // BRA/S control edge
        "trap", // TRAPA #0
        "data_write", // handler write
        "rte", // RTE
      ],
    );
    assert.deepEqual(
      [evs[0].pc, evs[0].addr, evs[0].width, evs[0].value],
      [0x100c, 0xff9100, 4, 0x12345678],
    );
    assert.deepEqual(
      [evs[1].pc, evs[1].addr, evs[1].width, evs[1].value],
      [0x1014, 0xff9104, 4, 0x00000000],
    );
    assert.deepEqual(
      [evs[2].pc, evs[2].addr, evs[2].width, evs[2].value],
      [0x1020, 0xff9105, 2, 0xbeef],
    );
    // RMW shares exact PC and insn
    assert.equal(evs[3].pc, 0x102c);
    assert.equal(evs[4].pc, 0x102c);
    assert.equal(evs[3].insn, evs[4].insn);
    assert.deepEqual([evs[3].value, evs[4].value], [0x78, 0x79]);
    // BRA/S delay slot attribution
    assert.equal(evs[5].pc, 0x1032);
    assert.equal(evs[5].delay_slot, true);
    assert.deepEqual([evs[5].addr, evs[5].width, evs[5].value], [0xff9102, 1, 0xef]);
    assert.deepEqual([evs[6].pc, evs[6].to_pc, evs[6].delay_pc], [0x1030, 0x1038, 0x1032]);
    assert.equal(evs[6].delay_slot, false);
    // TRAPA and RTE
    assert.deepEqual(
      [evs[7].pc, evs[7].to_pc, evs[7].vector, evs[7].ret_pc],
      [0x1038, handler, 0, 0x103a],
    );
    assert.deepEqual([evs[8].pc, evs[8].addr, evs[8].value], [handler + 2, 0xff9104, 0x33]);
    assert.deepEqual([evs[9].pc, evs[9].to_pc], [handler + 8, 0x103a]);

    // 2) Opt-in vector + exc watches distinguish them explicitly
    writeFileSync(
      watchesSys,
      [
        "version 1",
        "watch dest vector 0x000000 0x000100",
        "watch dest exc 0xffbf00 0xffc000",
      ].join("\n") + "\n",
      "utf8",
    );
    const resSys = spawnSync(sim, [
      "--h8300sx",
      "--observe",
      watchesSys,
      "--events",
      eventsSys,
      elf,
    ]);
    assert.equal(resSys.status, 0, resSys.stderr.toString("utf8"));
    const [, sysEvs] = parseNdjson(eventsSys);
    assert.deepEqual(
      sysEvs.map((e) => [e.kind, e.pc, e.addr, e.width]),
      [
        ["exc_write", 0x1038, 0xffbffc, 4],
        ["vector_read", 0x1038, 0x000020, 4],
        ["exc_read", handler + 8, 0xffbffc, 4],
      ],
    );
  });

  test("control all captures taken BRA/Bcc; control range captures boundary crossings", (t) => {
    const entry = 0x001000;
    const tailTarget = 0x001040;
    // 0x1000: mov.b #0, r0l      (2B) -> Z=1
    // 0x1002: bne +2             (2B) -> untaken
    // 0x1004: beq +2             (2B) -> taken to 0x1008 (intra-range)
    // 0x1006: nop                (2B) -> skipped
    // 0x1008: bra +2             (2B) -> taken to 0x100c (intra-range)
    // 0x100a: nop                (2B) -> skipped
    // 0x100c: bra +0x32          (2B) -> taken to 0x1040 (crosses 0x1020 boundary)
    const prog = Buffer.concat([
      movBImm(8, 0),
      Buffer.from([0x46, 0x02]), // bne +2 (untaken)
      Buffer.from([0x47, 0x02]), // beq +2 (taken -> 0x1008)
      Buffer.from([0x00, 0x00]), // nop
      Buffer.from([0x40, 0x02]), // bra +2 (taken -> 0x100c)
      Buffer.from([0x00, 0x00]), // nop
      Buffer.from([0x40, tailTarget - 0x100e]), // bra -> 0x1040
    ]);
    const elfBytes = makeElf32H8300Segments(entry, [
      [entry, prog],
      [tailTarget, exitCodeSeq(0)],
    ]);

    const tmpDir = mkdtempSync(join(tmpdir(), "ft891-elf-observer-"));
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
    const elf = join(tmpDir, "branch.elf");
    writeFileSync(elf, elfBytes);

    const wAll = join(tmpDir, "all.txt");
    const eAll = join(tmpDir, "all.ndjson");
    writeFileSync(wAll, "version 1\nwatch control all\n", "utf8");
    const resAll = spawnSync(sim, ["--observe", wAll, "--events", eAll, elf]);
    assert.equal(resAll.status, 0, resAll.stderr.toString("utf8"));
    const [, evsAll, sumAll] = parseNdjson(eAll);
    assert.equal(sumAll.completed, true);
    assert.deepEqual(
      evsAll.map((e) => [e.kind, e.pc, e.to_pc]),
      [
        ["jump", 0x1004, 0x1008],
        ["jump", 0x1008, 0x100c],
        ["jump", 0x100c, tailTarget],
      ],
    );

    const wRng = join(tmpDir, "range.txt");
    const eRng = join(tmpDir, "range.ndjson");
    writeFileSync(wRng, "version 1\nwatch control range 0x001000 0x001020\n", "utf8");
    const resRng = spawnSync(sim, ["--observe", wRng, "--events", eRng, elf]);
    assert.equal(resRng.status, 0, resRng.stderr.toString("utf8"));
    const [, evsRng, sumRng] = parseNdjson(eRng);
    assert.equal(sumRng.completed, true);
    assert.deepEqual(
      evsRng.map((e) => [e.kind, e.pc, e.to_pc]),
      [["jump", 0x100c, tailTarget]],
    );
  });

  test("observer off vs on produces identical guest exit code, stdout, and instruction count", (t) => {
    const entry = 0x001000;
    const msgAddr = 0x001100;
    const msg = Buffer.from("hello\n", "ascii");
    const prog = Buffer.concat([
      movLImm(7, 0x00ffc000),
      movBImm(8, 0x12),
      movBStore32(8, 0xff909c),
      movLImm(0, 1),
      movLImm(1, msgAddr),
      movLImm(2, msg.length),
      jsr24(0x0000c7),
      exitCodeSeq(37),
    ]);
    const elfBytes = makeElf32H8300Segments(entry, [
      [entry, prog],
      [msgAddr, msg],
    ]);

    const tmpDir = mkdtempSync(join(tmpdir(), "ft891-elf-observer-"));
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
    const elf = join(tmpDir, "parity.elf");
    const watches = join(tmpDir, "watches.txt");
    const eventsPath = join(tmpDir, "events.ndjson");
    writeFileSync(elf, elfBytes);
    writeFileSync(
      watches,
      "version 1\nwatch dest rw 0xff9000 0xff9200\nwatch control all\n",
      "utf8",
    );

    const off = spawnSync(sim, ["--h8300sx", elf]);
    const on = spawnSync(sim, [
      "--h8300sx",
      "--observe",
      watches,
      "--events",
      eventsPath,
      elf,
    ]);
    assert.equal(off.status, 37);
    assert.equal(on.status, 37);
    assert.deepEqual(off.stdout, msg);
    assert.deepEqual(on.stdout, msg);
    assert.equal(off.stderr.length, 0);
    assert.equal(on.stderr.length, 0);

    const [, evs, summary] = parseNdjson(eventsPath);
    assert.equal(summary.completed, true);
    assert.equal(summary.exit_code, 37);
    // Confirm syscall return edge balances the jsr @0xc7 call
    const kinds = evs.map((e) => e.kind);
    assert.ok(kinds.includes("call"));
    assert.ok(kinds.includes("syscall"));

    // Confirm instruction count matches --watch-cycles-int boundary off and on
    const totalInsns = summary.insns;
    for (const extra of [[], ["--observe", watches, "--events", eventsPath]]) {
      const trapRun = spawnSync(sim, [
        "--h8300sx",
        "--watch-cycles-int",
        String(totalInsns - 1),
        ...extra,
        elf,
      ]);
      const passRun = spawnSync(sim, [
        "--h8300sx",
        "--watch-cycles-int",
        String(totalInsns),
        ...extra,
        elf,
      ]);
      assert.equal(trapRun.status, 5);
      assert.equal(passRun.status, 37);
    }
  });

  test("bounded max_events caps emitted events and reports exact drop counts", (t) => {
    const entry = 0x001000;
    const prog = Buffer.concat([
      movLImm(7, 0x00ffc000),
      movBImm(8, 1),
      movBStore32(8, 0xff909c),
      movBStore32(8, 0xff909d),
      movBStore32(8, 0xff909e),
      movBStore32(8, 0xff909f),
      movBStore32(8, 0xff90a0),
      exitCodeSeq(0),
    ]);
    const elfBytes = makeElf32H8300Segments(entry, [[entry, prog]]);

    const tmpDir = mkdtempSync(join(tmpdir(), "ft891-elf-observer-"));
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
    const elf = join(tmpDir, "overflow.elf");
    writeFileSync(elf, elfBytes);

    for (const [cap, expectedEmitted, expectedDropped] of [
      [2, 2, 3],
      [0, 0, 5],
      [5, 5, 0],
    ] as const) {
      const watches = join(tmpDir, `w_${cap}.txt`);
      const eventsPath = join(tmpDir, `e_${cap}.ndjson`);
      writeFileSync(
        watches,
        `version 1\nmax_events ${cap}\nwatch dest write 0xff909c 0xff90a1\n`,
        "utf8",
      );
      const res = spawnSync(sim, [
        "--h8300sx",
        "--observe",
        watches,
        "--events",
        eventsPath,
        elf,
      ]);
      assert.equal(res.status, 0, res.stderr.toString("utf8"));
      const [, evs, summary] = parseNdjson(eventsPath);
      assert.equal(evs.length, expectedEmitted);
      assert.equal(summary.events_emitted, expectedEmitted);
      assert.equal(summary.events_matched, 5);
      assert.equal(summary.dropped, expectedDropped);
      assert.equal(summary.overflow, expectedDropped > 0);
      assert.equal(summary.completed, true);
    }
  });

  test("early stops write completed=false with exact stop_reason and exit_code", (t) => {
    const entry = 0x001000;
    const tmpDir = mkdtempSync(join(tmpdir(), "ft891-elf-observer-"));
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
    const watches = join(tmpDir, "watches.txt");
    writeFileSync(watches, "version 1\nwatch origin write 0x001000 0x002000\n", "utf8");

    // 1) --watch-cycles-int trap
    const elfLoop = join(tmpDir, "loop.elf");
    writeFileSync(
      elfLoop,
      makeElf32H8300Segments(entry, [[entry, Buffer.from([0x40, 0xfe])]]), // bra -2
    );
    let evPath = join(tmpDir, "cycles.ndjson");
    let res = spawnSync(sim, [
      "--watch-cycles-int",
      "3",
      "--observe",
      watches,
      "--events",
      evPath,
      elfLoop,
    ]);
    assert.equal(res.status, 5);
    let [, , summary] = parseNdjson(evPath);
    assert.equal(summary.completed, false);
    assert.equal(summary.stop_reason, "watch_cycles");
    assert.equal(summary.exit_code, 5);
    assert.equal(summary.insns, 3);

    // 2) --watch-pc-int trap
    const elfPc = join(tmpDir, "pc.elf");
    writeFileSync(
      elfPc,
      makeElf32H8300Segments(entry, [
        [entry, Buffer.concat([Buffer.from([0x00, 0x00]), exitCodeSeq(0)])],
      ]),
    );
    evPath = join(tmpDir, "pc.ndjson");
    res = spawnSync(sim, [
      "--watch-pc-int",
      "0x1002",
      "--observe",
      watches,
      "--events",
      evPath,
      elfPc,
    ]);
    assert.equal(res.status, 5);
    [, , summary] = parseNdjson(evPath);
    assert.equal(summary.completed, false);
    assert.equal(summary.stop_reason, "watch_pc");
    assert.equal(summary.final_pc, 0x1002);

    // 3) --strict invalid ROM write captures offending write before stopping
    const elfStrict = join(tmpDir, "strict.elf");
    writeFileSync(
      elfStrict,
      makeElf32H8300Segments(entry, [
        [
          entry,
          Buffer.concat([movBImm(8, 0x99), movBStore32(8, 0x001800), exitCodeSeq(0)]),
        ],
      ]),
    );
    evPath = join(tmpDir, "strict.ndjson");
    res = spawnSync(sim, ["--strict", "--observe", watches, "--events", evPath, elfStrict]);
    assert.equal(res.status, 99);
    let evs: ObserverEvent[];
    [, evs, summary] = parseNdjson(evPath);
    assert.equal(summary.completed, false);
    assert.equal(summary.stop_reason, "strict_write");
    assert.equal(summary.exit_code, 99);
    assert.equal(evs.length, 1);
    assert.deepEqual(
      [evs[0].kind, evs[0].pc, evs[0].addr, evs[0].value],
      ["data_write", 0x1002, 0x001800, 0x99],
    );

    // 4) --stack-floor violation
    const elfSp = join(tmpDir, "sp.elf");
    writeFileSync(
      elfSp,
      makeElf32H8300Segments(entry, [
        [entry, Buffer.concat([movLImm(7, 0x00ff3000), exitCodeSeq(0)])],
      ]),
    );
    evPath = join(tmpDir, "sp.ndjson");
    res = spawnSync(sim, [
      "--stack-floor",
      "0xff3004",
      "--observe",
      watches,
      "--events",
      evPath,
      elfSp,
    ]);
    assert.equal(res.status, 99);
    [, , summary] = parseNdjson(evPath);
    assert.equal(summary.completed, false);
    assert.equal(summary.stop_reason, "stack_floor");

    // 5) Unimplemented opcode fault
    const elfFault = join(tmpDir, "fault.elf");
    writeFileSync(
      elfFault,
      makeElf32H8300Segments(entry, [[entry, Buffer.from([0x00, 0x01])]]),
    );
    evPath = join(tmpDir, "fault.ndjson");
    res = spawnSync(sim, ["--observe", watches, "--events", evPath, elfFault]);
    assert.equal(res.status, 99);
    [, , summary] = parseNdjson(evPath);
    assert.equal(summary.completed, false);
    assert.equal(summary.stop_reason, "fault");
  });

  test("malformed CLI combinations and watch configs fail cleanly with exit 2", (t) => {
    const entry = 0x001000;
    const elfBytes = makeElf32H8300Segments(entry, [[entry, exitCodeSeq(0)]]);

    const tmpDir = mkdtempSync(join(tmpdir(), "ft891-elf-observer-"));
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
    const elf = join(tmpDir, "ok.elf");
    const goodW = join(tmpDir, "good.txt");
    const outEv = join(tmpDir, "out.ndjson");
    writeFileSync(elf, elfBytes);
    writeFileSync(goodW, "version 1\n", "utf8");

    // Half-specified observer CLI
    const badCliCases: ReadonlyArray<readonly string[]> = [
      ["--observe", goodW, elf],
      ["--events", outEv, elf],
      ["--observe", goodW, "--observe", goodW, "--events", outEv, elf],
      ["--observe", goodW, "--events", outEv, "--events", outEv, elf],
      ["--observe", join(tmpDir, "missing.txt"), "--events", outEv, elf],
      ["--observe", goodW, "--events", join(tmpDir, "no_dir", "e.ndjson"), elf],
    ];
    for (const args of badCliCases) {
      const res = spawnSync(sim, args);
      assert.equal(
        res.status,
        2,
        `expected exit 2 for ${JSON.stringify(args)}: ${res.stderr.toString("utf8")}`,
      );
    }

    // Malformed watch file contents
    const badSpecs = [
      "", // missing version
      "version 2\n", // unsupported version
      "version 1\nversion 1\n", // duplicate version
      "version 1\nboard dsp\n", // unknown board
      "version 1\nmax_events -1\n", // negative
      "version 1\nmax_events 99999999\n", // exceeds hard cap
      "version 1\nwatch origin write 0x2000 0x1000\n", // lo >= hi
      "version 1\nwatch dest rw 0x0 0x1000001\n", // hi > 24-bit space
      "version 1\nwatch dest bogus 0x1000 0x2000\n", // invalid access kind
      "version 1\nwatch control range 0x1000 0x1000\n", // empty range
      "version 1\nunknown_directive 1\n", // unknown directive
    ];
    for (let idx = 0; idx < badSpecs.length; idx++) {
      const body = badSpecs[idx];
      const badW = join(tmpDir, `bad_${idx}.txt`);
      writeFileSync(badW, body, "utf8");
      const res = spawnSync(sim, ["--observe", badW, "--events", outEv, elf]);
      assert.equal(
        res.status,
        2,
        `expected exit 2 for bad watch spec #${idx} (${JSON.stringify(body)})`,
      );
    }
  });
});
