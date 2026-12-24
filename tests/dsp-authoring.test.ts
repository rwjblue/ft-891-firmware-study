/** Keep new DSP reports on the cataloged TypeScript path in offline CI. */

import assert from "node:assert/strict";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { GROUP_OUTPUTS } from "../tools/check-dsp-execution.ts";

const ROOT = resolve(import.meta.dirname, "..");
const RUNNER = "tools/check-dsp-execution.ts";

// All legacy Python DSP models have been retired; keep the ceiling at zero.
const LEGACY_MODELS: ReadonlySet<string> = new Set();
const LEGACY_REPORTS: ReadonlySet<string> = new Set(
  `
  result commands interrupts
  rts-cosine timers meters spi ramps fft
  rx-demod-setup rx-am-envelope rx-fm-af
  rx-low-cut ctcss cw-zerobeat rx-if-width rx-if-stages rx-if-cw-data rx-resets
  notches nb-setup agc apf apf-linked apf-sample rx-contour soft-division
  rts-tangent codec mcasp dma startup blocks switches filters af-cut-init fir-steps
  runs cascades live mod-resets mod-dispatch baseband tx-input audio-out voice erases
  recordings playback epwm epwm-output epwm-timebase tx-voice tx-processor tx-eq
  gain-math tx-compression
  `
    .trim()
    .split(/\s+/),
);

// Only exact model paths / report names. Values explain why and when to remove it.
const TRANSITIONAL_MODELS: Record<string, string> = {};
const TRANSITIONAL_REPORTS: Record<string, string> = {};

interface GuardOptions {
  legacyModels?: ReadonlySet<string>;
  transitionalModels?: Readonly<Record<string, string>>;
  transitionalReports?: Readonly<Record<string, string>>;
}

function extractCheckBody(source: string): string {
  const start = source.indexOf("export async function check(");
  if (start === -1) return "";
  const openBrace = source.indexOf("{", start);
  if (openBrace === -1) return "";
  let depth = 0;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return source.slice(openBrace, i + 1);
    }
  }
  return source.slice(openBrace);
}

function literalReportPaths(source: string): string[] {
  const body = extractCheckBody(source);
  if (!body) return [];
  const found: string[] = [];
  // Detect literal join(work, "name") calls.
  for (const match of body.matchAll(/\bjoin\s*\(\s*work\s*,\s*["']([^"']+)["']\s*\)/g)) {
    found.push(match[1]);
  }
  // Detect entries in positionalNames inside check().
  const positionalBlock = /\bpositionalNames\s*=\s*\[([\s\S]*?)\]/.exec(body);
  if (positionalBlock) {
    for (const match of positionalBlock[1].matchAll(/["']([^"']+)["']/g)) {
      found.push(match[1]);
    }
  }
  return found;
}

function reportWiringViolations(
  names: Iterable<string>,
  options: GuardOptions = {},
): string[] {
  const transitional = options.transitionalReports ?? TRANSITIONAL_REPORTS;
  const allowed = new Set<string>(LEGACY_REPORTS);
  for (const [name, reason] of Object.entries(transitional)) {
    if (reason.trim()) allowed.add(name);
  }
  const unique = new Set<string>();
  for (const name of names) {
    if (!allowed.has(name)) unique.add(name);
  }
  return [...unique].sort().map(name => `${RUNNER}: new per-report wiring: ${name}`);
}

function authoringViolations(root: string, options: GuardOptions = {}): string[] {
  const legacyModels = options.legacyModels ?? LEGACY_MODELS;
  const transitionalModels = options.transitionalModels ?? TRANSITIONAL_MODELS;
  const models = new Set<string>([
    ...globSync("tools/dsp_*_model.py", { cwd: root }),
    ...globSync("tools/dsp/**/*.py", { cwd: root }),
  ]);
  const allowedModels = new Set<string>(legacyModels);
  for (const [name, reason] of Object.entries(transitionalModels)) {
    if (reason.trim()) allowedModels.add(name);
  }

  const runnerSource = readFileSync(join(root, RUNNER), "utf8");
  const modelViolations = [...models]
    .filter(name => !allowedModels.has(name))
    .sort()
    .map(name => `New Python DSP model: ${name}`);

  return [
    ...modelViolations,
    ...reportWiringViolations(literalReportPaths(runnerSource), options),
  ];
}

describe("DspAuthoringTests", () => {
  function assertNoViolations(violations: readonly string[]) {
    assert.equal(
      violations.length,
      0,
      [...violations, "Use the cataloged TypeScript workflow in CONTRIBUTING.md."].join("\n"),
    );
  }

  it("repository keeps all DSP checkers in TypeScript with zero Python models", () => {
    assertNoViolations(authoringViolations(ROOT));
    assertNoViolations(reportWiringViolations(Object.values(GROUP_OUTPUTS).flat()));
  });
});

describe("DspAuthoringGuardTests", () => {
  function setupSandbox(t: { after: (fn: () => void) => void }) {
    const root = mkdtempSync(join(tmpdir(), "dsp-authoring-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const write = (rel: string, content = "") => {
      const full = join(root, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content, "utf8");
    };
    write(RUNNER, "");
    return { root, write };
  }

  it("rejects new Python model files", t => {
    const { root, write } = setupSandbox(t);
    for (const name of ["tools/dsp_fake_model.py", "tools/dsp/fake.py"]) {
      write(name);
    }
    assert.deepEqual(authoringViolations(root), [
      "New Python DSP model: tools/dsp/fake.py",
      "New Python DSP model: tools/dsp_fake_model.py",
    ]);
  });

  it("rejects runner inventory and direct report path independently", t => {
    const { root, write } = setupSandbox(t);
    const expected = [`${RUNNER}: new per-report wiring: fake-report`];
    assert.deepEqual(reportWiringViolations(["result", "fake-report"]), expected);
    write(RUNNER, 'export async function check(image: string) {\n  const fake = join(work, "fake-report");\n}\n');
    assert.deepEqual(authoringViolations(root), expected);
    write(
      RUNNER,
      'export async function check(image: string) {\n  const positionalNames = ["result", "fake-report"] as const;\n}\n',
    );
    assert.deepEqual(authoringViolations(root), expected);
  });

  it("allows cataloged TS additions, legacy maintenance, and deletion", t => {
    const { root, write } = setupSandbox(t);
    write("tools/dsp/fake.ts", "export function checkFake() { return { trial: 1 }; }\n");
    write("tools/dsp/registry.ts", 'registrations.push(["fake", checkFake]);\n');
    write(
      "data/dsp-reports.toml",
      '[fake]\ngroup = "core"\nroute = "check"\nbytes = 1\ncounts = { trial = 1 }\n',
    );
    write("tools/dsp-transport.ts", "// Generic transport change\n");
    write("tools/dsp_gain_math_model.py", "# Maintenance edit\n");
    write(
      RUNNER,
      'export async function check(image: string) {\n  const p = join(work, "gain-math");\n  const q = join(work, source);\n}\n',
    );
    assert.deepEqual(
      authoringViolations(root, { legacyModels: new Set(["tools/dsp_gain_math_model.py"]) }),
      [],
    );
    rmSync(join(root, "tools/dsp_gain_math_model.py"));
    assert.deepEqual(authoringViolations(root), []);
  });

  it("transition exceptions require reasons and match only exact entries", t => {
    const { root, write } = setupSandbox(t);
    write("tools/dsp_fake_model.py");
    write("tools/dsp_other_model.py");
    write(
      RUNNER,
      'export async function check(image: string) {\n  return [join(work, "fake-report"), join(work, "other-report")];\n}\n',
    );
    const reason = "Temporary bridge until the cataloged checker replaces it.";
    assert.deepEqual(
      authoringViolations(root, {
        transitionalModels: {
          "tools/dsp_fake_model.py": reason,
          "tools/dsp_other_model.py": " ",
        },
        transitionalReports: {
          "fake-report": reason,
          "other-*": reason,
        },
      }),
      [
        "New Python DSP model: tools/dsp_other_model.py",
        `${RUNNER}: new per-report wiring: other-report`,
      ],
    );
  });
});
