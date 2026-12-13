import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

export function temporaryRoot(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "website-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

export function orderedSources(root: string) {
  const sources: [string, string][] = [];
  for (const label of ["study", "patches"]) {
    const archive = join(root, label, "CHANGELOG.md");
    const day = join(root, label, "changelog/2026-12-12");
    mkdirSync(day, { recursive: true });
    writeFileSync(archive, `## 2026-12-11\n- Recovery.\n## 2026-12-12\n- Legacy flasher.\n### Other\n- Readback.\n`);
    writeFileSync(join(day, "z.toml"), 'section="Changed"\nsummary="Everyone."\nmods=["*"]');
    writeFileSync(join(day, "a.toml"), `mods = ["softkey-pages", "menu-favorites"]
links = ["https://host/pr"]
summary = "A → B, not quick-tune."
section = "Changed"`);
    writeFileSync(join(day, "docs.toml"), 'section="Added"\nsummary="Flasher docs."\nmods=[]');
    sources.push([label, archive]);
  }
  return sources;
}

export const repo = "example/demo";
export const ref = "a".repeat(40);
export const first = Buffer.from([0xff, 0, 13, 10]);
export const last = Buffer.from("// raw bytes\r\n");
export const hash = (data: Buffer) => createHash("sha256").update(data).digest("hex");
export const files_sha256 = { "a.js": hash(last), "z.js": hash(first) };
export const manifest = `repo = "${repo}"
ref = "${ref}"
[files_sha256]
"z.js" = "${hash(first).toUpperCase()}"
"a.js" = "${hash(last)}"
`;

export function flasherFixture(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "ft891-vendor-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const fromLocal = join(root, "flat fixture");
  const destDir = join(root, "output");
  const manifestPath = join(root, "pin.toml");
  mkdirSync(fromLocal);
  writeFileSync(join(fromLocal, "z.js"), first);
  writeFileSync(join(fromLocal, "a.js"), last);
  writeFileSync(manifestPath, manifest);
  return { manifestPath, fromLocal, destDir };
}

export function snapshot(dir: string) {
  return Object.fromEntries(readdirSync(dir).map(name => [name, readFileSync(join(dir, name))]));
}
