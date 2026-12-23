import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { decodeUtf8, evidence as validEvidence } from "../tools/firmware-map.ts";
import { checkSource } from "../tools/map-source.ts";

const root = resolve(import.meta.dirname, "..");
const hardwareDir = join(root, "data/hardware");

function readTsv(filename: string, expectedColumns: readonly string[]) {
  const path = join(hardwareDir, filename);
  const raw = readFileSync(path);
  const text = decodeUtf8(raw);
  assert.ok(text.endsWith("\n"), `${filename} must end with LF`);
  assert.ok(!text.includes("\r"), `${filename} must use LF line endings`);
  const lines = text.slice(0, -1).split("\n");
  assert.equal(lines[0], expectedColumns.join("\t"), `${filename}:1 header mismatch`);
  return lines.slice(1).map((line, index) => {
    const fields = line.split("\t");
    assert.equal(
      fields.length,
      expectedColumns.length,
      `${filename}:${index + 2} expected ${expectedColumns.length} tab-separated columns`,
    );
    const row = Object.fromEntries(expectedColumns.map((col, i) => [col, fields[i]]));
    for (const [col, value] of Object.entries(row)) {
      assert.ok(value.length > 0, `${filename}:${index + 2} column ${col} must be non-empty`);
    }
    assert.ok(
      validEvidence.includes(row.evidence),
      `${filename}:${index + 2} invalid evidence ${JSON.stringify(row.evidence)}`,
    );
    checkSource(root, row.source);
    if (row.evidence === "manual") {
      assert.match(row.note, /EH065H90D/, `${filename}:${index + 2} manual row must cite EH065H90D`);
      assert.match(row.note, /pins?\s+\d+/i, `${filename}:${index + 2} manual row must cite IC pin number(s)`);
    } else {
      assert.doesNotMatch(
        row.note,
        /PDF pp?\./i,
        `${filename}:${index + 2} non-manual row must not cite EH065H90D page numbers`,
      );
    }
    if (row.evidence === "cpu") {
      assert.match(
        row.source,
        /^sim\/tests\//,
        `${filename}:${index + 2} cpu row must cite an execution probe under sim/tests/`,
      );
    }
    return row;
  });
}

function mainRegisterNames(): Set<string> {
  const path = join(root, "data/map/MAIN-01-10/registers.tsv");
  const lines = readFileSync(path, "utf8").trimEnd().split("\n").slice(1);
  return new Set(lines.map(line => line.split("\t")[3]));
}

test("data/hardware/main-q1022-outputs.tsv covers MAIN Q1022 GPIO outputs with valid registers and evidence", () => {
  const rows = readTsv("main-q1022-outputs.tsv", [
    "pin", "port_reg", "bit", "boot_ddr", "boot_init",
    "firmware_function", "active_polarity", "evidence", "source", "note",
  ]);
  const regs = mainRegisterNames();
  const seenPins = new Set<string>();
  const validPolarities = new Set(["high", "low", "clock", "data", "mux", "pwm"]);
  const manualPins: string[] = [];

  for (const row of rows) {
    assert.match(row.pin, /^P[0-9A-Z][0-7]$/, `invalid pin ${row.pin}`);
    assert.ok(!seenPins.has(row.pin), `duplicate pin ${row.pin}`);
    seenPins.add(row.pin);
    assert.ok(regs.has(row.port_reg), `unknown register ${row.port_reg} for ${row.pin}`);
    assert.equal(
      row.port_reg,
      `io_p${row.pin[1].toLowerCase()}dr`,
      `pin ${row.pin} port_reg must match its port`,
    );
    assert.match(row.bit, /^[0-7]$/, `invalid bit ${row.bit} for ${row.pin}`);
    assert.equal(row.pin.at(-1), row.bit, `pin ${row.pin} bit suffix must match bit column ${row.bit}`);
    assert.equal(row.boot_ddr, "out", `${row.pin} boot_ddr must be 'out'`);
    assert.match(row.boot_init, /^[01]$/, `${row.pin} boot_init must be 0 or 1`);
    assert.ok(validPolarities.has(row.active_polarity), `invalid active_polarity ${row.active_polarity}`);
    assert.match(row.note, /REJ09B0413-0200/, `${row.pin} must cite REJ09B0413-0200 pin mapping`);
    if (row.evidence === "manual") manualPins.push(row.pin);
  }

  assert.equal(rows.length, 40);
  assert.equal(manualPins.length, 40, "all 40 Q1022 output pins are manual-verified against EH065H90D");
});

test("data/hardware/rf-shift-reg.tsv partitions all 24 shift-register bits without gaps or overlaps", () => {
  const rows = readTsv("rf-shift-reg.tsv", [
    "field", "byte_index", "bits", "boot_init",
    "firmware_function", "active_polarity", "evidence", "source", "note",
  ]);
  const seenFields = new Set<string>();
  const covered = new Set<string>();
  const validPolarities = new Set(["high", "low", "code"]);
  let manualRows = 0;

  for (const row of rows) {
    assert.match(row.field, /^[a-z][a-z0-9_]*$/, `invalid field ${row.field}`);
    assert.ok(!seenFields.has(row.field), `duplicate field ${row.field}`);
    seenFields.add(row.field);
    assert.match(row.byte_index, /^[0-2]$/, `invalid byte_index ${row.byte_index}`);
    assert.equal(row.boot_init, "0", `${row.field} boot_init must be 0`);
    assert.ok(validPolarities.has(row.active_polarity), `invalid active_polarity ${row.active_polarity}`);
    assert.match(row.note, /Q1082 \(BU2152FS/, `${row.field} must cite Q1082 (BU2152FS)`);
    if (row.evidence === "manual") manualRows++;

    const range = /^([0-7])(?::([0-7]))?$/.exec(row.bits);
    assert.ok(range, `invalid bits spec ${row.bits} for ${row.field}`);
    const hi = Number(range[1]);
    const lo = range[2] === undefined ? hi : Number(range[2]);
    assert.ok(hi >= lo, `bits range must be hi:lo for ${row.field}`);
    for (let bit = lo; bit <= hi; bit++) {
      const key = `${row.byte_index}:${bit}`;
      assert.ok(!covered.has(key), `overlapping RF shift-register bit ${key}`);
      covered.add(key);
    }
  }

  assert.equal(covered.size, 24, "RF shift register must cover all 24 bits across bytes 0..2");
  assert.equal(manualRows, rows.length, "all 21 RF shift-register fields are manual-verified against EH065H90D");
});

test("data/hardware/dacs.tsv covers MCU, Audio, and RF DAC channels with honest evidence", () => {
  const rows = readTsv("dacs.tsv", [
    "dac_group", "channel", "bus_select", "boot_init",
    "firmware_function", "active_polarity", "evidence", "source", "note",
  ]);
  const seen = new Set<string>();
  const byGroup = new Map<string, string[]>();
  const validPolarities = new Set(["direct", "inverted"]);
  const manualChannels: string[] = [];

  for (const row of rows) {
    const key = `${row.dac_group}:${row.channel}`;
    assert.ok(!seen.has(key), `duplicate DAC channel ${key}`);
    seen.add(key);
    assert.ok(validPolarities.has(row.active_polarity), `invalid active_polarity ${row.active_polarity}`);
    assert.match(row.boot_init, /^(0x[0-9a-f]{2}|runtime)$/, `invalid boot_init ${row.boot_init}`);
    const list = byGroup.get(row.dac_group) ?? [];
    list.push(row.channel);
    byGroup.set(row.dac_group, list);
    if (row.evidence === "manual") manualChannels.push(key);
  }

  assert.deepEqual(byGroup.get("mcu"), ["DADR0", "DADR1"]);
  assert.deepEqual(byGroup.get("audio_dac"), ["1", "2", "3", "4", "5", "6", "7", "8"]);
  assert.deepEqual(byGroup.get("rf_dac"), ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
  assert.equal(manualChannels.length, 20, "all 20 DAC channels are manual-verified against EH065H90D");
});
