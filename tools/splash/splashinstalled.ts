/** Read-only comparisons of the *finished* PANEL decodes. No encoder or delivery. */

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ROOT, runChecked } from "../h8cc.ts";
import * as title from "./splashcallsign.ts";
import * as legend from "./splashlegend.ts";
import { compareStock, digest, sections } from "./splashproof.ts";
import * as request from "./splashrequest.ts";
import type { SplashEvent } from "./splashsim.ts";

export const FIXTURE = join(ROOT, "tests/h8/splash");

// All executable stock allocations reconsidered by the two source variants.
export const GROUPS: Record<string, readonly [number, number]> = {
  logo: [0x219c, 0x21c4],
  message_text: [0x21c4, 0x22a2],
  indicator_on: [0x22dc, 0x2300],
  indicator_off: [0x2300, 0x2324],
  black_entry: [0x5b88, 0x5b98],
  shared_fill: [0x5ba6, 0x5bba],
};

function requireOk(ok: boolean, reason: string): void {
  if (!ok) throw new Error(reason);
}

export interface InstalledRunner {
  readonly folder: string;
  readonly b: string;
  readonly sim: string;
  readonly stockImage: Buffer | null;
  readonly installed: Record<string, readonly [string, Buffer]>;
  assemble(
    source: string,
    obj: string,
    options?: { cwd?: string; altAbi?: boolean },
  ): void;
}

export type ImageInputs = Record<string, readonly [string, Buffer]>;

/** Recheck all three file identities, not just filenames or CPU fixtures. */
export function imageInputs(runner: InstalledRunner): ImageInputs {
  if (runner.stockImage === null) {
    throw new Error("two decoded wrappers required");
  }
  const images: ImageInputs = { stock: [runner.folder, runner.stockImage] };
  for (const [name, [obj, data]] of Object.entries(runner.installed)) {
    images[name] = [dirname(obj), data];
  }
  const keys = Object.keys(images).sort();
  requireOk(
    keys.length === 3 &&
      keys[0] === "baseline" &&
      keys[1] === "callsign" &&
      keys[2] === "stock",
    "two decoded wrappers required",
  );
  for (const [folder, data] of Object.values(images)) {
    requireOk(
      readFileSync(join(folder, "panel.bin")).equals(data),
      "decoded PANEL changed before CPU test",
    );
  }
  return images;
}

export function linkerScript(path: string, places: Record<string, number>): void {
  writeFileSync(
    path,
    "SECTIONS {\n" +
      Object.entries(places)
        .sort((a, b) => a[1] - b[1])
        .map(([k, a]) => ` ${k} 0x${a.toString(16)} : { *(${k}) }\n`)
        .join("") +
      "}\n",
    "utf8",
  );
}

export function imports(spans: Record<string, readonly [number, number, number]>): string {
  return (
    ".h8300sx\n" +
    Object.entries(spans)
      .map(([k, [a, z]]) => `.section ${k},"ax"\n.incbin "panel.bin",${a},${z - a}\n`)
      .join("")
  );
}

export function cpu(
  runner: InstalledRunner,
  elf: string,
  ...options: string[]
): SpawnSyncReturns<Buffer> {
  return spawnSync(runner.sim, ["--h8300sx", ...options, elf], {
    cwd: runner.folder,
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function trap(
  runner: InstalledRunner,
  elf: string,
  pc: number,
  full: Buffer,
): boolean {
  const run = cpu(runner, elf, "--watch-pc-int", `0x${pc.toString(16)}`);
  const out = run.stdout ?? Buffer.alloc(0);
  const err = run.stderr ?? Buffer.alloc(0);
  if (run.status === 37 && out.equals(full)) {
    return false;
  }
  requireOk(
    run.status === 5 &&
      err.includes(Buffer.from("signal 5", "ascii")) &&
      out.length < full.length &&
      full.subarray(0, out.length).equals(out),
    "ambiguous PANEL PC observation",
  );
  return true;
}

export function stockInstructions(
  runner: InstalledRunner,
): Map<number, readonly [string, number]> {
  // Derive instruction lengths in bounded stock functions; never export the listing.
  const rows = new Map<number, readonly [string, number]>();
  for (const [name, [a, z]] of Object.entries(GROUPS)) {
    const result = runChecked([
      join(runner.b, "h8300-elf-objdump"),
      "-D",
      "-b",
      "binary",
      "-m",
      "h8300sx",
      "--no-show-raw-insn",
      `--start-address=${a}`,
      `--stop-address=${z}`,
      join(runner.folder, "panel.bin"),
    ]).toString("utf8");
    const pcs: number[] = [];
    for (const line of result.split(/\r?\n/)) {
      const m = /^\s*([\da-f]+):\s+[a-z]/.exec(line);
      if (m) pcs.push(Number.parseInt(m[1], 16));
    }
    requireOk(
      pcs.length > 0 && pcs[0] === a && pcs.every(v => a <= v && v < z),
      "unexpected stock display instruction bounds",
    );
    for (let i = 0; i < pcs.length; i++) {
      const pc = pcs[i];
      const end = i + 1 < pcs.length ? pcs[i + 1] : z;
      const len = end - pc;
      requireOk(2 <= len && len <= 12 && len % 2 === 0, "undecoded stock display instruction");
      rows.set(pc, [name, len]);
    }
  }
  return rows;
}

/**
 * Start before RAM init, including the real pre-draw flush that selects zero.
 *
 * The only new terminal is the caller's first instruction AFTER the shared
 * draw. Observe the return context, stack guards and application RAM there.
 */
export function preboot(
  runner: InstalledRunner,
  art: Uint8Array,
  expectedFn: (art: Uint8Array, custom: boolean) => Buffer,
  images: ImageInputs,
): Record<string, unknown> {
  const t = runner.folder;
  const spans: Record<string, readonly [number, number, number]> = {
    ...request.ROM,
    ".before_wait": [0x113a, 0x11c2, 0],
    ".after_return": [0x11c6, 0x1686, 0],
    ".draw_code": [0x219c, 0x21c4, 0],
  };
  const places: Record<string, number> = Object.fromEntries(
    Object.entries(spans).map(([k, [a]]) => [k, a]),
  );
  for (const [k, v] of Object.entries(request.HARNESS)) {
    if (k !== ".draw_boundary") places[k] = v;
  }
  places[".draw_boundary"] = 0x11c2;
  places[".low_guard"] = 0x7e000;
  places[".high_guard"] = 0x80000;
  linkerScript(join(t, "preboot.x"), places);

  // Reuse precisely the dirty tag, gated ready bits, nonzero old countdown,
  // elapsed-time/ADC/watchdog models of the independent selector experiment.
  const driver =
    readFileSync(join(FIXTURE, "request.s"), "utf8").replaceAll(
      "jmp @at_draw",
      "jmp @after_draw",
    ) + readFileSync(join(FIXTURE, "after-draw.s"), "utf8");
  for (const [folder] of Object.values(images)) {
    const src = join(folder, "preboot-rom.s");
    writeFileSync(src, imports(spans), "utf8");
    runner.assemble(src, "preboot-rom.o", { cwd: folder });
  }
  // Fault control: one original glyph pixel in a CPU-only copy. It cannot
  // enter image_inputs(), the encoder, a delivered file or its hash check.
  const mutant = join(t, "glyph-control");
  mkdirSync(mutant);
  const wrong = Buffer.from(images.callsign[1]);
  wrong[title.LAYOUT[".ink"][0]] ^= 4;
  writeFileSync(join(mutant, "panel.bin"), wrong);
  const mutantSrc = join(mutant, "preboot-rom.s");
  writeFileSync(mutantSrc, imports(spans), "utf8");
  runner.assemble(mutantSrc, "preboot-rom.o", { cwd: mutant });

  const expectedGuards = Buffer.from(Array.from({ length: 16 }, (_, i) => i));
  let compared = 0;
  for (const [seed, step] of [
    [0xa5, 1],
    [1, 7],
  ] as const) {
    const s = join(t, "preboot.s");
    writeFileSync(
      s,
      `.set CASE,0\n.set SEED,${seed}\n.set STEP,${step}\n.set COUNT,257\n${driver}`,
      "utf8",
    );
    runner.assemble(s, "preboot.o");
    let ref: { regs: Buffer; before: Buffer; after: Buffer } | null = null;
    const rows: ImageInputs =
      step === 1 ? { ...images, wrong_pixel: [mutant, wrong] } : { ...images };
    for (const [name, [folder, image]] of Object.entries(rows)) {
      const elf = join(t, "preboot.elf");
      runChecked(
        [
          join(runner.b, "h8300-elf-ld"),
          "-m",
          "h8300sxelf",
          "-T",
          join(t, "preboot.x"),
          "-e",
          "_start",
          "-o",
          elf,
          join(t, "preboot.o"),
          join(folder, "preboot-rom.o"),
        ],
        { cwd: t },
      );
      const loaded = sections(runner.b, elf);
      const loadedKeys = Object.keys(loaded);
      const placeKeys = Object.keys(places);
      requireOk(
        loadedKeys.length === placeKeys.length &&
          loadedKeys.every(k => Object.hasOwn(places, k) && loaded[k].address === places[k]),
        "unexpected pre-flush test layout",
      );
      compareStock(loaded, image, spans);
      const run = cpu(runner, elf, "--watch-cycles-int", "9000000");
      const raw = run.stdout ?? Buffer.alloc(0);
      const returnOk = Buffer.from("RETURN-OK", "ascii");
      requireOk(
        run.status === 37 &&
          raw.length === 34 + 16 + legend.RAM_SIZE + 9 &&
          raw.subarray(raw.length - 9).equals(returnOk),
        "missing real startup return observation",
      );
      const regs = raw.subarray(0, 34);
      const guards = raw.subarray(34, 50);
      const ram = raw.subarray(50, raw.length - 9);
      const f = 0xff24f6 - legend.RAM_START;
      const tag = 0xff28c1 - legend.RAM_START;
      requireOk(
        guards.equals(expectedGuards) &&
          regs.readUInt32BE(28) === 0x80000 &&
          ram[tag] === 0,
        "startup stack guard, SP or stock request differs",
      );
      const base = expectedFn(art, false);
      const ink = expectedFn(art, true);
      const frame = ram.subarray(f, f + 960);
      const before = ram.subarray(0, f);
      const after = ram.subarray(f + 960);
      if (name === "stock") {
        requireOk(
          frame.equals(base),
          "actual initialized startup did not draw stock logo",
        );
        ref = {
          regs: Buffer.from(regs),
          before: Buffer.from(before),
          after: Buffer.from(after),
        };
      }
      requireOk(
        ref !== null &&
          ref.regs.equals(regs) &&
          ref.before.equals(before) &&
          ref.after.equals(after),
        "startup return ABI or non-frame RAM differs",
      );
      if (name === "wrong_pixel") {
        const differences: Array<[number, number]> = [];
        for (let i = 0; i < frame.length; i++) {
          if (frame[i] !== ink[i]) differences.push([i, frame[i] ^ ink[i]]);
        }
        requireOk(
          differences.length === 1 &&
            differences[0][0] === 4 * 160 + 65 &&
            differences[0][1] === 4,
          "one-pixel fault did not reach the installed draw",
        );
      } else {
        requireOk(
          frame.equals(name === "callsign" ? ink : base),
          "incorrect initialized startup pixels",
        );
        if (name !== "stock") compared++;
      }
    }
  }
  return {
    post_return_comparisons: compared,
    dirty_request_seeds: [165, 1],
    stack_guards_bytes: 16,
    application_ram_bytes: legend.RAM_SIZE,
    one_pixel_control: [65, 34],
  };
}

export function messages(
  runner: InstalledRunner,
  art: Uint8Array,
  expectedFn: (art: Uint8Array, custom: boolean) => Buffer,
  parseEvents: (rc: number, stdout: Buffer, options?: { altAbi?: boolean }) => SplashEvent[],
  marker: Buffer,
  images: ImageInputs,
  options: { countPcs: boolean },
): Record<string, unknown> {
  const { countPcs } = options;
  const t = runner.folder;
  const spans: Record<string, readonly [number, number, number]> = {
    ...legend.ROM,
    ".legend": [legend.START, legend.END, 0],
    ".phase": [0x7ef8, 0x7f28, 0],
  };
  const places: Record<string, number> = {
    ...Object.fromEntries(Object.entries(spans).map(([n, [a]]) => [n, a])),
    ".watchdog": 0x83c6,
    ".lcd": 0x5a72,
    ".fixture": 0x70000,
    ".seed": 0xff24f5,
    ".state": 0xff2d59,
    ".request_ram": 0xff28ba,
  };
  linkerScript(join(t, "installed-msg.x"), places);
  const obs = join(t, "message-observe.s");
  writeFileSync(
    obs,
    `.set LEGEND_RAM,1\n${readFileSync(join(FIXTURE, "observe.s"), "utf8")}`,
    "utf8",
  );
  for (const alt of [false, true]) {
    runner.assemble(obs, `msg-observe${alt ? 1 : 0}.o`, { altAbi: alt });
  }
  const poisoned = join(t, "off-control");
  mkdirSync(poisoned);
  const bad = Buffer.from(images.callsign[1]);
  bad[title.FONT_VIEW] ^= 1;
  writeFileSync(join(poisoned, "panel.bin"), bad);
  const samples: ImageInputs = { ...images, off_control: [poisoned, bad] };
  for (const [folder] of Object.values(samples)) {
    const src = join(folder, "installed-msg.s");
    writeFileSync(src, imports(spans), "utf8");
    runner.assemble(src, "msg-image.o", { cwd: folder });
  }

  const instructions = countPcs
    ? stockInstructions(runner)
    : new Map<number, readonly [string, number]>();
  const visited = new Set<number>();
  const entries = new Set<string>();
  const fingerprints: string[] = [];
  const logo = expectedFn(art, false);
  const counts: Record<string, number> = { message: 0, phase: 0 };
  const ordinary = legend.cases();
  const blinks: legend.LegendCase[] = [0, 128].map(m => [
    Buffer.from("N1RWJ     ", "ascii"),
    1,
    0x38,
    m,
  ]);
  const allCases = [...ordinary, ...blinks];
  const legendTemplate = readFileSync(join(FIXTURE, "legend.s"), "utf8");

  for (let i = 0; i < allCases.length; i++) {
    const [name, tens, bcd, mode] = allCases[i];
    const blinking = i >= ordinary.length;
    const fb = Buffer.alloc(960);
    if ((i % 2 === 0 && i < ordinary.length - 3) || blinking) {
      for (let j = 0; j < 960; j++) fb[j] = (j * 17 + 73) % 256;
    }
    const fields = Buffer.alloc(90);
    for (let j = 0; j < 6; j++) fields[j] = 21 + j;
    fields[48] = mode;
    name.copy(fields, 49);
    fields[59] = tens;
    fields[60] = bcd;
    writeFileSync(join(t, "legend-input.bin"), fields);
    writeFileSync(
      join(t, "frame.bin"),
      Buffer.concat([Buffer.from([0x91]), fb, Buffer.from([0x69])]),
    );
    const src = join(t, "installed-input.s");
    writeFileSync(src, (blinking ? ".set POLL_INDICATOR,1\n" : "") + legendTemplate, "utf8");
    runner.assemble(src, "msg-input.o");

    for (const alt of [false, true]) {
      let ref: { seq: SplashEvent[]; mem: Buffer[] } | null = null;
      for (const [which, [folder, image]] of Object.entries(samples)) {
        if (which === "off_control" && !(blinking && mode !== 0 && !alt)) {
          continue;
        }
        const elf = join(t, "installed-message.elf");
        runChecked(
          [
            join(runner.b, "h8300-elf-ld"),
            "-m",
            "h8300sxelf",
            "-T",
            join(t, "installed-msg.x"),
            "-e",
            "_start",
            "-o",
            elf,
            `msg-observe${alt ? 1 : 0}.o`,
            "msg-input.o",
            join(folder, "msg-image.o"),
          ],
          { cwd: t },
        );
        const loaded = sections(runner.b, elf);
        const loadedKeys = Object.keys(loaded);
        const placeKeys = Object.keys(places);
        requireOk(
          loadedKeys.length === placeKeys.length &&
            loadedKeys.every(k => Object.hasOwn(places, k) && loaded[k].address === places[k]),
          "unexpected complete message fixture",
        );
        compareStock(loaded, image, spans);
        const run = cpu(runner, elf, "--watch-cycles-int", "4000000");
        const stride = 998 + legend.RAM_SIZE;
        const stdout = run.stdout ?? Buffer.alloc(0);
        requireOk(
          run.status === 37 &&
            stdout.length >= marker.length &&
            stdout.subarray(stdout.length - marker.length).equals(marker),
          "missing message exit/marker",
        );
        const body = stdout.subarray(0, stdout.length - marker.length);
        requireOk(body.length % stride === 0, "truncated message");
        const rows: Buffer[] = [];
        for (let k = 0; k < body.length; k += stride) {
          rows.push(body.subarray(k, k + stride));
        }
        const seq = parseEvents(
          37,
          Buffer.concat([...rows.map(row => row.subarray(0, 998)), marker]),
          { altAbi: alt },
        );
        const mem = rows.slice(2).map(row => Buffer.from(row.subarray(998)));
        requireOk(rows[0].equals(rows[1]), "observer controls disagree");

        if (which === "stock") {
          ref = { seq, mem };
          if (!blinking) {
            legend.verifyMessage(seq, mem, seq, mem, fb, logo, mode);
            if (!alt) fingerprints.push(digest(seq[seq.length - 1].frame));
          } else {
            const frames = seq.filter(e => e.kind === 3).map(e => e.frame);
            const n = mode !== 0 ? 5 : 1;
            const expectedKinds = [2, ...Array<number>(n).fill(3), 5];
            const uniqueFrameHashes = new Set(frames.map(f => digest(f)));
            requireOk(
              seq.length === expectedKinds.length &&
                seq.every((e, idx) => e.kind === expectedKinds[idx]) &&
                uniqueFrameHashes.size === (mode !== 0 ? 2 : 1) &&
                frames.every((f, j) => f.equals(frames[j % 2])) &&
                seq[seq.length - 1].frame.equals(frames[frames.length - 1]),
              "inert or incorrect stock indicator cycle",
            );
            if (mode !== 0) {
              const pix: Array<[number, number]> = [];
              for (let j = 0; j < frames[0].length; j++) {
                const diff = frames[0][j] ^ frames[1][j];
                if (diff === 0) continue;
                for (let bit = 0; bit < 8; bit++) {
                  if (diff & (1 << bit)) {
                    pix.push([j % 160, 8 * Math.floor(j / 160) + bit]);
                  }
                }
              }
              requireOk(
                pix.length === 251 &&
                  pix.every(([x, y]) => 2 <= x && x <= 42 && 38 <= y && y <= 45),
                "wrong indicator area",
              );
            }
          }
          if (countPcs && !alt && (i === 0 || i === 1 || i === 10 || (blinking && mode !== 0))) {
            for (const pc of instructions.keys()) {
              if (!visited.has(pc) && trap(runner, elf, pc, stdout)) {
                visited.add(pc);
              }
            }
          }
        } else if (which === "off_control") {
          // First off presentation must actually fetch the blank graphic.
          const refSeq = ref!.seq;
          const mask: Array<[number, number]> = [];
          for (let j = 0; j < refSeq[2].frame.length; j++) {
            if (refSeq[2].frame[j] !== seq[2].frame[j]) {
              mask.push([j, refSeq[2].frame[j] ^ seq[2].frame[j]]);
            }
          }
          requireOk(
            mask.length === 1 &&
              mask[0][0] === 4 * 160 + 2 &&
              mask[0][1] === 64 &&
              refSeq[1].frame.equals(seq[1].frame),
            "inert blank-font negative control",
          );
        } else {
          requireOk(
            ref !== null &&
              legend.eventsEqual(seq, ref.seq) &&
              legend.buffersEqual(mem, ref.mem),
            `${which} changed the complete second presentation`,
          );
          counts[blinking ? "phase" : "message"]++;
          if (which === "callsign" && blinking && mode !== 0 && !alt) {
            for (const section of [
              ".legend",
              ".volts",
              ".hide",
              ".show",
              ".phase_render",
              ".phase_flush",
            ]) {
              requireOk(
                trap(runner, elf, title.LAYOUT[section][0], stdout),
                `missing executed ${section}`,
              );
              entries.add(section);
            }
          }
        }
      }
    }
  }

  requireOk(new Set(fingerprints.slice(-3)).size === 3, "registered name or voltage is inert");
  const coverage: Record<string, number> = {};
  if (countPcs) {
    for (const k of Object.keys(GROUPS)) {
      let sum = 0;
      for (const [pc, [name, size]] of instructions.entries()) {
        if (visited.has(pc) && name === k) sum += size;
      }
      coverage[k] = sum;
    }
  }
  requireOk(
    counts.message === 140 && counts.phase === 8,
    "missing packaged message comparisons",
  );
  if (countPcs) {
    for (const [k, [a, z]] of Object.entries(GROUPS)) {
      requireOk(coverage[k] === z - a, "stock PC evidence incomplete");
    }
  }
  return {
    full_message_comparisons_both_variants: counts.message,
    "200_poll_comparisons_both_variants": counts.phase,
    nonframe_and_frame_ram_bytes_per_event: legend.RAM_SIZE,
    observed_indicator_pixels: 251,
    off_control_pixel: [2, 38],
    callsign_entry_pc_probes: [...entries].sort(),
    stock_executed_bytes_by_routine: coverage,
  };
}
