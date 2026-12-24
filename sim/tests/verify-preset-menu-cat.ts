/** Survey and qualify stock menu CAT commands in RadioSim, not on hardware. */

import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  decodeMenuReply,
  encodeMenuSet,
  menuValues,
} from "../../site/web/preset_menu_values.js";
import { readMenus } from "../../tools/panel-ui.ts";
import { RadioSim, SimFaultError } from "../../tools/radiosim.ts";
import { readStockDecoded } from "../../tools/stock-main.ts";

export const EXCLUDED = new Set([
  "05-06",
  "05-07",
  "05-08",
  "05-17",
  "17-01",
  "18-01",
  "18-02",
  "18-03",
]);
export const POWER_ROWS = new Set(["16-01", "16-02", "16-03", "16-04", "16-05", "16-06"]);

export interface MenuValueSpec {
  type: string;
  options?: readonly string[];
  min?: number;
  max?: number;
  step?: number;
  allowed?: readonly number[];
}

export interface MenuRegistryRow {
  read: { command: string };
  value: MenuValueSpec;
}

export interface PresetMenuCodec {
  list(): Readonly<Record<string, MenuRegistryRow>>;
  encode(menuId: string, value: unknown): string | null;
  decode(menuId: string, reply: string): string | number | null;
}

export interface PresetMenuSimLike {
  snapshot(): Uint8Array;
  restore(state: Uint8Array): void;
  cat(command: string, options?: { waitMs?: number }): string;
}

export function readCommand(menuId: string): string {
  return `EX${menuId.replace("-", "")};`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function valueFrame(command: string, frame: string): RegExpExecArray | null {
  const re = new RegExp(`^${escapeRegExp(command.slice(0, -1))}([+-]?)([0-9]{1,4});$`);
  return re.exec(frame);
}

export function bootIdleRx(sim: RadioSim): void {
  sim.bootToOperating();
  sim.stepMs(500);
  for (const [command, expected] of [
    ["AI;", "AI0;"],
    ["TX;", "TX0;"],
  ] as const) {
    if (sim.cat(command) !== expected) {
      throw new Error(`expected idle receive with auto-information off: ${command}`);
    }
  }
}

export function readPowerVariant(sim: Pick<RadioSim, "cat">): string {
  const match = /^JP0891([0-9A-F]{4})([0-9A-F]{4});$/.exec(sim.cat("JP0891;"));
  if (!match || (Number.parseInt(match[1], 16) ^ Number.parseInt(match[2], 16)) !== 0xffff) {
    throw new Error("JP0891 read lacked the expected hex word and complement");
  }
  const bits = Number.parseInt(match[1], 16) & 0x18;
  const variants: Record<number, string> = {
    0x18: "100 W",
    0x00: "50 W",
    0x08: "low power",
    0x10: "low power",
  };
  return variants[bits];
}

export function parseShard(spec: string): [number, number] {
  const match = /^([1-9][0-9]*)\/([1-9][0-9]*)$/.exec(spec);
  if (!match) {
    throw new Error("expected K/N with 1 <= K <= N");
  }
  const index = Number.parseInt(match[1], 10);
  const total = Number.parseInt(match[2], 10);
  if (index > total) {
    throw new Error("expected K/N with 1 <= K <= N");
  }
  return [index, total];
}

export function selectShard(menuIds: readonly string[], shard: [number, number] | null): string[] {
  if (shard === null) return [...menuIds];
  const [index, total] = shard;
  const out: string[] = [];
  for (let i = index - 1; i < menuIds.length; i += total) {
    out.push(menuIds[i]);
  }
  return out;
}

export function surveyReads(
  sim: Pick<RadioSim, "cat">,
  menuIds: readonly string[],
): { ok: boolean; variant: string | null } {
  const shapes = new Map<string, string[]>();
  const failures: string[] = [];
  for (const menuId of menuIds) {
    const command = readCommand(menuId);
    const reply = sim.cat(command);
    const match = valueFrame(command, reply);
    if (match) {
      const signed = match[1].length > 0;
      const width = match[2].length;
      const key = `${signed ? 1 : 0}:${width}`;
      let list = shapes.get(key);
      if (!list) {
        list = [];
        shapes.set(key, list);
      }
      list.push(menuId);
    } else {
      const reason =
        reply === "?;" ? "rejected" : reply === "" ? "no reply" : "unexpected framing";
      failures.push(`${menuId}: ${reason}`);
    }
  }
  let variant: string | null = null;
  try {
    variant = readPowerVariant(sim);
    console.log(`JP0891 read: valid hex and complement, factory variant: ${variant}`);
  } catch (err) {
    failures.push(`power variant: ${err instanceof Error ? err.message : String(err)}`);
  }
  for (const [key, ids] of [...shapes.entries()].sort()) {
    const [signedStr, widthStr] = key.split(":");
    console.log(
      `${signedStr === "1" ? "signed" : "unsigned"} ${widthStr} digit(s), ${ids.length} rows: ${ids.join(", ")}`,
    );
  }
  for (const failure of failures) {
    console.log(failure);
  }
  const framedCount = [...shapes.values()].reduce((acc, arr) => acc + arr.length, 0);
  console.log(`Survey: ${framedCount}/${menuIds.length} framed EX replies`);
  return { ok: failures.length === 0, variant };
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

export function samples(
  spec: MenuValueSpec,
  ceiling: number | null,
): [readonly (string | number)[], readonly unknown[]] {
  if (spec.type === "enum" && ceiling === null) {
    return [spec.options ?? [], [null, "__invalid_option__", 0]];
  }
  if (spec.type !== "integer") {
    throw new Error(`unsupported value definition: ${spec.type}`);
  }
  const lo = spec.min;
  const hi = spec.max;
  const step = spec.step;
  if (
    typeof lo !== "number" ||
    typeof hi !== "number" ||
    typeof step !== "number" ||
    !Number.isInteger(lo) ||
    !Number.isInteger(hi) ||
    !Number.isInteger(step) ||
    !(step > 0 && step <= hi - lo)
  ) {
    throw new Error("expected an integral range with positive step");
  }
  const invalid: unknown[] = [null, String(lo), lo - 1, hi + 1, lo + 0.5];
  if (spec.allowed !== undefined) {
    const allowed = spec.allowed;
    const sortedUnique = [...new Set(allowed)].sort((a, b) => a - b);
    if (
      allowed.length < 2 ||
      allowed[0] !== lo ||
      allowed[allowed.length - 1] !== hi ||
      !allowed.every((v) => typeof v === "number" && Number.isInteger(v)) ||
      sortedUnique.length !== allowed.length ||
      sortedUnique.some((v, i) => v !== allowed[i]) ||
      ceiling !== null
    ) {
      throw new Error("expected ordered explicit values with matching bounds");
    }
    const valid: number[] = [lo, allowed[1], hi];
    let spacing = step;
    for (let i = 0; i + 1 < allowed.length; i++) {
      const left = allowed[i];
      const right = allowed[i + 1];
      if (right - left !== spacing) {
        valid.push(left, right);
        spacing = right - left;
        if (spacing > 1) invalid.push(left + 1);
      }
    }
    if (allowed[1] > lo + 1) invalid.push(lo + 1);
    return [unique(valid), unique(invalid)];
  }
  if (step > 1) invalid.push(lo + 1);
  const upper = ceiling !== null ? Math.min(hi, ceiling) : hi;
  if (!(lo < upper && (upper - lo) % step === 0)) {
    throw new Error("test ceiling is not an attainable menu value");
  }
  const valid: number[] = [lo, lo + step, upper];
  if (lo < 0 && upper > 0 && -lo % step === 0) {
    valid.push(0);
  }
  return [unique(valid), invalid];
}

function exactValue(actual: unknown, expected: unknown): boolean {
  return typeof actual === typeof expected && actual === expected;
}

function setFrame(codec: PresetMenuCodec, menuId: string, command: string, value: unknown): string {
  const frame = codec.encode(menuId, value);
  if (typeof frame !== "string" || !valueFrame(command, frame)) {
    throw new Error(`codec did not emit one valid-looking EX Set for ${JSON.stringify(value)}`);
  }
  return frame;
}

function setAndRead(
  sim: PresetMenuSimLike,
  codec: PresetMenuCodec,
  menuId: string,
  command: string,
  frame: string,
  expected: unknown,
): { readReply: string; errors: string[] } {
  const setReply = sim.cat(frame, { waitMs: 500 });
  const readReply = sim.cat(command);
  const errors: string[] = [];
  if (setReply) {
    errors.push(setReply === "?;" ? "Set rejected (?;)" : "unexpected Set response");
  }
  if (!valueFrame(command, readReply)) {
    errors.push("fresh Read lacked one matching EX value frame");
  } else {
    const actual = codec.decode(menuId, readReply);
    if (!exactValue(actual, expected)) {
      errors.push(
        `fresh Read decoded ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
  if (sim.cat("TX;") !== "TX0;") {
    errors.push("radio did not remain in receive");
  }
  return { readReply, errors };
}

export function qualifyRow(
  sim: PresetMenuSimLike,
  codec: PresetMenuCodec,
  menuId: string,
  row: MenuRegistryRow,
  ceiling: number | null,
): { errors: string[]; changed: number } {
  const command = readCommand(menuId);
  if (row.read.command !== command) {
    throw new Error("registry Read command does not match the stock key");
  }
  const [candidates, invalid] = samples(row.value, ceiling);
  const errors: string[] = [];
  for (const value of invalid) {
    if (codec.encode(menuId, value) !== null) {
      errors.push(`codec accepted invalid input ${JSON.stringify(value)}`);
    }
  }
  const originalReply = sim.cat(command);
  if (!valueFrame(command, originalReply)) {
    return { errors: [...errors, "original Read lacked one matching EX value frame"], changed: 0 };
  }
  const original = codec.decode(menuId, originalReply);
  if (typeof original !== "string" && (typeof original !== "number" || !Number.isInteger(original))) {
    return { errors: [...errors, "original Read did not decode to a preset value"], changed: 0 };
  }
  if (ceiling !== null && !(typeof original === "number" && original <= ceiling)) {
    return {
      errors: [...errors, "original Read is outside the test variant's power limit"],
      changed: 0,
    };
  }
  const restore = setFrame(codec, menuId, command, original);
  let changed = 0;
  for (const value of candidates) {
    if (exactValue(value, original)) continue;
    let frame: string;
    try {
      frame = setFrame(codec, menuId, command, value);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
      continue;
    }
    if (frame === restore) {
      errors.push(`codec encoded ${JSON.stringify(value)} as the original value`);
      continue;
    }
    const { readReply, errors: changeErrors } = setAndRead(
      sim,
      codec,
      menuId,
      command,
      frame,
      value,
    );
    if (readReply === originalReply) {
      changeErrors.push("fresh Read is byte-for-byte the original value");
    }
    const { readReply: restoredReply, errors: restoreErrors } = setAndRead(
      sim,
      codec,
      menuId,
      command,
      restore,
      original,
    );
    if (restoredReply !== originalReply) {
      restoreErrors.push("fresh Read does not match the original frame");
    }
    for (const e of changeErrors) errors.push(`change to ${JSON.stringify(value)}: ${e}`);
    for (const e of restoreErrors) errors.push(`restore after ${JSON.stringify(value)}: ${e}`);
    if (restoreErrors.length > 0) break;
    if (changeErrors.length === 0) changed++;
  }
  if (changed === 0) {
    errors.push("no different value completed a verified round trip");
  }
  return { errors, changed };
}

export function qualifyRegistry(
  sim: PresetMenuSimLike,
  baseline: Uint8Array,
  allMenuIds: readonly string[],
  targetIds: readonly string[],
  variant: string | null,
  codec: PresetMenuCodec,
): boolean {
  const registry = codec.list();
  const allSet = new Set(allMenuIds);
  let runOk = true;
  for (const menuId of Object.keys(registry)
    .filter((id) => !allSet.has(id))
    .sort()) {
    console.log(`${menuId}: unexpected registry row (not sent)`);
    runOk = false;
  }
  for (const menuId of [...EXCLUDED, "00-00", "bogus"].sort()) {
    if ([0, "OFF"].some((v) => codec.encode(menuId, v) !== null)) {
      console.log(`${menuId}: codec accepted excluded or unknown key (not sent)`);
      runOk = false;
    }
  }

  let passed = 0;
  let totalChanges = 0;
  for (const menuId of targetIds) {
    if (!Object.hasOwn(registry, menuId)) {
      console.log(`${menuId}: missing from production menuValues`);
      continue;
    }
    let ceiling: number | null = null;
    if (POWER_ROWS.has(menuId)) {
      if (variant !== "50 W") {
        console.log(`${menuId}: power samples need the verified 50 W factory variant`);
        continue;
      }
      ceiling = menuId === "16-02" || menuId === "16-05" ? 40 : 50;
    }
    try {
      sim.restore(baseline);
      const { errors, changed } = qualifyRow(sim, codec, menuId, registry[menuId], ceiling);
      for (const e of errors) console.log(`${menuId}: ${e}`);
      if (errors.length === 0) passed++;
      totalChanges += changed;
    } catch (err) {
      if (err instanceof SimFaultError || err instanceof Error) {
        console.log(`${menuId}: ${err.message}`);
        continue;
      }
      throw err;
    }
  }
  console.log(
    `Round trips: ${passed}/${targetIds.length} rows passed, ${totalChanges} changed/restored values verified`,
  );
  return runOk && passed === targetIds.length;
}

const productionCodec: PresetMenuCodec = {
  list: () => menuValues as unknown as Readonly<Record<string, MenuRegistryRow>>,
  encode: (menuId, value) => encodeMenuSet(menuId, value as string | number),
  decode: (menuId, reply) => decodeMenuReply(menuId, reply),
};

export function main(argv: readonly string[] = process.argv.slice(2)): number {
  let decoded: string | null = null;
  let survey = false;
  let shard: [number, number] | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--survey") {
      survey = true;
    } else if (arg === "--shard") {
      if (i + 1 >= argv.length) throw new Error("missing value for --shard");
      shard = parseShard(argv[++i]);
    } else if (arg === "-h" || arg === "--help") {
      console.log("usage: node sim/tests/verify-preset-menu-cat.ts DECODED_DIR [--survey] [--shard K/N]");
      return 0;
    } else if (!arg.startsWith("-") && decoded === null) {
      decoded = arg;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!decoded) {
    throw new Error("missing required DECODED_DIR argument");
  }

  const mainImage = readStockDecoded(join(decoded, "AH065_M_V0110.bin"), "MAIN");
  const panelImage = readStockDecoded(join(decoded, "AH065_P_V0101.bin"), "PANEL");
  const stockIds = new Set(readMenus(mainImage).map((row) => row.number));
  for (const ex of EXCLUDED) {
    if (!stockIds.has(ex)) {
      throw new Error("expected 151 eligible stock menu rows and eight exclusions");
    }
  }
  const menuIds = [...stockIds].filter((id) => !EXCLUDED.has(id)).sort();
  if (menuIds.length !== 151) {
    throw new Error("expected 151 eligible stock menu rows and eight exclusions");
  }
  const targetIds = selectShard(menuIds, shard);

  using sim = new RadioSim(mainImage, panelImage);
  bootIdleRx(sim);
  const baseline = sim.snapshot();
  if (survey) {
    const { ok } = surveyReads(sim, targetIds);
    return ok ? 0 : 1;
  }
  let readsOk: boolean;
  let variant: string | null;
  if (shard === null || shard[0] === 1) {
    ({ ok: readsOk, variant } = surveyReads(sim, menuIds));
  } else {
    try {
      variant = readPowerVariant(sim);
      readsOk = true;
    } catch (err) {
      console.log(`power variant: ${err instanceof Error ? err.message : String(err)}`);
      readsOk = false;
      variant = null;
    }
  }
  const writesOk = qualifyRegistry(sim, baseline, menuIds, targetIds, variant, productionCodec);
  return readsOk && writesOk ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  }
}
