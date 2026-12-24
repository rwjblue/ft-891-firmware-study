/** Two fresh fixed display builds, installed execution, receipt, then local delivery. */

import { spawnSync } from "node:child_process";
import { globSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { defaultSim } from "../elfsim.ts";
import { loadStockProfile } from "../firmware-map.ts";
import { binutils, FLAGS, ROOT, runChecked } from "../h8cc.ts";
import { readStockInventory } from "../stock-zip.ts";
import { parseToml } from "../toml.ts";
import { PIN, pinnedFile } from "../voltmeter.ts";
import * as baseline from "./splashbaseline.ts";
import * as delivery from "./splashdelivery.ts";
import * as installed from "./splashinstalled.ts";
import * as legend from "./splashlegend.ts";
import * as proof from "./splashproof.ts";
import * as request from "./splashrequest.ts";
import * as sim from "./splashsim.ts";
import type { SplashCliArgs } from "./splashsim.ts";

export { ROOT };

export const BASE = "8869cd0e1a87b7feae0f274afb23ba271cf6a32d";
export const SOURCE_GLOBS = [
  "c/*",
  "ft891study/*.py",
  "tools/splash/*.ts",
  "tools/atomic-rename-dir.c",
  "tools/elfsim.ts",
  "tools/firmware-map.ts",
  "tools/h8cc.ts",
  "tools/localfiles.ts",
  "tools/map-source.ts",
  "tools/private-output.ts",
  "tools/simbuild.ts",
  "tools/stock-zip.ts",
  "tools/toml.ts",
  "tools/voltmeter.ts",
  "data/ft891-sim.toml",
  "tests/h8/splash/*",
  "mise*.toml",
  "mise*.lock",
  "mise/tasks/panel-splash",
  "data/reconstruction.toml",
  "data/stock-2022-12.toml",
  "data/voltmeter-source.sha256",
] as const;

function globToRegExp(pattern: string): RegExp {
  let re = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*") {
      re += "[^/]*";
    } else if (ch === "?") {
      re += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += "$";
  return new RegExp(re);
}

const SOURCE_GLOB_REGEXPS = SOURCE_GLOBS.map(globToRegExp);

export function matchesSourceGlob(posixPath: string): boolean {
  return SOURCE_GLOB_REGEXPS.some(re => re.test(posixPath));
}

export function originalSources(root: string = ROOT): Record<string, string> {
  const found = new Set<string>();
  for (const pattern of SOURCE_GLOBS) {
    for (const rel of globSync(pattern, { cwd: root })) {
      const normalized = rel.replaceAll("\\", "/");
      const full = join(root, normalized);
      if (statSync(full, { throwIfNoEntry: false })?.isFile()) {
        found.add(normalized);
      }
    }
  }
  const result: Record<string, string> = {};
  for (const rel of [...found].sort()) {
    result[rel] = proof.digest(readFileSync(join(root, rel)));
  }
  return result;
}

export interface AuditedCommit {
  id: string;
  author: string;
  subject: string;
  changed_paths: number;
  audited: boolean;
}

/** Make a receipt entry, validating only changes to fingerprinted inputs. */
export function auditCommit(
  revision: string,
  author: string,
  subject: string,
  numstat: ReadonlyArray<readonly [string, string, string]>,
): AuditedCommit {
  const inputs: Array<readonly [string, string]> = [];
  for (const [add, remove, name] of numstat) {
    if (matchesSourceGlob(name)) {
      inputs.push([add, remove]);
    }
  }
  if (inputs.length > 0) {
    if (author !== "Robert Jackson") {
      throw new Error("unexpected author in splash input history");
    }
    if (inputs.some(([add, remove]) => !/^\d+$/.test(add) || !/^\d+$/.test(remove))) {
      throw new Error("unexpected non-text change in splash input history");
    }
  }
  return {
    id: revision,
    author,
    subject,
    changed_paths: numstat.length,
    audited: inputs.length > 0,
  };
}

function command(args: readonly string[]): string {
  return runChecked(args, { cwd: ROOT }).toString("utf8").trim();
}

export function commitNumstat(
  revision: string,
): Array<readonly [string, string, string]> {
  // Use literal paths and represent renames as two changes so neither path is lost.
  const raw = runChecked(
    [
      "git",
      "diff-tree",
      "--no-commit-id",
      "--root",
      "--diff-merges=first-parent",
      "--numstat",
      "--no-renames",
      "-r",
      "-z",
      revision,
    ],
    { cwd: ROOT },
  );
  const rows: Array<readonly [string, string, string]> = [];
  for (const entry of raw.toString("utf8").split("\0")) {
    if (!entry) continue;
    const firstTab = entry.indexOf("\t");
    const secondTab = entry.indexOf("\t", firstTab + 1);
    if (firstTab === -1 || secondTab === -1) {
      throw new Error(`unexpected git numstat row: ${entry}`);
    }
    rows.push([
      entry.slice(0, firstTab),
      entry.slice(firstTab + 1, secondTab),
      entry.slice(secondTab + 1),
    ]);
  }
  return rows;
}

export function history(options: { shipping: boolean }): Record<string, unknown> {
  // Read local history only. No fetch, tag, push, or write to a bookmark.
  const parent = command(["jj", "log", "-r", "@-", "--no-graph", "-T", "commit_id"]);
  runChecked(["git", "merge-base", "--is-ancestor", BASE, parent], { cwd: ROOT });
  const dirty = command(["jj", "diff", "--name-only"]).length > 0;
  if (options.shipping && dirty) {
    throw new Error("commit the reviewed source before delivering the pair");
  }
  const rawFields = runChecked(
    [
      "jj",
      "log",
      "--no-graph",
      "-r",
      `${BASE}..@-`,
      "-T",
      'commit_id ++ "\\0" ++ author.name() ++ "\\0" ++ description.first_line() ++ "\\0"',
    ],
    { cwd: ROOT },
  ).toString("utf8");
  const fields = rawFields.split("\0");
  const commits: AuditedCommit[] = [];
  if (fields.length > 1) {
    const usable = fields.slice(0, -1);
    if (usable.length % 3 !== 0) {
      throw new Error("unexpected jj log field count");
    }
    for (let i = 0; i < usable.length; i += 3) {
      const [revision, author, subject] = [usable[i], usable[i + 1], usable[i + 2]];
      commits.push(auditCommit(revision, author, subject, commitNumstat(revision)));
    }
  }
  return { base: BASE, working_copy_dirty: dirty, local_commits: commits };
}

export function publicGates(
  tools: string,
  image: string | null,
): Record<string, { passed: boolean; command: string[] }> {
  const compiler = image ? ["--gcc-image", image] : [];
  const results: Record<string, { passed: boolean; command: string[] }> = {};
  const checks: Array<[string, string[]]> = [
    ["vendor_free_check", ["mise", "run", "check"]],
    ["mise_task_validation", ["mise", "tasks", "validate"]],
    [
      "source_only_voltmeter",
      ["mise", "run", "reproduce-voltmeter", tools, "--source-only", ...compiler],
    ],
    ["pinned_h8_controls", ["mise", "run", "test-h8", ...compiler]],
  ];
  for (const [name, cmd] of checks) {
    const proc = spawnSync(cmd[0], cmd.slice(1), {
      cwd: ROOT,
      timeout: 180_000,
    });
    if (proc.error || proc.status !== 0) {
      throw new Error(`${name} failed with status ${proc.status ?? -1}; no output`);
    }
    results[name] = { passed: true, command: cmd };
  }
  return results;
}

export function toolManifest(
  tools: string,
  image: string | null,
): Record<string, unknown> {
  const b = binutils();
  const go = join(command(["mise", "where", "go@1.21.13"]), "bin", "go");
  const simulator = defaultSim();
  const bins = [
    ...["as", "ld", "objdump", "nm"].map(n => join(b, `h8300-elf-${n}`)),
    go,
    simulator,
  ];
  const versions: Record<string, string> = {};
  for (const k of ["as", "ld", "objdump", "nm"]) {
    versions[k] = command([join(b, `h8300-elf-${k}`), "--version"]).split(/\r?\n/)[0] ?? "";
  }
  const goVersion = command([go, "version"]);
  if (!goVersion.startsWith("go version go1.21.13 ")) {
    throw new Error("PANEL packager requires Go 1.21.13");
  }
  if (!Object.values(versions).every(v => v.endsWith(" 2.47.20260726"))) {
    throw new Error("PANEL link requires pinned binutils 2.47");
  }
  const executableSha256: Record<string, string> = {};
  for (const p of bins) {
    executableSha256[basename(p)] = proof.digest(readFileSync(p));
  }
  return {
    binutils: versions,
    h8_gcc: "16.2.1",
    h8_simulator: "ft891-h8sx-mit",
    go: goVersion,
    executable_sha256: executableSha256,
    gcc_image_id: image,
    compiler_flags: [...FLAGS],
    packager_revision: PIN,
    packager_source_sha256: proof.digest(pinnedFile(tools, "cmd/ft891patch/main.go")),
  };
}

async function one(
  t: string,
  args: SplashCliArgs,
  image: string | null,
  first: boolean,
): Promise<{
  result: delivery.ReceiptBuild & Record<string, unknown>;
  files: Record<string, string>;
}> {
  const art = await sim.privatePanel(t, args.tools!, args.stockZip!, {
    referenceDecoder: args.referenceDecoder,
  });
  const runner = new sim.Fixture(t, image, true);
  const ancillary: Record<string, unknown> = {};
  if (first) {
    ancillary.model_sections = sim.checkModels(runner, art, { isPrivate: true });
    const { stage } = legend.build(t, runner.b, image);
    ancillary.original_text_stage_cases = legend.compare(
      runner,
      stage,
      sim.expected(art, false),
      sim.events,
      sim.MARKER,
    );
    ancillary.stock_request_cases = request.check(runner);
    sim.checkNativeSprite(runner, art);
    ancillary.native_sprite_wrong_row_pixels = 82;
  }
  const variants: Record<string, delivery.ReceiptVariant> = {};
  const files: Record<string, string> = {};
  for (const variant of Object.keys(delivery.HASHES)) {
    const { audit, report } = baseline.prepare(t, runner.b, image, runner.stockImage!, {
      callsign: variant === "callsign",
    });
    const path = join(dirname(audit), baseline.FILENAME);
    if (args.referenceDecoder) {
      sim.corroboratePanel(
        audit,
        args.referenceDecoder,
        readFileSync(join(audit, "panel.bin")),
        { packed: path },
      );
    }
    runner.attach(variant, audit);
    const records = sim.checkInstalled(runner, art, variant);
    sim.requireOk(records === 364, "missing installed service records");
    const entry: delivery.ReceiptVariant = {
      ...(report as delivery.ReceiptVariant),
      installed_event_records: records,
    };
    variants[variant] = entry;
    files[variant] = path;
    process.stdout.write(
      `${variant}: ${entry.installed_event_records} full installed service records; SFL ${entry.sfl_sha256}\n`,
    );
  }
  const images = installed.imageInputs(runner);
  const startup = installed.preboot(runner, art, sim.expected, images);
  const secondary = installed.messages(
    runner,
    art,
    sim.expected,
    sim.events,
    sim.MARKER,
    images,
    { countPcs: first },
  );
  process.stdout.write(
    `Initialized startup, one-pixel fault, ${secondary.full_message_comparisons_both_variants} full messages and ${secondary["200_poll_comparisons_both_variants"]} indicator sequences passed.\n`,
  );
  return {
    result: {
      variants,
      preboot: startup,
      messages: secondary,
      setup_controls: ancillary,
      corroborated_all_three_decodes: Boolean(args.referenceDecoder),
    },
    files,
  };
}

export async function verify(args: SplashCliArgs): Promise<void> {
  const out = args.out ? delivery.destination(args.out) : null;
  const stockZip = realpathSync.native(args.stockZip!);
  delivery.privateParent(dirname(stockZip));
  const profile = loadStockProfile(ROOT);
  const inventory = await readStockInventory(stockZip, profile);
  if (!inventory.every(row => row.matches)) {
    throw new Error("expected the exact stock December 2022 archive and all members");
  }
  const tools = realpathSync.native(args.tools!);
  const image = args.gccImage
    ? command(["docker", "image", "inspect", "--format", "{{.Id}}", args.gccImage])
    : null;
  if (image && !(image.startsWith("sha256:") && image.length === 71)) {
    throw new Error("unrecognized local GCC image ID");
  }
  const resolvedArgs: SplashCliArgs = { ...args, stockZip, tools };
  const sources = originalSources();
  const commits = history({ shipping: out !== null });
  const reconstruction = parseToml(
    readFileSync(join(ROOT, "data/reconstruction.toml"), "utf8"),
  ) as { subsystem: Array<Record<string, unknown>> };
  const ledger = reconstruction.subsystem[0];
  if (out && !ledger.final_chain_review) {
    throw new Error("final independent chain review is not recorded");
  }
  const gates = publicGates(tools, image);
  const pins = toolManifest(tools, image);
  const scratch = sim.safeTemp();
  try {
    const t = scratch.path;
    const builds: Array<delivery.ReceiptBuild & Record<string, unknown>> = [];
    let lastFiles: Record<string, string> = {};
    for (let i = 0; i < 2; i++) {
      const runDir = join(t, `fresh-${i + 1}`);
      mkdirSync(runDir, { mode: 0o700 });
      process.stdout.write(`Fresh build ${i + 1}/2:\n`);
      const { result, files } = await one(runDir, resolvedArgs, image, i === 0);
      builds.push(result);
      lastFiles = files;
    }
    // Bind both full wrappers, decodes, all source and object fingerprints,
    // relocated regions, maps and event counts across independent builds.
    sim.requireOk(
      delivery.stringifySortedJson(builds[0].variants) ===
        delivery.stringifySortedJson(builds[1].variants) &&
        delivery.stringifySortedJson(builds[0].preboot) ===
          delivery.stringifySortedJson(builds[1].preboot),
      "two fresh fixed builds disagree",
    );
    sim.requireOk(
      delivery.stringifySortedJson(originalSources()) ===
        delivery.stringifySortedJson(sources) &&
        delivery.stringifySortedJson(history({ shipping: out !== null })) ===
          delivery.stringifySortedJson(commits),
      "source or local history changed during verification",
    );
    const receipt: delivery.DeliveryReceipt = {
      scope: "Offline PANEL 01-01 display only; no updater or hardware test.",
      two_fresh_builds: true,
      builds,
      public_gates: gates,
      source_sha256: sources,
      tools: pins,
      inputs: {
        archive: profile.archive,
        components: profile.component,
        reference_decoder_sha256: args.referenceDecoder
          ? sim.REFERENCE_DECODER_SHA256
          : null,
      },
      history: commits,
      review: {
        source: ledger.source_review ?? null,
        final_chain: ledger.final_chain_review ?? null,
      },
      files: Object.fromEntries(
        Object.keys(delivery.HASHES).map(v => [v, `${v}/${baseline.FILENAME}`]),
      ),
      output_directory: out,
      limits: [
        "Display I/O, hardware watchdog, timer progression, ADC completion, MAIN transport and key input are modeled or stubbed as documented for each fixture.",
        "No evidence of updater acceptance, physical boot/timing, recovery, RF behavior or radio usability. MAIN and DSP remain factory inputs only.",
      ],
    };
    if (out) {
      const digest = delivery.deliver(out, lastFiles, receipt);
      process.stdout.write(
        `Private pair: ${out}\nReceipt: ${join(out, "receipt.json")}  SHA-256 ${digest}\n`,
      );
    } else {
      process.stdout.write(
        "Both finished PANEL updates passed twice. Temporary files discarded; no delivery.\n",
      );
    }
    const messages0 = builds[0].messages as Record<string, unknown>;
    process.stdout.write(
      `Stock executed bytes by routine: ${delivery
        .stringifySortedJson(messages0.stock_executed_bytes_by_routine)
        .trim()}\n`,
    );
    for (const [v, e] of Object.entries(builds[0].variants)) {
      process.stdout.write(`${v} source bytes: ${JSON.stringify(e.source_bytes)}\n`);
    }
  } finally {
    scratch.cleanup();
  }
}
