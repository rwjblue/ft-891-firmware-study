/** Offline validators for FT-891 button presets and individual FK frames. */

import { closeSync, openSync, readFileSync, readSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { parseToml } from "./toml.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const DATA = join(ROOT, "data/configuration/v1");

interface BankSchema {
  propertyNames: { enum: string[] };
}

interface PresetSchema {
  $id: string;
  required: string[];
  properties: {
    configuration: {
      properties: Record<string, BankSchema>;
    };
  };
}

export const SCHEMA: PresetSchema = JSON.parse(
  readFileSync(join(ROOT, "site/web/schemas/ft-891-preset-v1.json"), "utf8"),
);
export const BANKS = SCHEMA.properties.configuration.properties;
export const MAX_FILE = 16384;
export const MAX_REQUEST = 46;
export const MAX_REPLY = 56;

export class VersionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VersionError";
  }
}

export class StockRejection extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StockRejection";
  }
}

export function actionKey(kind: string, id: string): string {
  return `${kind}\0${id}`;
}

export function destKey(resource: string, slot: string): string {
  return `${resource},${slot}`;
}

export class Catalog {
  readonly resources: Record<string, string>;
  readonly actions: ReadonlyMap<string, string>;
  readonly favExcluded: ReadonlySet<string>;
  readonly offlineAssignable: Record<string, boolean>;
  private readonly validValues: ReadonlySet<string>;

  constructor(
    resources: Record<string, string>,
    actions: ReadonlyMap<string, string>,
    favExcluded: ReadonlySet<string>,
    offlineAssignable: Record<string, boolean>,
  ) {
    this.resources = resources;
    this.actions = actions;
    this.favExcluded = favExcluded;
    this.offlineAssignable = offlineAssignable;
    this.validValues = new Set(actions.values());
  }

  checkBinding(resource: string, value: string): void {
    if (!this.validValues.has(value) || (resource === "FAV" && this.favExcluded.has(value))) {
      throw new Error(`invalid binding: ${value}`);
    }
  }
}

export interface ManifestAction {
  type: string;
  id: string;
  label?: string;
  assignable?: unknown;
}

export interface Manifest {
  resources: Record<string, string>;
  stock: {
    menu_counts: number[];
    functions: Record<string, number>;
    fav_excluded: number[];
  };
  actions?: ManifestAction[];
}

export function registry(manifest: Manifest): Catalog {
  const stock = manifest.stock;
  const actions = new Map<string, string>();
  for (let i = 0; i < stock.menu_counts.length; i++) {
    const section = i + 1;
    const count = stock.menu_counts[i];
    const secStr = String(section).padStart(2, "0");
    for (let row = 1; row <= count; row++) {
      const rowStr = String(row).padStart(2, "0");
      actions.set(actionKey("menu", `${secStr}-${rowStr}`), `MENU:${secStr}${rowStr}`);
    }
  }
  for (const [name, code] of Object.entries(stock.functions)) {
    actions.set(actionKey("function", name), `FUNC:${String(code).padStart(2, "0")}`);
  }
  const excluded = new Set(stock.fav_excluded.map(n => `FUNC:${String(n).padStart(2, "0")}`));
  const offline: Record<string, boolean> = {};
  for (const entry of manifest.actions ?? []) {
    const { type: kind, id: key } = entry;
    const allowed = entry.assignable ?? false;
    if (
      (kind !== "tool" && kind !== "page") ||
      !/^[A-Z][A-Z0-9]{0,17}$/.test(key) ||
      actions.has(actionKey(kind, key)) ||
      typeof allowed !== "boolean"
    ) {
      throw new Error(`invalid or duplicate declaration: ${kind}:${key}`);
    }
    const token = `${kind.toUpperCase()}:${key}`;
    actions.set(actionKey(kind, key), token);
    offline[token] = allowed;
  }
  return new Catalog(manifest.resources, actions, excluded, offline);
}

export const EXAMPLE: Catalog = registry(
  parseToml(readFileSync(join(DATA, "actions.toml"), "utf8")) as unknown as Manifest,
);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export interface PresetOptions {
  decodeV1?: (doc: Record<string, unknown>, catalog: Catalog) => Record<string, string>;
}

/** Parse the JSON envelope before handing any fields to the v1 decoder. */
export function preset(
  raw: Uint8Array,
  catalog: Catalog,
  options: PresetOptions = {},
): Record<string, string> {
  if (raw.byteLength > MAX_FILE) {
    throw new Error("oversized preset");
  }
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(raw);
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (err) {
    if (err instanceof RangeError) {
      throw new Error("excessive nesting");
    }
    throw new Error((err as Error).message);
  }

  // Native JSON.parse has validated syntax. Every colon outside a string introduced
  // one object member; fewer surviving keys means a duplicate key was overwritten
  // (including escaped aliases like "id" vs "\u0069d" or shadowed subtrees).
  let members = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === "\\") i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ":") members++;
  }
  const stack: unknown[] = [doc];
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value === "string") {
      if (!value.isWellFormed()) throw new Error("invalid Unicode surrogate");
    } else if (Array.isArray(value)) {
      for (const item of value) stack.push(item);
    } else if (isPlainObject(value)) {
      const keys = Object.keys(value);
      members -= keys.length;
      for (const key of keys) {
        stack.push(key);
        stack.push(value[key]);
      }
    }
  }
  if (members !== 0) {
    throw new Error("duplicate key in preset JSON");
  }

  const version =
    isPlainObject(doc) && Object.hasOwn(doc, "protocolVersion")
      ? doc.protocolVersion
      : undefined;
  if (typeof version !== "number" || version !== 1) {
    throw new VersionError("unsupported protocolVersion");
  }
  const decode = options.decodeV1 ?? bindingsV1;
  return decode(doc as Record<string, unknown>, catalog);
}

export function bindingsV1(
  doc: Record<string, unknown>,
  catalog: Catalog,
): Record<string, string> {
  const copy: Record<string, unknown> = { ...doc };
  const schemaUrl = Object.hasOwn(copy, "$schema") ? copy.$schema : SCHEMA.$id;
  delete copy.$schema;
  if (schemaUrl !== SCHEMA.$id) {
    throw new Error("wrong preset schema");
  }
  const required = new Set(SCHEMA.required);
  const docKeys = Object.keys(copy);
  if (
    docKeys.length !== required.size ||
    !docKeys.every(k => required.has(k)) ||
    copy.radio !== "FT-891"
  ) {
    throw new Error("unexpected fields or radio");
  }
  const name = copy.name;
  if (typeof name !== "string") {
    throw new Error("invalid name");
  }
  const scalarLen = [...name].length;
  if (scalarLen < 1 || scalarLen > 80) {
    throw new Error("invalid name");
  }
  const config = copy.configuration;
  if (!isPlainObject(config) || Object.keys(config).length === 0) {
    throw new Error("empty configuration");
  }
  if (
    Object.hasOwn(config, "plain") &&
    (Object.hasOwn(config, "pages") || Object.hasOwn(config, "modes"))
  ) {
    throw new Error("conflicting plain key layouts");
  }
  const bindings: Record<string, string> = {};
  for (const [section, entries] of Object.entries(config)) {
    if (
      !Object.hasOwn(BANKS, section) ||
      !isPlainObject(entries) ||
      Object.keys(entries).length === 0
    ) {
      throw new Error(`unknown or empty bank: ${section}`);
    }
    const allowedSlots = BANKS[section].propertyNames.enum;
    for (const [slot, action] of Object.entries(entries)) {
      if (!allowedSlots.includes(slot)) {
        throw new Error(`unknown slot: ${slot}`);
      }
      if (section === "pages" && Object.hasOwn(config, "modes") && slot.startsWith("P1")) {
        throw new Error("page 1 is owned by modes");
      }
      if (!isPlainObject(action)) {
        throw new Error("expected one action");
      }
      const actionKeys = Object.keys(action);
      if (
        actionKeys.length !== 2 ||
        !Object.hasOwn(action, "type") ||
        !Object.hasOwn(action, "id")
      ) {
        throw new Error("expected one action");
      }
      const kind = action.type;
      const key = action.id;
      if (
        typeof kind !== "string" ||
        typeof key !== "string" ||
        !catalog.actions.has(actionKey(kind, key))
      ) {
        throw new Error("unknown action");
      }
      const resource = catalog.resources[section];
      const value = catalog.actions.get(actionKey(kind, key))!;
      catalog.checkBinding(resource, value);
      bindings[destKey(resource, slot)] = value;
    }
  }
  return bindings;
}

// The wire grammar does not depend on this client's installed tools.
const RESOURCE = "[A-Z][A-Z0-9]{0,7}";
const DEST = `${RESOURCE},[A-Z][A-Z0-9]{0,5}`;
const DYNAMIC = "(?:PAGE|TOOL):[A-Z][A-Z0-9]{0,17}";
const VALUE = `(?:MENU:[0-9]{4}|FUNC:[0-9]{2}|${DYNAMIC})`;

const REQUEST_RE: Record<string, RegExp> = {
  C: /^[0-9]{2}$/,
  A: new RegExp(`^${DEST},[0-9]{3}$`),
  Q: new RegExp(`^${DEST},${VALUE}$`),
  R: new RegExp(`^${DEST}$`),
  W: new RegExp(`^${DEST},${VALUE}$`),
};

const REPLY_RE: Record<string, RegExp> = {
  C: new RegExp(`^[0-9]{2},(?:END|${RESOURCE},[0-9A-F]{3},[0-9]{2})$`),
  A: new RegExp(`^${DEST},[0-9]{3},(?:END|${DYNAMIC},[YN],[0-9]{3})$`),
  Q: new RegExp(`^${DEST},${VALUE},[YN]$`),
  V: new RegExp(`^${DEST},${VALUE}$`),
  E: /^(?:VERSION|FORMAT|RESOURCE|SLOT|CURSOR|VALUE|BUSY|SAVE)$/,
};

function decodeAscii(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x80) throw new Error("non-ASCII byte in FK frame");
    out += String.fromCharCode(b);
  }
  return out;
}

export function parsePayload(raw: Uint8Array, reply: boolean): string[] {
  const grammar = reply ? REPLY_RE : REQUEST_RE;
  const maxLen = reply ? MAX_REPLY : MAX_REQUEST;
  if (raw.length > maxLen || raw.length === 0 || raw[raw.length - 1] !== 0x3b) {
    throw new Error("oversized or unterminated frame");
  }
  const inner = decodeAscii(raw.subarray(4, raw.length - 1));
  const comma = inner.indexOf(",");
  const op = comma === -1 ? inner : inner.slice(0, comma);
  const fields = comma === -1 ? "" : inner.slice(comma + 1);
  const pattern = Object.hasOwn(grammar, op) ? grammar[op] : undefined;
  if (!pattern || !pattern.test(fields)) {
    throw new Error("invalid frame");
  }
  return [op, ...fields.split(",")];
}

export interface FrameOptions {
  reply: boolean;
  parsePayloadFn?: (raw: Uint8Array, reply: boolean) => string[];
}

/** Validate canonical sender spelling, not the stock ISR's case-folded copy. */
export function frame(raw: Uint8Array, options: FrameOptions): string[] {
  const { reply, parsePayloadFn = parsePayload } = options;
  if (reply && raw.length === 2 && raw[0] === 0x3f && raw[1] === 0x3b) {
    throw new StockRejection("stock CAT rejection");
  }
  if (raw.length < 2 || raw[0] !== 0x46 || raw[1] !== 0x4b) {
    throw new Error("expected an FK frame");
  }
  if (raw.length < 4 || raw[2] !== 0x30 || raw[3] !== 0x31) {
    throw new VersionError("expected FK01");
  }
  return parsePayloadFn(raw, reply);
}

/** Validate the reply to a single outstanding request, including cursor progress. */
export function match(request: Uint8Array, response: Uint8Array): string[] {
  const [op, ...args] = frame(request, { reply: false });
  const result = frame(response, { reply: true });
  if (result[0] === "E") {
    throw new Error(result[1]);
  }
  const expectedOp = op === "R" || op === "W" ? "V" : op;
  const expectedPrefix = [expectedOp, ...args];
  if (
    result.length < expectedPrefix.length ||
    !expectedPrefix.every((item, idx) => result[idx] === item)
  ) {
    throw new Error("wrong reply, destination, value or cursor");
  }
  if (
    (op === "C" || op === "A") &&
    result[result.length - 1] !== "END" &&
    Number.parseInt(result[result.length - 1], 10) !==
      Number.parseInt(args[args.length - 1], 10) + 1
  ) {
    throw new Error("cursor did not advance by one");
  }
  return result;
}

/** C returns resource masks; A,res,slot returns dynamic actions with 1=Y, 0=N. */
export function discover(request: string, replies: readonly Uint8Array[]): Record<string, number> {
  let cursor = request === "C" ? "00" : "000";
  const entries: Record<string, number> = {};
  for (let index = 0; index < replies.length; index++) {
    const reqBytes = Buffer.from(`FK01${request},${cursor};`, "ascii");
    const row = match(reqBytes, replies[index]);
    if (row[row.length - 1] === "END") {
      if (index + 1 !== replies.length) {
        throw new Error("trailing rows");
      }
      return entries;
    }
    const key = row[row.length - 3];
    const field = row[row.length - 2];
    if (Object.hasOwn(entries, key)) {
      throw new Error("duplicate listing");
    }
    if (request === "C") {
      const mask = Number.parseInt(field, 16);
      if (!mask) {
        throw new Error("empty resource");
      }
      entries[key] = mask;
    } else {
      entries[key] = field === "Y" ? 1 : 0;
    }
    cursor = row[row.length - 1];
  }
  throw new Error("incomplete discovery");
}

function asciiCmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Propose a diff from complete Q and R replies keyed by "RESOURCE,SLOT". No I/O. */
export function plan(
  bindings: Record<string, string>,
  resources: Record<string, number>,
  probes: Record<string, Uint8Array>,
  reads: Record<string, Uint8Array>,
  catalog: Catalog,
): Buffer[] {
  const slots: Record<string, string[]> = {};
  for (const [name, bank] of Object.entries(BANKS)) {
    slots[catalog.resources[name]] = bank.propertyNames.enum;
  }
  const sortedEntries = Object.entries(bindings)
    .map(([dest, value]) => {
      const comma = dest.indexOf(",");
      if (comma === -1) throw new Error(`invalid destination key: ${dest}`);
      return { dest, resource: dest.slice(0, comma), slot: dest.slice(comma + 1), value };
    })
    .sort((a, b) => asciiCmp(a.resource, b.resource) || asciiCmp(a.slot, b.slot));

  const writes: Buffer[] = [];
  for (const { dest, resource, slot, value } of sortedEntries) {
    const resourceSlots = Object.hasOwn(slots, resource) ? slots[resource] : undefined;
    const slotIndex = resourceSlots ? resourceSlots.indexOf(slot) : -1;
    const mask = Object.hasOwn(resources, resource) ? resources[resource] : 0;
    if (slotIndex === -1 || (mask & (1 << slotIndex)) === 0) {
      throw new Error(`missing destination: (${resource}, ${slot})`);
    }
    catalog.checkBinding(resource, value);
    const target = `${resource},${slot}`;
    const change = `${target},${value};`;
    const probeReply = Object.hasOwn(probes, dest) ? probes[dest] : Buffer.alloc(0);
    const probeMatch = match(Buffer.from(`FK01Q,${change}`, "ascii"), probeReply);
    if (probeMatch[probeMatch.length - 1] !== "Y") {
      throw new Error(`cannot assign ${value} to (${resource}, ${slot})`);
    }
    const readReply = Object.hasOwn(reads, dest) ? reads[dest] : Buffer.alloc(0);
    const readMatch = match(Buffer.from(`FK01R,${target};`, "ascii"), readReply);
    const current = readMatch[readMatch.length - 1];
    if (value !== current) {
      writes.push(Buffer.from(`FK01W,${change}`, "ascii"));
    }
  }
  return writes;
}

function readBounded(path: string, limit: number): Buffer {
  const buf = Buffer.alloc(limit);
  const fd = openSync(path, "r");
  let offset = 0;
  try {
    while (offset < limit) {
      const n = readSync(fd, buf, offset, limit - offset, null);
      if (n === 0) break;
      offset += n;
    }
  } finally {
    closeSync(fd);
  }
  return buf.subarray(0, offset);
}

export function main(argv: string[] = process.argv.slice(2)): number {
  let values: { help?: boolean };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { help: { type: "boolean", short: "h" } },
    }));
  } catch (err) {
    process.stderr.write(`configuration: ${(err as Error).message}\n`);
    return 2;
  }
  if (values.help) {
    process.stdout.write(
      "Usage: node tools/configuration.ts <preset|request|reply> <input>\n",
    );
    return 0;
  }
  if (positionals.length !== 2) {
    process.stderr.write("configuration: expected <preset|request|reply> <input>\n");
    return 2;
  }
  const [kind, input] = positionals;
  if (kind !== "preset" && kind !== "request" && kind !== "reply") {
    process.stderr.write(`configuration: invalid kind '${kind}' (expected preset, request, or reply)\n`);
    return 2;
  }
  try {
    if (kind === "preset") {
      const bindings = preset(readBounded(input, MAX_FILE + 1), EXAMPLE);
      const sorted = Object.entries(bindings).sort(([a], [b]) => {
        const [ra, sa] = a.split(",", 2);
        const [rb, sb] = b.split(",", 2);
        return asciiCmp(ra, rb) || asciiCmp(sa, sb);
      });
      for (const [dest, value] of sorted) {
        process.stdout.write(`${dest} = ${value}\n`);
      }
    } else {
      const fields = frame(Buffer.from(input, "utf8"), { reply: kind === "reply" });
      process.stdout.write(`${fields.join(",")}\n`);
    }
    return 0;
  } catch (err) {
    process.stderr.write(`configuration: ${(err as Error).message}\n`);
    return 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = main();
}
