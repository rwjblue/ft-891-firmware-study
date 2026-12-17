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
type Blocker = { reason: string; path?: string; id?: string };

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
        try {
          const { version: oldVersion, ...oldSpec } = parseToml(git("cat-file", "blob", before));
          const { version: newVersion, ...newSpec } = parseToml(git("cat-file", "blob", after));
          if (typeof oldVersion !== "string" || !version.test(oldVersion) || typeof newVersion !== "string" ||
              !version.test(newVersion) || !isDeepStrictEqual(oldSpec, newSpec)) {
            return { id, path, reason: "manifest change beyond version (review dependencies, targets, actions and other integration fields)" };
          }
        } catch {
          return { id, path, reason: "could not read patch manifest delta" };
        }
      }
    } else if (notePath.test(path)) {
      try {
        const readNote = (oid: string) => parseFragment(path, git("cat-file", "blob", oid).replace(/\r\n?/g, "\n"));
        const note = readNote(after);
        const [id, ...other] = note.mods ?? [];
        if (!id || id === "*" || other.length) {
          return { path, reason: `note must tag exactly one canonical enrolled selectable mod (tags: ${JSON.stringify(note.mods ?? [])})` };
        }
        const blocker = enrollment(id);
        if (blocker) return { path, ...blocker };
        if (modified) {
          const oldNote = readNote(before);
          if (note.audience !== oldNote.audience || !isDeepStrictEqual(note.mods, oldNote.mods)) {
            return { id, path, reason: "note audience or mod attribution changed" };
          }
        }
        scope.set(id, path);
      } catch {
        return { path, reason: "could not read dated changelog fragment or its prior version" };
      }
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

/** Report the contiguous routine candidate prefix; never feed it back into preparation. */
export function logRoutineIntegrations({ candidate, source, env, firstParentIndex }: PublicationWorkspace,
  { sha, pin, revision }: { sha: string; pin: string; revision: number }, cutoffTip: string | null, log: (line: string) => void) {
  log("Routine integration advisory only (does not select a pin or authorize publication):");
  log(`  Verified predecessor: ${pin}; cutoff tip: ${cutoffTip ?? "none"}`);
  const from = firstParentIndex.get(pin);
  const to = cutoffTip === null ? undefined : firstParentIndex.get(cutoffTip);
  if ((from === undefined || to === undefined) && cutoffTip !== null) {
    log("  Candidate prefix: unproven; first blocker and waiting suffix unknown (predecessor and cutoff must be on the same first-parent chain).");
    return;
  }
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
      blocker = { reason: "could not read committed integration or predecessor enrollment data" };
    }
    if (blocker) break;
  }
  log(`  Candidate prefix: ${i ? `${i} through ${window[i - 1]}` : "none"}`);
  if (blocker) {
    const path = blocker.path === undefined ? "" : ` ${JSON.stringify(blocker.path).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?")}`;
    log(`  First blocker: ${window[i]}${blocker.id ? ` [${blocker.id}]` : ""}${path}: ${blocker.reason}`);
    log(`  Waiting suffix: ${window.length - i} integration(s), ${window[i]} through ${cutoffTip} inclusive (not assessed past the blocker).`);
  } else {
    log("  First blocker: none; waiting suffix: none.");
  }
}
