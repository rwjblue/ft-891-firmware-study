import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { boardTsv, mapTsv, readRegisters } from "../tools/h8sx1653-registers.ts";

const header = "address\tbits\tabbreviation\tmodule\tregister";

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "h8sx1653-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "registers.tsv");
  return (data: string | Buffer) => {
    writeFileSync(path, data);
    return readRegisters(path);
  };
}

test("duplicate abbreviations use module families, then addresses for remaining collisions", t => {
  const read = fixture(t);
  const registers = read(`${header}
0xffea01\t8\tEX\tTEST_0\tExample one
0xffea02\t8\tEX\tTEST_0\tExample one alias
0xffea03\t8\tEX\tOTHER_0\tExample two
0xffea04\t8\tEx\tI/O port_12\tExample three
`);
  const rows = mapTsv(registers).trimEnd().split("\n").slice(1).map(line => line.split("\t"));
  assert.deepEqual(rows.map(row => row[3]), ["io_test_ex_ffea01", "io_test_ex_ffea02", "io_other_ex", "io_i_o_port_ex"]);
  for (const [, size, kind, , evidence] of rows) assert.deepEqual([size, kind, evidence], ["1", "io", "manual"]);
  assert.equal(rows[0].at(-1), "Example one (TEST_0).");
});

test("both checked-in board tables match the shared H8SX/1653 source byte for byte", () => {
  assert.equal(readRegisters().length, 370);
  const expected = Buffer.from(boardTsv());
  for (const board of ["MAIN-01-10", "PANEL-01-01"]) {
    const path = resolve(import.meta.dirname, "../data/map", board, "registers.tsv");
    assert.ok(readFileSync(path).equals(expected), `${path} differs from the shared register source`);
  }
});

test("watchdog word-write aliases precede and preserve the byte registers", () => {
  const watchdog = boardTsv().split("\n").slice(1).map(line => line.split("\t"))
    .filter(([address]) => Number(address) >= 0xffffa4 && Number(address) <= 0xffffa7)
    .map(([address, size, , name]) => [address, size, name]);
  assert.deepEqual(watchdog, [
    ["0xffffa4", "2", "io_wdt_tcnt_tcsr_write"],
    ["0xffffa4", "1", "io_tcsr"],
    ["0xffffa5", "1", "io_tcnt"],
    ["0xffffa6", "2", "io_wdt_rstcsr_write"],
    ["0xffffa7", "1", "io_rstcsr"],
  ]);
});

test("registers can be adjacent and fill either I/O range through its last byte", t => {
  const read = fixture(t);
  const registers = read(`${header}\r\nFFEA00\t8\tA\tT\tFirst\r0Xff_fe_fe\t１６\tB\tT\tWord\n`
    + "0xffff20\t32\tC\tT\tLong\n0xffff24\t8\tD\tT\tAdjacent\n0xffffff\t8\tE\tT\tLast");
  assert.deepEqual(registers.map(({ address, bits }) => [address, bits]), [
    [0xffea00, 8], [0xfffefe, 16], [0xffff20, 32], [0xffff24, 8], [0xffffff, 8],
  ]);
});

test("register validation rejects invalid fields, crossing a boundary, overlap and unsorted input", t => {
  const read = fixture(t);
  const valid = "0xffea01\t8\tEX\tTEST\tExample";
  for (const row of [
    valid.replace("\t8\t", "\t24\t"), valid.replace("EX", "1X"), valid.replace("EX", "E-X"),
    valid.replace("TEST", ""), valid.replace("Example", ""),
    valid.replace("ffea01", "ffe9ff"), valid.replace("ffea01", "ffff1f"),
    "0xfffeff\t16\tEX\tTEST\tWord", "0xfffffd\t32\tEX\tTEST\tLong",
    `0xffea00\t16\tA\tTEST\tWord\n${valid}`, `0xffea02\t8\tA\tTEST\tLater\n${valid}`,
  ]) {
    assert.throws(() => read(`${header}\n${row}\n`), /invalid, overlapping or unsorted register/, row);
  }
});

test("register reader rejects malformed TSV and partial integers", t => {
  const read = fixture(t);
  assert.throws(() => read("\ufeff" + header), /invalid register header/);
  assert.throws(() => read(Buffer.from([0xff])), /can't decode/);
  for (const line of ["", "0xffea00\t8\tA\tTEST", "0xffea00\t8\tA\tTEST\tFirst\textra"]) {
    assert.throws(() => read(`${header}\n${line}\n`), /:2: expected 5 tab-separated columns/);
  }
  assert.throws(() => read(`${header}\n0xffea00z\t8\tA\tTEST\tFirst`), /:2: invalid base 16 integer/);
  for (const bits of ["8.0", "\u{11de8}"]) {
    assert.throws(() => read(`${header}\n0xffea00\t${bits}\tA\tTEST\tFirst`), /:2: invalid base 10 integer/);
  }
});
