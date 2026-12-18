import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { parseFragment } from "./changelog.ts";
import { parseDistributionSnapshot } from "./firmware-distribution.ts";
import type { PublicationWorkspace } from "./publication-verification.ts";
import { parseToml } from "./toml.ts";

const generatedLogs = new Set(["CHANGELOG.md", "CHANGELOG.development.md"]);
const patchPath = /^patches\/([a-z0-9_-]+)\/(patch\.toml|[a-zA-Z0-9_-]+\.(?:c|h|s|S))$/;
const notePath = /^changelog\/\d{4}-\d{2}-\d{2}\/[a-z0-9]+(?:-[a-z0-9]+)*\.toml$/;
const version = /^\d+\.\d+(?:\.\d+)?$/;
const trailer = /^Study-Integration: (none|required)$/;

function declaration(commit: string) {
  const body = commit.slice(commit.indexOf("\n\n") + 2).replace(/\n+$/, "");
  const lines = body.split("\n");
  const markers = lines.filter(line => /^\s*Study-Integration\b/i.test(line));
  if (markers.length === 0) return "missing";
  const footer = body.lastIndexOf("\n\n");
  if (markers.length !== 1 || footer < 0 || lines.at(-1) !== markers[0] ||
      !body.slice(footer + 2).split("\n").every(line => /^[A-Za-z0-9-]+: \S[^\p{Cc}]*$/u.test(line) && !/[\r\n]/.test(line))) {
    return "ambiguous";
  }
  return trailer.exec(markers[0])?.[1] ?? "ambiguous";
}

function gitObjects(repository: string, env: PublicationWorkspace["env"]) {
  // Read plumbing records and blobs, not a checkout, formatted log, or upstream task.
  return (...args: string[]) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd: repository, env, maxBuffer: 4 * 1024 * 1024, timeout: 15_000, stdio: ["ignore", "pipe", "pipe"],
    }));
}

type ReadGit = ReturnType<typeof gitObjects>;
type Blocker = { reason: string; path?: string; id?: string; unreadable?: true };
export type RoutinePredecessor = { sha: string; pin: string; revision: number };

function regularFile(git: ReadGit, tree: string, path: string) {
  return /^100644 blob [0-9a-f]{40}\t/.test(git("ls-tree", "-z", "--full-tree", tree, "--", path));
}

function classifyIntegration(git: ReadGit, parent: string, head: string, enrollment: (id: string) => Blocker | undefined): Blocker | undefined {
  const raw = git("diff-tree", "-r", "--no-commit-id", "--raw", "-z", "--no-abbrev", "--no-renames",
    "--no-ext-diff", "--no-textconv", parent, head, "--");
  const fields = raw ? raw.slice(0, -1).split("\0") : [];
  if (!fields.length) return { reason: "empty first-parent change" };
  const scope = new Map<string, string>();
  for (let i = 0; i < fields.length; i += 2) {
    const [record, path] = [fields[i], fields[i + 1]];
    const match = /^:(000000|100644) 100644 ([0-9a-f]{40}) ([0-9a-f]{40}) ([AM])$/.exec(record);
    if (!path || !match || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) {
      return { path, reason: "deletion, move, file mode change, or unsupported tree change" };
    }
    const [, mode, before, after, status] = match;
    const modified = mode === "100644" && status === "M";
    if (generatedLogs.has(path) && modified) continue;
    const patch = patchPath.exec(path);
    if (patch) {
      const [, id, file] = patch;
      const blocker = enrollment(id);
      if (blocker) return { path, ...blocker };
      if (!modified) return { id, path, reason: "new patch file or possible rename" };
      scope.set(id, path);
      if (file === "patch.toml") {
        const oldManifest = git("cat-file", "blob", before);
        const newManifest = git("cat-file", "blob", after);
        try {
          const { version: oldVersion, ...oldSpec } = parseToml(oldManifest);
          const { version: newVersion, ...newSpec } = parseToml(newManifest);
          if (typeof oldVersion !== "string" || !version.test(oldVersion) || typeof newVersion !== "string" ||
              !version.test(newVersion) || !isDeepStrictEqual(oldSpec, newSpec)) {
            return { id, path, reason: "manifest change beyond version (review dependencies, targets, actions and other integration fields)" };
          }
        } catch {
          return { id, path, reason: "could not read patch manifest delta" };
        }
      }
    } else if (notePath.test(path)) {
      const readNote = (oid: string) => {
        const text = git("cat-file", "blob", oid);
        try { return parseFragment(path, text.replace(/\r\n?/g, "\n")); }
        catch { return null; }
      };
      const invalidNote = { path, reason: "could not read dated changelog fragment or its prior version" };
      const note = readNote(after);
      if (!note) return invalidNote;
      const [id, ...other] = note.mods ?? [];
      if (!id || id === "*" || other.length) {
        return { path, reason: `note must tag exactly one canonical enrolled selectable mod (tags: ${JSON.stringify(note.mods ?? [])})` };
      }
      const blocker = enrollment(id);
      if (blocker) return { path, ...blocker };
      if (modified) {
        const oldNote = readNote(before);
        if (!oldNote) return invalidNote;
        if (note.audience !== oldNote.audience || !isDeepStrictEqual(note.mods, oldNote.mods)) {
          return { id, path, reason: "note audience or mod attribution changed" };
        }
      }
      scope.set(id, path);
    } else {
      return { path, reason: "outside supported patch-local source and changelog paths" };
    }
  }
  const [[id, path] = []] = scope;
  if (scope.size > 1) return { path, reason: `multiple mods in one integration: ${[...scope.keys()].join(", ")}` };
  const manifest = `patches/${id}/patch.toml`;
  if (id && !regularFile(git, parent, manifest)) {
    return { id, path: manifest, reason: "missing existing regular upstream manifest" };
  }

  const declared = declaration(git("cat-file", "commit", head));
  if (declared === "none" || (scope.size === 0 && declared === "missing")) return;
  return { id, path, reason: declared === "required" ? "Study-Integration: required" :
    declared === "missing" ? "missing Study-Integration trailer" : "duplicate, malformed, or non-final Study-Integration trailer" };
}

export function assessRoutineIntegrations({ candidate, source, env, firstParentIndex }:
  Pick<PublicationWorkspace, "candidate" | "source" | "env" | "firstParentIndex">,
  { sha, pin, revision }: RoutinePredecessor, cutoffTip: string | null) {
  const from = firstParentIndex.get(pin);
  const to = cutoffTip === null ? undefined : firstParentIndex.get(cutoffTip);
  if (cutoffTip !== null && (from === undefined || to === undefined)) return null;
  // firstParentIndex is ordered newest first. Do not inspect the waiting suffix.
  const window = to !== undefined && from !== undefined && to < from ?
    [...firstParentIndex.keys()].slice(to, from).reverse() : [];
  const study = gitObjects(candidate, env);
  const patches = gitObjects(source, env);
  const snapshotPath = `data/firmware-distributions/${revision}.json`;
  let snapshot: ReturnType<typeof parseDistributionSnapshot> | undefined;
  const checked = new Map<string, Blocker | undefined>();
  const enrollment = (id: string) => {
    if (checked.has(id)) return checked.get(id);
    snapshot ??= parseDistributionSnapshot(study("cat-file", "blob", `${sha}:${snapshotPath}`), snapshotPath);
    if (snapshot.revision !== revision) throw new Error("Unexpected predecessor distribution revision");
    const asset = `patches/${id}.patch.json`;
    const guide = `data/mods/${id}.toml`;
    let blocker: Blocker | undefined;
    if (!snapshot.firmware.choices.includes(id) || snapshot.provenance[id]?.url !== `./${asset}` ||
        !regularFile(study, sha, `site/web/${asset}`)) {
      blocker = { id, reason: "not an enrolled local selectable mod at the verified predecessor" };
    } else if (!regularFile(study, sha, guide)) {
      blocker = { id, path: guide, reason: "missing existing regular study guide" };
    }
    checked.set(id, blocker);
    return blocker;
  };

  let i = 0;
  let blocker: Blocker | undefined;
  for (; i < window.length; i++) {
    try {
      blocker = classifyIntegration(patches, window[i - 1] ?? pin, window[i], enrollment);
    } catch {
      blocker = { reason: "could not read committed integration or predecessor enrollment data", unreadable: true };
    }
    if (blocker) break;
  }
  return { selected: window[i - 1] ?? null, eligibleCount: i,
    waiting: blocker ? { from: window[i], count: window.length - i, blocker } : null };
}

export function logRoutineIntegrations(workspace: PublicationWorkspace,
  base: RoutinePredecessor, cutoffTip: string | null, log: (line: string) => void, selection?: "routine") {
  log(selection === "routine" ? "Routine integration assessment (selection only; not approval):" :
    "Routine integration advisory only (does not select a pin or authorize publication):");
  log(`  Verified predecessor: ${base.pin}; cutoff tip: ${cutoffTip ?? "none"}`);
  const assessment = assessRoutineIntegrations(workspace, base, cutoffTip);
  if (!assessment) {
    log("  Candidate prefix: unproven; first blocker and waiting suffix unknown (predecessor and cutoff must be on the same first-parent chain).");
    return null;
  }
  const { selected, eligibleCount, waiting } = assessment;
  log(`  Candidate prefix: ${selected ? `${eligibleCount} through ${selected}` : "none"}`);
  if (waiting) {
    const { from, count, blocker } = waiting;
    const path = blocker.path === undefined ? "" : ` ${JSON.stringify(blocker.path).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?")}`;
    log(`  First blocker: ${from}${blocker.id ? ` [${blocker.id}]` : ""}${path}: ${blocker.reason}`);
    log(`  Waiting suffix: ${count} integration(s), ${from} through ${cutoffTip} inclusive (not assessed past the blocker).`);
  } else {
    log("  First blocker: none; waiting suffix: none.");
  }
  return assessment;
}
