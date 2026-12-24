import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export interface SimScope {
  runDsp: boolean;
  runNative: boolean;
  dspTrigger: string | null;
  nativeTrigger: string | null;
}

// Fail-closed allowlists: any file outside these lists runs the corresponding
// stock simulator lane. Keep patterns narrow and tied to files provably unused
// by that lane.
const SHARED_DOCS_AND_META = [
  /^docs\//,
  /^changelog\//,
  /^data\/progress\//,
  /^(?:(?:CHANGELOG(?:\.development)?|README|CONTRIBUTING|AGENTS)\.md|LICENSE(?:\.md)?)$/,
  /^\.github\/workflows\/pages\.yml$/,
  /^tests\/(?:website-tests|compare-site-inputs)\.ts$/,
  /^tests\/(?:[^/]+\.test\.ts|dsp\/[^/]+\.test\.ts|node\/.+)$/,
  /^tests\/test_(?:public_files|docs)\.py$/,
  /^tests\/test_firmware_map(?:_cli|_agreement)?\.py$/,
];

const DSP_EXEMPT_PATTERNS: readonly RegExp[] = [
  ...SHARED_DOCS_AND_META,
  /^site\//,
  /^sim\/wasm\//,
  /^data\/mods\//,
  /^data\/public-changelog\//,
  /^data\/(?:891flash|patches)-web\.toml$/,
  /^tsconfig\.json$/,
  // DSP shards run study dsp --decode, check-dsp-execution.ts, check-dsp-sys-emu.ts, and check-dsp-routines.ts.
  // The dispatcher, boot/.cinit/stock readers, and simbuild are shared with Native & WASM;
  // other commands and model modules are loaded only when selected.
  /^tools\/(?!(?:ci-sim-scope|check-dsp-(?:execution|routines|sys-emu)|dsp-transport|ghidra-project|localfiles|simbuild|stock-main|study(?:-dsp(?:-cinit|-image)?)?|private-output|firmware-map|map-source|toml)\.ts$)[^/]+\.ts$/,
];

const NATIVE_EXEMPT_PATTERNS: readonly RegExp[] = [
  ...SHARED_DOCS_AND_META,
  // Stock WASM tests import the browser modules and load their bundled patches.
  /^site\/(?!web\/)/,
  /^tests\/ghidra\//,
  /^tests\/test_dsp_(?!cinit|image)[^/]+\.py$/,
  /^tools\/check_dsp_sys_emu\.py$/,
  /^tools\/(?:check-dsp-(?:execution|routines|sys-emu)|dsp-transport)\.ts$/,
  /^tools\/(?:check-public-files|changelog|build-changelog-index|public-changelog|build-web-guides|site-contract|site-html|fetch-web-flasher|study-map|study-progress|preview-site)\.ts$/,
];

function isSafeRepoPath(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes("\0")) {
    return false;
  }
  return !path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

function matchesAny(path: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(path));
}

export function classifySimScope(changedPaths: readonly string[]): SimScope {
  if (changedPaths.length === 0) {
    return {
      runDsp: true,
      runNative: true,
      dspTrigger: "<empty changed-file list>",
      nativeTrigger: "<empty changed-file list>",
    };
  }

  let dspTrigger: string | null = null;
  let nativeTrigger: string | null = null;

  for (const raw of changedPaths) {
    if (!isSafeRepoPath(raw)) {
      dspTrigger ??= raw || "<invalid path>";
      nativeTrigger ??= raw || "<invalid path>";
      break;
    }
    if (dspTrigger === null && !matchesAny(raw, DSP_EXEMPT_PATTERNS)) {
      dspTrigger = raw;
    }
    if (nativeTrigger === null && !matchesAny(raw, NATIVE_EXEMPT_PATTERNS)) {
      nativeTrigger = raw;
    }
    if (dspTrigger !== null && nativeTrigger !== null) {
      break;
    }
  }

  return {
    runDsp: dspTrigger !== null,
    runNative: nativeTrigger !== null,
    dspTrigger,
    nativeTrigger,
  };
}

export function parseNulPaths(raw: string): string[] {
  if (!raw) return [];
  return raw.split("\0").filter((entry) => entry.length > 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = parseNulPaths(readFileSync(0, "utf8"));
  const scope = classifySimScope(paths);
  process.stdout.write(`run_dsp=${scope.runDsp}\nrun_native=${scope.runNative}\n`);
  process.stderr.write(
    `sim-scope: ${paths.length} changed file(s) -> dsp=${scope.runDsp} (${scope.dspTrigger ?? "exempt"}), native=${scope.runNative} (${scope.nativeTrigger ?? "exempt"})\n`,
  );
}
