import assert from "node:assert/strict";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { logRoutineIntegrations } from "../tools/publication-integration.ts";
import { withPublicationWorkspace } from "../tools/publication-verification.ts";
import { commit, date, git, note, patch, publicationFixture as fixture, write } from "./publication-fixture.ts";

const declared = "\n\nStudy-Integration: none";
const manifest = "patches/atas-tune/patch.toml";
const fragment = "changelog/2026-03-05/update.toml";

function advisory(f: ReturnType<typeof fixture>, tip: string, pin = f.pin) {
  const logs: string[] = [];
  withPublicationWorkspace({ studyRemote: f.target, patchesRemote: f.source, mainSha: f.main, upstream: tip, read: f.read,
    log: line => logs.push(line) }, workspace => {
    logRoutineIntegrations(workspace, { sha: f.main, pin, revision: 1 }, tip, line => logs.push(line));
  });
  return logs.join("\n");
}

test("publication integration advisory recognizes an enrolled patch-local update and generated log-only housekeeping", t => {
  const f = fixture(t);
  const local = "patches/atas-tune/feature.c";
  write(f.source, local, "int existing;\n");
  const pin = commit(f.source, "Previously integrated source", date(2));
  write(f.source, local, "int corrected;\n");
  write(f.source, manifest, 'version = "1.1.0"\n');
  note(f.source, 5, "update", "Small ATAS Tune fix.");
  const eligible = commit(f.source, "Update ATAS Tune\n\nReviewed-by: Example\nStudy-Integration: none", date(5));
  // Newly generated logs still need a human check; the exemption covers modifications only.
  write(f.source, "CHANGELOG.md", "# Changelog\n");
  const added = commit(f.source, "Add generated log", date(6));
  write(f.source, "CHANGELOG.md", "# Changelog\n\nGenerated log update.\n");
  const tip = commit(f.source, "Regenerate Markdown changelog", date(7));
  const prefix = advisory(f, tip, pin);
  assert.ok(prefix.includes(`Candidate prefix: 1 through ${eligible}`));
  assert.ok(prefix.includes(`First blocker: ${added} "CHANGELOG.md"`));
  assert.ok(prefix.includes(`Waiting suffix: 2 integration(s), ${added} through ${tip}`));
  const housekeeping = advisory(f, tip, added);
  assert.ok(housekeeping.includes(`Candidate prefix: 1 through ${tip}`));
  assert.match(housekeeping, /First blocker: none; waiting suffix: none/);
});

test("publication integration advisory stops for missing, duplicate, misplaced, malformed or required trailers", t => {
  const f = fixture(t);
  for (const [message, reason] of [
    ["Unmarked", "missing Study-Integration trailer"],
    ["Duplicate" + declared + "\nStudy-Integration: none", "duplicate, malformed, or non-final"],
    ["Marker in body" + declared + "\n\nFurther explanation.", "duplicate, malformed, or non-final"],
    ["Not the final trailer" + declared + "\nReviewed-by: Example", "duplicate, malformed, or non-final"],
    ["Invalid value\n\nStudy-Integration: maybe", "duplicate, malformed, or non-final"],
    ["Not routine\n\nStudy-Integration: required", "Study-Integration: required"],
  ]) {
    git(f.source, "reset", "--hard", f.pin);
    write(f.source, manifest, 'version = "1.0.1"\n');
    const head = commit(f.source, message, date(5));
    const output = advisory(f, head);
    assert.ok(output.includes(`First blocker: ${head} [atas-tune] "${manifest}": ${reason}`), output);
  }
});

test("publication integration advisory isolates structural blockers even with a positive declaration", t => {
  const f = fixture(t);
  const cases: [string, () => void, RegExp][] = [
    ["unenrolled", () => { patch(f.source, "new-mod", "1.0.0", "bb"); }, /new-mod.*not an enrolled local selectable mod/],
    ["provider", () => write(f.source, "patches/build-version/patch.toml", 'version = "1.1.0"\n'),
      /build-version.*not an enrolled local selectable mod/],
    ["requires", () => write(f.source, manifest, 'version = "1.0.1"\nrequires = ["shared"]\n'), /manifest change beyond version/],
    ["actions", () => write(f.source, manifest, 'version = "1.0.1"\n[[actions]]\nid = "new-action"\n'), /manifest change beyond version/],
    ["shared tooling", () => write(f.source, "tools/build.sh", "exit 42\n"), /tools\/build.sh.*outside supported/],
    ["upstream 891flash pin", () => write(f.source, "data/891flash.toml", 'repo = "rwjblue/891flash"\n'), /data\/891flash\.toml.*outside supported/],
    ["retired tag", () => note(f.source, 5, "update", "Old mod.", "operator", "swr-plot"), /swr-plot.*not an enrolled local selectable mod/],
    ["unknown developer tag", () => note(f.source, 5, "update", "Unknown developer tag.", "developer", "other-mod"),
      /other-mod.*not an enrolled local selectable mod/],
    ["wildcard", () => note(f.source, 5, "update", "Applies to everyone.", "operator", "*"), /note must tag exactly one/],
    ["unscoped", () => write(f.source, fragment, 'audience = "developer"\nsection = "Fixed"\nsummary = "No tags."\n'), /note must tag exactly one/],
    ["mixed note", () => write(f.source, fragment, 'audience = "operator"\nsection = "Fixed"\nsummary = "Mixed."\nmods = ["atas-tune", "new-mod"]\n'),
      /note must tag exactly one.*new-mod/],
    ["note rename", () => renameSync(join(f.source, "changelog/2026-03-01/published.toml"), join(f.source, "changelog/2026-03-01/moved.toml")),
      /published.toml.*deletion, move/],
    ["note deletion", () => rmSync(join(f.source, "changelog/2026-03-01/published.toml")), /published.toml.*deletion, move/],
  ];
  for (const [label, change, expected] of cases) {
    git(f.source, "reset", "--hard", f.pin);
    change();
    const head = commit(f.source, label + declared, date(5));
    const output = advisory(f, head);
    assert.match(output.split("\n").find(line => line.startsWith(`  First blocker: ${head}`)) ?? "", expected, label);
    assert.match(output, /Candidate prefix: none/, label);
  }
});

test("publication integration advisory refuses a missing study guide before real validation fails", t => {
  const f = fixture(t);
  rmSync(join(f.target, "data/mods/atas-tune.toml"));
  commit(f.target, "Remove required guide", date(3));
  note(f.source, 5, "update", "ATAS Tune patch note.");
  const head = commit(f.source, "ATAS Tune note" + declared, date(5));
  assert.throws(() => f.run({ dryRun: true }), /Candidate validation failed/);
  assert.ok(f.logs.some(line => line.includes(`First blocker: ${head} [atas-tune] "data/mods/atas-tune.toml": missing existing regular study guide`)));
});