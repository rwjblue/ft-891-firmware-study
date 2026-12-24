/** CPU-only reconstruction of the second logo presentation. Never encode an SFL. */

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { compileC, ROOT, runChecked } from "../h8cc.ts";
import { compareStock, digest, sections, type Section } from "./splashproof.ts";
import type { SplashEvent } from "./splashsim.ts";

export const START = 0x21c4;
export const END = 0x2292;
export const SIZE = 184;
export const SHA = "94d1effcc4432e8a430750074c5d8891a46bb52ca1ee84aa34bc41d89c57d01d";
export const UNIT = "c/panel_legend_h8.c";
export const HEADER = "c/panel_splash.h";
export const LINKER = "c/panel_legend_h8.x";
export const RAM_START = 0xff2002;
export const RAM_SIZE = 0x9fde;

export const ROM: Record<string, readonly [number, number, number]> = {
  ".before_legend": [0x1a00, START, 0],
  ".after_legend": [END, 0x5a72, 0],
  ".render_tables": [0x5b88, 0x7c72, 0],
  ".copy_helper": [0x7e22, 0x7e46, 0],
  ".finish_message": [0x8114, 0x8132, 0],
  ".message_caller": [0x8f92, 0x8fb0, 0],
  ".art_tables": [0x96a0, 0x60000, 0],
};

function requireOk(ok: boolean, msg: string): void {
  if (!ok) throw new Error(msg);
}

export function build(
  t: string,
  b: string,
  docker: string | null | undefined,
): { stage: Section; report: Record<string, unknown> } {
  const root = join(t, "legend-source");
  const hashes: Record<string, string> = {};
  for (const name of [UNIT, HEADER, LINKER]) {
    const data = readFileSync(join(ROOT, name));
    const dest = join(root, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, data);
    hashes[name] = digest(data);
  }
  const obj = join(t, "legend.o");
  compileC(UNIT, obj, b, docker, { root, headers: [HEADER] });
  const objSha = digest(readFileSync(obj));
  runChecked(
    [
      join(b, "h8300-elf-ld"),
      "-m",
      "h8300sxelf",
      "--relax",
      "-Map",
      "legend.map",
      "-T",
      join(root, LINKER),
      "-o",
      "legend.elf",
      basename(obj),
    ],
    { cwd: t },
  );
  const parts = sections(b, join(t, "legend.elf"));
  const mapText = readFileSync(join(t, "legend.map"), "utf8");
  const rows: Array<[number, number]> = [];
  for (const m of mapText.matchAll(
    /^\s+\.legend\s+(0x[\da-f]+)\s+(0x[\da-f]+)\s+legend\.o[ \t]*$/gm,
  )) {
    rows.push([Number.parseInt(m[1], 16), Number.parseInt(m[2], 16)]);
  }
  const partKeys = Object.keys(parts);
  requireOk(
    partKeys.length === 1 &&
      partKeys[0] === ".legend" &&
      rows.length === 1 &&
      rows[0][0] === START &&
      rows[0][1] === SIZE,
    "unexpected legend object contribution",
  );
  const stage = parts[".legend"];
  requireOk(
    stage.address === START &&
      stage.data.length === SIZE &&
      digest(stage.data) === SHA &&
      digest(readFileSync(obj)) === objSha,
    "unexpected linked text preparation",
  );
  return {
    stage,
    report: {
      sources: hashes,
      object_sha256: objSha,
      stage_sha256: SHA,
      bytes: SIZE,
    },
  };
}

export type LegendCase = [Buffer, number, number, number];

export function cases(): LegendCase[] {
  const result: LegendCase[] = [];
  const sample = Buffer.from("A BCD7WXYZ", "ascii");
  // Exercise every registered-name length, both kinds of trailing padding,
  // each BCD nibble value and both branches of the stock hold selection.
  for (let n = 0; n < 32; n++) {
    const length = n % 11;
    const text = Buffer.from(sample.subarray(0, length));
    if (text.length > 0 && text[text.length - 1] === 32) {
      text[text.length - 1] = "Z".charCodeAt(0);
    }
    const padded = Buffer.alloc(10, n & 1 ? 0 : 0x20);
    text.copy(padded, 0);
    result.push([
      padded,
      n & 15,
      (n & 15) * 16 + (15 - (n % 16)),
      (n & 15) + (n >= 16 ? 128 : 0),
    ]);
  }
  // Identical contexts, changing only the name and then the voltage.
  result.push([Buffer.from("          ", "ascii"), 1, 0x38, 0]);
  result.push([Buffer.from("N1RWJ     ", "ascii"), 1, 0x38, 0]);
  result.push([Buffer.from("N1RWJ     ", "ascii"), 0, 0x97, 0]);
  return result;
}

export function eventEquals(a: SplashEvent, b: SplashEvent): boolean {
  return (
    a.kind === b.kind &&
    a.ccr === b.ccr &&
    a.state === b.state &&
    a.guards[0] === b.guards[0] &&
    a.guards[1] === b.guards[1] &&
    a.regs.length === b.regs.length &&
    a.regs.every((v, i) => v === b.regs[i]) &&
    a.frame.equals(b.frame)
  );
}

export function eventsEqual(a: readonly SplashEvent[], b: readonly SplashEvent[]): boolean {
  return a.length === b.length && a.every((e, i) => eventEquals(e, b[i]));
}

export function buffersEqual(a: readonly Buffer[], b: readonly Buffer[]): boolean {
  return a.length === b.length && a.every((buf, i) => buf.equals(b[i]));
}

export function verifyMessage(
  original: readonly SplashEvent[],
  ram: readonly Buffer[],
  actual: readonly SplashEvent[],
  result: readonly Buffer[],
  fb: Uint8Array,
  logo: Uint8Array,
  mode: number,
): void {
  requireOk(
    eventsEqual(original, actual) && buffersEqual(ram, result),
    "C differs from complete stock message presentation",
  );
  requireOk(
    ram.length === 3 &&
      original.length === 3 &&
      ram.every(data => data.length === RAM_SIZE),
    "truncated application RAM observation",
  );
  const fbBuf = Buffer.from(fb.buffer, fb.byteOffset, fb.byteLength);
  const logoBuf = Buffer.from(logo.buffer, logo.byteOffset, logo.byteLength);
  requireOk(
    original[0].frame.equals(fbBuf) &&
      original[0].state === 255 &&
      original[0].guards[0] === 0x91 &&
      original[0].guards[1] === 0x69 &&
      original[1].frame.equals(original[2].frame) &&
      original[1].frame.subarray(0, 640).equals(logoBuf.subarray(0, 640)),
    "wrong stock message framebuffer boundary",
  );
  const offset = 0xff2d1e - RAM_START;
  const ticks = ram[ram.length - 1].readUInt16BE(offset);
  requireOk(
    ticks === ((mode & 128) !== 0 ? 500 : 100 * (mode & 15)),
    "wrong stock message countdown",
  );
}

export interface LegendRunner {
  readonly folder: string;
  readonly b: string;
  readonly sim: string;
  readonly stockImage: Buffer | null;
  assemble(
    source: string,
    obj: string,
    options?: { cwd?: string; altAbi?: boolean },
  ): void;
}

export function compare(
  runner: LegendRunner,
  stage: Section,
  logo: Buffer,
  parseEvents: (rc: number, stdout: Buffer, options?: { altAbi?: boolean }) => SplashEvent[],
  marker: Buffer,
): number {
  const t = runner.folder;
  const b = runner.b;
  const image = runner.stockImage;
  if (image === null) {
    throw new Error("legend comparison requires an authenticated stock image");
  }
  const fixture = join(ROOT, "tests/h8/splash");
  const obs = join(t, "legend-observer.s");
  writeFileSync(
    obs,
    `.set LEGEND_RAM,1\n${readFileSync(join(fixture, "observe.s"), "utf8")}`,
    "utf8",
  );
  for (const alt of [false, true]) {
    runner.assemble(obs, `legend-observer${alt ? 1 : 0}.o`, { altAbi: alt });
  }

  const places: Record<string, number> = {
    ...Object.fromEntries(Object.entries(ROM).map(([k, [a]]) => [k, a])),
    ".legend": START,
    ".watchdog": 0x83c6,
    ".lcd": 0x5a72,
    ".fixture": 0x70000,
    ".seed": 0xff24f5,
    ".state": 0xff2d59,
    ".request_ram": 0xff28ba,
  };
  writeFileSync(
    join(t, "legend-case.x"),
    "SECTIONS {\n" +
      Object.entries(places)
        .sort((a, bRow) => a[1] - bRow[1])
        .map(([k, a]) => ` ${k} 0x${a.toString(16)} : { *(${k}) }\n`)
        .join("") +
      "}\n",
    "utf8",
  );
  writeFileSync(join(t, "legend-stage.bin"), stage.data);
  const imports =
    ".h8300sx\n" +
    Object.entries(ROM)
      .map(([k, [a, z]]) => `.section ${k},"ax"\n.incbin "panel.bin",${a},${z - a}\n`)
      .join("") +
    '.section .legend,"ax"\n';
  for (const [label, body] of [
    ["stock", `.incbin "panel.bin",${START},${END - START}\n`],
    [
      "study",
      `.incbin "legend-stage.bin"\n.incbin "panel.bin",${START + SIZE},${END - START - SIZE}\n`,
    ],
  ] as const) {
    const src = join(t, `legend-${label}.s`);
    writeFileSync(src, imports + body, "utf8");
    runner.assemble(src, `legend-${label}.o`);
  }

  const execute = (
    label: "stock" | "study",
    alt: boolean,
    probes = false,
  ): { events: SplashEvent[]; ram: Buffer[] } => {
    const elf = join(t, "legend-case.elf");
    runChecked(
      [
        join(b, "h8300-elf-ld"),
        "-m",
        "h8300sxelf",
        "-T",
        "legend-case.x",
        "-e",
        "_start",
        "-o",
        elf,
        `legend-observer${alt ? 1 : 0}.o`,
        "legend-input.o",
        `legend-${label}.o`,
      ],
      { cwd: t },
    );
    const parts = sections(b, elf);
    const partKeys = Object.keys(parts);
    const placeKeys = Object.keys(places);
    requireOk(
      partKeys.length === placeKeys.length &&
        partKeys.every(k => Object.hasOwn(places, k) && parts[k].address === places[k]),
      "wrong complete message fixture sections",
    );
    compareStock(parts, image, ROM);
    const want =
      label === "stock"
        ? image.subarray(START, END)
        : Buffer.concat([stage.data, image.subarray(START + SIZE, END)]);
    requireOk(parts[".legend"].data.equals(want), "wrong text-stage bytes in final CPU link");
    const pr = spawnSync(
      runner.sim,
      ["--h8300sx", "--watch-cycles-int", "3000000", elf],
      { cwd: t, timeout: 15_000, maxBuffer: 64 * 1024 * 1024 },
    );
    const stdout = pr.stdout ?? Buffer.alloc(0);
    requireOk(
      pr.status === 37 &&
        stdout.length >= marker.length &&
        stdout.subarray(stdout.length - marker.length).equals(marker),
      "missing complete message exit/marker",
    );
    const stride = 998 + RAM_SIZE;
    if (probes) {
      // Both the C entry and its original continuation occur after the
      // two protocol controls and the logo watchdog, before the flush.
      for (const [pc, hit] of [
        [START, true],
        [END, true],
        [START + SIZE, false],
      ] as const) {
        const probe = spawnSync(
          runner.sim,
          ["--h8300sx", "--watch-pc-int", `0x${pc.toString(16)}`, elf],
          { cwd: t, timeout: 15_000, maxBuffer: 64 * 1024 * 1024 },
        );
        const pOut = probe.stdout ?? Buffer.alloc(0);
        const pErr = probe.stderr ?? Buffer.alloc(0);
        const ok = hit
          ? probe.status === 5 &&
            pErr.includes(Buffer.from("signal 5", "ascii")) &&
            pOut.equals(stdout.subarray(0, 3 * stride))
          : probe.status === 37 && pOut.equals(stdout);
        requireOk(ok, "missing text preparation PC boundary");
      }
    }
    const payload = stdout.subarray(0, stdout.length - marker.length);
    requireOk(payload.length === 5 * stride, "wrong complete message observation count");
    const rows: Buffer[] = [];
    for (let i = 0; i < payload.length; i += stride) {
      rows.push(payload.subarray(i, i + stride));
    }
    const events = parseEvents(
      37,
      Buffer.concat([...rows.map(r => r.subarray(0, 998)), marker]),
      { altAbi: alt },
    );
    requireOk(
      rows[0].equals(rows[1]) &&
        events.length === 3 &&
        events[0].kind === 2 &&
        events[1].kind === 3 &&
        events[2].kind === 5,
      "unexpected complete message service order",
    );
    return { events, ram: rows.slice(2).map(r => Buffer.from(r.subarray(998))) };
  };

  const fingerprints: string[] = [];
  const inputs = cases();
  for (let index = 0; index < inputs.length; index++) {
    const [name, tens, bcd, mode] = inputs[index];
    const fields = Buffer.alloc(90);
    for (let i = 0; i < 6; i++) fields[i] = 21 + i;
    fields[48] = mode;
    name.copy(fields, 49);
    fields[59] = tens;
    fields[60] = bcd;
    writeFileSync(join(t, "legend-input.bin"), fields);
    const fb = Buffer.alloc(960);
    if ((index & 1) === 0 && index < inputs.length - 3) {
      for (let x = 0; x < 960; x++) fb[x] = (17 * x + 73) % 256;
    }
    writeFileSync(
      join(t, "frame.bin"),
      Buffer.concat([Buffer.from([0x91]), fb, Buffer.from([0x69])]),
    );
    runner.assemble(join(fixture, "legend.s"), "legend-input.o");
    let lastOriginal: SplashEvent[] = [];
    for (const alt of [false, true]) {
      const { events: original, ram } = execute("stock", alt);
      const { events: actual, ram: result } = execute(
        "study",
        alt,
        index === 0 && !alt,
      );
      verifyMessage(original, ram, actual, result, fb, logo, mode);
      lastOriginal = original;
    }
    fingerprints.push(digest(lastOriginal[lastOriginal.length - 1].frame));
  }
  requireOk(new Set(fingerprints.slice(-3)).size === 3, "inert stock name or voltage draw");
  return inputs.length * 2;
}
