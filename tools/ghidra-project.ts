/** Import a verified decoded MAIN, PANEL, or DSP image into a new private Ghidra project. */

import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants as fsConstants,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { loadMap, loadStockProfile, stageMap, type FirmwareMap } from "./firmware-map.ts";
import { privateOutputPath, renameDirectory } from "./localfiles.ts";
import { DECODED_BOARDS, readStockDecoded } from "./stock-main.ts";
import { parseToml } from "./toml.ts";

export const ROOT = resolve(import.meta.dirname, "..");
export const TIMEOUT_SECONDS = 60;
export const COMPILER_SPECS: Record<string, string> = {
  __stdcall: "default",
  __regparam2: "__regparam2",
  __regparam3: "__regparam3",
};

export interface InlineDispatcher {
  readonly address: number;
  readonly callSites: number;
  readonly outOfRange: string;
  readonly wordAddress?: number;
}

export interface BoardSettings {
  readonly board: string;
  readonly version: string;
  readonly key: string;
  readonly language: string;
  readonly imageBase: number;
  readonly setupScript: string;
  readonly callingConvention: string;
  readonly module: string;
  readonly inlineDispatcher?: InlineDispatcher;
  readonly nonReturning: readonly number[];
}

export interface InlineReportCounts {
  inline_call_sites: number;
  inline_handler_entries: number;
  inline_switch_sites: number;
}

export type HeadlessExec = (
  argv: string[],
  options: { env: NodeJS.ProcessEnv; consoleLogPath?: string },
) => void;

export interface GhidraProjectDeps {
  root?: string;
  profile?: Record<string, unknown>;
  settingsFor?: (board: string, version?: string) => BoardSettings;
  loadMap?: (path: string) => { map: FirmwareMap; decodedSha256: string };
  headless?: () => string;
  exec?: HeadlessExec;
}

export function inlineDispatcherArgs(dispatcher: InlineDispatcher): [string, string, string] {
  let addresses = `0x${dispatcher.address.toString(16)}`;
  if (dispatcher.wordAddress !== undefined) {
    addresses += `,0x${dispatcher.wordAddress.toString(16)}`;
  }
  return [addresses, String(dispatcher.callSites), dispatcher.outOfRange];
}

export function allowedNonReturning(settings: BoardSettings): number[] {
  const addrs = new Set<number>(settings.nonReturning);
  if (settings.inlineDispatcher !== undefined) {
    addrs.add(settings.inlineDispatcher.address);
    if (settings.inlineDispatcher.wordAddress !== undefined) {
      addrs.add(settings.inlineDispatcher.wordAddress);
    }
  }
  return [...addrs].sort((a, b) => a - b);
}

export function nonReturningArg(settings: BoardSettings): string | undefined {
  if (settings.nonReturning.length === 0) return undefined;
  return `--non-returning=${settings.nonReturning.map(addr => `0x${addr.toString(16)}`).join(",")}`;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function settingsFor(
  board: string,
  version?: string,
  options: { root?: string; profile?: Record<string, unknown> } = {},
): BoardSettings {
  const root = options.root ?? ROOT;
  let resolvedVersion = version;
  if (resolvedVersion === undefined) {
    const profile = options.profile ?? loadStockProfile(root);
    const components = Array.isArray(profile.component) ? profile.component : [];
    const match = components.find(
      (entry): entry is Record<string, unknown> =>
        isPlainRecord(entry) && entry.board === board && typeof entry.version === "string",
    );
    if (!match) {
      throw new Error(`no stock component version found for ${board}`);
    }
    resolvedVersion = match.version as string;
  }
  const path = join(root, "data", "ghidra", `${board}-${resolvedVersion}.toml`);
  const values = parseToml(readFileSync(path, "utf8"));
  const allowedKeys = new Set([
    "language",
    "image_base",
    "setup_script",
    "calling_convention",
    "module",
    "inline_dispatcher",
    "non_returning",
  ]);
  for (const key of Object.keys(values)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`${path}: unexpected key '${key}'`);
    }
  }

  const language = values.language;
  const imageBase = values.image_base;
  const setupScript = values.setup_script;
  const callingConvention = values.calling_convention;
  const moduleName = values.module;
  if (
    typeof language !== "string" ||
    !isNonNegativeInt(imageBase) ||
    typeof setupScript !== "string" ||
    typeof callingConvention !== "string" ||
    typeof moduleName !== "string"
  ) {
    throw new Error(`${path}: invalid board settings`);
  }

  let inlineDispatcher: InlineDispatcher | undefined;
  if ("inline_dispatcher" in values) {
    const raw = values.inline_dispatcher;
    if (!isPlainRecord(raw)) {
      throw new Error(`${path}: inline_dispatcher must be a table`);
    }
    const allowedInlineKeys = new Set(["address", "call_sites", "out_of_range", "word_address"]);
    for (const key of Object.keys(raw)) {
      if (!allowedInlineKeys.has(key)) {
        throw new Error(`${path}: unexpected inline_dispatcher key '${key}'`);
      }
    }
    if (
      !isNonNegativeInt(raw.address) ||
      !isNonNegativeInt(raw.call_sites) ||
      typeof raw.out_of_range !== "string" ||
      ("word_address" in raw && !isNonNegativeInt(raw.word_address))
    ) {
      throw new Error(`${path}: invalid inline_dispatcher settings`);
    }
    inlineDispatcher = {
      address: raw.address,
      callSites: raw.call_sites,
      outOfRange: raw.out_of_range,
      ...(raw.word_address !== undefined ? { wordAddress: raw.word_address as number } : {}),
    };
  }

  let nonReturning: number[] = [];
  if ("non_returning" in values) {
    const raw = values.non_returning;
    if (!Array.isArray(raw) || raw.some(addr => !isNonNegativeInt(addr))) {
      throw new Error(`${path}: non_returning must be a list of addresses`);
    }
    const unique = new Set(raw);
    if (unique.size !== raw.length) {
      throw new Error(`${path}: duplicate address in non_returning`);
    }
    nonReturning = [...raw].sort((a, b) => a - b);
  }

  return {
    board,
    version: resolvedVersion,
    key: `${board}-${resolvedVersion}`,
    language,
    imageBase,
    setupScript,
    callingConvention,
    module: moduleName,
    ...(inlineDispatcher !== undefined ? { inlineDispatcher } : {}),
    nonReturning,
  };
}

export function headless(root: string = ROOT): string {
  const result = spawnSync("mise", ["where", "http:ft891-ghidra"], {
    cwd: root,
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    throw new Error("run 'mise install' from the study checkout");
  }
  const launcher = join(result.stdout.trim(), "support", "analyzeHeadless");
  try {
    accessSync(launcher, fsConstants.X_OK);
  } catch {
    throw new Error("missing analyzeHeadless; run 'mise install'");
  }
  return launcher;
}

function defaultExec(
  argv: string[],
  options: { env: NodeJS.ProcessEnv; consoleLogPath?: string },
): void {
  const [command, ...args] = argv;
  if (options.consoleLogPath !== undefined) {
    // Do not echo model warnings or firmware-derived text to the terminal.
    const fd = openSync(options.consoleLogPath, "w");
    try {
      const result = spawnSync(command, args, {
        env: options.env,
        stdio: ["ignore", fd, fd],
      });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        throw new Error(`Command '${command}' returned non-zero exit status ${result.status ?? result.signal}`);
      }
    } finally {
      closeSync(fd);
    }
    return;
  }
  const result = spawnSync(command, args, {
    env: options.env,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Command '${command}' returned non-zero exit status ${result.status ?? result.signal}`);
  }
}

export interface RunHeadlessOptions {
  convention?: string;
  mapFile?: string;
  post?: readonly string[];
  deleteProject?: boolean;
  root?: string;
  deps?: Pick<GhidraProjectDeps, "headless" | "exec">;
}

export function runHeadless(
  settings: BoardSettings,
  project: string,
  work: string,
  data: Buffer,
  options: RunHeadlessOptions = {},
): void {
  const root = options.root ?? ROOT;
  const resolveHeadless = options.deps?.headless ?? (() => headless(root));
  const exec = options.deps?.exec ?? defaultExec;
  const launcher = resolveHeadless();
  const board = settings.board;
  const convention = options.convention || settings.callingConvention;
  const spec = COMPILER_SPECS[convention] ?? convention;

  mkdirSync(project, { mode: 0o700, recursive: true });
  chmodSync(project, 0o700);
  const checked = join(work, `${board}.bin`);
  // Import the checked bytes, not a second read of the input path.
  writeFileSync(checked, data);
  const setup = join(work, "setup.result");
  const log = join(work, "headless.log");
  const config = join(work, "config");
  const cache = join(work, "cache");
  mkdirSync(config);
  mkdirSync(cache);

  const argv: string[] = [
    launcher,
    project,
    board,
    "-import",
    checked,
    "-loader",
    "BinaryLoader",
    "-loader-baseAddr",
    `0x${settings.imageBase.toString(16)}`,
    "-processor",
    settings.language,
    "-cspec",
    spec,
    "-scriptPath",
    join(root, "tools", "ghidra"),
    "-preScript",
    settings.setupScript,
    setup,
  ];
  if (options.mapFile !== undefined) {
    argv.push(options.mapFile);
    if (settings.inlineDispatcher !== undefined) {
      argv.push(...inlineDispatcherArgs(settings.inlineDispatcher));
    }
  }
  const nrArg = nonReturningArg(settings);
  if (nrArg !== undefined) {
    argv.push(nrArg);
  }
  if (options.post && options.post.length > 0) {
    argv.push("-postScript", ...options.post);
  }
  const deleteProject = options.deleteProject ?? false;
  if (deleteProject) {
    argv.push("-max-cpu", "1", "-deleteProject");
  }
  argv.push("-log", log);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_CONFIG_HOME: config,
    XDG_CACHE_HOME: cache,
  };
  exec(argv, {
    env,
    ...(deleteProject ? { consoleLogPath: join(work, "console.log") } : {}),
  });

  // Headless reports some failures in its log without returning nonzero.
  const setupStat = statSync(setup, { throwIfNoEntry: false });
  if (!setupStat?.isFile() || readFileSync(setup, "utf8") !== "PASS\n") {
    throw new Error("Ghidra setup did not complete");
  }
  const logStat = statSync(log, { throwIfNoEntry: false });
  const report = logStat?.isFile() ? readFileSync(log).toString("utf8") : "";
  if (!report.includes("REPORT: Analysis succeeded for file:")) {
    throw new Error("Ghidra did not report analysis success");
  }
  if (
    !deleteProject &&
    (!report.includes("REPORT: Save succeeded for:") ||
      !statSync(join(project, `${board}.gpr`), { throwIfNoEntry: false })?.isFile() ||
      !statSync(join(project, `${board}.rep`), { throwIfNoEntry: false })?.isDirectory())
  ) {
    throw new Error("Ghidra did not save the project");
  }
}

export function readInlineReport(path: string, expected: number): InlineReportCounts {
  if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
    throw new Error("incomplete inline table recovery report");
  }
  let counts: Record<string, unknown>;
  try {
    counts = parseToml(readFileSync(path, "utf8"));
  } catch {
    throw new Error("incomplete inline table recovery report");
  }
  const expectedKeys = new Set(["inline_call_sites", "inline_handler_entries", "inline_switch_sites"]);
  const keys = Object.keys(counts);
  if (
    keys.length !== expectedKeys.size ||
    keys.some(k => !expectedKeys.has(k)) ||
    Object.values(counts).some(v => !isNonNegativeInt(v))
  ) {
    throw new Error("incomplete inline table recovery report");
  }
  const typed = counts as unknown as InlineReportCounts;
  if (
    typed.inline_call_sites !== expected ||
    typed.inline_handler_entries === 0 ||
    typed.inline_switch_sites > expected
  ) {
    throw new Error("incomplete inline table recovery report");
  }
  return typed;
}

export interface CreateProjectOptions {
  convention?: string;
  applyMap?: boolean;
  deps?: GhidraProjectDeps;
}

export function createProject(
  board: string,
  image: string,
  path: string,
  options: CreateProjectOptions = {},
): string {
  const deps = options.deps ?? {};
  const root = deps.root ?? ROOT;
  const applyMap = options.applyMap ?? true;
  const data = readStockDecoded(image, board, { root, profile: deps.profile });
  const out = privateOutputPath(path);
  const settings = deps.settingsFor
    ? deps.settingsFor(board)
    : settingsFor(board, undefined, { root, profile: deps.profile });
  const mapPath = join(root, "data", "map", `${settings.key}.tsv`);
  const table = applyMap
    ? (deps.loadMap ? deps.loadMap(mapPath).map : loadMap(root, mapPath, deps.profile).map)
    : undefined;

  // Ghidra rejects project paths with dot-prefixed components. Use the final
  // name so Ghidra validates it before delivery.
  const outParent = dirname(out);
  const outName = basename(out);
  const work = mkdtempSync(join(outParent, "ft891-ghidra-"));
  try {
    const stage = join(work, "staging", outName);
    let mapFile: string | undefined;
    let applyResult: string | undefined;
    let inlineReport: string | undefined;
    let post: string[] = [];
    if (table !== undefined) {
      mapFile = join(work, "map.tsv");
      stageMap(table.rows, mapFile);
      applyResult = join(work, "apply.result");
      const inline = settings.inlineDispatcher;
      const extra: string[] = [];
      if (inline !== undefined) {
        inlineReport = join(work, "inline-result.toml");
        const [addresses, callSites] = inlineDispatcherArgs(inline);
        extra.push(addresses, callSites, inlineReport);
      }
      post = [
        "ExportDecomp.java",
        "apply",
        mapFile,
        String(TIMEOUT_SECONDS),
        applyResult,
        ...extra,
      ];
      const nrArg = nonReturningArg(settings);
      if (nrArg !== undefined) {
        post.push(nrArg);
      }
    }
    runHeadless(settings, stage, work, data, {
      convention: options.convention,
      mapFile,
      post,
      deleteProject: false,
      root,
      deps,
    });
    if (
      applyResult !== undefined &&
      (!statSync(applyResult, { throwIfNoEntry: false })?.isFile() ||
        readFileSync(applyResult, "utf8") !== "PASS\n")
    ) {
      throw new Error("Ghidra map apply did not complete");
    }
    if (inlineReport !== undefined && settings.inlineDispatcher !== undefined) {
      readInlineReport(inlineReport, settings.inlineDispatcher.callSites);
    }
    privateOutputPath(out);
    renameDirectory(outParent, relative(outParent, stage), outName, { exchange: false });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return join(out, `${board}.gpr`);
}

function usageText(): string {
  const boards = DECODED_BOARDS.join(",");
  const conventions = Object.keys(COMPILER_SPECS).join(",");
  return (
    `usage: mise run ghidra-project [-h] [--convention {${conventions}}] [--no-map] ` +
    `{${boards}} decoded_image project_dir\n`
  );
}

export interface MainIo {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  deps?: GhidraProjectDeps;
}

export function main(argv: readonly string[] = process.argv.slice(2), io: MainIo = {}): number {
  const writeOut = io.stdout ?? (text => process.stdout.write(text));
  const writeErr = io.stderr ?? (text => process.stderr.write(text));

  let convention: string | undefined;
  let noMap = false;
  const positional: string[] = [];
  let endOfFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && (arg === "-h" || arg === "--help")) {
      writeOut(
        `${usageText()}\n` +
          "Import a verified decoded MAIN, PANEL, or DSP image into a new private Ghidra project.\n\n" +
          "options:\n" +
          "  -h, --help            show this help message and exit\n" +
          `  --convention {${Object.keys(COMPILER_SPECS).join(",")}}\n` +
          "                        override the board's default calling convention\n" +
          "  --no-map              skip the firmware map, typed I/O registers and inline jump-table recovery\n",
      );
      return 0;
    }
    if (!endOfFlags && arg === "--no-map") {
      noMap = true;
      continue;
    }
    if (!endOfFlags && (arg === "--convention" || arg.startsWith("--convention="))) {
      let value: string | undefined;
      if (arg === "--convention") {
        if (i + 1 >= argv.length) {
          writeErr(`${usageText()}ghidra-project: error: argument --convention: expected one argument\n`);
          return 2;
        }
        value = argv[++i];
      } else {
        value = arg.slice("--convention=".length);
      }
      if (!Object.hasOwn(COMPILER_SPECS, value)) {
        writeErr(
          `${usageText()}ghidra-project: error: argument --convention: invalid choice: '${value}' ` +
            `(choose from ${Object.keys(COMPILER_SPECS).join(", ")})\n`,
        );
        return 2;
      }
      convention = value;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-")) {
      writeErr(`${usageText()}ghidra-project: error: unrecognized arguments: ${arg}\n`);
      return 2;
    }
    positional.push(arg);
  }

  if (positional.length !== 3) {
    writeErr(`${usageText()}ghidra-project: error: expected board, decoded_image, and project_dir\n`);
    return 2;
  }
  const [board, decodedImage, projectDir] = positional;
  if (!(DECODED_BOARDS as readonly string[]).includes(board)) {
    writeErr(
      `${usageText()}ghidra-project: error: argument board: invalid choice: '${board}' ` +
        `(choose from ${DECODED_BOARDS.join(", ")})\n`,
    );
    return 2;
  }

  try {
    const gprPath = createProject(board, decodedImage, projectDir, {
      convention,
      applyMap: !noMap,
      deps: io.deps,
    });
    writeOut(`Open ${gprPath} with 'mise exec -- ghidraRun'.\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    writeErr(`ghidra-project: ${message}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = main();
}
