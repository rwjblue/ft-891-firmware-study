import type { GitHubRead } from "./publication-status.ts";
import { branchPin, branchPrefix, holdLabel, sha, study, studyApi, studyId, type CollapseReceipt, type PublicationRef } from "./publication-verification.ts";

export const openPublicationPulls = `${studyApi}/pulls?state=open&per_page=100`;
export type StudyRef = { ref: string; sha: string; repo: { id: number; full_name: string } };
export type StudyPull = { number: number; node_id: string; state: string; merged: boolean; draft: boolean; html_url: string;
  created_at: string; base: StudyRef; head: StudyRef; auto_merge: object | null; labels: { name: string }[];
  stack?: { number: number; position: number; size: number } | null };

export const sameStudy = (ref: StudyRef) => ref?.repo?.id === studyId && ref.repo.full_name === study;
export const pullUrl = (number: number) => `https://github.com/${study}/pull/${number}`;
export const publicationRef = (pull: StudyPull): PublicationRef => ({ number: pull.number, ref: pull.head.ref, head: pull.head.sha });
export const retiredRefs = (receipt: CollapseReceipt) => [...receipt.layers, ...receipt.inherited];
export const held = (pull: StudyPull) => pull.labels.some(label => label.name === holdLabel);

export function readStudyPull(read: GitHubRead, number: number) {
  const pull = read(`${studyApi}/pulls/${number}`) as StudyPull;
  if (!Number.isSafeInteger(number) || number < 1 || pull?.number !== number || !/^PR_[a-zA-Z0-9_-]+$/.test(pull.node_id) ||
      pull.html_url !== pullUrl(number) || !sameStudy(pull.head) || !sameStudy(pull.base) ||
      !sha(pull.head.sha) || !sha(pull.base.sha) || !branchPin(pull.head.ref) || !Number.isFinite(Date.parse(pull.created_at)) ||
      !["open", "closed"].includes(pull.state) || typeof pull.draft !== "boolean" || typeof pull.merged !== "boolean" ||
      !(pull.auto_merge === null || (pull.auto_merge && typeof pull.auto_merge === "object")) ||
      !Array.isArray(pull.labels) || !pull.labels.every(label => typeof label?.name === "string")) {
    throw new Error(`Unverified canonical publication PR #${number}`);
  }
  return pull;
}

export function checkPublicationRef(read: GitHubRead, refs: ReadonlyMap<string, string>, expected: PublicationRef) {
  const pull = readStudyPull(read, expected.number);
  if (pull.head.ref !== expected.ref || pull.head.sha !== expected.head || refs.get(expected.ref) !== expected.head || held(pull)) {
    throw new Error(`Publication #${pull.number} ref changed, is missing, or is held`);
  }
  return pull;
}

export function checkRetiredRefs(read: GitHubRead, refs: ReadonlyMap<string, string>, entries: PublicationRef[]) {
  for (const entry of entries) {
    const pull = checkPublicationRef(read, refs, entry);
    if (pull.state !== "closed" || pull.merged !== false || pull.auto_merge !== null) {
      throw new Error(`Superseded publication #${entry.number} is not confirmed closed without merging`);
    }
  }
}

export function readPublicationRefs(read: GitHubRead) {
  const rows = read(`${studyApi}/git/matching-refs/heads/${branchPrefix}`) as { ref: string; object: { sha: string; type: string } }[];
  if (!Array.isArray(rows)) throw new Error("Unverified publication branch list");
  const refs = new Map<string, string>();
  for (const row of rows) {
    const ref = row?.ref?.startsWith("refs/heads/") ? row.ref.slice("refs/heads/".length) : "";
    if (!branchPin(ref) || row.object?.type !== "commit" || !sha(row.object.sha) || refs.has(ref)) {
      throw new Error("Unverified publication branch");
    }
    refs.set(ref, row.object.sha);
  }
  return new Map([...refs].sort(([a], [b]) => a.localeCompare(b)));
}
