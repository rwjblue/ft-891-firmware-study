import { spawnSync } from "node:child_process";
import MarkdownIt from "markdown-it";
import { decodeChangelogText, parseFragment, sections, type Fragment } from "./changelog.ts";

const upstream = "https://github.com/rwjblue/ft-891-patches";
const maxPrBodyBytes = 65_536;
const maxPrTitleLength = 69;
const sha40 = /^[0-9a-f]{40}$/;

interface FrozenPatchesRange {
  predecessor?: string;
  selected: string;
}

export interface PublicationNote extends Fragment {
  path: string;
  change: "added" | "updated";
}

export interface PublicationNoteDelta extends FrozenPatchesRange {
  notes: readonly PublicationNote[];
}

function validateRange({ predecessor, selected }: FrozenPatchesRange) {
  const isCommitSha = (value: string) => typeof value === "string" && sha40.test(value);
  if (!isCommitSha(selected) || (predecessor !== undefined && !isCommitSha(predecessor))) {
    throw new Error("Patch pins must be full lowercase Git commit SHAs");
  }
}

function git(repository: string, args: string[], allowedStatus = 0) {
  const result = spawnSync("git", ["--no-replace-objects", ...args], {
    cwd: repository, env: { ...process.env, GIT_NO_LAZY_FETCH: "1" }, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== allowedStatus) {
    throw new Error(`git ${args[0]} failed in ${repository}: ${result.stderr.toString().trim()}`);
  }
  return result;
}

function nulFields(text: string): string[] {
  return text ? text.slice(0, -1).split("\0") : [];
}

function semanticKey(note: Fragment) {
  // Path, date, TOML formatting and the order of mod tags aren't note content.
  return JSON.stringify([note.audience, note.section, note.summary.trim(), [...(note.mods ?? [])].sort(),
    note.links ?? [], note.distributionRevision, note.severity,
    note.affectsDistributions ? [...note.affectsDistributions].sort((a, b) => a - b) : undefined]);
}

function operatorContentKey(note: Fragment) {
  // Links and file paths do not change what an operator note says or which mods it covers.
  return JSON.stringify([note.section, note.summary.trim(), [...(note.mods ?? [])].sort(),
    note.severity, note.affectsDistributions ? [...note.affectsDistributions].sort((a, b) => a - b) : undefined]);
}

function validateFrozenRangeCommits(repository: string, range: FrozenPatchesRange) {
  validateRange(range);
  const { predecessor, selected } = range;
  if (git(repository, ["rev-parse", "--show-prefix"]).stdout.toString().trim()) {
    throw new Error("Expected the root of the patches repository");
  }
  for (const pin of new Set(predecessor === undefined ? [selected] : [predecessor, selected])) {
    if (git(repository, ["cat-file", "-t", pin]).stdout.toString().trim() !== "commit") {
      throw new Error(`Patch pin ${pin} is not a commit`);
    }
  }
  if (predecessor && predecessor !== selected &&
      git(repository, ["merge-base", "--is-ancestor", predecessor, selected], 1).status === 1) {
    throw new Error(`Patch pin ${selected} does not descend from ${predecessor}`);
  }
}

function readNoteTree(repository: string, commit: string, blobs: Map<string, string>) {
  const result = new Map<string, Fragment>();
  const tree = git(repository, ["ls-tree", "-r", "-z", "--full-tree", commit, "--", "changelog"]).stdout.toString();
  for (const entry of nulFields(tree)) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40})\t(changelog\/[^/]+\/[^/]+)$/.exec(entry);
    if (!match) throw new Error(`${commit}: expected a regular dated changelog fragment, got ${JSON.stringify(entry)}`);
    const [, oid, path] = match;
    let text = blobs.get(oid);
    if (text === undefined) {
      text = decodeChangelogText(path, git(repository, ["cat-file", "blob", oid]).stdout);
      blobs.set(oid, text);
    }
    result.set(path, parseFragment(path, text));
  }
  return result;
}

/** Compare committed note trees, not the checkout, commit dates or generated changelogs. */
export function readPublicationNoteDelta(repository: string, range: FrozenPatchesRange): PublicationNoteDelta {
  validateFrozenRangeCommits(repository, range);
  const { predecessor, selected } = range;
  if (predecessor === selected) return { predecessor, selected, notes: [] };

  const blobs = new Map<string, string>();
  const before = predecessor ? readNoteTree(repository, predecessor, blobs) : new Map<string, Fragment>();
  const after = readNoteTree(repository, selected, blobs);
  const renamed = new Set<string>();
  if (predecessor) {
    const diff = git(repository, ["diff", "--no-ext-diff", "--no-textconv", "--no-relative", "--find-renames=50%", "-l0",
      "--diff-filter=R", "--name-status", "-z", predecessor, selected, "--", "changelog/"]).stdout.toString();
    const records = nulFields(diff);
    for (let i = 0; i < records.length; i += 3) renamed.add(records[i + 2]);
  }
  const priorKeys = new Set([...before.values()].map(semanticKey));
  const notes = new Map<string, PublicationNote>();
  // Git lists paths in tree order; list the newest dates first while retaining slug order within a date.
  for (const [path, note] of [...after].sort(([, a], [, b]) => a.date > b.date ? -1 : a.date < b.date ? 1 : 0)) {
    const key = semanticKey(note);
    if (priorKeys.has(key)) continue;
    const change = before.has(path) || renamed.has(path) ? "updated" : "added";
    const existing = notes.get(key);
    if (!existing || (existing.change === "added" && change === "updated")) notes.set(key, { ...note, path, change });
  }
  return { predecessor, selected, notes: [...notes.values()] };
}

/**
 * Reconcile data/distribution-notes.json against the committed operator note tree
 * at `selected`, carrying forward existing revisions across unchanged renames,
 * redates, and link-only edits while stamping new or changed notes with `revision`
 * and pruning removed or non-decoder fragments.
 */
export function reconcileDistributionPatchNotes(
  repository: string,
  range: FrozenPatchesRange,
  existing: Readonly<Record<string, number>>,
  revision: number,
): Record<string, number> {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("distributionRevision must be a positive integer");
  }
  validateFrozenRangeCommits(repository, range);
  const { predecessor, selected } = range;
  const blobs = new Map<string, string>();
  const before = predecessor ? readNoteTree(repository, predecessor, blobs) : new Map<string, Fragment>();
  const after = readNoteTree(repository, selected, blobs);

  const beforeByContent = new Map<string, number>();
  for (const [path, note] of before) {
    if (note.audience !== "operator" || !note.mods?.length) continue;
    const relPath = path.replace(/^changelog\//, "");
    const priorRev = existing[relPath];
    if (priorRev === undefined) continue;
    const key = operatorContentKey(note);
    const currentMin = beforeByContent.get(key);
    if (currentMin === undefined || priorRev < currentMin) beforeByContent.set(key, priorRev);
  }

  const next: Record<string, number> = {};
  for (const [path, note] of after) {
    if (note.audience !== "operator" || !note.mods?.length) continue;
    const relPath = path.replace(/^changelog\//, "");
    const beforeNote = before.get(path);
    const contentKey = operatorContentKey(note);
    if (beforeNote && beforeNote.audience === "operator" && beforeNote.mods?.length &&
        existing[relPath] !== undefined && operatorContentKey(beforeNote) === contentKey) {
      next[relPath] = existing[relPath];
    } else if (beforeByContent.has(contentKey)) {
      next[relPath] = beforeByContent.get(contentKey)!;
    } else {
      next[relPath] = revision;
    }
  }
  return next;
}

export interface PublicationVersionRow {
  id: string;
  name: string;
  before?: string;
  after?: string;
}

export interface PublicationCopyInput {
  delta: PublicationNoteDelta;
  /** Net version rows in display priority, measured at the same endpoints as the notes. */
  versions: readonly PublicationVersionRow[];
  revision: number;
  bundleSha256: string;
  firmwareSha256: string;
  snapshotSha256: string;
  holdLabel: string;
  eligibleAt: Date;
}

export interface PublicationCopy {
  commit: { subject: string; body: string };
  pr: { title: string; body: string };
}

function count(n: number, noun: string) {
  return `${n} ${noun}${n === 1 ? "" : "s"}`;
}

function singleLine(label: string, value: string) {
  if (!value.trim() || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(value)) throw new Error(`${label} must be a nonempty line`);
  return value.trim();
}

// Break GitHub's special text refs without changing how they look on the page.
function inertRefs(text: string) {
  return text.replace(/@(?=[\w-])|#(?=\d)/g, "$&\u200b");
}

// Parse inline Markdown once. Only generated inline tags may pass through to
// GitHub; authored HTML (including </details>), images and definitions cannot.
const inline = new MarkdownIt({ html: false, linkify: true }).disable("image");
const html = inline.utils.escapeHtml;
const entity = (char: string) => `&#${char.charCodeAt(0)};`;
const escapeMarkdown = (text: string) => html(text).replace(/[\\`*_~[\]|]/g, entity);
const literalMarkdown = (text: string) => escapeMarkdown(inertRefs(text));

function httpsLink(url: string) {
  const target = URL.parse(url);
  return target?.protocol === "https:" && !target.username && !target.password;
}

inline.validateLink = httpsLink;
inline.renderer.rules.text = (tokens, i) => literalMarkdown(tokens[i].content.replace(
  /\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\b(?=\s*(?:$|[:,]?\s*(?:[#@]|https:\/\/|[\w.-]+\/[\w.-]+#)))/gi,
  word => `${word[0]}\u200b${word.slice(1)}`,
));
const linkHref = (href: string) => html(href).replace(/[@#]/g, entity);
inline.renderer.rules.code_inline = (tokens, i) => `<code>${html(tokens[i].content).replace(/[\\`*_~[\]|@#]/g, entity)}</code>`;
inline.renderer.rules.link_open = (tokens, i) => `<a href="${linkHref(String(tokens[i].attrGet("href")))}">`;

function noteLink(url: string) {
  if (!httpsLink(url)) throw new Error("Expected an HTTPS note link");
  const target = new URL(url);
  const issue = /^\/([^/]+)\/([^/]+)\/(issues|pull)\/(\d+)$/.exec(target.pathname);
  const label = target.hostname === "github.com" && issue ? `${issue[2]} ${issue[3] === "pull" ? "PR" : "issue"} ${issue[4]}` :
    target.pathname.split("/").filter(Boolean).at(-1) ?? target.hostname;
  return `<a href="${linkHref(target.href)}">${literalMarkdown(label)}</a>`;
}

function noteGroups(notes: readonly PublicationNote[]) {
  return sections.flatMap(section => {
    const group = notes.filter(note => note.section === section);
    if (!group.length) return [];
    return [`**${section}**`, group.map(note => {
      const updated = note.change === "updated" ? "**Updated note:** " : "";
      const refs = note.links?.length ? ` (${note.links.map(noteLink).join(", ")})` : "";
      return `- ${updated}${inline.renderInline(singleLine("Note summary", note.summary.replace(/\t/g, " ")))}${refs}`;
    }).join("\n")];
  });
}

function prTitle(revision: number, rows: readonly PublicationVersionRow[]) {
  const prefix = `Distribution ${revision}`;
  const names = [...new Set(rows.map(row => inertRefs(row.name)))];
  for (let shown = Math.min(3, names.length); shown > 0; shown--) {
    const extra = names.length - shown;
    const title = `${prefix}: ${names.slice(0, shown).join(", ")}${extra ? ` +${extra} more` : ""}`;
    if (title.length <= maxPrTitleLength) return title;
  }
  return `${prefix}: ${rows.length ? count(rows.length, "patch update") : "Patch publication"}`;
}

export function renderPublicationCopy(input: PublicationCopyInput): PublicationCopy {
  const { delta, versions, revision, eligibleAt, bundleSha256, firmwareSha256, snapshotSha256 } = input;
  validateRange(delta);
  if (!Number.isSafeInteger(revision) || revision < 1) throw new Error("Expected a positive firmware distribution revision");
  for (const digest of [bundleSha256, firmwareSha256, snapshotSha256]) {
    if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error("Expected full lowercase SHA-256 digests");
  }
  const ids = new Set<string>();
  const rows = versions.map(row => {
    if (!/^[a-z0-9_-]+$/.test(row.id) || ids.has(row.id) || (row.before === undefined && row.after === undefined)) {
      throw new Error(`Invalid or duplicate patch version row: ${row.id}`);
    }
    ids.add(row.id);
    return { ...row, name: singleLine("Patch name", row.name),
      before: row.before === undefined ? undefined : singleLine("Patch version", row.before),
      after: row.after === undefined ? undefined : singleLine("Patch version", row.after) };
  }).filter(row => row.before !== row.after);
  const operator = delta.notes.filter(note => note.audience === "operator");
  const developer = delta.notes.filter(note => note.audience === "developer");
  const age = eligibleAt.toISOString();
  const hold = literalMarkdown(singleLine("Hold label", input.holdLabel));
  const upstreamLink = delta.predecessor ?
    `[Compare the pinned upstream commits](${upstream}/compare/${delta.predecessor}...${delta.selected})` :
    `[View the pinned upstream commit](${upstream}/commit/${delta.selected}) (no predecessor)`;

  const versionCell = (version: string | undefined, absent: string) => version === undefined ? `*${absent}*` : literalMarkdown(version);
  const body = [
    `**BLUF:** Publish the frozen patch batch as firmware distribution ${revision}.`,
    `This batch has ${count(rows.length, "net patch version change")} and ${count(delta.notes.length, "upstream changelog note")}.`,
    "### Patch versions",
    rows.length ? ["| Mod | Before | After |", "| --- | --- | --- |", ...rows.map(row =>
      `| ${literalMarkdown(row.name)} | ${versionCell(row.before, "new")} | ${versionCell(row.after, "removed")} |`)].join("\n") :
      "No net patch version changes.",
    `### Operator changes (${operator.length})`,
    ...(operator.length ? noteGroups(operator) : ["No new or updated operator notes in this range."]),
    ...(developer.length ? ["<details>\n<summary>" + count(developer.length, "developer note") + "</summary>",
      ...noteGroups(developer), "</details>"] : []),
    "<details>\n<summary>Technical details</summary>",
    [upstreamLink, "", `- Patch bundle SHA-256: \`${bundleSha256}\``, `- Firmware SHA-256: \`${firmwareSha256}\``,
      `- Snapshot SHA-256: \`${snapshotSha256}\``].join("\n"),
    "</details>",
    "**Publication hold label:** " + `${hold} · **Age eligible from:** ${age} (age gate only; not a merge guarantee).`,
    ...(operator.length ? [
      "**Public changelog:** Do not push `data/public-changelog/` commits onto this frozen `publication/patches-*` PR (head changes invalidate the prepared tree verification and 7-day age gate). Auto-fallback displays these operator notes on `/changelog.html` and the Atom feeds immediately on merge; run `.agents/skills/ft891-public-changelog/SKILL.md` in an immediate follow-up PR on `main` to curate polished release prose.",
    ] : []),
  ].join("\n\n") + "\n";
  if (Buffer.byteLength(body) > maxPrBodyBytes) {
    throw new Error(`Publication PR body exceeds the ${maxPrBodyBytes}-byte copy limit; review the batch or write the copy manually`);
  }
  return {
    commit: {
      subject: `Publish firmware distribution ${revision}`,
      body: ["Bundle the frozen upstream patch changes in one distribution.",
        `Record ${count(rows.length, "net patch version change")} and ${count(delta.notes.length, "changelog note")}.`, "",
        `Patch source: ${delta.selected}`,
        ...(delta.predecessor ? [`Previous patch source: ${delta.predecessor}`] : [])].join("\n") + "\n",
    },
    pr: { title: prTitle(revision, rows), body },
  };
}
