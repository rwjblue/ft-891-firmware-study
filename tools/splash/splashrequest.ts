/** Observe the PANEL request at draw entry. Read-only; no application link or SFL. */

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, runChecked } from "../h8cc.ts";
import { compareStock, sections } from "./splashproof.ts";

// The normal application begins before the call to initialize RAM. Import
// immutable ROM from that call onward, except the three excluded hardware/time
// services and two test terminal boundaries. These are not coverage counts.
export const ROM: Record<string, readonly [number, number, number]> = {
  ".before_wait": [0x113a, 0x1686, 0],
  ".before_draw": [0x16aa, 0x219c, 0],
  ".before_adc": [0x21c4, 0x825e, 0],
  ".before_watch": [0x8298, 0x83c6, 0],
  ".before_action": [0x83d6, 0x92b4, 0],
  ".remaining_rom": [0x92b8, 0x60000, 0],
};

export const HARNESS: Record<string, number> = {
  ".time_wait": 0x1686,
  ".draw_boundary": 0x219c,
  ".adc": 0x825e,
  ".watchdog": 0x83c6,
  ".action_boundary": 0x92b4,
  ".fixture": 0x70000,
  ".request_record": 0x78000,
};

export const RECORD_SIZE = 18;
export const DRAW = 1;
export const ACTION = 2;
export const NO_ACTION = 3;

export interface Observation {
  readonly boundary: number;
  readonly initial: number;
  readonly tag: number;
  readonly ready: number;
  readonly countdown: number;
  readonly clock_visits: number;
  readonly stack: number;
}

export function packRecord(
  begin: Uint8Array,
  boundary: number,
  initial: number,
  tag: number,
  ready: number,
  countdown: number,
  clockVisits: number,
  stack: number,
  end: Uint8Array,
): Buffer {
  if (begin.length !== 4 || end.length !== 2) {
    throw new Error("invalid record marker length");
  }
  const buf = Buffer.alloc(RECORD_SIZE);
  Buffer.from(begin).copy(buf, 0);
  buf.writeUInt8(boundary, 4);
  buf.writeUInt8(initial, 5);
  buf.writeUInt8(tag, 6);
  buf.writeUInt8(ready, 7);
  buf.writeUInt16BE(countdown, 8);
  buf.writeUInt16BE(clockVisits, 10);
  buf.writeUInt32BE(stack >>> 0, 12);
  Buffer.from(end).copy(buf, 16);
  return buf;
}

export function parse(rc: number, data: Uint8Array): Observation {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (rc !== 37 || buf.length !== RECORD_SIZE) {
    throw new Error("missing display request record or CPU exit 37");
  }
  if (
    !buf.subarray(0, 4).equals(Buffer.from("SREQ", "ascii")) ||
    !buf.subarray(16, 18).equals(Buffer.from("OK", "ascii"))
  ) {
    throw new Error("wrong display request marker");
  }
  return {
    boundary: buf.readUInt8(4),
    initial: buf.readUInt8(5),
    tag: buf.readUInt8(6),
    ready: buf.readUInt8(7),
    countdown: buf.readUInt16BE(8),
    clock_visits: buf.readUInt16BE(10),
    stack: buf.readUInt32BE(12),
  };
}

export function verify(
  caseNum: number,
  seed: number,
  count: number,
  obs: Observation,
): void {
  let expected: readonly [number, number, number, number, number];
  if (caseNum === 0) {
    // Startup after initialization and the real ready handler.
    expected = [DRAW, seed, 0, 0, 0x7fffc];
    if ((obs.ready & 0xa0) !== 0x20 || obs.clock_visits < 2) {
      throw new Error("startup did not pass stock LCD readiness");
    }
  } else if (caseNum === 1) {
    // The message caller, including its assignment.
    expected = [DRAW, seed, 1, count, 0x7fffc];
  } else if (caseNum === 2 && count === 1) {
    // Stock delayed writer really fires.
    expected = [ACTION, seed, 1, 0, 0x7fff8];
  } else if (caseNum === 2) {
    // Not yet due (or not armed).
    expected = [NO_ACTION, seed, seed, Math.max(0, count - 1), 0x80000];
  } else if (caseNum === 3) {
    // Omitting the assignment must preserve the dirty seed.
    expected = [DRAW, seed, seed, count, 0x7fffc];
  } else {
    throw new Error("unknown display request test");
  }
  if (
    obs.boundary !== expected[0] ||
    obs.initial !== expected[1] ||
    obs.tag !== expected[2] ||
    obs.countdown !== expected[3] ||
    obs.stack !== expected[4]
  ) {
    throw new Error("stock display request context differs");
  }
}

export interface RequestRunner {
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

export function check(runner: RequestRunner): number {
  const t = runner.folder;
  if (runner.stockImage === null) {
    throw new Error("display request check requires an authenticated stock image");
  }
  const stockImage = runner.stockImage;
  // The assembler receives only data from the same authenticated scratch used
  // by the stock oracle. Compare those ranges AGAIN in each final CPU ELF.
  const imports = join(t, "request-rom.s");
  writeFileSync(
    imports,
    ".h8300sx\n" +
      Object.entries(ROM)
        .map(([name, [a, z]]) => `.section ${name},"ax"\n.incbin "panel.bin",${a},${z - a}\n`)
        .join(""),
    "utf8",
  );
  runner.assemble(imports, "request-rom.o");
  const layout = join(t, "request.x");
  const placements: Record<string, number> = {
    ...Object.fromEntries(Object.entries(ROM).map(([k, [a]]) => [k, a])),
    ...HARNESS,
  };
  writeFileSync(
    layout,
    "SECTIONS {\n" +
      Object.entries(placements)
        .sort((a, b) => a[1] - b[1])
        .map(([k, a]) => ` ${k} 0x${a.toString(16)} : { *(${k}) }\n`)
        .join("") +
      "}\n",
    "utf8",
  );
  const template = readFileSync(join(ROOT, "tests/h8/splash/request.s"), "utf8");
  const elf = join(t, "request.elf");

  const run = (...args: string[]) =>
    spawnSync(runner.sim, ["--h8300sx", ...args, elf], {
      cwd: t,
      timeout: 30_000,
      maxBuffer: 64 * 1024 * 1024,
    });

  const sample = (
    caseNum: number,
    seed: number,
    count = 257,
    step = 1,
    probes = false,
  ): Observation => {
    const src = join(t, "request.s");
    writeFileSync(
      src,
      `.set CASE,${caseNum}\n.set SEED,${seed}\n.set COUNT,${count}\n.set STEP,${step}\n${template}`,
      "utf8",
    );
    runner.assemble(src, "request.o");
    runChecked(
      [
        join(runner.b, "h8300-elf-ld"),
        "-m",
        "h8300sxelf",
        "-T",
        layout,
        "-e",
        "_start",
        "-o",
        elf,
        "request.o",
        "request-rom.o",
      ],
      { cwd: t },
    );
    const loaded = sections(runner.b, elf);
    const loadedKeys = Object.keys(loaded);
    const placementKeys = Object.keys(placements);
    if (
      loadedKeys.length !== placementKeys.length ||
      !loadedKeys.every(k => Object.hasOwn(placements, k) && loaded[k].address === placements[k])
    ) {
      throw new Error("unexpected display request fixture sections");
    }
    compareStock(loaded, stockImage, ROM);
    const result = run("--watch-cycles-int", "9000000");
    const obs = parse(result.status ?? -1, result.stdout ?? Buffer.alloc(0));
    verify(caseNum, seed, count, obs);
    if (probes) {
      // Re-run the SAME ELF with a PC trap only (no ambiguous cycle
      // trap). Test the actual clock service, pre-draw flush, call site,
      // and the negative: delayed action is not visited in startup.
      const pcChecks: Array<[number, boolean]> = [
        [0x7e46, true],
        [0x5ace, true],
        [0x11be, true],
        [0x7e8c, false],
      ];
      for (const [pc, hit] of pcChecks) {
        const p = run("--watch-pc-int", `0x${pc.toString(16)}`);
        const out = p.stdout ?? Buffer.alloc(0);
        const err = p.stderr ?? Buffer.alloc(0);
        const ok = hit
          ? p.status === 5 && err.includes(Buffer.from("signal 5", "ascii")) && out.length === 0
          : p.status === 37 && out.equals(result.stdout ?? Buffer.alloc(0));
        if (!ok) {
          throw new Error("stock pre-draw path observation failed");
        }
      }
    }
    return obs;
  };

  const samples: Observation[] = [];
  for (const seed of [0, 1, 165]) {
    for (const step of [1, 7]) {
      samples.push(sample(0, seed, 257, step, seed === 165 && step === 1));
    }
    samples.push(sample(1, seed));
  }
  for (const count of [0, 1, 2]) {
    samples.push(sample(2, 165, count));
  }
  samples.push(sample(3, 165));
  return samples.length;
}
