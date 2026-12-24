/** Shared helpers for H8SX C-model vs. stock differential verification harnesses. */

import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { binutils, ROOT, runChecked } from "../h8cc.ts";

export { binutils, ROOT };

export type StockSlice = readonly [filename: string, start: number, end: number];

/** Pack a big-endian uint32 vector count followed by concatenated vector payloads. */
export function packVectors(vectors: readonly Uint8Array[]): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt32BE(vectors.length, 0);
  return Buffer.concat([header, ...vectors]);
}

/** Validate exit code 37, trailing completion marker, and exact record byte length. */
export function parseRecords(
  returncode: number,
  stdout: Buffer,
  expectedCount: number,
  marker: Buffer,
  recordSize: number,
  label?: string,
): Buffer[] {
  const hasMarker =
    stdout.length >= marker.length &&
    stdout.subarray(stdout.length - marker.length).equals(marker);
  if (returncode !== 37) {
    const prefix = label ? `${label} H8 sim failed` : "simulator exited";
    throw new Error(`${prefix} (rc=${returncode}, expected 37, marker=${hasMarker})`);
  }
  if (!hasMarker) {
    throw new Error(`simulator output missing ${marker.toString("ascii").trim()} marker`);
  }
  const body = stdout.subarray(0, stdout.length - marker.length);
  const expectedBytes = expectedCount * recordSize;
  if (body.length !== expectedBytes) {
    throw new Error(`expected ${expectedBytes} record bytes, got ${body.length}`);
  }
  const records: Buffer[] = [];
  for (let i = 0; i < expectedBytes; i += recordSize) {
    records.push(Buffer.from(body.subarray(i, i + recordSize)));
  }
  return records;
}

export interface CompileHostOracleOptions {
  cSources: readonly string[];
  driverSource?: string;
  exeName?: string;
  pedantic?: boolean;
}

/** Compile a host C99 differential oracle binary (idempotent if `exeName` already exists). */
export function compileHostOracle(workdir: string, options: CompileHostOracleOptions): string {
  const exe = join(workdir, options.exeName ?? "host_driver");
  if (existsSync(exe)) return exe;

  const sources = [...options.cSources];
  if (options.driverSource !== undefined) {
    const driverPath = join(workdir, "host_driver.c");
    writeFileSync(driverPath, options.driverSource, "utf8");
    sources.push(driverPath);
  }
  const cc = (process.env.CC ?? "").trim() || "cc";
  const flags = ["-std=c99", "-Wall", "-Wextra", "-Werror"];
  if (options.pedantic) flags.push("-pedantic");
  flags.push("-O2", `-I${join(ROOT, "c")}`);
  runChecked([cc, ...flags, ...sources, "-o", exe]);
  return exe;
}

/** Execute a compiled host C99 oracle and slice stdout into fixed-size records. */
export function runHostOracleExec(
  exe: string,
  args: readonly string[],
  expectedCount: number,
  recordSize: number,
  options: { stdin?: Buffer; label?: string } = {},
): Buffer[] {
  const out = runChecked([exe, ...args], { input: options.stdin });
  const expected = expectedCount * recordSize;
  if (out.length !== expected) {
    const name = options.label ? `host ${options.label} oracle` : "host oracle";
    throw new Error(`${name} returned ${out.length} bytes, expected ${expected}`);
  }
  const records: Buffer[] = [];
  for (let i = 0; i < expected; i += recordSize) {
    records.push(Buffer.from(out.subarray(i, i + recordSize)));
  }
  return records;
}

/** Write stock firmware slices into `workdir`. */
export function writeSlices(
  workdir: string,
  image: Buffer,
  slices: readonly StockSlice[],
): void {
  for (const [name, start, end] of slices) {
    writeFileSync(join(workdir, name), image.subarray(start, end));
  }
}

export interface AssembleAndLinkOptions {
  fixtureDir: string;
  stockAsm?: string;
  runnerAsm?: string;
  linkerScript?: string;
  elfName: string;
  includeWorkdir?: boolean;
  entry?: string;
  linkOrder?: "stock-first" | "runner-first";
  stockObjName?: string;
  runnerObjName?: string;
}

/** Assemble `stock.s` and `runner.s` and link them into an H8SX ELF executable. */
export function assembleAndLinkH8(
  workdir: string,
  bindir: string,
  options: AssembleAndLinkOptions,
): string {
  const stockAsm = join(options.fixtureDir, options.stockAsm ?? "stock.s");
  const runnerAsm = join(options.fixtureDir, options.runnerAsm ?? "runner.s");
  const linkerX = join(options.fixtureDir, options.linkerScript ?? "stock.x");
  const stockObj = join(workdir, options.stockObjName ?? "stock.o");
  const runnerObj = join(workdir, options.runnerObjName ?? "runner.o");
  const elf = join(workdir, options.elfName);

  const asPath = join(bindir, "h8300-elf-as");
  const asFlags = options.includeWorkdir === false ? [] : ["-I", workdir];
  const asOpts = options.includeWorkdir === false ? { cwd: workdir } : {};
  runChecked([asPath, ...asFlags, stockAsm, "-o", stockObj], asOpts);
  runChecked([asPath, ...asFlags, runnerAsm, "-o", runnerObj], asOpts);

  const objs = options.linkOrder === "runner-first" ? [runnerObj, stockObj] : [stockObj, runnerObj];
  const ldArgs = [join(bindir, "h8300-elf-ld"), "-m", "h8300sxelf", "-T", linkerX];
  if (options.entry) ldArgs.push("-e", options.entry);
  ldArgs.push(...objs, "-o", elf);
  runChecked(ldArgs);
  return elf;
}

/** Execute an H8SX ELF binary under `h8sx-elf-run --h8300sx`. */
export function runH8Elf(
  simBin: string,
  elfPath: string,
  options: { timeoutMs?: number } = {},
): { returncode: number; stdout: Buffer; stderr: Buffer } {
  const proc = spawnSync(simBin, ["--h8300sx", elfPath], {
    maxBuffer: 64 * 1024 * 1024,
    timeout: options.timeoutMs,
  });
  if (proc.error) throw proc.error;
  return {
    returncode: proc.status ?? -1,
    stdout: proc.stdout,
    stderr: proc.stderr,
  };
}

/** Compare host C99 oracle records against stock H8SX records byte-for-byte. */
export function assertRecordsMatch(
  vectors: readonly Uint8Array[],
  host: readonly Buffer[],
  stock: readonly Buffer[],
  formatMismatch: (idx: number, vec: Uint8Array, hostRec: Buffer, stockRec: Buffer) => string,
): number {
  if (vectors.length !== host.length || vectors.length !== stock.length) {
    throw new Error(
      `record count mismatch: vectors=${vectors.length}, host=${host.length}, stock=${stock.length}`,
    );
  }
  for (let i = 0; i < vectors.length; i++) {
    if (!host[i].equals(stock[i])) {
      throw new Error(formatMismatch(i, vectors[i], host[i], stock[i]));
    }
  }
  return vectors.length;
}

export interface SimCliArgs {
  sim?: string;
  main?: string;
  panel?: string;
  help: boolean;
}

export function parseSimCliArgs(
  argv: readonly string[],
  options: {
    prog: string;
    requireMain?: boolean;
    allowPanel?: boolean;
    requirePanel?: boolean;
    requireEither?: boolean;
  },
): SimCliArgs {
  const cliOptions: Record<string, { type: "string" | "boolean"; short?: string }> = {
    sim: { type: "string" },
    main: { type: "string" },
    help: { type: "boolean", short: "h" },
  };
  if (options.allowPanel || options.requirePanel) {
    cliOptions.panel = { type: "string" };
  }
  const { values } = parseArgs({
    args: [...argv],
    options: cliOptions,
    strict: true,
    allowPositionals: false,
  });
  const result: SimCliArgs = {
    sim: typeof values.sim === "string" ? values.sim : undefined,
    main: typeof values.main === "string" ? values.main : undefined,
    panel: typeof values.panel === "string" ? values.panel : undefined,
    help: values.help === true,
  };
  if (result.help) return result;
  if (options.requireMain && !result.main) {
    process.stderr.write(`${options.prog}: --main <MAIN.bin> is required\n`);
    process.exit(2);
  }
  if (options.requirePanel && !result.panel) {
    process.stderr.write(`${options.prog}: --panel <PANEL.bin> is required\n`);
    process.exit(2);
  }
  if (options.requireEither && !result.main && !result.panel) {
    process.stderr.write(`${options.prog}: supply --main <MAIN.bin> and/or --panel <PANEL.bin>\n`);
    process.exit(2);
  }
  return result;
}
