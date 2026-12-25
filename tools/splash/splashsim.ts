/** Compare PANEL graphics in H8 simulation. No device access or final output pair. */

import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { defaultSim } from "../elfsim.ts";
import { loadStockProfile } from "../firmware-map.ts";
import { binutils, compileC, ROOT, runChecked } from "../h8cc.ts";
import { readStockInventory, readZipMember } from "../stock-zip.ts";
import { pinnedFile } from "../voltmeter.ts";
import * as splashbaseline from "./splashbaseline.ts";
import * as splashcallsign from "./splashcallsign.ts";
import * as splashlegend from "./splashlegend.ts";
import { eventEquals, eventsEqual } from "./splashlegend.ts";
import * as splashpair from "./splashpair.ts";
import * as splashproof from "./splashproof.ts";
import type { ModelContribution, Section } from "./splashproof.ts";

export { ROOT };

export const FIXTURE = join(ROOT, "tests/h8/splash");
export const CONTROL = 1;
export const WATCH = 2;
export const FLUSH = 3;
export const TICK = 4;
export const END = 5;
export const MARKER = Buffer.from("SPLASH-DONE\n", "ascii");
export const GUARDS: readonly [number, number] = [0x91, 0x69];
export const SEEDED: readonly number[] = [1, 2, 3, 4, 5, 6, 7].map(i => 0x11111111 * i);
export const ALTERNATE: readonly number[] = [
  0x817392af,
  0xab7813cc,
  0x31bc7051,
  0x983fcf0b,
  0x52ab2991,
  0xe0273d61,
  0xac1e513b,
];

// Independent pixel-space specification. The target renderer uses column masks.
export const LETTERS: readonly (readonly string[])[] = [
  ["#...#", "##..#", "##..#", "#.#.#", "#..##", "#..##", "#...#"],
  ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
  ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "#.#.#", ".#.#."],
  ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
];

export function requireOk(ok: boolean, reason: string): void {
  if (!ok) throw new Error(reason);
}

function popcountByte(n: number): number {
  let x = n & 0xff;
  let c = 0;
  while (x) {
    x &= x - 1;
    c++;
  }
  return c;
}

export function expected(
  art: Uint8Array,
  custom: boolean,
  options: { glyphY?: number } = {},
): Buffer {
  const glyphY = options.glyphY ?? 34;
  requireOk(art.length === 184, "expected 92 two-byte columns");
  const frame = Buffer.alloc(960);
  for (let i = 0; i < 92; i++) {
    frame[354 + i] = art[2 * i + 1];
    frame[514 + i] = art[2 * i];
  }
  if (custom) {
    for (let n = 0; n < LETTERS.length; n++) {
      const letter = LETTERS[n];
      for (let r = 0; r < letter.length; r++) {
        const row = glyphY + r;
        const line = letter[r];
        for (let c = 0; c < line.length; c++) {
          if (line[c] === "#") {
            const x = 65 + 6 * n + c;
            frame[Math.floor(row / 8) * 160 + x] |= 1 << (row % 8);
          }
        }
      }
    }
  }
  return frame;
}

export interface SplashEvent {
  readonly kind: number;
  readonly regs: readonly number[];
  readonly ccr: number;
  readonly state: number;
  readonly guards: readonly [number, number];
  readonly frame: Buffer;
}

export function events(
  rc: number,
  stdout: Uint8Array,
  options: { altAbi?: boolean } = {},
): SplashEvent[] {
  const altAbi = options.altAbi ?? false;
  const size = 998;
  const buf = Buffer.from(stdout.buffer, stdout.byteOffset, stdout.byteLength);
  requireOk(
    rc === 37 &&
      buf.length >= MARKER.length &&
      buf.subarray(buf.length - MARKER.length).equals(MARKER),
    "missing H8 exit 37 or end marker",
  );
  const data = buf.subarray(0, buf.length - MARKER.length);
  requireOk(data.length % size === 0, "truncated H8 observer record");
  const result: SplashEvent[] = [];
  for (let off = 0; off < data.length; off += size) {
    const row = data.subarray(off, off + size);
    const regs: number[] = [];
    for (let i = 0; i < 8; i++) regs.push(row.readUInt32BE(i * 4));
    result.push({
      kind: row[34],
      regs,
      ccr: row[32],
      state: row[size - 1],
      guards: [row[35], row[996]],
      frame: Buffer.from(row.subarray(36, 996)),
    });
  }
  const seeded = altAbi ? ALTERNATE : SEEDED;
  const expectedRegs = [...seeded, 0x7fffc];
  requireOk(
    result.length >= 3 &&
      eventEquals(result[0], result[1]) &&
      result[0].kind === CONTROL &&
      result[0].ccr === (altAbi ? 0xa1 : 0x84) &&
      result[0].regs.every((r, i) => r === expectedRegs[i]) &&
      result[result.length - 1].kind === END &&
      result[result.length - 1].regs[7] === 0x7fffc,
    "observer register/flags/stack control failed",
  );
  return result.slice(2);
}

export interface SafeTempOptions {
  tempDir?: string;
  runGit?: (parentDir: string) => { status: number | null; stderr: Buffer };
}

export interface TempHandle {
  readonly path: string;
  cleanup(): void;
}

export function safeTemp(options: SafeTempOptions = {}): TempHandle {
  const parent = realpathSync.native(options.tempDir ?? tmpdir());
  for (let current = parent; ; current = dirname(current)) {
    for (const mark of [".git", ".jj"]) {
      requireOk(
        lstatSync(join(current, mark), { throwIfNoEntry: false }) === undefined,
        "private scratch must be outside Git/jj",
      );
    }
    const next = dirname(current);
    if (next === current) break;
  }
  // Probe the actual directory, not an inherited GIT_DIR, ceiling or worktree.
  const runGit =
    options.runGit ??
    ((dir: string) => {
      const env = Object.fromEntries(
        Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
      );
      const proc = spawnSync("git", ["-C", dir, "rev-parse", "--git-dir"], {
        env: { ...env, LC_ALL: "C", GIT_DISCOVERY_ACROSS_FILESYSTEM: "1" },
      });
      if (proc.error) throw proc.error;
      return { status: proc.status, stderr: proc.stderr ?? Buffer.alloc(0) };
    });
  const check = runGit(parent);
  const stderrText = check.stderr.toString("latin1").replace(/\n+$/, "");
  requireOk(
    check.status === 128 &&
      stderrText ===
        "fatal: not a git repository (or any of the parent directories): .git",
    "could not confirm private scratch is outside Git",
  );
  const path = mkdtempSync(join(parent, "ft891-splash-"));
  chmodSync(path, 0o700);
  return {
    path,
    cleanup() {
      rmSync(path, { recursive: true, force: true });
    },
  };
}

// fventuri/ft891-internals at 156933cc63c55f244a45c2d22953d5cfb19d82d6.
export const REFERENCE_DECODER_SHA256 =
  "1caf2c7af9c506218fe08c13c27c0b2a85d6f4568c779bc68097e1684769ab9d";

function readUpTo(path: string, limit: number): Buffer {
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

export interface CorroborateOptions {
  packed?: string;
  runFn?: (
    cmd: string,
    args: readonly string[],
    cwd: string,
  ) => { status: number | null; error?: Error };
}

export function assertReferenceDecoderResult(check: { status: number | null; error?: Error }): void {
  if (check.error && (check.error as NodeJS.ErrnoException).code === "ENOENT") {
    throw new Error(
      "panel-splash --reference-decoder requires a system python3 on PATH to run ft891-internals/decode_sfl.py",
    );
  }
  requireOk(check.status === 0, "reference PANEL decode failed");
}

export function corroboratePanel(
  folder: string,
  referenceDecoder: string,
  authenticated: Uint8Array,
  options: CorroborateOptions = {},
): void {
  const body = readUpTo(referenceDecoder, 4836 + 1);
  requireOk(
    splashproof.digest(body) === REFERENCE_DECODER_SHA256,
    "expected the pinned FT-891 Internals read-only decoder",
  );
  // Execute precisely the authenticated snapshot, never the supplied pathname.
  const snapshot = join(folder, "reference-decoder.py");
  const out = join(folder, "reference-panel.bin");
  requireOk(
    lstatSync(out, { throwIfNoEntry: false }) === undefined,
    "unexpected existing reference result",
  );
  const fd = openSync(
    snapshot,
    fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
    0o600,
  );
  try {
    let written = 0;
    while (written < body.length) {
      written += writeSync(fd, body, written, body.length - written);
    }
  } finally {
    closeSync(fd);
  }
  const runFn =
    options.runFn ??
    ((cmd: string, args: readonly string[], cwd: string) =>
      spawnSync(cmd, args, { cwd, timeout: 20_000 }));
  const check = runFn(
    "python3",
    ["-I", "-B", snapshot, options.packed ?? join(folder, "panel.SFL"), out],
    folder,
  );
  assertReferenceDecoderResult(check);
  const decoded = readUpTo(out, authenticated.length + 1);
  const authBuf = Buffer.from(
    authenticated.buffer,
    authenticated.byteOffset,
    authenticated.byteLength,
  );
  requireOk(
    decoded.equals(authBuf),
    "reference PANEL decode disagrees with authenticated image",
  );
}

export interface PrivatePanelOptions {
  referenceDecoder?: string | null;
  pinnedFileFn?: (checkout: string, name: string) => Buffer;
}

export async function privatePanel(
  folder: string,
  checkout: string,
  stockZip: string,
  options: PrivatePanelOptions = {},
): Promise<Buffer> {
  const reference = loadStockProfile(ROOT) as {
    archive: { bytes: number; sha256: string };
    component: Array<{
      board: string;
      name: string;
      decoded_bytes: number;
      decoded_sha256: string;
    }>;
  };
  const body = readUpTo(stockZip, reference.archive.bytes + 1);
  requireOk(
    body.length === reference.archive.bytes &&
      createHash("sha256").update(body).digest("hex") === reference.archive.sha256,
    "expected the exact December 2022 stock ZIP",
  );
  const archive = join(folder, "release.zip");
  writeFileSync(archive, body);
  const inventory = await readStockInventory(
    archive,
    reference as unknown as Record<string, unknown>,
  );
  requireOk(
    inventory.every(row => row.matches),
    "stock member mismatch",
  );
  const entry = reference.component.find(e => e.board === "PANEL");
  requireOk(entry !== undefined, "missing PANEL stock profile entry");
  const packed = join(folder, "panel.SFL");
  writeFileSync(packed, await readZipMember(archive, entry!.name));

  // Use only the audited host decoder's source and module. No radio tool is invoked.
  const fetchPinned = options.pinnedFileFn ?? ((c, n) => pinnedFile(c, n));
  for (const name of ["go.mod", "cmd/ft891patch/main.go"]) {
    const dest = join(folder, name);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, fetchPinned(checkout, name));
  }
  const goRoot = runChecked(["mise", "where", "go@1.21.13"]).toString("utf8").trim();
  const decoder = join(folder, "decoder");
  runChecked([join(goRoot, "bin", "go"), "build", "-o", decoder, "./cmd/ft891patch"], {
    cwd: folder,
    env: {
      ...process.env,
      GOROOT: goRoot,
      CGO_ENABLED: "0",
      GOENV: "off",
      GOWORK: "off",
      GOFLAGS: "",
      GOPROXY: "off",
      GOTOOLCHAIN: "local",
    },
  });
  const panel = join(folder, "panel.bin");
  const decoded = spawnSync(decoder, ["decode", "-in", packed, "-out", panel]);
  requireOk(!decoded.error && decoded.status === 0, "could not decode authenticated stock PANEL");
  const image = readFileSync(panel);
  requireOk(
    image.length === entry!.decoded_bytes &&
      createHash("sha256").update(image).digest("hex") === entry!.decoded_sha256,
    "wrong decoded PANEL",
  );
  if (options.referenceDecoder) {
    corroboratePanel(folder, options.referenceDecoder, image);
  }
  return Buffer.from(image.subarray(0x9ae8, 0x9ae8 + 184));
}

export interface RunOptions {
  atFirstFlush?: SplashEvent | null;
  packaged?: string | false;
  pcChecks?: boolean;
  altAbi?: boolean;
}

export class Fixture {
  folder: string;
  b: string;
  sim: string;
  stockImage: Buffer | null;
  installed: Record<string, readonly [string, Buffer]>;
  sources: Record<string, string>;
  objects: Record<string, string>;
  modelRanges: Record<string, ModelContribution> | null;
  displayParts: Record<string, Section>;

  constructor(folder: string, docker: string | null | undefined, isPrivate: boolean) {
    this.folder = folder;
    this.b = binutils();
    this.sim = defaultSim();
    this.assemble(join(FIXTURE, "observe.s"), "observe.o");
    this.stockImage = null;
    this.installed = {};
    if (isPrivate) {
      const profile = loadStockProfile(ROOT) as {
        component: Array<{ board: string; decoded_bytes: number; decoded_sha256: string }>;
      };
      const panel = profile.component.find(c => c.board === "PANEL")!;
      const data = readFileSync(join(folder, "panel.bin"));
      requireOk(
        data.length === panel.decoded_bytes &&
          splashproof.digest(data) === panel.decoded_sha256,
        "stock oracle requires the exact decoded PANEL",
      );
      this.stockImage = data; // immutable reference for every later ELF check
      this.assemble(join(FIXTURE, "stock.s"), "stock.o");
      this.assemble(join(FIXTURE, "tiles.s"), "tiles.o");
      this.assemble(join(FIXTURE, "observe.s"), "observe-alt.o", { altAbi: true });
    }
    const snapshot = join(folder, "model-source");
    this.sources = {};
    this.objects = {};
    this.modelRanges = null;
    for (const relPath of [
      "c/panel_splash.c",
      "c/panel_splash.h",
      "c/panel_letters.h",
      "tests/h8/splash/model.c",
    ]) {
      const body = readFileSync(join(ROOT, relPath));
      const dest = join(snapshot, relPath);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, body);
      this.sources[relPath] = splashproof.digest(body);
    }
    for (const [relPath, obj] of [
      ["c/panel_splash.c", "display.o"],
      ["tests/h8/splash/model.c", "model.o"],
    ] as const) {
      compileC(relPath, join(folder, obj), this.b, docker, {
        root: snapshot,
        headers: ["c/panel_splash.h", "c/panel_letters.h"],
      });
      this.objects[obj] = splashproof.digest(readFileSync(join(folder, obj)));
    }
    this.displayParts = splashproof.sections(this.b, join(folder, "display.o"), {
      executable: false,
    });
  }

  /** Accept only a pinned fresh decode; import it, never its build objects. */
  attach(variant: string, audit: string): void {
    const digests: Record<string, string> = {
      baseline: splashbaseline.DECODED,
      callsign: splashcallsign.DECODED,
    };
    const expectedDigest = digests[variant];
    requireOk(expectedDigest !== undefined, `unknown PANEL variant: ${variant}`);
    const image = readFileSync(join(audit, "panel.bin"));
    requireOk(splashproof.digest(image) === expectedDigest, "wrong finished PANEL decode");
    const obj = join(audit, "installed.o");
    this.assemble(join(FIXTURE, "stock.s"), obj, { cwd: audit });
    this.installed[variant] = [obj, image];
  }

  assemble(
    source: string,
    obj: string,
    options: { cwd?: string; altAbi?: boolean } = {},
  ): void {
    const { cwd = this.folder, altAbi = false } = options;
    // The three simulator-only write traps use an odd magic address, which
    // binutils warns about. Do not suppress unexpected assembler diagnostics.
    const args = [
      ...(altAbi ? ["--defsym", "ALT_ABI=1"] : []),
      "-o",
      obj,
      source,
    ];
    const p = spawnSync(join(this.b, "h8300-elf-as"), args, { cwd });
    if (p.error) throw p.error;
    if (p.status !== 0) {
      throw new Error(`assembly failed: ${basename(source)} (status ${p.status})`);
    }
    const stderrText = (p.stderr ?? Buffer.alloc(0)).toString("utf8");
    const unexpected = stderrText.split(/\r?\n/).filter(
      s =>
        s.trim().length > 0 &&
        !(
          s.endsWith("Assembler messages:") ||
          s.endsWith("Info: macro invoked from here") ||
          s.includes("Warning: branch operand has odd offset (c7)")
        ),
    );
    requireOk(unexpected.length === 0, `unexpected assembler diagnostics: ${basename(source)}`);
  }

  run(
    name: string,
    fb: Uint8Array,
    state: number,
    art: Uint8Array,
    callsign = false,
    options: RunOptions = {},
  ): SplashEvent[] {
    const {
      atFirstFlush = null,
      packaged = false,
      pcChecks = false,
      altAbi = false,
    } = options;
    requireOk(fb.length === 960 && art.length === 184, "invalid fixture data");
    const isPrivate = name !== "model" && name !== "wrong_pixel";
    const sprite =
      name === "sprite_logo" ||
      name === "sprite_caption" ||
      name === "sprite_wrong_shift";
    const starts: Record<string, string> = {
      boot: "jmp @0x11be:24",
      other: "jmp @0x8f92:24",
      // A preceding draw in the same CPU run; then enter the untouched stock caller.
      redraw: "jsr @0x219c:24\njmp @0x11be:24",
      fill: "jsr @0x5b98:24",
      postdraw: "jmp @0x11c2:24", // resume the unmodified caller before its flush
      model: "jsr @_run_model",
      wrong_pixel: "jsr @_run_wrong_pixel",
    };
    const t = this.folder;
    writeFileSync(
      join(t, "frame.bin"),
      Buffer.concat([Buffer.from([GUARDS[0]]), Buffer.from(fb), Buffer.from([GUARDS[1]])]),
    );
    writeFileSync(
      join(t, "asset.bin"),
      Buffer.concat([Buffer.from(art), Buffer.from([callsign ? 1 : 0])]),
    );
    let src = '.h8300sx\n.section .fixture,"ax"\n.global _scenario\n_scenario:\n';
    if (name === "postdraw") {
      // Replay the known stock flush entry context; this is deliberately
      // NOT a claim that the separate C fixture returns via the stock ABI.
      requireOk(
        atFirstFlush !== null &&
          atFirstFlush.kind === FLUSH &&
          atFirstFlush.regs[7] === 0x7fffc,
        "missing stock handoff context",
      );
      const handoff = Buffer.alloc(30);
      for (let i = 0; i < 7; i++) {
        handoff.writeUInt32BE(atFirstFlush!.regs[i] >>> 0, i * 4);
      }
      handoff[28] = atFirstFlush!.ccr;
      handoff[29] = atFirstFlush!.ccr;
      writeFileSync(join(t, "handoff.bin"), handoff);
      for (let i = 0; i < 7; i++) {
        src += `mov.l @handoff+${4 * i}:32,er${i}\n`;
      }
      src += "ldc.w @handoff+28:32,ccr\n";
    }
    const start = sprite ? "jsr @_test_resident_sprite" : starts[name];
    src += `${start}\njmp @_finish\n`;
    if (name === "postdraw") {
      src += '.balign 2\nhandoff:\n.incbin "handoff.bin"\n';
    }
    src += `.section .seed,"aw"\n.incbin "frame.bin"\n.section .state,"aw"\n.byte ${state}\n`;
    if (!isPrivate) {
      src += '.section .test_asset,"a"\n.incbin "asset.bin"\n';
    }
    if (sprite) {
      // Take the independent original columns from the compiled C's data.
      // Only gaps and an empty lower page are supplied; the stock renderer
      // performs the vertical shift. No composite or substitute logo.
      const glyphs = this.displayParts[".rodata"].data;
      requireOk(glyphs.length === 25, "unexpected model lettering");
      const colChunks: Buffer[] = [];
      for (let n = 0; n < 25; n += 5) {
        if (n > 0) colChunks.push(Buffer.from([0]));
        colChunks.push(glyphs.subarray(n, n + 5));
      }
      const columns = Buffer.concat(colChunks);
      const tiles = Buffer.alloc(columns.length * 2);
      for (let i = 0; i < columns.length; i++) {
        tiles[2 * i] = 0;
        tiles[2 * i + 1] = columns[i];
      }
      writeFileSync(join(t, "tiles.bin"), tiles);
      // These few immutable bytes live in the test fixture section.
      src +=
        '.section .fixture,"ax"\n.global _test_tiles, _test_with_tiles, _test_tile_shift\n' +
        `_test_tiles: .incbin "tiles.bin"\n_test_with_tiles: .byte ${name !== "sprite_logo" ? 1 : 0}\n` +
        `_test_tile_shift: .byte ${name === "sprite_wrong_shift" ? 0 : 2}\n`;
    }
    writeFileSync(join(t, "scenario.s"), src, "utf8");
    this.assemble(join(t, "scenario.s"), "scenario.o");

    let image = this.stockImage;
    let objects: string[];
    if (packaged) {
      requireOk(
        Object.hasOwn(this.installed, packaged) &&
          (name === "boot" || name === "redraw" || name === "other" || name === "fill"),
        "packaged run must enter a real stock path",
      );
      const [obj, installedImage] = this.installed[packaged];
      image = installedImage;
      objects = [obj]; // Only .incbin data from the finished SFL. No C objects.
    } else {
      objects = isPrivate ? ["stock.o"] : ["display.o", "model.o"];
      if (sprite) objects.push("tiles.o");
    }
    const layout = isPrivate ? "stock.x" : "model.x";
    const elf = join(t, "fixture.elf");
    const linkMap = join(t, "model.map");
    if (!isPrivate) {
      requireOk(
        objects.every(
          obj => splashproof.digest(readFileSync(join(t, obj))) === this.objects[obj],
        ),
        "model object differs from source snapshot build",
      );
      try {
        unlinkSync(linkMap);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
    runChecked(
      [
        join(this.b, "h8300-elf-ld"),
        "-m",
        "h8300sxelf",
        "-T",
        join(FIXTURE, layout),
        "-e",
        "_start",
        ...(isPrivate ? [] : ["-Map", linkMap]),
        "-o",
        elf,
        altAbi ? "observe-alt.o" : "observe.o",
        "scenario.o",
        ...objects,
      ],
      { cwd: t },
    );
    const loaded = splashproof.sections(this.b, elf);
    if (isPrivate) {
      requireOk(image !== null, "display fixture requires an authenticated decode");
      splashproof.compareStock(loaded, image!);
    } else {
      const ranges = splashproof.modelContributions(
        readFileSync(linkMap, "utf8"),
        loaded,
        this.displayParts,
      );
      requireOk(
        this.modelRanges === null ||
          JSON.stringify(this.modelRanges) === JSON.stringify(ranges),
        "model renderer changed between test links",
      );
      this.modelRanges = ranges;
    }
    // Never send the framebuffer/trace to the terminal, including on failure.
    const p = spawnSync(
      this.sim,
      ["--h8300sx", "--watch-cycles-int", "4000000", elf],
      { cwd: t, timeout: 10_000, maxBuffer: 64 * 1024 * 1024 },
    );
    const seen = events(p.status ?? -1, p.stdout ?? Buffer.alloc(0), { altAbi });
    if (pcChecks) {
      requireOk(
        Boolean(packaged) && name === "boot",
        "PC probes require a packaged startup run",
      );
      this.checkPcs(elf, p.stdout ?? Buffer.alloc(0), {
        callsign: packaged === "callsign",
      });
    }
    return seen;
  }

  checkPcs(
    elf: string,
    full: Buffer,
    options: {
      callsign?: boolean;
      runFn?: (
        cmd: string,
        args: readonly string[],
        cwd: string,
      ) => Pick<SpawnSyncReturns<Buffer>, "status" | "stdout" | "stderr">;
    } = {},
  ): void {
    const { callsign = false } = options;
    const runFn =
      options.runFn ??
      ((cmd: string, args: readonly string[], cwd: string) =>
        spawnSync(cmd, args, { cwd, timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }));
    // Separate processes, same unmodified ELF. A PC trap before and after the
    // first watchdog is distinguishable by the complete emitted output prefix.
    const probes: Array<[number, number | null]> = [
      [0x219c, 2],
      [0x5b88, 2],
      [0x5ba6, 3],
      ...(callsign ? ([[splashcallsign.LAYOUT[".caption"][0], 3]] as Array<[number, number | null]>) : []),
      [0x91000, null],
    ];
    for (const [address, prefixEvents] of probes) {
      const probe = runFn(
        this.sim,
        ["--h8300sx", "--watch-pc-int", `0x${address.toString(16)}`, elf],
        this.folder,
      );
      const out = probe.stdout ?? Buffer.alloc(0);
      const err = probe.stderr ?? Buffer.alloc(0);
      if (prefixEvents === null) {
        // Off-path control must run to the real marker.
        requireOk(
          probe.status === 37 && out.equals(full),
          "off-path PC probe did not finish normally",
        );
      } else {
        requireOk(
          probe.status === 5 &&
            err.includes(Buffer.from("signal 5", "ascii")) &&
            out.equals(full.subarray(0, prefixEvents * 998)),
          "missing installed display PC observation",
        );
      }
    }
  }
}

export type ModelRunFn = (
  name: string,
  fb: Uint8Array,
  state: number,
  art: Uint8Array,
  callsign?: boolean,
  options?: RunOptions,
) => SplashEvent[];

export function checkModel(
  run: ModelRunFn,
  initial: Uint8Array,
  state: number,
  art: Uint8Array,
  custom: boolean,
  options: { wrongPixel?: boolean } = {},
): Buffer {
  const seen = run(options.wrongPixel ? "wrong_pixel" : "model", initial, state, art, custom);
  requireOk(
    seen.length === 2 && seen[0].kind === WATCH && seen[1].kind === END,
    "C watchdog call order",
  );
  const initBuf = Buffer.from(initial.buffer, initial.byteOffset, initial.byteLength);
  requireOk(
    seen[0].frame.equals(initBuf) && seen[0].state === state,
    "C watchdog after clear",
  );
  const end = seen[seen.length - 1];
  requireOk(
    end.guards[0] === GUARDS[0] &&
      end.guards[1] === GUARDS[1] &&
      end.state === (state & 0xfe),
    "C clear state/guards",
  );
  requireOk(
    end.regs[4] === SEEDED[4] && end.regs[5] === SEEDED[5] && end.regs[6] === SEEDED[6],
    "C test-call ABI",
  );
  requireOk(
    end.frame.equals(expected(art, custom)),
    "C framebuffer differs from pixel specification",
  );
  return end.frame;
}

export function checkOrdinary(
  event: SplashEvent,
  baseline: Uint8Array,
  custom: Uint8Array,
): void {
  requireOk(
    event.guards[0] === 0x91 && event.guards[1] === 0,
    "ordinary stock neighboring bytes differ",
  );
  let lit = 0;
  let remaining = 0;
  for (let i = 0; i < baseline.length; i++) {
    const mask = baseline[i] ^ custom[i];
    lit += popcountByte(mask);
    remaining += popcountByte(event.frame[i] & mask);
  }
  requireOk(
    lit === 75 && remaining === 43,
    "ordinary screen retained unexpected callsign pixels",
  );
  // Regression fingerprint for this one neutral operating message, not a
  // physical LCD reference. The stock screen is not blank below the logo.
  requireOk(
    createHash("sha256").update(event.frame).digest("hex") ===
      "27891383c71e3840d65a4b81f8ecff7ce29c0c5d7f446cebdf7c4976e579ec84",
    "ordinary stock frame fingerprint differs",
  );
}

export function checkPrivate(
  run: ModelRunFn,
  initial: Uint8Array,
  state: number,
  art: Uint8Array,
  baseline: Buffer,
  custom: Buffer,
): readonly [number, number] {
  const seq = run("boot", initial, state, art);
  const expectedKinds = [
    WATCH,
    FLUSH,
    ...Array<number>(37).fill(TICK),
    WATCH,
    WATCH,
    FLUSH,
    END,
  ];
  requireOk(
    seq.length === expectedKinds.length && seq.every((s, i) => s.kind === expectedKinds[i]),
    "unexpected stock startup service order",
  );
  const initBuf = Buffer.from(initial.buffer, initial.byteOffset, initial.byteLength);
  requireOk(
    seq[0].frame.equals(initBuf) && seq[0].state === state,
    "stock service order/state",
  );
  requireOk(
    seq
      .slice(1, 39)
      .every(
        e =>
          e.frame.equals(baseline) &&
          e.guards[0] === GUARDS[0] &&
          e.guards[1] === GUARDS[1] &&
          e.state === (state & 0xfe),
      ),
    "stock startup frame/hold differs from C",
  );
  const ordinary = seq[seq.length - 2];
  checkOrdinary(ordinary, baseline, custom);
  const last = seq[seq.length - 1];
  requireOk(
    !ordinary.frame.equals(baseline) &&
      ordinary.frame.equals(last.frame) &&
      ordinary.state === last.state &&
      ordinary.guards[0] === last.guards[0] &&
      ordinary.guards[1] === last.guards[1],
    "did not reach a distinct ordinary display",
  );
  for (const frame of [baseline, custom]) {
    const result = run("postdraw", frame, seq[1].state, art, false, {
      atFirstFlush: seq[1],
    });
    // Except for the deliberate framebuffer substitution at first flush,
    // all observed CPU registers, CCR, state, neighboring bytes and ordered
    // events must rejoin the same stock sequence.
    requireOk(result.length === seq.length - 1, "stock continuation event count");
    for (let i = 0; i < result.length; i++) {
      const actual = result[i];
      const original = seq[i + 1];
      requireOk(
        actual.kind === original.kind &&
          actual.ccr === original.ccr &&
          actual.state === original.state &&
          actual.guards[0] === original.guards[0] &&
          actual.guards[1] === original.guards[1] &&
          actual.regs.length === original.regs.length &&
          actual.regs.every((r, idx) => r === original.regs[idx]),
        "stock continuation context or service order differs",
      );
      // Initial flush, 37 ready calls, and the first watchdog visit
      // (immediately before ordinary rendering clears the buffer).
      const requiredFrame = i <= 38 ? frame : original.frame;
      requireOk(
        actual.frame.equals(requiredFrame),
        "stock hold or ordinary redraw left a difference",
      );
    }
  }
  const other = run("other", initial, state, art);
  requireOk(
    other.length === 2 &&
      other[0].kind === WATCH &&
      other[1].kind === END &&
      other[1].frame.equals(baseline) &&
      other[1].guards[0] === GUARDS[0] &&
      other[1].guards[1] === GUARDS[1] &&
      other[1].state === (state & 0xfe),
    "other stock drawing caller",
  );
  const fill = run("fill", initial, state, art);
  requireOk(
    fill.length === 2 &&
      fill[0].kind === WATCH &&
      fill[1].kind === END &&
      fill[1].frame.equals(Buffer.alloc(960, 0xff)) &&
      fill[1].guards[0] === GUARDS[0] &&
      fill[1].guards[1] === GUARDS[1] &&
      fill[1].state === (state & 0xfe),
    "alternate stock fill",
  );
  return ordinary.guards;
}

export interface SpriteRunner {
  run(name: string, fb: Uint8Array, state: number, art: Uint8Array): SplashEvent[];
}

/** Read-only interface experiment, not execution of an installed composition. */
export function checkNativeSprite(runner: SpriteRunner, art: Uint8Array): void {
  const seed = Buffer.from(Array.from({ length: 960 }, (_, n) => (n * 17 + 73) % 256));
  for (const caseName of ["sprite_logo", "sprite_caption", "sprite_wrong_shift"]) {
    const observed = runner.run(caseName, seed, 255, art);
    requireOk(
      observed.length === 2 &&
        observed[0].kind === WATCH &&
        observed[1].kind === END &&
        observed[0].frame.equals(seed) &&
        observed[0].state === 255 &&
        observed[0].guards[0] === GUARDS[0] &&
        observed[0].guards[1] === GUARDS[1] &&
        observed[1].guards[0] === GUARDS[0] &&
        observed[1].guards[1] === GUARDS[1] &&
        observed[1].state === 254,
      "native sprite probe changed its clear/guard boundary",
    );
    const want = expected(art, caseName !== "sprite_logo");
    let distance = 0;
    const endFrame = observed[observed.length - 1].frame;
    for (let i = 0; i < want.length; i++) {
      distance += popcountByte(endFrame[i] ^ want[i]);
    }
    if (caseName === "sprite_wrong_shift") {
      requireOk(
        endFrame.equals(expected(art, true, { glyphY: 32 })),
        "unshifted sprite control did not draw at row 32",
      );
    }
    requireOk(
      distance === (caseName === "sprite_wrong_shift" ? 82 : 0),
      "native sprite pixel contract differs",
    );
  }
}

export function checkInstalled(
  runner: Fixture,
  art: Uint8Array,
  variant: string,
): number {
  const baseline = expected(art, false);
  const custom = expected(art, true);
  let comparisons = 0;
  const seeds: Array<[Buffer, number]> = [
    [Buffer.alloc(960), 0],
    [Buffer.from(Array.from({ length: 960 }, (_, j) => (j * 17 + 73) % 256)), 255],
  ];
  for (const [initial, state] of seeds) {
    for (const altAbi of [false, true]) {
      for (const caseName of ["boot", "redraw", "other", "fill"]) {
        const reference = runner.run(caseName, initial, state, art, false, { altAbi });
        const actual = runner.run(caseName, initial, state, art, false, {
          packaged: variant,
          pcChecks: state === 0 && !altAbi && caseName === "boot",
          altAbi,
        });
        const want = reference.map(e => ({ ...e }));
        if (caseName === "boot" || caseName === "redraw") {
          const again = caseName === "redraw" ? 1 : 0;
          const expectedKinds = [
            ...Array<number>(1 + again).fill(WATCH),
            FLUSH,
            ...Array<number>(37).fill(TICK),
            WATCH,
            WATCH,
            FLUSH,
            END,
          ];
          requireOk(
            reference.length === expectedKinds.length &&
              reference.every((e, idx) => e.kind === expectedKinds[idx]),
            "wrong stock display/hold service order",
          );
          for (let i = 1; i < 40 + again; i++) {
            requireOk(reference[i].frame.equals(baseline), "wrong stock logo on hold");
            if (variant === "callsign") {
              want[i] = { ...reference[i], frame: custom };
            }
          }
          checkOrdinary(actual[actual.length - 2], baseline, custom);
        } else {
          requireOk(
            reference.length === 2 &&
              reference[0].kind === WATCH &&
              reference[1].kind === END &&
              reference[1].frame.equals(
                caseName === "other" ? baseline : Buffer.alloc(960, 0xff),
              ),
            "wrong second caller or shared white fill",
          );
        }
        requireOk(
          eventsEqual(actual, want),
          `packaged ${variant} differs at a stock boundary: ${caseName}`,
        );
        comparisons += actual.length;
      }
    }
  }
  return comparisons;
}

export function checkModels(
  runner: Fixture,
  art: Uint8Array,
  options: { isPrivate: boolean },
): Record<string, ModelContribution> | null {
  const boundRun: ModelRunFn = (name, fb, state, a, c, opts) =>
    runner.run(name, fb, state, a, c, opts);
  let wrongPixelFailed = false;
  try {
    checkModel(boundRun, Buffer.alloc(960), 255, art, true, { wrongPixel: true });
  } catch (err) {
    if ((err as Error).message !== "C framebuffer differs from pixel specification") {
      throw err;
    }
    wrongPixelFailed = true;
  }
  if (!wrongPixelFailed) {
    throw new Error("undetected H8 one-pixel mutation");
  }
  const seeds: Array<[Buffer, number]> = [
    [Buffer.alloc(960), 0],
    [Buffer.from(Array.from({ length: 960 }, (_, j) => (j * 17 + 73) % 256)), 255],
  ];
  for (const [initial, state] of seeds) {
    const plain = checkModel(boundRun, initial, state, art, false);
    const custom = checkModel(boundRun, plain, state, art, true);
    checkModel(boundRun, custom, state, art, false);
    if (options.isPrivate) {
      checkPrivate(boundRun, initial, state, art, plain, custom);
    }
  }
  return runner.modelRanges;
}

export interface SplashCliArgs {
  tools?: string;
  stockZip?: string;
  gccImage?: string;
  referenceDecoder?: string;
  out?: string;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  let values: {
    tools?: string;
    "stock-zip"?: string;
    "gcc-image"?: string;
    "reference-decoder"?: string;
    out?: string;
    help?: boolean;
  };
  let positionals: string[];
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        tools: { type: "string" },
        "stock-zip": { type: "string" },
        "gcc-image": { type: "string" },
        "reference-decoder": { type: "string" },
        out: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (err) {
    process.stderr.write(`panel-splash: ${(err as Error).message}\n`);
    return 2;
  }
  if (values.help) {
    process.stdout.write(
      "Usage: mise run panel-splash [--tools <dir> --stock-zip <zip>] [--gcc-image <image>] [--reference-decoder <path>] [--out <dir>]\n",
    );
    return 0;
  }
  if (positionals.length > 0) {
    process.stderr.write(`panel-splash: unexpected positional argument: ${positionals[0]}\n`);
    return 2;
  }
  const cliArgs: SplashCliArgs = {
    tools: values.tools,
    stockZip: values["stock-zip"],
    gccImage: values["gcc-image"],
    referenceDecoder: values["reference-decoder"],
    out: values.out,
  };
  if (
    Boolean(cliArgs.tools) !== Boolean(cliArgs.stockZip) ||
    ((cliArgs.out || cliArgs.referenceDecoder) && !cliArgs.stockZip)
  ) {
    process.stderr.write(
      "panel-splash: supply --tools and --stock-zip together; --out and --reference-decoder need both\n",
    );
    return 2;
  }

  try {
    if (cliArgs.stockZip) {
      await splashpair.verify(cliArgs);
    } else {
      const temp = safeTemp();
      try {
        const t = temp.path;
        const runner = new Fixture(t, cliArgs.gccImage, false);
        for (const [name, buildFn] of [
          ["baseline", splashbaseline.build],
          ["callsign", splashcallsign.build],
        ] as const) {
          const dest = join(t, name);
          mkdirSync(dest);
          buildFn(dest, runner.b, cliArgs.gccImage);
        }
        splashlegend.build(t, runner.b, cliArgs.gccImage);
        const syntheticArt = Buffer.from(
          Array.from({ length: 184 }, (_, n) => (n * 37 + 13) % 256),
        );
        checkModels(runner, syntheticArt, { isPrivate: false });
        process.stdout.write(
          "Synthetic H8 frames, redraw and one-pixel control passed; both fixed C links verified. No firmware input or output.\n",
        );
      } finally {
        temp.cleanup();
      }
    }
    return 0;
  } catch (err) {
    process.stderr.write(`panel-splash: ${(err as Error).message}\n`);
    return 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = await main();
}
